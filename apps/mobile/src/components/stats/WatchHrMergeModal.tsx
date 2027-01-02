import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import { InfoTipButton } from '../common/InfoTipButton';
import * as DocumentPicker from 'expo-document-picker';
import {
  computeTrimp,
  formatDistance,
  formatPace,
  mergeWatchSensorsIntoActivity,
  parseGpxActivity,
  parseTcxActivity,
  type ActivityRecord,
  type HrMergeSource,
  type SensorMergeResult,
  type TrackPoint,
  type WatchSensorSample,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { parsePickedActivityAsset } from '../../services/activityFileImport';
import {
  getHealthConnectAvailability,
  getHealthConnectGrantedPermissions,
  isHealthConnectNativeSupported,
  requestHealthConnectPermissions,
} from '../../services/healthConnect';
import { backfillSingleActivityFromHealthConnect } from '../../services/healthConnectSyncRunner';
import { formatHrSourceLabel } from './statsHelpers';

export interface WatchHrMergeModalProps {
  visible: boolean;
  activity: ActivityRecord | null;
  onClose: () => void;
  onMerged?: (updated: ActivityRecord) => void;
}

interface PreviewBundle {
  activityId: string;
  activityUpdatedAt?: string;
  sourceLabel: string;
  hrSource: HrMergeSource;
  mergeResult: SensorMergeResult;
  computedTrimp: number;
}

export function WatchHrMergeModal({
  visible,
  activity,
  onClose,
  onMerged,
}: WatchHrMergeModalProps): React.ReactElement | null {
  const { profile, unitSystem, locale, theme, t, mergeActivitySensors, loadActivityTrackpoints } = useCoreApp();
  const { colors, surface, typography } = theme;

  const [preview, setPreview] = useState<PreviewBundle | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pastedXml, setPastedXml] = useState('');
  const [hydratedTrackpoints, setHydratedTrackpoints] = useState<{
    activityId: string;
    updatedAt?: string;
    points: TrackPoint[];
  } | null>(null);
  const sessionRef = useRef(0);
  const opSeqRef = useRef(0);
  const latestIdentityRef = useRef<{ activityId?: string; updatedAt?: string }>({
    activityId: activity?.id,
    updatedAt: activity?.updatedAt,
  });
  latestIdentityRef.current = {
    activityId: activity?.id,
    updatedAt: activity?.updatedAt,
  };
  const showHealthConnectBtn = Platform.OS === 'android' && isHealthConnectNativeSupported();

  const isSessionCurrent = (token: number, targetId: string, targetUpdatedAt?: string): boolean =>
    sessionRef.current === token &&
    latestIdentityRef.current.activityId === targetId &&
    latestIdentityRef.current.updatedAt === targetUpdatedAt;

  const isOpCurrent = (
    token: number,
    opSeq: number,
    targetId: string,
    targetUpdatedAt?: string,
  ): boolean => opSeqRef.current === opSeq && isSessionCurrent(token, targetId, targetUpdatedAt);

  const hasInlineTrackpoints = Boolean(activity?.trackpoints && activity.trackpoints.length > 0);
  const needsLazyHydration =
    visible &&
    Boolean(activity) &&
    !hasInlineTrackpoints &&
    (activity?.trackpointCount ?? 0) > 0;

  useEffect(() => {
    sessionRef.current += 1;
    opSeqRef.current += 1;
    const token = sessionRef.current;
    setPreview(null);
    setErrorMsg(null);
    setIsProcessing(false);
    setIsCommitting(false);
    setHydratedTrackpoints(null);
    if (!visible) {
      setShowPasteBox(false);
      setPastedXml('');
      return;
    }
    if (!needsLazyHydration || !activity) return;
    const targetId = activity.id;
    const targetUpdatedAt = activity.updatedAt;
    void loadActivityTrackpoints(targetId)
      .then((pts) => {
        if (isSessionCurrent(token, targetId, targetUpdatedAt)) {
          setHydratedTrackpoints({
            activityId: targetId,
            updatedAt: targetUpdatedAt,
            points: pts,
          });
        }
      })
      .catch(() => {
        // Keep modal usable if lazy trackpoint hydration fails
      });
    return () => {
      if (sessionRef.current === token) {
        sessionRef.current += 1;
      }
    };
  }, [visible, needsLazyHydration, activity?.id, activity?.updatedAt, loadActivityTrackpoints]);

  const resolvedTrackpoints = useMemo<TrackPoint[]>(() => {
    if (!activity) return [];
    if (activity.trackpoints && activity.trackpoints.length > 0) {
      return activity.trackpoints;
    }
    if (
      hydratedTrackpoints &&
      hydratedTrackpoints.activityId === activity.id &&
      hydratedTrackpoints.updatedAt === activity.updatedAt
    ) {
      return hydratedTrackpoints.points;
    }
    return [];
  }, [activity, hydratedTrackpoints]);

  const hydratedActivity = useMemo<ActivityRecord | null>(() => {
    if (!activity) return null;
    if (activity.trackpoints && activity.trackpoints.length > 0) return activity;
    if (resolvedTrackpoints.length > 0) {
      return { ...activity, trackpoints: resolvedTrackpoints };
    }
    return activity;
  }, [activity, resolvedTrackpoints]);

  if (!activity) return null;

  const restingHr = profile.restingHr ?? 50;
  const maxHr = profile.maxHr ?? 190;

  const ensureHydratedActivity = async (
    token: number,
    opSeq: number,
    targetActivity: ActivityRecord,
  ): Promise<ActivityRecord | null> => {
    if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
      return null;
    }
    if (
      hydratedActivity &&
      hydratedActivity.id === targetActivity.id &&
      hydratedActivity.updatedAt === targetActivity.updatedAt &&
      hydratedActivity.trackpoints &&
      hydratedActivity.trackpoints.length > 0
    ) {
      return hydratedActivity;
    }
    if ((targetActivity.trackpointCount ?? 0) > 0) {
      const pts = await loadActivityTrackpoints(targetActivity.id);
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return null;
      }
      if (pts.length > 0) {
        setHydratedTrackpoints({
          activityId: targetActivity.id,
          updatedAt: targetActivity.updatedAt,
          points: pts,
        });
        return { ...targetActivity, trackpoints: pts };
      }
    }
    return targetActivity;
  };

  const buildPreviewFromInput = (
    sensorInput: ActivityRecord | ReadonlyArray<WatchSensorSample>,
    sourceLabel: string,
    hrSource: HrMergeSource,
    targetActivity: ActivityRecord = hydratedActivity ?? activity,
  ) => {
    const mergeResult = mergeWatchSensorsIntoActivity(targetActivity, sensorInput, {
      source: hrSource,
      autoDetectOffset: true,
      maxOffsetSearchSec: 60,
      maxDriftSec: 15,
      overwriteExisting: true,
    });

    if (mergeResult.matchedHrPoints === 0 && !mergeResult.activity.avgHr) {
      const sensorAct = !Array.isArray(sensorInput) ? (sensorInput as ActivityRecord) : null;
      const inputHasNoHr =
        sensorAct !== null &&
        !sensorAct.avgHr &&
        !(sensorAct.trackpoints ?? []).some((tp) => tp.hrBpm !== undefined && tp.hrBpm > 0);
      setErrorMsg(
        inputHasNoHr
          ? locale === 'zh-CN'
            ? '该文件本身不含心率数据（部分手表导出的 .gpx 仅含 GPS 轨迹）。请改选包含心率的 .tcx / .fit 文件，或在详情页点击「校准距离 / 编辑」手动填入心率。'
            : 'This file contains no heart-rate data (some .gpx exports store GPS coordinates only). Use a .tcx/.fit file with HR, or edit HR directly in Activity Details.'
          : locale === 'zh-CN'
            ? '未能匹配到重叠时间段的心率样本，请确认传感器文件对应本次跑步时间。'
            : 'No overlapping heart-rate timestamps matched this activity window. Verify the .gpx / .fit / .tcx file matches this run.',
      );
      setPreview(null);
      return;
    }

    const avgHr = mergeResult.activity.avgHr ?? 0;
    const trimp =
      avgHr > 0
        ? Math.round(
            computeTrimp(
              targetActivity.movingSec || targetActivity.elapsedSec,
              avgHr,
              restingHr,
              maxHr,
              profile.gender === 'female'
                ? 'female'
                : profile.gender === 'male'
                  ? 'male'
                  : 'unspecified',
            ) * 10,
          ) / 10
        : 0;

    setErrorMsg(null);
    setPreview({
      activityId: targetActivity.id,
      activityUpdatedAt: targetActivity.updatedAt,
      sourceLabel,
      hrSource,
      mergeResult,
      computedTrimp: trimp,
    });
  };

  const handlePickSensorFile = async () => {
    if (isProcessing || isCommitting) return;
    const token = sessionRef.current;
    const opSeq = ++opSeqRef.current;
    const targetActivity = activity;
    setPreview(null);
    setErrorMsg(null);
    setIsProcessing(true);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: true,
      });

      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }

      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        return;
      }

      const assets = picked.assets.filter(Boolean);
      if (assets.length === 0) {
        return;
      }

      const parsedList: Array<{
        activity: ActivityRecord;
        hrMergeSource: HrMergeSource;
        fileName: string;
      }> = [];
      let firstError: string | null = null;

      for (const asset of assets) {
        try {
          const parsed = await parsePickedActivityAsset(asset, {
            isZh: locale === 'zh-CN',
            ignoreFitCrc: true,
          });
          if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
            return;
          }
          parsedList.push(parsed);
        } catch (err) {
          if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
            return;
          }
          if (!firstError) {
            firstError = err instanceof Error ? err.message : String(err);
          }
        }
      }

      if (parsedList.length === 0) {
        throw new Error(
          firstError ??
            (locale === 'zh-CN'
              ? '文件解析失败，请确认格式为 .gpx / .fit / .tcx。'
              : 'Failed to parse file. Please select a valid .gpx, .fit, or .tcx sensor export.'),
        );
      }

      const targetAct = await ensureHydratedActivity(token, opSeq, targetActivity);
      if (!targetAct || !isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }

      if (parsedList.length === 1) {
        const first = parsedList[0]!;
        buildPreviewFromInput(first.activity, first.fileName, first.hrMergeSource, targetAct);
        return;
      }

      // Multi-file merge: pool all timestamped HR/cadence samples first
      const combinedSamples: WatchSensorSample[] = [];
      for (const item of parsedList) {
        for (const tp of item.activity.trackpoints ?? []) {
          if (
            (tp.hrBpm !== undefined && tp.hrBpm > 0) ||
            (tp.cadenceSpm !== undefined && tp.cadenceSpm > 0)
          ) {
            combinedSamples.push({
              timestampMs: tp.timestampMs,
              hrBpm: tp.hrBpm,
              cadenceSpm: tp.cadenceSpm,
            });
          }
        }
      }

      const sourceLabel =
        locale === 'zh-CN'
          ? `${parsedList.length} 个传感器文件 (${parsedList.map((p) => p.fileName).join(' + ')})`
          : `${parsedList.length} Sensor Files (${parsedList.map((p) => p.fileName).join(' + ')})`;

      if (combinedSamples.length > 0) {
        combinedSamples.sort((a, b) => a.timestampMs - b.timestampMs);
        buildPreviewFromInput(combinedSamples, sourceLabel, parsedList[0]!.hrMergeSource, targetAct);
        return;
      }

      // Fallback when all selected files are summary-only (e.g. treadmill/flat-HR TCX)
      const targetStartMs = Date.parse(targetAct.startedAt);
      const bestSummary = parsedList
        .slice()
        .sort((a, b) => {
          const aHasHr = a.activity.avgHr && a.activity.avgHr > 0 ? 1 : 0;
          const bHasHr = b.activity.avgHr && b.activity.avgHr > 0 ? 1 : 0;
          if (aHasHr !== bHasHr) return bHasHr - aHasHr;
          const aDiff = Math.abs(Date.parse(a.activity.startedAt) - targetStartMs);
          const bDiff = Math.abs(Date.parse(b.activity.startedAt) - targetStartMs);
          return (Number.isFinite(aDiff) ? aDiff : 1e15) - (Number.isFinite(bDiff) ? bDiff : 1e15);
        })[0]!;

      buildPreviewFromInput(bestSummary.activity, sourceLabel, bestSummary.hrMergeSource, targetAct);
    } catch (err) {
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      setErrorMsg(
        err instanceof Error
          ? err.message
          : locale === 'zh-CN'
            ? '文件解析失败，请确认格式为 .gpx / .fit / .tcx。'
            : 'Failed to parse file. Please select a valid .gpx, .fit, or .tcx sensor export.',
      );
    } finally {
      if (isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        setIsProcessing(false);
      }
    }
  };

  const handleParsePastedXml = async () => {
    if (isProcessing || isCommitting) return;
    const raw = pastedXml.trim();
    if (!raw) {
      setErrorMsg(locale === 'zh-CN' ? '请先粘贴 .gpx 或 .tcx 内容' : 'Paste .gpx or .tcx XML first.');
      return;
    }
    const token = sessionRef.current;
    const opSeq = ++opSeqRef.current;
    const targetActivity = activity;
    setPreview(null);
    setErrorMsg(null);
    setIsProcessing(true);
    try {
      const isTcx = /<TrainingCenterDatabase\b|<Trackpoint\b/i.test(raw);
      const parsed = isTcx ? parseTcxActivity(raw) : parseGpxActivity(raw);
      const targetAct = await ensureHydratedActivity(token, opSeq, targetActivity);
      if (!targetAct || !isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      buildPreviewFromInput(
        parsed,
        isTcx ? 'Pasted .tcx Sensor XML' : 'Pasted .gpx Sensor XML',
        isTcx ? 'tcx_merge' : 'gpx_merge',
        targetAct,
      );
    } catch (err) {
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        setIsProcessing(false);
      }
    }
  };

  const handleSyncFromHealthConnect = async () => {
    if (isProcessing || isCommitting) return;
    const token = sessionRef.current;
    const opSeq = ++opSeqRef.current;
    const targetActivity = activity;
    setPreview(null);
    setErrorMsg(null);
    setIsProcessing(true);
    try {
      const avail = await getHealthConnectAvailability();
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      if (!avail.available) {
        setErrorMsg(
          locale === 'zh-CN'
            ? avail.status === 'provider_update_required'
              ? '请先更新系统 Health Connect 组件后再同步心率。'
              : '当前设备暂不支持 Health Connect。'
            : avail.status === 'provider_update_required'
              ? 'Please update Health Connect before syncing heart rate.'
              : 'Health Connect is unavailable on this device.',
        );
        return;
      }

      let perms = await getHealthConnectGrantedPermissions();
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      if (!perms.allGranted && perms.granted.length === 0) {
        perms = await requestHealthConnectPermissions();
        if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
          return;
        }
      }
      if (!perms.allGranted && perms.granted.length === 0) {
        setErrorMsg(
          locale === 'zh-CN'
            ? '未获得 Health Connect 读取权限，请先授权后再试。'
            : 'Health Connect read permission is required before syncing.',
        );
        return;
      }

      const targetAct = await ensureHydratedActivity(token, opSeq, targetActivity);
      if (!targetAct || !isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      const result = await backfillSingleActivityFromHealthConnect(
        targetAct,
        profile,
        locale,
      );
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }

      if (result.matchedHrPoints === 0 && !result.merged.avgHr) {
        setErrorMsg(
          locale === 'zh-CN'
            ? '在 Health Connect 中未找到本次跑步时段的心率数据，请确认小米运动健康已开启同步。'
            : 'No Health Connect heart-rate samples matched this run window. Verify Mi Fitness sync is enabled.',
        );
        return;
      }

      const mergedAct = result.merged;
      setIsCommitting(true);
      const updated = await mergeActivitySensors(targetAct.id, {
        hrSource: 'health_connect_merge',
        avgHr: mergedAct.avgHr,
        maxHr: mergedAct.maxHr,
        avgCadenceSpm: mergedAct.avgCadenceSpm,
        computedTrimp: mergedAct.computedTrimp,
        trackpoints: mergedAct.trackpoints,
        laps: mergedAct.laps,
      });
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      if (updated) {
        onMerged?.(updated);
      }
      onClose();
    } catch (err) {
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      setErrorMsg(
        err instanceof Error
          ? err.message
          : locale === 'zh-CN'
            ? '从 Health Connect 同步心率失败。'
            : 'Failed to sync heart rate from Health Connect.',
      );
    } finally {
      if (isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        setIsCommitting(false);
        setIsProcessing(false);
      }
    }
  };

  const handleCommitMerge = async () => {
    if (!preview || isProcessing || isCommitting) return;
    if (preview.activityId !== activity.id || preview.activityUpdatedAt !== activity.updatedAt) {
      setPreview(null);
      setErrorMsg(
        locale === 'zh-CN'
          ? '活动已变更，请重新导入传感器文件后再确认写入。'
          : 'This activity changed since preview was generated. Please re-import the sensor file.',
      );
      return;
    }
    const token = sessionRef.current;
    const opSeq = ++opSeqRef.current;
    const targetActivity = activity;
    setIsCommitting(true);
    try {
      const mergedAct = preview.mergeResult.activity;
      const updated = await mergeActivitySensors(targetActivity.id, {
        hrSource: preview.hrSource,
        avgHr: mergedAct.avgHr,
        maxHr: mergedAct.maxHr,
        avgCadenceSpm: mergedAct.avgCadenceSpm,
        computedTrimp: preview.computedTrimp > 0 ? preview.computedTrimp : mergedAct.computedTrimp,
        trackpoints: mergedAct.trackpoints,
        laps: mergedAct.laps,
      });
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      if (updated) {
        onMerged?.(updated);
      }
      onClose();
    } catch (err) {
      if (!isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (isOpCurrent(token, opSeq, targetActivity.id, targetActivity.updatedAt)) {
        setIsCommitting(false);
      }
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSafeView isModal style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <View style={[surface.cardStyle, styles.sheet]}>
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={styles.titleLine}>
                <Ionicons name="pulse-outline" size={20} color={colors.accent} />
                <Text style={[typography.h2, { color: colors.textPrimary }]}>
                  {t('stats.watchHrMergeTitle')}
                </Text>
                <InfoTipButton
                  title={locale === 'zh-CN' ? '心率与步频融合' : 'Sensor Merge'}
                  items={
                    locale === 'zh-CN'
                      ? ['支持同时多选 .gpx / .fit / .tcx，按时间戳自动对齐并合并至本次记录。']
                      : ['Select one or more .gpx / .fit / .tcx files to align and merge by timestamp.']
                  }
                />
              </View>
              <Text numberOfLines={1} style={[typography.caption, { color: colors.textSecondary }]}>
                {activity.title || 'Run'} · {formatDistance(activity.distanceMeters, unitSystem, 2)} ·{' '}
                {formatPace(activity.avgPaceSecPerKm, unitSystem)}
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {/* Primary Source Actions */}
            <View style={styles.actionsStack}>
              {showHealthConnectBtn ? (
                <Pressable
                  onPress={() => void handleSyncFromHealthConnect()}
                  disabled={isProcessing || isCommitting}
                  style={({ pressed }) => [
                    styles.healthConnectBtn,
                    {
                      backgroundColor: pressed ? colors.accentPressed : colors.accent,
                      borderRadius: surface.buttonRadius,
                      opacity: isProcessing || isCommitting ? 0.7 : 1,
                    },
                  ]}
                >
                  <Ionicons
                    name="heart-outline"
                    size={16}
                    color={colors.accentText}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      typography.captionStrong,
                      { color: colors.accentText, flexShrink: 1 },
                    ]}
                  >
                    {locale === 'zh-CN'
                      ? '从 Health Connect 自动同步心率'
                      : 'Sync HR from Health Connect'}
                  </Text>
                </Pressable>
              ) : null}

              {/* Pick Local .GPX / .FIT / .TCX File */}
              <View style={styles.secondaryActionRow}>
                <Pressable
                  onPress={() => void handlePickSensorFile()}
                  disabled={isProcessing || isCommitting}
                  style={({ pressed }) => [
                    surface.subtleWellStyle,
                    styles.filePickBtn,
                    {
                      borderRadius: surface.buttonRadius,
                      opacity: isProcessing || isCommitting ? 0.55 : pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Ionicons name="document-attach-outline" size={18} color={colors.sky} />
                  <Text
                    numberOfLines={1}
                    style={[typography.captionStrong, { color: colors.textPrimary, flexShrink: 1 }]}
                  >
                    {locale === 'zh-CN'
                      ? '导入 .gpx / .fit / .tcx 传感器文件（可多选）'
                      : 'Import .gpx / .fit / .tcx (Multi-file)'}
                  </Text>
                </Pressable>

                <Pressable
                  disabled={isProcessing || isCommitting}
                  onPress={() => setShowPasteBox((prev) => !prev)}
                  style={[
                    surface.subtleWellStyle,
                    styles.pasteToggleBtn,
                    {
                      borderRadius: surface.buttonRadius,
                      backgroundColor: showPasteBox
                        ? colors.skySoft
                        : surface.subtleWellStyle.backgroundColor,
                      opacity: isProcessing || isCommitting ? 0.55 : 1,
                    },
                  ]}
                >
                  <Ionicons name="code-slash-outline" size={16} color={colors.sky} />
                  <Text style={[typography.captionStrong, { color: colors.sky }]}>
                    XML
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* Optional Paste GPX/TCX Box */}
            {showPasteBox && (
              <View style={[surface.subtleWellStyle, styles.pasteCard]}>
                <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
                  {locale === 'zh-CN'
                    ? '粘贴 .gpx / .tcx 传感器 XML 内容'
                    : 'Paste .gpx / .tcx Sensor XML'}
                </Text>
                <TextInput
                  multiline
                  numberOfLines={4}
                  value={pastedXml}
                  onChangeText={setPastedXml}
                  placeholder="<gpx ...> or <TrainingCenterDatabase ...>"
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.xmlInput,
                    typography.mono,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.border,
                      borderRadius: surface.buttonRadius,
                      color: colors.textPrimary,
                    },
                  ]}
                />
                <Pressable
                  disabled={isProcessing || isCommitting}
                  onPress={() => void handleParsePastedXml()}
                  style={[
                    styles.parseBtn,
                    {
                      backgroundColor: colors.sky,
                      borderRadius: surface.buttonRadius,
                      opacity: isProcessing || isCommitting ? 0.55 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      typography.captionStrong,
                      { color: theme.mode === 'dark' ? colors.textInverse : '#FFFFFF' },
                    ]}
                  >
                    {locale === 'zh-CN' ? '解析并预览对齐结果' : 'Parse & Preview Alignment'}
                  </Text>
                </Pressable>
              </View>
            )}

            {isProcessing && (
              <View style={styles.loadingRow}>
                <ActivityIndicator color={colors.accent} />
                <Text style={[typography.caption, { color: colors.textSecondary }]}>
                  {t('common.loading')}
                </Text>
              </View>
            )}

            {errorMsg && (
              <View
                style={[
                  styles.errorBox,
                  {
                    backgroundColor: colors.dangerSoft,
                    borderRadius: surface.buttonRadius,
                  },
                ]}
              >
                <Ionicons name="alert-circle-outline" size={18} color={colors.danger} />
                <Text style={[typography.caption, { color: colors.danger, flex: 1 }]}>
                  {errorMsg}
                </Text>
              </View>
            )}

            {/* Live Merge Alignment Preview (Single Clean Ledger Block) */}
            {preview && (
              <View style={[surface.subtleWellStyle, styles.previewCard]}>
                <View style={styles.previewHeader}>
                  <View
                    style={[
                      styles.previewBadge,
                      {
                        backgroundColor: colors.emeraldSoft,
                        borderRadius: surface.pillRadius,
                      },
                    ]}
                  >
                    <Ionicons name="checkmark-circle" size={14} color={colors.emerald} />
                    <Text style={[typography.captionStrong, { color: colors.emerald }]}>
                      {locale === 'zh-CN' ? '时间戳对齐成功' : 'Timestamp Alignment Ready'}
                    </Text>
                  </View>
                  <Text style={[typography.micro, { color: colors.textSecondary }]}>
                    {formatHrSourceLabel(preview.hrSource, locale)}
                  </Text>
                </View>

                <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
                  {preview.sourceLabel}
                </Text>

                {/* Before -> After Telemetry Metrics (2x2 Ledger) */}
                <View>
                  <View
                    style={[
                      styles.previewLedgerRow,
                      {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: colors.border,
                      },
                    ]}
                  >
                    <View style={styles.previewLedgerCol}>
                      <Text style={[typography.micro, { color: colors.textMuted }]}>
                        {locale === 'zh-CN' ? '平均心率' : 'AVG HR'}
                      </Text>
                      <Text style={[typography.h3, { color: colors.danger }]}>
                        {preview.mergeResult.activity.avgHr ?? '--'} {t('common.bpm')}
                      </Text>
                    </View>

                    <View style={[styles.previewVerticalRule, { backgroundColor: colors.border }]} />

                    <View style={styles.previewLedgerCol}>
                      <Text style={[typography.micro, { color: colors.textMuted }]}>
                        {locale === 'zh-CN' ? '最高心率' : 'MAX HR'}
                      </Text>
                      <Text style={[typography.h3, { color: colors.textPrimary }]}>
                        {preview.mergeResult.activity.maxHr ?? '--'} {t('common.bpm')}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.previewLedgerRow}>
                    <View style={styles.previewLedgerCol}>
                      <Text style={[typography.micro, { color: colors.textMuted }]}>
                        {t('common.cadence').toUpperCase()}
                      </Text>
                      <Text style={[typography.h3, { color: colors.sky }]}>
                        {preview.mergeResult.activity.avgCadenceSpm ?? '--'} {t('common.spm')}
                      </Text>
                    </View>

                    <View style={[styles.previewVerticalRule, { backgroundColor: colors.border }]} />

                    <View style={styles.previewLedgerCol}>
                      <Text style={[typography.micro, { color: colors.textMuted }]}>
                        {locale === 'zh-CN' ? 'TRIMP 负荷' : 'TRIMP LOAD'}
                      </Text>
                      <Text style={[typography.h3, { color: colors.emerald }]}>
                        {preview.computedTrimp > 0 ? preview.computedTrimp.toFixed(1) : '--'}
                      </Text>
                    </View>
                  </View>
                </View>

                <Pressable
                  disabled={isProcessing || isCommitting}
                  onPress={() => void handleCommitMerge()}
                  style={({ pressed }) => [
                    styles.commitBtn,
                    {
                      backgroundColor: pressed ? colors.success : colors.emerald,
                      borderRadius: surface.buttonRadius,
                      opacity: isProcessing || isCommitting ? 0.65 : 1,
                    },
                  ]}
                >
                  <Ionicons
                    name="checkmark-done"
                    size={18}
                    color={theme.mode === 'dark' ? colors.textInverse : '#FFFFFF'}
                  />
                  <Text
                    style={[
                      typography.bodyStrong,
                      { color: theme.mode === 'dark' ? colors.textInverse : '#FFFFFF' },
                    ]}
                  >
                    {isCommitting
                      ? t('common.loading')
                      : locale === 'zh-CN'
                        ? '确认写入'
                        : 'Commit HR'}
                  </Text>
                </Pressable>
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: 12,
  },
  sheet: {
    maxHeight: '88%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  body: {
    padding: 18,
    gap: 14,
  },
  actionsStack: {
    gap: 10,
  },
  healthConnectBtn: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
  },
  demoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  secondaryActionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  filePickBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  pasteToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 14,
  },
  pasteCard: {
    padding: 12,
    gap: 8,
  },
  xmlInput: {
    borderWidth: StyleSheet.hairlineWidth,
    padding: 10,
    minHeight: 84,
    textAlignVertical: 'top',
  },
  parseBtn: {
    paddingVertical: 10,
    alignItems: 'center',
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 8,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
  },
  previewCard: {
    padding: 14,
    gap: 12,
  },
  previewHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  previewBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  previewLedgerRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    paddingVertical: 8,
  },
  previewLedgerCol: {
    flex: 1,
    paddingHorizontal: 4,
    gap: 2,
  },
  previewVerticalRule: {
    width: StyleSheet.hairlineWidth,
    marginHorizontal: 8,
  },
  commitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    paddingHorizontal: 16,
  },
});
