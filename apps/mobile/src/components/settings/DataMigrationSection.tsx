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
  detectBestEfforts,
  escapeXml,
  evaluateNewPrs,
  formatDistance,
  formatDuration,
  formatPace,
  matchActivityToPlannedWorkout,
  parseFitActivity,
  parseGpxActivity,
  parseOpenRunnerBackup,
  parseStravaArchiveZip,
  parseTcxActivity,
  serializeActivityToGpx,
  type ActivityRecord,
  type DistanceCategory,
  type PersonalRecord,
  type ShoeRecord,
} from '@openrunner/core';
import { useApp, type StoredTrainingPlan } from '../../store/AppContext';
import { formatIsoDate } from '../../db/seedData';

async function readPickedAssetBytes(
  asset: DocumentPicker.DocumentPickerAsset,
): Promise<Uint8Array> {
  if (Platform.OS === 'web') {
    if (asset.file) {
      const buf = await asset.file.arrayBuffer();
      return new Uint8Array(buf);
    }
    const res = await fetch(asset.uri);
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }
  const file = new ExpoFile(asset.uri);
  const bytes = await file.bytes();
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

async function readPickedAssetText(
  asset: DocumentPicker.DocumentPickerAsset,
): Promise<string> {
  if (Platform.OS === 'web') {
    if (asset.file) {
      return asset.file.text();
    }
    const res = await fetch(asset.uri);
    return res.text();
  }
  const file = new ExpoFile(asset.uri);
  return file.text();
}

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
      act.startedAt.slice(0, 10),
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
    activePlan,
    activities,
    prs,
    shoes,
    aiProviders,
    proposals,
    dailyFitness,
    saveActivity,
    saveShoe,
    upsertPr,
    updateWorkoutStatus,
    exportFullJsonBackup,
    importFullJsonBackup,
    resetToCleanState,
    resetToSeedData,
    restartOnboarding,
    theme,
    unitSystem,
    locale,
    t,
  } = useApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const lineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;
  const blockRadius = isZine || isChrono ? 6 : 12;

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const [restoreModalVisible, setRestoreModalVisible] = useState(false);
  const [restoreJsonText, setRestoreJsonText] = useState('');
  const [confirmAction, setConfirmAction] = useState<'clear_all' | 'load_demo' | null>(null);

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
    const candidates = detectBestEfforts(activity.trackpoints);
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
    setBusyAction('activity-file');
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        return;
      }
      const asset = picked.assets[0];
      if (!asset) return;

      const lowerName = (asset.name || '').toLowerCase();
      const baseTitle = (asset.name || '').replace(/\.(fit|tcx|gpx)$/i, '').trim() || undefined;
      let parsedActivity: ActivityRecord;

      if (lowerName.endsWith('.fit')) {
        const bytes = await readPickedAssetBytes(asset);
        parsedActivity = parseFitActivity(bytes, {
          title: baseTitle,
          ignoreCrc: true,
        });
      } else if (lowerName.endsWith('.tcx')) {
        const xml = await readPickedAssetText(asset);
        parsedActivity = parseTcxActivity(xml, { title: baseTitle });
      } else if (lowerName.endsWith('.gpx')) {
        const xml = await readPickedAssetText(asset);
        parsedActivity = parseGpxActivity(xml);
      } else {
        // Content-based sniffing fallback (handles cloud pickers like Google Drive that strip file extensions)
        const bytes = await readPickedAssetBytes(asset);
        const isFitMagic =
          bytes.byteLength >= 12 &&
          bytes[8] === 0x2e &&
          bytes[9] === 0x46 &&
          bytes[10] === 0x49 &&
          bytes[11] === 0x54;
        if (isFitMagic) {
          parsedActivity = parseFitActivity(bytes, {
            title: baseTitle,
            ignoreCrc: true,
          });
        } else {
          const text = new TextDecoder('utf-8').decode(bytes);
          if (/<TrainingCenterDatabase\b|<Activities\b|<Lap\b/i.test(text)) {
            parsedActivity = parseTcxActivity(text, { title: baseTitle });
          } else if (/<gpx\b|<trkpt\b/i.test(text)) {
            parsedActivity = parseGpxActivity(text);
          } else {
            throw new Error(
              isZh
                ? `不支持的文件 "${asset.name}"，请选择 .gpx / .fit / .tcx 文件。`
                : `Unsupported file "${asset.name}". Select a .gpx, .fit, or .tcx file.`,
            );
          }
        }
      }

      let matchedLabel: string | null = null;
      if (activePlan) {
        const allWorkouts = activePlan.plan.weeks.flatMap((w) => w.workouts);
        const match = matchActivityToPlannedWorkout(parsedActivity, allWorkouts);
        if (match) {
          parsedActivity = {
            ...parsedActivity,
            plannedWorkoutId: match.workoutId,
          };
          matchedLabel = `${match.workout.primary.title} (${Math.round(match.score * 100)}%)`;
        }
      }

      const saved = await saveActivity(parsedActivity);

      if (activePlan && saved.plannedWorkoutId) {
        await updateWorkoutStatus(activePlan.id, saved.plannedWorkoutId, 'completed', saved.id);
      }

      const runningPrMap = buildPrMap();
      const newPrCount = await detectAndSavePrsForActivity(saved, runningPrMap);

      const distStr = formatDistance(saved.distanceMeters, unitSystem, 2);
      const paceStr = formatPace(saved.avgPaceSecPerKm, unitSystem);
      const hrStr = saved.avgHr ? ` · ${saved.avgHr} bpm` : '';
      const cadStr = saved.avgCadenceSpm
        ? isZh
          ? ` · ${saved.avgCadenceSpm} 步频`
          : ` · ${saved.avgCadenceSpm} spm`
        : '';

      setStatusBanner({
        kind: 'success',
        text: isZh
          ? `已导入跑步记录（${distStr} @ ${paceStr}${hrStr}${cadStr}）${matchedLabel ? `，匹配「${matchedLabel}」` : ''}${newPrCount > 0 ? `，刷新 ${newPrCount} 项 PR！` : '。'}`
          : `Imported (${distStr} @ ${paceStr}${hrStr}${cadStr})${matchedLabel ? ` · Matched "${matchedLabel}"` : ''}${newPrCount > 0 ? ` · ${newPrCount} new PR(s)!` : '.'}`,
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

    const coreParsed = parseOpenRunnerBackup(trimmed);
    if (coreParsed.ok) {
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
        text: isZh ? '已从剪贴板 JSON 恢复备份。' : 'Restored backup from pasted JSON.',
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

  const deliverExportedFile = async (
    filename: string,
    content: string,
    mimeType: string,
    copyOnly: boolean,
    labelZh: string,
    labelEn: string,
  ): Promise<void> => {
    if (copyOnly) {
      await Clipboard.setStringAsync(content);
      setStatusBanner({
        kind: 'success',
        text: isZh
          ? `已复制 ${labelZh}（${Math.max(1, Math.round(content.length / 1024))} KB）。`
          : `Copied ${labelEn} (${Math.max(1, Math.round(content.length / 1024))} KB).`,
      });
      return;
    }

    if (Platform.OS === 'web') {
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

    const outFile = new ExpoFile(Paths.cache, filename);
    await outFile.write(content);
    const canShare = await Sharing.isAvailableAsync();
    if (canShare) {
      await Sharing.shareAsync(outFile.uri, {
        mimeType,
        dialogTitle: filename,
      });
      setStatusBanner({
        kind: 'success',
        text: isZh ? `已导出 ${filename}。` : `Exported ${filename}.`,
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
        '完整开放备份 JSON',
        'full JSON backup',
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
      const runsWithGps = activities.filter(
        (a) =>
          Array.isArray(a.trackpoints) &&
          a.trackpoints.some((tp) => tp.lat !== undefined && tp.lon !== undefined),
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
            <Text style={[styles.headerHint, { color: colors.textMuted }]}>
              {isZh ? '通用开放格式' : 'Open formats'}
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
              {isZh ? '导入运动轨迹文件' : 'Import Activity File'}
            </Text>
            {busyAction === 'activity-file' ? (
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
                .gpx / .fit / .tcx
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
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                >
                  backup.json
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
            <Text style={[styles.headerHint, { color: colors.textMuted }]}>
              {isZh ? '本地数据自主权' : '100% Portable'}
            </Text>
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
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                >
                  openrunner.json →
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
            onPress={() => restartOnboarding()}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.row,
              { opacity: pressed ? 0.65 : 1 },
            ]}
          >
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {isZh ? '重新打开配置引导' : 'Re-run Setup Wizard'}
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
                {isZh ? '清空全部数据并重新引导' : 'Clear All Data & Restart Setup'}
              </Text>
              <Text style={[styles.headerHint, { color: colors.textMuted }]}>
                {isZh ? '恢复空白状态' : 'Clean slate'}
              </Text>
            </Pressable>
          )}

          {/* Row 3: Optional Load Demo Dataset */}
          {confirmAction === 'load_demo' ? (
            <View
              style={[
                styles.resetConfirmBox,
                { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: lineColor },
              ]}
            >
              <Text style={[styles.resetConfirmText, { color: colors.warning }]}>
                {isZh
                  ? '确认载入示例演示数据？当前本地数据将被替换为示例记录。'
                  : 'Load the sample demo dataset? Current local data will be replaced.'}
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
          )}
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
                {isZh ? '粘贴 JSON 备份恢复' : 'Restore Pasted Backup'}
              </Text>
              <Pressable onPress={() => setRestoreModalVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </Pressable>
            </View>
            <Text style={[styles.modalDesc, { color: colors.textSecondary }]}>
              {isZh
                ? '粘贴此前导出的 openRunner JSON 备份内容，点击下方即可无损还原。'
                : 'Paste a previously exported openRunner backup JSON payload to restore all data.'}
            </Text>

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
