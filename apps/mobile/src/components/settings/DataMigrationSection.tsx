import React, { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Ionicons } from '@expo/vector-icons';
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import {
  consolidateCompanionActivities,
  decideTextExportDelivery,
  detectBestEfforts,
  escapeXml,
  evaluateNewPrs,
  findMatchingExistingActivity,
  formatDistance,
  formatDuration,
  formatPace,
  isAndroidTransactionTooLargeError,
  isDuplicateActivity,
  matchActivityToPlannedWorkout,
  mergeIntoExistingActivity,
  parseOpenRunnerBackup,
  parseStravaArchiveZip,
  reconcileTrackpointsToDistance,
  resolveImportedActivityShoeId,
  sanitizeAndroidShareMimeType,
  serializeActivityToGpx,
  toActivityDayKey,
  type ActivityRecord,
  type DistanceCategory,
  type PersonalRecord,
  type ShoeRecord,
} from '@openrunner/core';
import {
  parsePickedActivityAsset,
  readPickedAssetBytes,
  readPickedAssetText,
} from '../../services/activityFileImport';
import { useCoreApp, type StoredTrainingPlan } from '../../store/AppContext';
import { formatIsoDate } from '../../db/seedData';

function triggerWebDownload(
  filename: string,
  content: string,
  mimeType = 'application/json;charset=utf-8',
): boolean {
  if (
    Platform.OS !== 'web' ||
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined'
  ) {
    return false;
  }
  try {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function buildMultiTrackGpxExport(runs: ActivityRecord[]): string {
  const validRuns = runs.filter(
    (act) =>
      Array.isArray(act.trackpoints) &&
      act.trackpoints.some(
        (tp) =>
          tp.lat !== undefined &&
          tp.lon !== undefined &&
          Number.isFinite(tp.lat) &&
          Number.isFinite(tp.lon),
      ),
  );
  if (validRuns.length === 1) {
    return serializeActivityToGpx(validRuns[0]!);
  }

  const firstXml = serializeActivityToGpx(validRuns[0]!);
  const gpxOpenMatch = /<gpx\b[^>]*>/.exec(firstXml);
  const gpxOpenTag =
    gpxOpenMatch?.[0] ??
    '<gpx version="1.1" creator="openRunner" xmlns="http://www.topografix.com/GPX/1/1">';

  const tracks = validRuns
    .map((act) => {
      const xml = serializeActivityToGpx(act);
      const trkMatch = /<trk>[\s\S]*?<\/trk>/.exec(xml);
      return trkMatch ? `  ${trkMatch[0]}` : null;
    })
    .filter((t): t is string => t !== null);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    gpxOpenTag,
    '  <metadata>',
    `    <name>openRunner Activities (${tracks.length})</name>`,
    `    <time>${escapeXml(new Date().toISOString())}</time>`,
    '  </metadata>',
    ...tracks,
    '</gpx>',
  ].join('\n');
}

function buildRunsCsvSummary(runs: ActivityRecord[], unitSystem: 'metric' | 'imperial'): string {
  const header = 'date,title,distance,moving_time,avg_pace,avg_hr,elevation_gain_m,source';
  const rows = runs.map((act) => {
    const safeTitle = `"${(act.title ?? 'Run').replace(/"/g, '""')}"`;
    return [
      toActivityDayKey(act.startedAt),
      safeTitle,
      formatDistance(act.distanceMeters, unitSystem, 2),
      formatDuration(act.movingSec || act.elapsedSec),
      formatPace(act.avgPaceSecPerKm, unitSystem),
      act.avgHr ?? '',
      Math.round(act.elevationGainMeters ?? 0),
      act.source,
    ].join(',');
  });
  return [header, ...rows].join('\n');
}

export function DataMigrationSection(): React.ReactElement {
  const {
    profile,
    plans,
    activePlan,
    activities,
    prs,
    shoes,
    aiProviders,
    proposals,
    dailyFitness,
    saveActivity,
    loadActivityTrackpoints,
    loadActivitiesTrackpointsMap,
    saveShoe,
    upsertPr,
    updateWorkoutStatus,
    exportFullJsonBackup,
    importFullJsonBackup,
    recalculateAllMetrics,
    resetToCleanState,
    resetToSeedData,
    restartOnboarding,
    theme,
    unitSystem,
    locale,
    t,
  } = useCoreApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const lineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;
  const blockRadius = isZine || isChrono ? 6 : 12;

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const [restoreModalVisible, setRestoreModalVisible] = useState(false);
  const [restoreJsonText, setRestoreJsonText] = useState('');
  const [confirmAction, setConfirmAction] = useState<'clear_all' | 'load_demo' | null>(null);
  const hasAnyUserData =
    plans.length > 0 || activities.length > 0 || prs.length > 0 || shoes.length > 0;

  const buildPrMap = (): Partial<Record<DistanceCategory, PersonalRecord>> => {
    const map: Partial<Record<DistanceCategory, PersonalRecord>> = {};
    for (const pr of prs) {
      const existing = map[pr.distanceCategory];
      if (!existing || pr.durationSec < existing.durationSec) {
        map[pr.distanceCategory] = pr;
      }
    }
    return map;
  };

  const detectAndSavePrsForActivity = async (
    activity: ActivityRecord,
    runningPrMap: Partial<Record<DistanceCategory, PersonalRecord>>,
  ): Promise<number> => {
    if (!activity.trackpoints || activity.trackpoints.length < 2) {
      return 0;
    }
    const reconciledTrackpoints = reconcileTrackpointsToDistance(
      activity.trackpoints,
      activity.distanceMeters,
    );
    const candidates = detectBestEfforts(reconciledTrackpoints).filter(
      (cand) => cand.distanceMeters <= activity.distanceMeters,
    );
    if (candidates.length === 0) return 0;

    const evalRes = evaluateNewPrs(candidates, runningPrMap, profile.fitnessVdot);
    let savedCount = 0;

    for (const cand of evalRes.newPrs) {
      const prRecord: PersonalRecord = {
        id: `pr-import-${cand.distanceCategory}-${Date.now()}-${savedCount}`,
        distanceCategory: cand.distanceCategory,
        distanceMeters: cand.distanceMeters,
        durationSec: Math.round(cand.durationSec),
        avgPaceSecPerKm: Math.round(cand.avgPaceSecPerKm),
        estimatedVdot: Math.round(cand.estimatedVdot * 10) / 10,
        achievedAt: activity.startedAt,
        source: 'imported_gpx',
        activityId: activity.id,
        isAllTimeBest: true,
      };
      await upsertPr(prRecord);
      runningPrMap[cand.distanceCategory] = prRecord;
      savedCount += 1;
    }

    return savedCount;
  };

  const handleImportActivityFile = async (): Promise<void> => {
    setStatusBanner(null);
    setBatchProgress(null);
    setBusyAction('activity-file');
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: true,
      });
      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        return;
      }

      const assets = picked.assets.filter(Boolean);
      if (assets.length === 0) return;

      const parsedList: ActivityRecord[] = [];
      const parseErrors: Array<{ name: string; message: string }> = [];

      if (assets.length > 1) {
        setBatchProgress({ done: 0, total: assets.length });
      }

      for (let i = 0; i < assets.length; i++) {
        const asset = assets[i]!;
        try {
          const parsed = await parsePickedActivityAsset(asset, { isZh, ignoreFitCrc: true });
          parsedList.push(parsed.activity);
        } catch (err) {
          parseErrors.push({
            name: asset.name || `file-${i + 1}`,
            message: err instanceof Error ? err.message : String(err),
          });
        } finally {
          if (assets.length > 1) {
            setBatchProgress({ done: i + 1, total: assets.length });
          }
        }
      }

      if (parsedList.length === 0) {
        const firstErr = parseErrors[0]?.message ?? (isZh ? '未找到有效运动文件。' : 'No valid activity files found.');
        throw new Error(
          assets.length > 1
            ? isZh
              ? `所选 ${assets.length} 个文件均解析失败：${firstErr}`
              : `All ${assets.length} files failed to parse: ${firstErr}`
            : firstErr,
        );
      }

      // Automatically merge same-run companion pairs (e.g. .gpx GPS + .tcx HR/calibrated distance)
      const { activities: consolidated, mergedCompanionCount } =
        consolidateCompanionActivities(parsedList);

      const knownActivities: ActivityRecord[] = [...activities];
      const allWorkouts = activePlan ? activePlan.plan.weeks.flatMap((w) => w.workouts) : [];
      const claimedWorkoutIds = new Set<string>(
        allWorkouts
          .filter((w) => w.status === 'completed' || Boolean(w.linkedActivityId))
          .map((w) => w.id),
      );
      const runningPrMap = buildPrMap();

      let importedCount = 0;
      let mergedExistingCount = 0;
      let skippedDuplicateCount = 0;
      let matchedCount = 0;
      let newPrCount = 0;
      let lastSaved: ActivityRecord | null = null;
      let lastMatchedLabel: string | null = null;

      for (const act of consolidated) {
        const existingMatch = findMatchingExistingActivity(act, knownActivities);
        if (existingMatch) {
          const matchedWo = existingMatch.plannedWorkoutId
            ? allWorkouts.find((w) => w.id === existingMatch.plannedWorkoutId)
            : undefined;
          let hydratedExisting = existingMatch;
          if (!existingMatch.trackpoints && (existingMatch.trackpointCount ?? 0) > 0) {
            const loadedTps = await loadActivityTrackpoints(existingMatch.id);
            if (loadedTps.length > 0) {
              hydratedExisting = { ...existingMatch, trackpoints: loadedTps };
            }
          }
          const { merged, changed } = mergeIntoExistingActivity(hydratedExisting, act, {
            shoes,
            matchedWorkout: matchedWo,
          });
          if (changed) {
            const savedMerged = await saveActivity(merged);
            const idx = knownActivities.findIndex((a) => a.id === savedMerged.id);
            if (idx >= 0) {
              knownActivities[idx] = savedMerged;
            }
            lastSaved = savedMerged;
            mergedExistingCount += 1;
            newPrCount += await detectAndSavePrsForActivity(savedMerged, runningPrMap);
          } else {
            skippedDuplicateCount += 1;
          }
          continue;
        }

        if (isDuplicateActivity(act, knownActivities)) {
          skippedDuplicateCount += 1;
          continue;
        }

        let candidate = act;
        let matchedWorkout: (typeof allWorkouts)[number] | undefined;
        if (activePlan && allWorkouts.length > 0) {
          const availableWorkouts = allWorkouts.filter((w) => !claimedWorkoutIds.has(w.id));
          const match = matchActivityToPlannedWorkout(candidate, availableWorkouts);
          if (match) {
            matchedWorkout = match.workout;
            candidate = {
              ...candidate,
              plannedWorkoutId: match.workoutId,
            };
            claimedWorkoutIds.add(match.workoutId);
            matchedCount += 1;
            lastMatchedLabel = `${match.workout.primary.title} (${Math.round(match.score * 100)}%)`;
          }
        }
        const assignedShoeId = resolveImportedActivityShoeId(candidate, {
          shoes,
          matchedWorkout,
        });
        if (assignedShoeId && !candidate.shoeId) {
          candidate = { ...candidate, shoeId: assignedShoeId };
        }

        const saved = await saveActivity(candidate);
        knownActivities.push(saved);
        lastSaved = saved;
        importedCount += 1;

        if (activePlan && saved.plannedWorkoutId) {
          await updateWorkoutStatus(activePlan.id, saved.plannedWorkoutId, 'completed', saved.id);
        }

        newPrCount += await detectAndSavePrsForActivity(saved, runningPrMap);
      }

      if (importedCount === 0 && mergedExistingCount === 0 && parseErrors.length > 0) {
        setStatusBanner({
          kind: 'error',
          text: isZh
            ? `未能导入新记录（${parseErrors.length} 个失败，${skippedDuplicateCount} 个重复）。`
            : `No new runs imported (${parseErrors.length} failed, ${skippedDuplicateCount} duplicate).`,
        });
        return;
      }

      // Single-file merge-enriched message (e.g. .gpx uploaded earlier, .fit/.tcx uploaded now)
      if (assets.length === 1 && lastSaved && mergedExistingCount === 1 && importedCount === 0) {
        const distStr = formatDistance(lastSaved.distanceMeters, unitSystem, 2);
        const paceStr = formatPace(lastSaved.avgPaceSecPerKm, unitSystem);
        const hrStr = lastSaved.avgHr ? ` · ${lastSaved.avgHr} bpm` : '';
        setStatusBanner({
          kind: 'success',
          text: isZh
            ? `已自动融合补全已有跑步记录（${distStr} @ ${paceStr}${hrStr}）${newPrCount > 0 ? `，刷新 ${newPrCount} 项 PR！` : '。'}`
            : `Merged into existing run (${distStr} @ ${paceStr}${hrStr})${newPrCount > 0 ? ` · ${newPrCount} new PR(s)!` : '.'}`,
        });
        return;
      }

      // Single-file rich message
      if (assets.length === 1 && lastSaved && importedCount === 1) {
        const distStr = formatDistance(lastSaved.distanceMeters, unitSystem, 2);
        const paceStr = formatPace(lastSaved.avgPaceSecPerKm, unitSystem);
        const hrStr = lastSaved.avgHr ? ` · ${lastSaved.avgHr} bpm` : '';
        const cadStr = lastSaved.avgCadenceSpm
          ? isZh
            ? ` · ${lastSaved.avgCadenceSpm} 步频`
            : ` · ${lastSaved.avgCadenceSpm} spm`
          : '';

        setStatusBanner({
          kind: 'success',
          text: isZh
            ? `已导入跑步记录（${distStr} @ ${paceStr}${hrStr}${cadStr}）${lastMatchedLabel ? `，匹配「${lastMatchedLabel}」` : ''}${newPrCount > 0 ? `，刷新 ${newPrCount} 项 PR！` : '。'}`
            : `Imported (${distStr} @ ${paceStr}${hrStr}${cadStr})${lastMatchedLabel ? ` · Matched "${lastMatchedLabel}"` : ''}${newPrCount > 0 ? ` · ${newPrCount} new PR(s)!` : '.'}`,
        });
        return;
      }

      // Multi-file batch summary message
      const partsZh: string[] = [];
      const partsEn: string[] = [];
      if (importedCount > 0) {
        partsZh.push(`已导入 ${importedCount} 条跑步`);
        partsEn.push(`Imported ${importedCount} run(s)`);
      }
      if (mergedExistingCount > 0) {
        partsZh.push(`融合补全 ${mergedExistingCount} 条已有记录`);
        partsEn.push(`enriched ${mergedExistingCount} existing run(s)`);
      }
      if (mergedCompanionCount > 0) {
        partsZh.push(`自动融合 ${mergedCompanionCount} 份同次跑步文件`);
        partsEn.push(`merged ${mergedCompanionCount} companion file(s)`);
      }
      if (matchedCount > 0) {
        partsZh.push(`匹配 ${matchedCount} 节课表`);
        partsEn.push(`matched ${matchedCount} workout(s)`);
      }
      if (newPrCount > 0) {
        partsZh.push(`刷新 ${newPrCount} 项 PR`);
        partsEn.push(`${newPrCount} new PR(s)`);
      }
      if (skippedDuplicateCount > 0) {
        partsZh.push(`跳过 ${skippedDuplicateCount} 条重复`);
        partsEn.push(`skipped ${skippedDuplicateCount} duplicate(s)`);
      }
      if (parseErrors.length > 0) {
        partsZh.push(`${parseErrors.length} 个失败（${parseErrors[0]!.name}）`);
        partsEn.push(`${parseErrors.length} failed (${parseErrors[0]!.name})`);
      }

      setStatusBanner({
        kind:
          importedCount > 0 || mergedExistingCount > 0 || skippedDuplicateCount > 0
            ? 'success'
            : 'error',
        text: isZh
          ? `批量导入完成：${partsZh.join('，')}。`
          : `Batch import done: ${partsEn.join(' · ')}.`,
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBatchProgress(null);
      setBusyAction(null);
    }
  };

  const handleImportStravaZip = async (): Promise<void> => {
    setStatusBanner(null);
    setBusyAction('strava');
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/zip', 'application/x-zip-compressed', '*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        return;
      }
      const asset = picked.assets[0];
      if (!asset) return;

      const bytes = await readPickedAssetBytes(asset);
      const result = parseStravaArchiveZip(bytes, { ignoreFitCrc: true });

      const shoeIdByName = new Map<string, string>();
      for (const existingShoe of shoes) {
        shoeIdByName.set(existingShoe.name.toLowerCase(), existingShoe.id);
      }
      let newShoesCount = 0;
      for (const gear of result.gearSummary) {
        const key = gear.name.toLowerCase();
        if (!shoeIdByName.has(key)) {
          const newShoe: ShoeRecord = {
            id: `shoe-strava-${Date.now()}-${newShoesCount}`,
            name: gear.name,
            initialDistanceMeters: 0,
            loggedDistanceMeters: 0,
            maxDistanceMeters: 600000,
            defaultForTypes: [],
            isRetired: false,
            createdAt: new Date().toISOString(),
          };
          await saveShoe(newShoe);
          shoeIdByName.set(key, newShoe.id);
          newShoesCount += 1;
        }
      }

      const existingExternalIds = new Set(
        activities.map((a) => a.externalId).filter((id): id is string => Boolean(id)),
      );
      const runningPrMap = buildPrMap();
      let importedCount = 0;
      let newPrCount = 0;

      for (const act of result.activities) {
        if (act.externalId && existingExternalIds.has(act.externalId)) {
          continue;
        }
        const gearName = result.activityGearMap[act.id];
        const linkedShoeId = gearName ? shoeIdByName.get(gearName.toLowerCase()) : undefined;
        const enriched: ActivityRecord = {
          ...act,
          shoeId: linkedShoeId ?? act.shoeId,
        };
        await saveActivity(enriched);
        importedCount += 1;
        newPrCount += await detectAndSavePrsForActivity(enriched, runningPrMap);
      }

      setStatusBanner({
        kind: 'success',
        text: isZh
          ? `Strava 归档导入完成：${importedCount} 条跑步、${newShoesCount} 双跑鞋、${newPrCount} 项 PR（跳过 ${result.skippedNonRunCount} 条非跑步）。`
          : `Strava ZIP imported: ${importedCount} run(s), ${newShoesCount} shoe(s), ${newPrCount} PR(s) (${result.skippedNonRunCount} non-runs skipped).`,
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const restoreFromBackupString = async (rawText: string): Promise<void> => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      throw new Error(isZh ? '备份内容为空。' : 'Backup JSON is empty.');
    }

    let rawEnvelope: unknown;
    try {
      rawEnvelope = JSON.parse(trimmed.replace(/^\uFEFF/, ''));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(isZh ? `备份 JSON 格式无效：${msg}` : `Invalid backup JSON syntax: ${msg}`);
    }

    const isCoreEnvelope =
      rawEnvelope !== null &&
      typeof rawEnvelope === 'object' &&
      (rawEnvelope as Record<string, unknown>).format === 'openrunner-backup';

    if (isCoreEnvelope) {
      const coreParsed = parseOpenRunnerBackup(trimmed, {
        strictChecksum: true,
        strictCollections: true,
      });
      if (!coreParsed.ok) {
        const detail = coreParsed.errors.join('; ');
        throw new Error(
          isZh
            ? `备份完整性校验失败，已中止恢复：${detail}`
            : `Backup validation failed; restore aborted: ${detail}`,
        );
      }

      const b = coreParsed.bundle.data;
      const nowIso = new Date().toISOString();
      const restoredPlans: StoredTrainingPlan[] =
        b.planRecords && b.planRecords.length > 0
          ? b.planRecords.map((r) => ({
              id: r.id,
              status: r.status,
              plan: r.plan,
              rawSourceJson: JSON.stringify(r.plan, null, 2),
              createdAt: r.createdAt ?? nowIso,
              updatedAt: r.updatedAt ?? nowIso,
            }))
          : b.plans.map((p, i) => ({
              id: `plan-restored-${i + 1}`,
              status: i === 0 ? 'active' : 'archived',
              plan: p,
              rawSourceJson: JSON.stringify(p, null, 2),
              createdAt: nowIso,
              updatedAt: nowIso,
            }));

      const normalizedPayload = JSON.stringify({
        backupVersion: '1.0.0',
        app: 'openRunner',
        exportedAt: coreParsed.bundle.exportedAt,
        data: {
          profile: b.profile ?? profile,
          plans: restoredPlans,
          activities: b.activities,
          prs: b.personalRecords,
          shoes: b.shoes,
          dailyFitness: b.dailyFitnessMetrics ?? dailyFitness,
          aiProviders: b.aiProviders ?? aiProviders,
          proposals: b.proposals ?? proposals,
        },
      });
      await importFullJsonBackup(normalizedPayload);
      return;
    }

    await importFullJsonBackup(trimmed);
  };

  const handlePickBackupFile = async (): Promise<void> => {
    setStatusBanner(null);
    setBusyAction('import-backup');
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        return;
      }
      const asset = picked.assets[0];
      if (!asset) return;

      const text = await readPickedAssetText(asset);
      await restoreFromBackupString(text);
      setStatusBanner({
        kind: 'success',
        text: isZh
          ? `已从「${asset.name}」恢复本地备份。`
          : `Restored backup from "${asset.name}".`,
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestorePastedBackup = async (): Promise<void> => {
    setStatusBanner(null);
    setBusyAction('import-backup');
    try {
      await restoreFromBackupString(restoreJsonText);
      setRestoreModalVisible(false);
      setRestoreJsonText('');
      setStatusBanner({
        kind: 'success',
        text: isZh ? '已从剪贴板恢复备份。' : 'Restored backup from clipboard.',
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const writeAndShareCacheFile = async (
    filename: string,
    content: string,
    mimeType: string,
  ): Promise<{ shared: boolean; uri: string }> => {
    const outFile = new ExpoFile(Paths.cache, filename);
    outFile.create({ overwrite: true, intermediates: true });
    await outFile.write(content);
    const canShare = await Sharing.isAvailableAsync();
    if (canShare) {
      await Sharing.shareAsync(outFile.uri, {
        mimeType: sanitizeAndroidShareMimeType(mimeType),
        dialogTitle: filename,
      });
      return { shared: true, uri: outFile.uri };
    }
    return { shared: false, uri: outFile.uri };
  };

  const deliverExportedFile = async (
    filename: string,
    content: string,
    mimeType: string,
    copyOnly: boolean,
    labelZh: string,
    labelEn: string,
  ): Promise<void> => {
    const decision = decideTextExportDelivery({
      platform: Platform.OS,
      text: content,
      copyOnly,
    });
    const sizeMb = (decision.byteSize / (1024 * 1024)).toFixed(2);
    const sizeKb = Math.max(1, Math.round(decision.byteSize / 1024));

    if (decision.strategy === 'clipboard') {
      try {
        await Clipboard.setStringAsync(content);
        setStatusBanner({
          kind: 'success',
          text: isZh
            ? `已复制 ${labelZh}（${sizeKb} KB）。`
            : `Copied ${labelEn} (${sizeKb} KB).`,
        });
        return;
      } catch (err) {
        if (Platform.OS !== 'web' && isAndroidTransactionTooLargeError(err)) {
          const result = await writeAndShareCacheFile(filename, content, mimeType);
          setStatusBanner({
            kind: 'success',
            text: result.shared
              ? isZh
                ? `内容体积 ${sizeMb} MB 超出 Android 剪贴板上限，已自动切换为文件导出（${filename}）。`
                : `Payload (${sizeMb} MB) exceeds Android clipboard limit — exported as file (${filename}) instead.`
              : isZh
                ? `内容体积 ${sizeMb} MB 超出剪贴板上限，已保存至 ${filename}。`
                : `Payload (${sizeMb} MB) exceeds clipboard limit — saved to ${filename}.`,
          });
          return;
        }
        throw err;
      }
    }

    if (decision.strategy === 'web_download') {
      const downloaded = triggerWebDownload(filename, content, mimeType);
      if (downloaded) {
        setStatusBanner({
          kind: 'success',
          text: isZh ? `已下载 ${filename}。` : `Downloaded ${filename}.`,
        });
      } else {
        await Clipboard.setStringAsync(content);
        setStatusBanner({
          kind: 'success',
          text: isZh ? `已复制 ${labelZh} 至剪贴板。` : `Copied ${labelEn} to clipboard.`,
        });
      }
      return;
    }

    const result = await writeAndShareCacheFile(filename, content, mimeType);
    if (decision.exceededClipboardLimit) {
      setStatusBanner({
        kind: 'success',
        text: result.shared
          ? isZh
            ? `备份体积 ${sizeMb} MB 超出 Android 剪贴板上限，已自动切换为文件导出（${filename}）。`
            : `Backup (${sizeMb} MB) exceeds Android clipboard limit — exported as file (${filename}) instead.`
          : isZh
            ? `备份体积 ${sizeMb} MB 超出剪贴板上限，已保存至缓存文件 ${filename}。`
            : `Backup (${sizeMb} MB) exceeds clipboard limit — saved to cache file ${filename}.`,
      });
      return;
    }

    if (result.shared) {
      setStatusBanner({
        kind: 'success',
        text: isZh ? `已导出 ${filename}。` : `Exported ${filename}.`,
      });
    } else if (Platform.OS === 'android') {
      setStatusBanner({
        kind: 'success',
        text: isZh
          ? `系统分享不可用，已保存至缓存文件 ${filename}。`
          : `Share unavailable — saved to cache file ${filename}.`,
      });
    } else {
      await Clipboard.setStringAsync(content);
      setStatusBanner({
        kind: 'success',
        text: isZh
          ? `系统分享不可用，已复制 ${labelZh}。`
          : `Share unavailable — copied ${labelEn} to clipboard.`,
      });
    }
  };

  const handleExportBackup = async (copyOnly = false): Promise<void> => {
    setStatusBanner(null);
    setBusyAction(copyOnly ? 'copy-backup' : 'export-json');
    try {
      const jsonStr = await exportFullJsonBackup();
      const filename = `openrunner-backup-${formatIsoDate(new Date())}.json`;
      await deliverExportedFile(
        filename,
        jsonStr,
        'application/json;charset=utf-8',
        copyOnly,
        '完整备份',
        'full backup',
      );
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportAllRuns = async (): Promise<void> => {
    setStatusBanner(null);
    setBusyAction('export-gpx');
    try {
      if (activities.length === 0) {
        throw new Error(
          isZh ? '当前暂无可导出的跑步记录。' : 'No recorded runs available to export yet.',
        );
      }
      const candidateGpsRuns = activities.filter(
        (a) =>
          (a.trackpointCount ?? 0) > 0 ||
          (a.routePreview?.length ?? 0) > 0 ||
          (Array.isArray(a.trackpoints) &&
            a.trackpoints.some((tp) => tp.lat !== undefined && tp.lon !== undefined)),
      );
      const missingIds = candidateGpsRuns
        .filter((a) => !Array.isArray(a.trackpoints) || a.trackpoints.length === 0)
        .map((a) => a.id);
      const tpMap =
        missingIds.length > 0
          ? await loadActivitiesTrackpointsMap(missingIds)
          : new Map();
      const runsWithGps = candidateGpsRuns
        .map((a) => {
          const hydratedTps =
            Array.isArray(a.trackpoints) && a.trackpoints.length > 0
              ? a.trackpoints
              : tpMap.get(a.id);
          return hydratedTps && hydratedTps.length > 0
            ? { ...a, trackpoints: hydratedTps }
            : a;
        })
        .filter(
          (a) =>
            Array.isArray(a.trackpoints) &&
            a.trackpoints.some(
              (tp) =>
                tp.lat !== undefined &&
                tp.lon !== undefined &&
                Number.isFinite(tp.lat) &&
                Number.isFinite(tp.lon),
            ),
        );
      const todayStamp = formatIsoDate(new Date());

      if (runsWithGps.length > 0) {
        const gpxXml = buildMultiTrackGpxExport(runsWithGps);
        const filename = `openrunner-runs-${todayStamp}.gpx`;
        await deliverExportedFile(
          filename,
          gpxXml,
          'application/gpx+xml;charset=utf-8',
          false,
          `${runsWithGps.length} 条 GPX 1.1 轨迹`,
          `${runsWithGps.length} GPX 1.1 tracks`,
        );
      } else {
        const csv = buildRunsCsvSummary(activities, unitSystem);
        const filename = `openrunner-runs-summary-${todayStamp}.csv`;
        await deliverExportedFile(
          filename,
          csv,
          'text/csv;charset=utf-8',
          false,
          `${activities.length} 条跑步汇总 CSV`,
          `${activities.length} run summary CSV`,
        );
      }
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearAllAndRestart = async (): Promise<void> => {
    setBusyAction('clear-all');
    setStatusBanner(null);
    try {
      await resetToCleanState({ locale, unitSystem });
      setConfirmAction(null);
      restartOnboarding();
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetDemo = async (): Promise<void> => {
    setBusyAction('reset');
    setStatusBanner(null);
    try {
      await resetToSeedData();
      setConfirmAction(null);
      setStatusBanner({
        kind: 'success',
        text: isZh ? '已载入示例演示数据。' : t('settings.resetDemoDone'),
      });
    } catch (err) {
      setStatusBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <View style={styles.stack}>
      {/* Status Toast (only rendered on feedback) */}
      {statusBanner ? (
        <Pressable
          onPress={() => setStatusBanner(null)}
          style={[
            styles.statusBar,
            {
              backgroundColor:
                statusBanner.kind === 'success'
                  ? colors.emeraldSoft
                  : colors.dangerSoft,
              borderRadius: blockRadius,
            },
          ]}
        >
          <Text
            style={[
              styles.statusText,
              {
                color:
                  statusBanner.kind === 'success' ? colors.success : colors.danger,
              },
            ]}
          >
            {statusBanner.kind === 'success' ? '✓ ' : '! '}
            {statusBanner.text}
          </Text>
        </Pressable>
      ) : null}

      {/* EXACT PREVIEW-MATCHED IMPORT / EXPORT CARD */}
      <View style={surface.cardStyle}>
        <View
          style={{
            borderRadius: Math.max(0, surface.cardRadius - surface.cardBorderWidth),
            overflow: 'hidden',
          }}
        >
          {/* IMPORT Header Strip */}
          <View style={styles.importHeader}>
            <Text style={[styles.sectionTag, { color: colors.accent }]}>
              ↓ IMPORT · 导入
            </Text>
          </View>

          {/* Import Row 1: Activity File (.gpx / .fit / .tcx) */}
          <Pressable
            onPress={() => {
              void handleImportActivityFile();
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.row,
              { opacity: pressed ? 0.65 : 1 },
            ]}
          >
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {isZh ? '批量导入运动轨迹文件' : 'Import Activity Files'}
            </Text>
            {busyAction === 'activity-file' ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {batchProgress ? (
                  <Text
                    style={[
                      styles.rowMono,
                      {
                        color: colors.accent,
                        fontFamily: typography.mono.fontFamily,
                      },
                    ]}
                  >
                    {batchProgress.done}/{batchProgress.total}
                  </Text>
                ) : null}
                <ActivityIndicator size="small" color={colors.accent} />
              </View>
            ) : (
              <Text
                style={[
                  styles.rowMono,
                  {
                    color: colors.textSecondary,
                    fontFamily: typography.mono.fontFamily,
                  },
                ]}
              >
                {isZh ? '.gpx / .fit / .tcx · 多选' : '.gpx / .fit / .tcx · Multi'}
              </Text>
            )}
          </Pressable>

          {/* Import Row 2: Strava Archive (.zip) */}
          <Pressable
            onPress={() => {
              void handleImportStravaZip();
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.row,
              {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: lineColor,
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {isZh ? '导入 Strava 历史归档' : 'Import Strava Archive'}
            </Text>
            {busyAction === 'strava' ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Text
                style={[
                  styles.rowMono,
                  {
                    color: colors.textSecondary,
                    fontFamily: typography.mono.fontFamily,
                  },
                ]}
              >
                .zip (CSV + GPX/FIT)
              </Text>
            )}
          </Pressable>

          {/* Import Row 3: Restore Local Backup + Tiny Paste Link */}
          <Pressable
            onPress={() => {
              void handlePickBackupFile();
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.row,
              {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: lineColor,
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {isZh ? '从本地备份恢复' : 'Restore Local Backup'}
            </Text>
            <View style={styles.rightCluster}>
              {busyAction === 'import-backup' ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Text
                  style={[
                    styles.rowMono,
                    {
                      color: colors.textSecondary,
                    },
                  ]}
                >
                  {isZh ? '选择文件' : 'Choose file'}
                </Text>
              )}
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                  setRestoreModalVisible(true);
                }}
                disabled={busyAction !== null}
                hitSlop={8}
                style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1 }]}
              >
                <Text style={[styles.tinyLink, { color: colors.accent }]}>
                  {isZh ? '粘贴' : 'Paste'}
                </Text>
              </Pressable>
            </View>
          </Pressable>

          {/* EXPLICIT FULL-WIDTH VISUAL DIVIDER BAND */}
          <View
            style={[
              styles.dividerBand,
              {
                backgroundColor: colors.surfaceMuted,
                borderTopColor: lineColor,
                borderBottomColor: lineColor,
              },
            ]}
          >
            <Text style={[styles.sectionTag, { color: colors.success }]}>
              ↑ EXPORT · 导出
            </Text>
            <View style={[styles.dividerLine, { backgroundColor: lineColor }]} />
          </View>

          {/* Export Row 1: Export Full Backup */}
          <Pressable
            onPress={() => {
              void handleExportBackup(false);
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.row,
              { opacity: pressed ? 0.65 : 1 },
            ]}
          >
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {isZh ? '导出全量开放备份' : 'Export Full Backup'}
            </Text>
            <View style={styles.rightCluster}>
              {busyAction === 'export-json' || busyAction === 'copy-backup' ? (
                <ActivityIndicator size="small" color={colors.success} />
              ) : (
                <Text
                  style={[
                    styles.rowMono,
                    {
                      color: colors.textSecondary,
                    },
                  ]}
                >
                  {isZh ? '导出文件 →' : 'Export file →'}
                </Text>
              )}
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                  void handleExportBackup(true);
                }}
                disabled={busyAction !== null}
                hitSlop={8}
                style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1 }]}
              >
                <Text style={[styles.tinyLink, { color: colors.accent }]}>
                  {isZh ? '复制' : 'Copy'}
                </Text>
              </Pressable>
            </View>
          </Pressable>

          {/* Export Row 2: Export GPX Archive */}
          <Pressable
            onPress={() => {
              void handleExportAllRuns();
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.row,
              {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: lineColor,
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {isZh ? '导出全部跑步轨迹' : 'Export GPX Archive'}
            </Text>
            {busyAction === 'export-gpx' ? (
              <ActivityIndicator size="small" color={colors.success} />
            ) : (
              <Text
                style={[
                  styles.rowMono,
                  {
                    color: colors.textSecondary,
                    fontFamily: typography.mono.fontFamily,
                  },
                ]}
              >
                .gpx (w/ HR) →
              </Text>
            )}
          </Pressable>
        </View>
      </View>

      {/* CLEAN SETUP & DATA RESET CARD */}
      <View style={surface.cardStyle}>
        <View
          style={{
            borderRadius: Math.max(0, surface.cardRadius - surface.cardBorderWidth),
            overflow: 'hidden',
          }}
        >
          {/* Row 1: Re-run Setup Wizard (keeps current data) */}
          <Pressable
            onPress={() => {
              void (async () => {
                setStatusBanner(null);
                setBusyAction('recalc');
                try {
                  const report = await recalculateAllMetrics({
                    forceActivityLoad: true,
                    recomputeFitnessCurve: true,
                    recomputeShoes: true,
                    rescanPrs: true,
                  });
                  setStatusBanner({
                    kind: 'success',
                    text: isZh
                      ? `已重算 ${report.updatedActivities} 次负荷 · CTL ${report.before.ctl.toFixed(1)}→${report.after.ctl.toFixed(1)} · ATL ${report.after.atl.toFixed(1)} · TSB ${report.after.tsb >= 0 ? '+' : ''}${report.after.tsb.toFixed(1)}${report.newPrsAdded > 0 ? ` · 新增 ${report.newPrsAdded} PR` : ''}`
                      : `Recalculated ${report.updatedActivities} runs · CTL ${report.before.ctl.toFixed(1)}→${report.after.ctl.toFixed(1)} · TSB ${report.after.tsb >= 0 ? '+' : ''}${report.after.tsb.toFixed(1)}`,
                  });
                } catch (err) {
                  setStatusBanner({
                    kind: 'error',
                    text: err instanceof Error ? err.message : String(err),
                  });
                } finally {
                  setBusyAction(null);
                }
              })();
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.row,
              { opacity: pressed ? 0.65 : 1 },
            ]}
          >
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {isZh ? '重新计算负荷与体能数据' : 'Recalculate Load & Fitness'}
            </Text>
            {busyAction === 'recalc' ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Text style={[styles.headerHint, { color: colors.accent }]}>
                {isZh ? '重算 →' : 'Run →'}
              </Text>
            )}
          </Pressable>

          {/* Row 2: Re-run Setup Wizard (keeps current data) */}
          <Pressable
            onPress={() => restartOnboarding()}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.row,
              {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: lineColor,
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {isZh ? '打开引导' : 'Open Setup'}
            </Text>
            <Text style={[styles.headerHint, { color: colors.accent }]}>
              {isZh ? '修改初始配置 →' : 'Configure →'}
            </Text>
          </Pressable>

          {/* Row 2: Clear All Data & Clean Restart */}
          {confirmAction === 'clear_all' ? (
            <View
              style={[
                styles.resetConfirmBox,
                { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: lineColor },
              ]}
            >
              <Text style={[styles.resetConfirmText, { color: colors.danger }]}>
                {isZh
                  ? '确认清空所有本地训练计划、跑步记录、PR 与跑鞋，并重新进入首次配置引导？'
                  : 'Erase all local plans, runs, PRs and shoes and restart the onboarding wizard?'}
              </Text>
              <View style={styles.resetActions}>
                <Pressable
                  onPress={() => setConfirmAction(null)}
                  style={[
                    styles.resetBtn,
                    { backgroundColor: colors.surfaceMuted, borderRadius: blockRadius },
                  ]}
                >
                  <Text style={[styles.resetBtnText, { color: colors.textPrimary }]}>
                    {t('common.cancel')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleClearAllAndRestart()}
                  disabled={busyAction === 'clear-all'}
                  style={[
                    styles.resetBtn,
                    { backgroundColor: colors.danger, borderRadius: blockRadius },
                  ]}
                >
                  {busyAction === 'clear-all' ? (
                    <ActivityIndicator size="small" color={colors.textInverse} />
                  ) : (
                    <Text style={[styles.resetBtnText, { color: colors.textInverse }]}>
                      {isZh ? '确认清空' : t('common.confirm')}
                    </Text>
                  )}
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              onPress={() => setConfirmAction('clear_all')}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.row,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: lineColor,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.resetLabel, { color: colors.danger }]}>
                {isZh ? '重置' : 'Reset'}
              </Text>
              <Text style={[styles.headerHint, { color: colors.textMuted }]}>
                {isZh ? '重置并清空数据' : 'Clear all data'}
              </Text>
            </Pressable>
          )}

          {/* Row 3: Optional Load Demo Dataset (ONLY shown when user has NO data) */}
          {!hasAnyUserData ? (
            confirmAction === 'load_demo' ? (
              <View
                style={[
                  styles.resetConfirmBox,
                  { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: lineColor },
                ]}
              >
                <Text style={[styles.resetConfirmText, { color: colors.warning }]}>
                  {isZh
                    ? '确认载入示例演示数据？'
                    : 'Load the sample demo dataset?'}
                </Text>
                <View style={styles.resetActions}>
                  <Pressable
                    onPress={() => setConfirmAction(null)}
                    style={[
                      styles.resetBtn,
                      { backgroundColor: colors.surfaceMuted, borderRadius: blockRadius },
                    ]}
                  >
                    <Text style={[styles.resetBtnText, { color: colors.textPrimary }]}>
                      {t('common.cancel')}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleResetDemo()}
                    disabled={busyAction === 'reset'}
                    style={[
                      styles.resetBtn,
                      { backgroundColor: colors.warning, borderRadius: blockRadius },
                    ]}
                  >
                    {busyAction === 'reset' ? (
                      <ActivityIndicator size="small" color={colors.textInverse} />
                    ) : (
                      <Text style={[styles.resetBtnText, { color: colors.textInverse }]}>
                        {t('common.confirm')}
                      </Text>
                    )}
                  </Pressable>
                </View>
              </View>
            ) : (
              <Pressable
                onPress={() => setConfirmAction('load_demo')}
                disabled={busyAction !== null}
                style={({ pressed }) => [
                  styles.row,
                  {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: lineColor,
                    opacity: pressed ? 0.65 : 1,
                  },
                ]}
              >
                <Text style={[styles.rowLabel, { color: colors.textSecondary }]}>
                  {isZh ? '载入示例演示数据' : 'Load Demo Dataset'}
                </Text>
                <Text style={[styles.headerHint, { color: colors.textMuted }]}>
                  {isZh ? '仅供功能预览' : 'Preview only'}
                </Text>
              </Pressable>
            )
          ) : null}
        </View>
      </View>

      {/* Paste Backup Restore Modal */}
      <Modal
        visible={restoreModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setRestoreModalVisible(false)}
      >
        <KeyboardSafeView isModal style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
          <View
            style={[
              surface.cardStyle,
              styles.modalCard,
              theme.shadows.elevated,
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
                {isZh ? '粘贴备份恢复' : 'Restore Pasted Backup'}
              </Text>
              <Pressable onPress={() => setRestoreModalVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </Pressable>
            </View>

            <TextInput
              value={restoreJsonText}
              onChangeText={setRestoreJsonText}
              placeholder='{"backupVersion":"1.0.0", ...}'
              placeholderTextColor={colors.textMuted}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.restoreInput,
                {
                  backgroundColor: colors.surfaceMuted,
                  color: colors.textPrimary,
                  borderRadius: blockRadius,
                  fontFamily: typography.mono.fontFamily,
                },
              ]}
            />

            <View style={styles.resetActions}>
              <Pressable
                onPress={async () => {
                  const clip = await Clipboard.getStringAsync();
                  if (clip) setRestoreJsonText(clip);
                }}
                style={[
                  styles.resetBtn,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: blockRadius,
                  },
                ]}
              >
                <Text style={[styles.resetBtnText, { color: colors.textPrimary }]}>
                  {isZh ? '粘贴剪贴板' : 'Paste'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  void handleRestorePastedBackup();
                }}
                disabled={busyAction === 'import-backup' || restoreJsonText.trim().length === 0}
                style={[
                  styles.resetBtn,
                  {
                    backgroundColor:
                      restoreJsonText.trim().length === 0
                        ? colors.surfaceMuted
                        : colors.accent,
                    borderRadius: blockRadius,
                  },
                ]}
              >
                {busyAction === 'import-backup' ? (
                  <ActivityIndicator size="small" color={colors.accentText} />
                ) : (
                  <Text
                    style={[
                      styles.resetBtnText,
                      {
                        color:
                          restoreJsonText.trim().length === 0
                            ? colors.textMuted
                            : colors.accentText,
                      },
                    ]}
                  >
                    {t('common.import')}
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        </KeyboardSafeView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: 14,
  },
  statusBar: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  statusText: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '600',
  },
  importHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 6,
  },
  sectionTag: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '800',
    letterSpacing: 1.0,
    textTransform: 'uppercase',
  },
  headerHint: {
    fontSize: 10,
    lineHeight: 13,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 11,
    gap: 10,
  },
  rowLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    flexShrink: 1,
  },
  rowMono: {
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  rightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  tinyLink: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
  },
  dividerBand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginVertical: 2,
    borderTopWidth: 1.5,
    borderBottomWidth: 1.5,
  },
  dividerLine: {
    flex: 1,
    height: 1,
  },
  resetLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  resetConfirmBox: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
  },
  resetConfirmText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  resetActions: {
    flexDirection: 'row',
    gap: 8,
  },
  resetBtn: {
    flex: 1,
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resetBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
    padding: 16,
    gap: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '800',
  },
  modalDesc: {
    fontSize: 12,
    lineHeight: 16,
  },
  restoreInput: {
    padding: 10,
    minHeight: 130,
    maxHeight: 220,
    textAlignVertical: 'top',
    fontSize: 11.5,
  },
});
