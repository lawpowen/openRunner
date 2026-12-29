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

/**
 * Serializes all runs containing GPS trackpoints into a single standards-compliant
 * GPX 1.1 multi-track document by combining openRunner core GPX tracks.
 */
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
    resetToSeedData,
    theme,
    unitSystem,
    locale,
    t,
  } = useApp();
  const { colors, surface, spacing, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const accentSoftFg = isZine ? colors.textPrimary : colors.accent;

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  // Restore Backup Modal state
  const [restoreModalVisible, setRestoreModalVisible] = useState(false);
  const [restoreJsonText, setRestoreJsonText] = useState('');

  // Two-step Reset Demo confirmation (reliable on Web + iOS + Android)
  const [confirmingReset, setConfirmingReset] = useState(false);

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

      const lowerName = asset.name.toLowerCase();
      let parsedActivity: ActivityRecord;

      if (lowerName.endsWith('.fit')) {
        const bytes = await readPickedAssetBytes(asset);
        parsedActivity = parseFitActivity(bytes, {
          title: asset.name.replace(/\.fit$/i, ''),
          ignoreCrc: true,
        });
      } else if (lowerName.endsWith('.tcx')) {
        const xml = await readPickedAssetText(asset);
        parsedActivity = parseTcxActivity(xml);
      } else if (lowerName.endsWith('.gpx')) {
        const xml = await readPickedAssetText(asset);
        parsedActivity = parseGpxActivity(xml);
      } else {
        throw new Error(
          isZh
            ? `不支持的文件扩展名 "${asset.name}"，请选择 .gpx / .fit / .tcx 文件。`
            : `Unsupported file "${asset.name}". Select a .gpx, .fit, or .tcx activity file.`,
        );
      }

      // Auto-match to planned workout in active plan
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

      setStatusBanner({
        kind: 'success',
        text: isZh
          ? `已导入运动轨迹（${distStr} @ ${paceStr}${hrStr}）${matchedLabel ? `，已自动匹配课表「${matchedLabel}」` : ''}${newPrCount > 0 ? `，刷新 ${newPrCount} 项 PR！` : '。'}`
          : `Imported activity (${distStr} @ ${paceStr}${hrStr})${matchedLabel ? ` · Matched "${matchedLabel}"` : ''}${newPrCount > 0 ? ` · ${newPrCount} new PR(s)!` : '.'}`,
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
          ? `Strava ZIP 导入完成：新增 ${importedCount} 条跑步记录、${newShoesCount} 双跑鞋、发现 ${newPrCount} 项新 PR（跳过 ${result.skippedNonRunCount} 条非跑步记录）。`
          : `Strava ZIP imported: ${importedCount} run(s), ${newShoesCount} shoe(s), ${newPrCount} new PR(s) (${result.skippedNonRunCount} non-runs skipped).`,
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
          ? `已从「${asset.name}」成功恢复本地数据备份！`
          : `Restored full backup from "${asset.name}".`,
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
        text: isZh ? '已从粘贴内容成功恢复完整备份！' : 'Restored full backup from pasted JSON.',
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
          ? `已复制 ${labelZh} 至剪贴板（${Math.max(1, Math.round(content.length / 1024))} KB）。`
          : `Copied ${labelEn} to clipboard (${Math.max(1, Math.round(content.length / 1024))} KB).`,
      });
      return;
    }

    if (Platform.OS === 'web') {
      const downloaded = triggerWebDownload(filename, content, mimeType);
      if (downloaded) {
        setStatusBanner({
          kind: 'success',
          text: isZh ? `已下载导出文件 ${filename}。` : `Downloaded ${filename}.`,
        });
      } else {
        await Clipboard.setStringAsync(content);
        setStatusBanner({
          kind: 'success',
          text: isZh
            ? `已将 ${labelZh} 复制至剪贴板。`
            : `Copied ${labelEn} to clipboard.`,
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
          ? `系统分享不可用，已复制 ${labelZh} 至剪贴板。`
          : `Share sheet unavailable — copied ${labelEn} to clipboard.`,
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
        '完整 JSON 备份（已自动脱敏 API Key）',
        'full JSON backup (API keys redacted)',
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
          `${runsWithGps.length} run track(s) as GPX 1.1`,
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

  const handleResetDemo = async (): Promise<void> => {
    setBusyAction('reset');
    setStatusBanner(null);
    try {
      await resetToSeedData();
      setConfirmingReset(false);
      setStatusBanner({
        kind: 'success',
        text: t('settings.resetDemoDone'),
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

  const gpsRunCount = activities.filter(
    (a) =>
      Array.isArray(a.trackpoints) &&
      a.trackpoints.some((tp) => tp.lat !== undefined && tp.lon !== undefined),
  ).length;

  return (
    <View style={{ gap: spacing.md }}>
      {/* PRIMARY DATA OWNERSHIP CARD: EXPLICIT IMPORT vs EXPORT */}
      <View style={surface.cardStyle}>
        <View
          style={{
            borderRadius: Math.max(0, surface.cardRadius - surface.cardBorderWidth),
            overflow: 'hidden',
          }}
        >
        {/* Card Header */}
        <View style={{ padding: spacing.lg, paddingBottom: spacing.md }}>
          <View style={styles.headerRow}>
            <View style={[styles.iconBox, { backgroundColor: colors.emeraldSoft, borderRadius: surface.buttonRadius }]}>
              <Ionicons name="shield-checkmark-outline" size={18} color={colors.emerald} />
            </View>
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={[typography.h2, { color: colors.textPrimary }]}>
                {t('settings.dataSection')}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                {isZh
                  ? '开放格式轨迹导入、Strava 归档迁移与 100% 可迁移的本地备份。'
                  : 'Open-format GPS/HR imports, Strava archive migration & portable local backups.'}
              </Text>
            </View>
          </View>

          {statusBanner ? (
            <View
              style={[
                styles.banner,
                {
                  backgroundColor:
                    statusBanner.kind === 'success' ? colors.emeraldSoft : colors.dangerSoft,
                  borderRadius: surface.buttonRadius,
                  marginTop: spacing.md,
                },
              ]}
            >
              <Ionicons
                name={statusBanner.kind === 'success' ? 'checkmark-circle' : 'alert-circle'}
                size={16}
                color={statusBanner.kind === 'success' ? colors.emerald : colors.danger}
              />
              <Text
                style={[
                  typography.captionStrong,
                  {
                    color: statusBanner.kind === 'success' ? colors.emerald : colors.danger,
                    marginLeft: 8,
                    flex: 1,
                  },
                ]}
              >
                {statusBanner.text}
              </Text>
            </View>
          ) : null}
        </View>

        {/* ================================================================ */}
        {/* GROUP 1 BANNER: ↓ IMPORT · 导入                                   */}
        {/* ================================================================ */}
        <View
          style={[
            styles.directionBand,
            {
              backgroundColor: colors.surfaceMuted,
              borderTopColor: colors.border,
              borderBottomColor: colors.border,
              paddingHorizontal: spacing.lg,
            },
          ]}
        >
          <View style={styles.directionLeft}>
            <View
              style={[
                styles.dirBadge,
                { backgroundColor: colors.skySoft, borderRadius: surface.pillRadius },
              ]}
            >
              <Text style={[typography.label, { color: colors.sky, letterSpacing: 0.8 }]}>
                ↓ IMPORT · 导入
              </Text>
            </View>
          </View>
          <View style={[styles.bandRule, { backgroundColor: colors.borderStrong }]} />
          <Text style={[typography.micro, { color: colors.textSecondary }]}>
            {isZh ? '通用开放格式' : 'Open formats'}
          </Text>
        </View>

        {/* IMPORT ROWS */}
        <View style={{ paddingHorizontal: spacing.lg }}>
          {/* Import 1: Universal Activity File (.gpx / .fit / .tcx) */}
          <Pressable
            onPress={() => {
              void handleImportActivityFile();
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.listRow,
              {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.border,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.rowIcon,
                { backgroundColor: colors.skySoft, borderRadius: surface.buttonRadius },
              ]}
            >
              {busyAction === 'activity-file' ? (
                <ActivityIndicator size="small" color={colors.sky} />
              ) : (
                <Ionicons name="navigate-outline" size={18} color={colors.sky} />
              )}
            </View>
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                {isZh
                  ? '导入运动轨迹文件 (.gpx / .fit / .tcx)'
                  : 'Import Activity File (.gpx / .fit / .tcx)'}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                {isZh
                  ? '通用开放格式轨迹与心率导入，自动匹配当日训练课表'
                  : 'Universal open GPS/HR activity import, auto-matched to scheduled workouts'}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
          </Pressable>

          {/* Import 2: Strava Archive (.zip) */}
          <Pressable
            onPress={() => {
              void handleImportStravaZip();
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.listRow,
              {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.border,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.rowIcon,
                { backgroundColor: colors.accentSoft, borderRadius: surface.buttonRadius },
              ]}
            >
              {busyAction === 'strava' ? (
                <ActivityIndicator size="small" color={accentSoftFg} />
              ) : (
                <Ionicons name="archive-outline" size={18} color={accentSoftFg} />
              )}
            </View>
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                {isZh ? '导入 Strava 完整归档 (.zip)' : 'Import Strava Archive (.zip)'}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                {isZh
                  ? '本地解压导入跑步记录、跑鞋里程并自动识别 5K/10K/HM/FM PR'
                  : 'Extracts runs, shoes & triggers Best Efforts PR detection on-device'}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
          </Pressable>

          {/* Import 3: Restore Local Backup (.json) + Inline Paste Pill */}
          <Pressable
            onPress={() => {
              void handlePickBackupFile();
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.listRow,
              { opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <View
              style={[
                styles.rowIcon,
                { backgroundColor: colors.purpleSoft, borderRadius: surface.buttonRadius },
              ]}
            >
              {busyAction === 'import-backup' ? (
                <ActivityIndicator size="small" color={colors.purple} />
              ) : (
                <Ionicons name="folder-open-outline" size={18} color={colors.purple} />
              )}
            </View>
            <View style={{ flex: 1, marginLeft: 12, marginRight: 8 }}>
              <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                {isZh ? '恢复本地备份 (.json)' : 'Restore Local Backup (.json)'}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                {isZh
                  ? '从文件还原全部计划、跑步记录、PR 与跑鞋'
                  : 'Restore plans, runs, PRs & shoes from a backup file'}
              </Text>
            </View>
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                setRestoreModalVisible(true);
              }}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.inlineActionPill,
                surface.subtleWellStyle,
                {
                  borderRadius: surface.pillRadius,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Ionicons name="clipboard-outline" size={13} color={colors.textPrimary} />
              <Text style={[typography.micro, { color: colors.textPrimary, marginLeft: 4 }]}>
                {isZh ? '粘贴' : 'Paste'}
              </Text>
            </Pressable>
          </Pressable>
        </View>

        {/* ================================================================ */}
        {/* EXPLICIT FULL-WIDTH VISUAL DIVIDER BAND: ↑ EXPORT · 导出          */}
        {/* ================================================================ */}
        <View
          style={[
            styles.directionBand,
            styles.exportDividerBand,
            {
              backgroundColor: colors.surfaceMuted,
              borderTopColor: colors.borderStrong,
              borderBottomColor: colors.border,
              paddingHorizontal: spacing.lg,
            },
          ]}
        >
          <View style={styles.directionLeft}>
            <View
              style={[
                styles.dirBadge,
                { backgroundColor: colors.emeraldSoft, borderRadius: surface.pillRadius },
              ]}
            >
              <Text style={[typography.label, { color: colors.emerald, letterSpacing: 0.8 }]}>
                ↑ EXPORT · 导出
              </Text>
            </View>
          </View>
          <View style={[styles.bandRule, { backgroundColor: colors.borderStrong }]} />
          <Text style={[typography.micro, { color: colors.textSecondary }]}>
            {isZh ? '本地自主 · 100% 可迁移' : '100% Portable · Local'}
          </Text>
        </View>

        {/* EXPORT ROWS */}
        <View style={{ paddingHorizontal: spacing.lg }}>
          {/* Export 1: Full JSON Backup (openrunner.json) + Inline Copy */}
          <Pressable
            onPress={() => {
              void handleExportBackup(false);
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.listRow,
              {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.border,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.rowIcon,
                { backgroundColor: colors.emeraldSoft, borderRadius: surface.buttonRadius },
              ]}
            >
              {busyAction === 'export-json' || busyAction === 'copy-backup' ? (
                <ActivityIndicator size="small" color={colors.emerald} />
              ) : (
                <Ionicons name="download-outline" size={18} color={colors.emerald} />
              )}
            </View>
            <View style={{ flex: 1, marginLeft: 12, marginRight: 8 }}>
              <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                {isZh
                  ? '导出完整 JSON 备份 (openrunner.json)'
                  : 'Export Full JSON Backup (openrunner.json)'}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                {isZh
                  ? '无损导出全部计划、轨迹、PR 与跑鞋（自动脱敏 API Key）'
                  : 'Lossless archive of all plans, runs, PRs & gear (keys redacted)'}
              </Text>
            </View>
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                void handleExportBackup(true);
              }}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.inlineActionPill,
                surface.subtleWellStyle,
                {
                  borderRadius: surface.pillRadius,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Ionicons name="copy-outline" size={13} color={colors.textPrimary} />
              <Text style={[typography.micro, { color: colors.textPrimary, marginLeft: 4 }]}>
                {t('common.copy')}
              </Text>
            </Pressable>
          </Pressable>

          {/* Export 2: All Runs as GPX / Summary */}
          <Pressable
            onPress={() => {
              void handleExportAllRuns();
            }}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.listRow,
              { opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <View
              style={[
                styles.rowIcon,
                { backgroundColor: colors.emeraldSoft, borderRadius: surface.buttonRadius },
              ]}
            >
              {busyAction === 'export-gpx' ? (
                <ActivityIndicator size="small" color={colors.emerald} />
              ) : (
                <Ionicons name="map-outline" size={18} color={colors.emerald} />
              )}
            </View>
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                {isZh
                  ? '导出全部跑步轨迹 (.gpx / 汇总)'
                  : 'Export All Runs as GPX / Summary'}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                {gpsRunCount > 0
                  ? isZh
                    ? `标准 GPX 1.1 多轨迹文件（含 ${gpsRunCount} 条 GPS/心率记录）`
                    : `Standard GPX 1.1 multi-track export (${gpsRunCount} GPS/HR runs)`
                  : isZh
                    ? `导出全部 ${activities.length} 条跑步记录为开放 CSV 汇总表`
                    : `Export all ${activities.length} logged runs as open CSV summary`}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
          </Pressable>
        </View>
        </View>
      </View>

      {/* SUBTLE SECONDARY CARD: RESET DEMO DATA */}
      <View style={[surface.cardStyle, { padding: spacing.md }]}>
        {confirmingReset ? (
          <View style={{ gap: spacing.sm }}>
            <View style={styles.resetHeaderRow}>
              <Ionicons name="warning-outline" size={16} color={colors.danger} />
              <Text
                style={[
                  typography.captionStrong,
                  { color: colors.danger, marginLeft: 8, flex: 1 },
                ]}
              >
                {isZh
                  ? '确认重置为初始演示数据？当前本地修改将被覆盖。'
                  : 'Reset all local data back to the seeded demo dataset?'}
              </Text>
            </View>
            <View style={styles.backupButtonsRow}>
              <Pressable
                onPress={() => setConfirmingReset(false)}
                style={[
                  styles.secondaryBtn,
                  surface.subtleWellStyle,
                  { borderRadius: surface.buttonRadius, flex: 1 },
                ]}
              >
                <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
                  {t('common.cancel')}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void handleResetDemo();
                }}
                disabled={busyAction === 'reset'}
                style={[
                  styles.halfBtn,
                  { backgroundColor: colors.danger, borderRadius: surface.buttonRadius },
                ]}
              >
                {busyAction === 'reset' ? (
                  <ActivityIndicator size="small" color={colors.textInverse} />
                ) : (
                  <Text style={[typography.captionStrong, { color: colors.textInverse }]}>
                    {t('common.confirm')}
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable
            onPress={() => setConfirmingReset(true)}
            disabled={busyAction !== null}
            style={({ pressed }) => [
              styles.resetRow,
              { opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <View
              style={[
                styles.resetIcon,
                { backgroundColor: colors.dangerSoft, borderRadius: surface.buttonRadius },
              ]}
            >
              <Ionicons name="refresh-outline" size={16} color={colors.danger} />
            </View>
            <View style={{ flex: 1, marginLeft: 12 }}>
              <Text style={[typography.bodyStrong, { color: colors.danger }]}>
                {t('settings.resetDemo')}
              </Text>
              <Text style={[typography.caption, { color: colors.textMuted, marginTop: 1 }]}>
                {isZh
                  ? '恢复出厂示例课表、PR 与体能曲线'
                  : 'Restore seeded plans, PRs & fitness baseline'}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
          </Pressable>
        )}
      </View>

      {/* Paste Backup Restore Modal */}
      <Modal
        visible={restoreModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setRestoreModalVisible(false)}
      >
        <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
          <View
            style={[
              surface.cardStyle,
              styles.modalCard,
              { padding: spacing.lg },
              theme.shadows.elevated,
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[typography.h2, { color: colors.textPrimary }]}>
                {t('settings.importBackup')}
              </Text>
              <Pressable onPress={() => setRestoreModalVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>
            <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 4 }]}>
              {isZh
                ? '粘贴此前导出的 openRunner JSON 备份内容，点击下方按钮即可无损还原。'
                : 'Paste a previously exported openRunner backup JSON payload to restore all plans, runs, PRs, and gear.'}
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
                surface.subtleWellStyle,
                typography.mono,
                {
                  color: colors.textPrimary,
                  marginTop: spacing.md,
                },
              ]}
            />

            <View style={[styles.backupButtonsRow, { marginTop: spacing.md }]}>
              <Pressable
                onPress={async () => {
                  const clip = await Clipboard.getStringAsync();
                  if (clip) setRestoreJsonText(clip);
                }}
                style={[
                  styles.secondaryBtn,
                  surface.subtleWellStyle,
                  { borderRadius: surface.buttonRadius },
                ]}
              >
                <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
                  {isZh ? '粘贴剪贴板' : 'Paste'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  void handleRestorePastedBackup();
                }}
                disabled={busyAction === 'import-backup' || restoreJsonText.trim().length === 0}
                style={[
                  styles.halfBtn,
                  {
                    backgroundColor:
                      restoreJsonText.trim().length === 0 ? colors.surfaceMuted : colors.accent,
                    borderRadius: surface.buttonRadius,
                  },
                ]}
              >
                {busyAction === 'import-backup' ? (
                  <ActivityIndicator size="small" color={colors.accentText} />
                ) : (
                  <Text
                    style={[
                      typography.bodyStrong,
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
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  iconBox: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
  },
  directionBand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  exportDividerBand: {
    borderTopWidth: 1.5,
    paddingVertical: 11,
  },
  directionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  dirBadge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  bandRule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 13,
  },
  rowIcon: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  resetRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  resetIcon: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  backupButtonsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  halfBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    maxWidth: 500,
    width: '100%',
    alignSelf: 'center',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  restoreInput: {
    padding: 10,
    minHeight: 140,
    maxHeight: 240,
    textAlignVertical: 'top',
    fontSize: 12,
  },
});
