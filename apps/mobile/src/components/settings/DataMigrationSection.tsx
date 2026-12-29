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
  evaluateNewPrs,
  formatDistance,
  formatPace,
  matchActivityToPlannedWorkout,
  parseFitActivity,
  parseGpxActivity,
  parseOpenRunnerBackup,
  parseStravaArchiveZip,
  parseTcxActivity,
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

function triggerWebDownload(filename: string, content: string): boolean {
  if (
    Platform.OS !== 'web' ||
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined'
  ) {
    return false;
  }
  try {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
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
  const { colors, spacing, radius, typography } = theme;
  const isZh = locale === 'zh-CN';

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

      // 1. Upsert discovered Strava shoes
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

      // 2. Import deduplicated activities & trigger PR detection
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
          : `Strava ZIP imported: ${importedCount} run(s), ${newShoesCount} shoe(s), ${newPrCount} new PR(s) detected (${result.skippedNonRunCount} non-runs skipped).`,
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

  const handleImportWatchRun = async (): Promise<void> => {
    setStatusBanner(null);
    setBusyAction('watch');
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
            ? `不支持的文件扩展名 "${asset.name}"，请选择 .gpx / .tcx / .fit 文件。`
            : `Unsupported file "${asset.name}". Select a .gpx, .tcx, or .fit run file.`,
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
          ? `已导入手表记录（${distStr} @ ${paceStr}${hrStr}）${matchedLabel ? `，已自动关联课表「${matchedLabel}」` : ''}${newPrCount > 0 ? `，刷新 ${newPrCount} 项 PR！` : '。'}`
          : `Imported watch run (${distStr} @ ${paceStr}${hrStr})${matchedLabel ? ` · Linked to "${matchedLabel}"` : ''}${newPrCount > 0 ? ` · ${newPrCount} new PR(s)!` : '.'}`,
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

  const handleExportBackup = async (copyOnly = false): Promise<void> => {
    setStatusBanner(null);
    setBusyAction(copyOnly ? 'copy-backup' : 'export');
    try {
      const jsonStr = await exportFullJsonBackup();
      const filename = `openrunner-backup-${formatIsoDate(new Date())}.json`;

      if (copyOnly) {
        await Clipboard.setStringAsync(jsonStr);
        setStatusBanner({
          kind: 'success',
          text: isZh
            ? `已复制完整 JSON 备份至剪贴板（${Math.round(jsonStr.length / 1024)} KB，已自动脱敏 API Key）。`
            : `Copied full JSON backup to clipboard (${Math.round(jsonStr.length / 1024)} KB, API keys redacted).`,
        });
        return;
      }

      if (Platform.OS === 'web') {
        const downloaded = triggerWebDownload(filename, jsonStr);
        if (downloaded) {
          setStatusBanner({
            kind: 'success',
            text: isZh
              ? `已下载备份文件 ${filename}。`
              : `Downloaded backup file ${filename}.`,
          });
        } else {
          await Clipboard.setStringAsync(jsonStr);
          setStatusBanner({
            kind: 'success',
            text: isZh
              ? '已将完整备份 JSON 复制至剪贴板。'
              : 'Copied full backup JSON to clipboard.',
          });
        }
        return;
      }

      const outFile = new ExpoFile(Paths.cache, filename);
      await outFile.write(jsonStr);
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(outFile.uri, {
          mimeType: 'application/json',
          dialogTitle: filename,
        });
        setStatusBanner({
          kind: 'success',
          text: isZh ? `已导出 ${filename}。` : `Exported ${filename}.`,
        });
      } else {
        await Clipboard.setStringAsync(jsonStr);
        setStatusBanner({
          kind: 'success',
          text: isZh
            ? '系统分享不可用，已复制备份 JSON 至剪贴板。'
            : 'Share sheet unavailable — copied backup JSON to clipboard.',
        });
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

  const restoreFromBackupString = async (rawText: string): Promise<void> => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      throw new Error(isZh ? '备份内容为空。' : 'Backup JSON is empty.');
    }

    // Support both @openrunner/core's OpenRunnerBackupBundle AND repository FullJsonBackup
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

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
          borderRadius: radius.lg,
          padding: spacing.lg,
        },
        theme.shadows.card,
      ]}
    >
      {/* Header */}
      <View style={styles.headerRow}>
        <View style={[styles.iconBox, { backgroundColor: colors.emeraldSoft }]}>
          <Ionicons name="shield-checkmark-outline" size={18} color={colors.emerald} />
        </View>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={[typography.h2, { color: colors.textPrimary }]}>
            {t('settings.dataSection')}
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
            {isZh
              ? '离线解析 Strava 压缩包、手表运动文件与无损 JSON 备份，100% 本地所有权。'
              : 'On-device Strava ZIP migration, watch GPX/TCX/FIT imports & lossless JSON backups.'}
          </Text>
        </View>
      </View>

      {/* Status Banner */}
      {statusBanner ? (
        <View
          style={[
            styles.banner,
            {
              backgroundColor:
                statusBanner.kind === 'success' ? colors.emeraldSoft : colors.dangerSoft,
              borderColor:
                statusBanner.kind === 'success' ? colors.emerald : colors.danger,
              borderRadius: radius.sm,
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

      {/* Action Rows */}
      <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
        {/* 1. Import Strava Archive ZIP */}
        <Pressable
          onPress={() => {
            void handleImportStravaZip();
          }}
          disabled={busyAction !== null}
          style={({ pressed }) => [
            styles.actionRow,
            {
              backgroundColor: pressed ? colors.surfaceElevated : colors.surfaceMuted,
              borderColor: colors.border,
              borderRadius: radius.md,
            },
          ]}
        >
          <View style={[styles.rowIcon, { backgroundColor: colors.accentSoft }]}>
            {busyAction === 'strava' ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Ionicons name="archive-outline" size={18} color={colors.accent} />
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
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </Pressable>

        {/* 2. Import Watch Run (.gpx / .tcx / .fit) */}
        <Pressable
          onPress={() => {
            void handleImportWatchRun();
          }}
          disabled={busyAction !== null}
          style={({ pressed }) => [
            styles.actionRow,
            {
              backgroundColor: pressed ? colors.surfaceElevated : colors.surfaceMuted,
              borderColor: colors.border,
              borderRadius: radius.md,
            },
          ]}
        >
          <View style={[styles.rowIcon, { backgroundColor: colors.skySoft }]}>
            {busyAction === 'watch' ? (
              <ActivityIndicator size="small" color={colors.sky} />
            ) : (
              <Ionicons name="watch-outline" size={18} color={colors.sky} />
            )}
          </View>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
              {isZh ? '导入手表运动文件 (.gpx / .tcx / .fit)' : 'Import Watch Run (.gpx / .tcx / .fit)'}
            </Text>
            <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
              {isZh
                ? '支持小米手表 / Garmin / Coros，自动匹配并关联当日计划课表'
                : 'Parses watch trackpoints & auto-links matching planned workout'}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </Pressable>

        {/* 3. Export Full JSON Backup */}
        <View
          style={[
            styles.backupGroup,
            {
              backgroundColor: colors.surfaceMuted,
              borderColor: colors.border,
              borderRadius: radius.md,
            },
          ]}
        >
          <View style={styles.backupButtonsRow}>
            <Pressable
              onPress={() => {
                void handleExportBackup(false);
              }}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.halfBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.emerald,
                  borderRadius: radius.sm,
                },
              ]}
            >
              {busyAction === 'export' ? (
                <ActivityIndicator size="small" color={colors.textInverse} />
              ) : (
                <Ionicons name="download-outline" size={16} color={colors.textInverse} />
              )}
              <Text style={[typography.captionStrong, { color: colors.textInverse, marginLeft: 6 }]}>
                {t('settings.exportBackup')}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                void handleExportBackup(true);
              }}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.copyBackupBtn,
                {
                  borderColor: colors.borderStrong,
                  backgroundColor: pressed ? colors.surface : 'transparent',
                  borderRadius: radius.sm,
                },
              ]}
            >
              <Ionicons name="copy-outline" size={15} color={colors.textPrimary} />
              <Text style={[typography.captionStrong, { color: colors.textPrimary, marginLeft: 5 }]}>
                {t('common.copy')}
              </Text>
            </Pressable>
          </View>

          <View style={[styles.backupButtonsRow, { marginTop: 8 }]}>
            <Pressable
              onPress={() => {
                void handlePickBackupFile();
              }}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.halfBtn,
                {
                  borderColor: colors.sky,
                  borderWidth: 1,
                  backgroundColor: pressed ? colors.skySoft : 'transparent',
                  borderRadius: radius.sm,
                },
              ]}
            >
              {busyAction === 'import-backup' ? (
                <ActivityIndicator size="small" color={colors.sky} />
              ) : (
                <Ionicons name="folder-open-outline" size={16} color={colors.sky} />
              )}
              <Text style={[typography.captionStrong, { color: colors.sky, marginLeft: 6 }]}>
                {isZh ? '选择备份文件恢复' : 'Import Backup File'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setRestoreModalVisible(true)}
              disabled={busyAction !== null}
              style={({ pressed }) => [
                styles.copyBackupBtn,
                {
                  borderColor: colors.borderStrong,
                  backgroundColor: pressed ? colors.surface : 'transparent',
                  borderRadius: radius.sm,
                },
              ]}
            >
              <Ionicons name="clipboard-outline" size={15} color={colors.textPrimary} />
              <Text style={[typography.captionStrong, { color: colors.textPrimary, marginLeft: 5 }]}>
                {isZh ? '粘贴恢复' : 'Paste JSON'}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* 4. Reset Demo Data */}
        {confirmingReset ? (
          <View
            style={[
              styles.confirmResetBox,
              {
                backgroundColor: colors.dangerSoft,
                borderColor: colors.danger,
                borderRadius: radius.md,
              },
            ]}
          >
            <Text style={[typography.captionStrong, { color: colors.danger }]}>
              {isZh
                ? '确认重置为初始演示数据？当前本地修改将被覆盖。'
                : 'Reset all local data back to the seeded demo dataset?'}
            </Text>
            <View style={[styles.backupButtonsRow, { marginTop: 8 }]}>
              <Pressable
                onPress={() => setConfirmingReset(false)}
                style={[
                  styles.copyBackupBtn,
                  { borderColor: colors.borderStrong, borderRadius: radius.sm, flex: 1 },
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
                  { backgroundColor: colors.danger, borderRadius: radius.sm },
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
              styles.resetBtn,
              {
                borderColor: colors.danger,
                backgroundColor: pressed ? colors.dangerSoft : 'transparent',
                borderRadius: radius.md,
              },
            ]}
          >
            <Ionicons name="refresh-outline" size={16} color={colors.danger} />
            <Text style={[typography.bodyStrong, { color: colors.danger, marginLeft: 6 }]}>
              {t('settings.resetDemo')}
            </Text>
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
              styles.modalCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                borderRadius: radius.lg,
                padding: spacing.lg,
              },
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
                typography.mono,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: colors.borderStrong,
                  color: colors.textPrimary,
                  borderRadius: radius.sm,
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
                  styles.copyBackupBtn,
                  { borderColor: colors.borderStrong, borderRadius: radius.sm },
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
                    borderRadius: radius.sm,
                  },
                ]}
              >
                {busyAction === 'import-backup' ? (
                  <ActivityIndicator size="small" color={colors.textInverse} />
                ) : (
                  <Text
                    style={[
                      typography.bodyStrong,
                      {
                        color:
                          restoreJsonText.trim().length === 0
                            ? colors.textMuted
                            : colors.textInverse,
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
  card: {
    borderWidth: 1,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    padding: 10,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    padding: 12,
  },
  rowIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backupGroup: {
    borderWidth: 1,
    padding: 10,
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
    paddingHorizontal: 10,
  },
  copyBackupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  confirmResetBox: {
    borderWidth: 1,
    padding: 12,
  },
  resetBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    paddingVertical: 11,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    borderWidth: 1,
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
    borderWidth: 1,
    padding: 10,
    minHeight: 140,
    maxHeight: 240,
    textAlignVertical: 'top',
    fontSize: 12,
  },
});
