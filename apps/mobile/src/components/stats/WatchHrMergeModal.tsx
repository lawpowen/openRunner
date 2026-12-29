import React, { useEffect, useState } from 'react';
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
  type WatchSensorSample,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { parsePickedActivityAsset } from '../../services/activityFileImport';
import { formatHrSourceLabel } from './statsHelpers';

export interface WatchHrMergeModalProps {
  visible: boolean;
  activity: ActivityRecord | null;
  onClose: () => void;
  onMerged?: (updated: ActivityRecord) => void;
}

interface PreviewBundle {
  sourceLabel: string;
  hrSource: HrMergeSource;
  mergeResult: SensorMergeResult;
  computedTrimp: number;
}

/**
 * Builds a realistic optical HR & cadence telemetry stream (.fit simulation)
 * covering the activity's [startedAt, endedAt] window with a simulated +3s clock drift
 * so the real `mergeWatchSensorsIntoActivity` auto-offset detector & linear interpolator
 * are exercised end-to-end.
 */
function buildDemoOpticalHrSamples(
  activity: ActivityRecord,
  restingHr: number,
  maxHr: number,
): WatchSensorSample[] {
  const startMs = Date.parse(activity.startedAt);
  const endMs = Date.parse(activity.endedAt);
  const totalMs = Math.max(60_000, endMs - startMs);
  const simulatedClockShiftMs = -3000; // Sensor clock lags phone by 3s -> auto-detector yields +3s

  // Estimate effort intensity from pace (faster pace -> higher HR reserve)
  const pace = activity.avgPaceSecPerKm || 300;
  const effortRatio = Math.max(0.56, Math.min(0.88, (375 - pace) / 155));
  const targetBaseHr = restingHr + effortRatio * (maxHr - restingHr);
  const baseCadence = pace <= 265 ? 182 : pace <= 295 ? 178 : 174;

  const trackpoints = activity.trackpoints ?? [];
  const sampleCount = Math.min(240, Math.max(60, Math.round(totalMs / 15_000)));
  const samples: WatchSensorSample[] = [];

  for (let i = 0; i <= sampleCount; i++) {
    const progress = i / sampleCount;
    const phoneTimeMs = startMs + Math.round(progress * totalMs);

    // Correlate with trackpoint pace/elevation if available
    let localGradeBoost = 0;
    let localSpeedBoost = 0;
    if (trackpoints.length > 2) {
      const tpIdx = Math.min(
        trackpoints.length - 1,
        Math.round(progress * (trackpoints.length - 1)),
      );
      const tp = trackpoints[tpIdx];
      const prevTp = trackpoints[Math.max(0, tpIdx - 1)];
      if (tp && prevTp && tp.elevationM !== undefined && prevTp.elevationM !== undefined) {
        const dEle = tp.elevationM - prevTp.elevationM;
        localGradeBoost = Math.max(-4, Math.min(10, dEle * 1.4));
      }
      if (tp?.smoothedPaceSecPerKm && activity.avgPaceSecPerKm > 0) {
        localSpeedBoost = Math.max(
          -6,
          Math.min(10, (activity.avgPaceSecPerKm - tp.smoothedPaceSecPerKm) * 0.25),
        );
      }
    }

    // Physiological warmup curve (first 12%) + mild cardiac drift (+8 bpm) + interval wave
    const warmupRamp = progress < 0.12 ? -18 * (1 - progress / 0.12) : 0;
    const cardiacDrift = progress * 8.5;
    const wave = Math.sin(progress * Math.PI * 8) * 3.5;

    const hrBpm = Math.round(
      Math.max(
        restingHr + 35,
        Math.min(maxHr - 2, targetBaseHr + warmupRamp + cardiacDrift + localGradeBoost + localSpeedBoost + wave),
      ),
    );
    const cadenceSpm = Math.round(
      Math.max(164, Math.min(196, baseCadence + Math.cos(progress * Math.PI * 6) * 2.5 + localSpeedBoost * 0.3)),
    );

    samples.push({
      timestampMs: phoneTimeMs + simulatedClockShiftMs,
      hrBpm,
      cadenceSpm,
    });
  }

  return samples;
}

export function WatchHrMergeModal({
  visible,
  activity,
  onClose,
  onMerged,
}: WatchHrMergeModalProps): React.ReactElement | null {
  const { profile, unitSystem, locale, theme, t, mergeActivitySensors } = useApp();
  const { colors, surface, typography } = theme;

  const [preview, setPreview] = useState<PreviewBundle | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pastedXml, setPastedXml] = useState('');

  useEffect(() => {
    if (!visible) {
      setPreview(null);
      setErrorMsg(null);
      setIsProcessing(false);
      setIsCommitting(false);
      setShowPasteBox(false);
      setPastedXml('');
    }
  }, [visible, activity?.id]);

  if (!activity) return null;

  const restingHr = profile.restingHr ?? 50;
  const maxHr = profile.maxHr ?? 190;

  const buildPreviewFromInput = (
    sensorInput: ActivityRecord | ReadonlyArray<WatchSensorSample>,
    sourceLabel: string,
    hrSource: HrMergeSource,
  ) => {
    const mergeResult = mergeWatchSensorsIntoActivity(activity, sensorInput, {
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
        ? Math.round(computeTrimp(activity.movingSec || activity.elapsedSec, avgHr, restingHr, maxHr) * 10) / 10
        : 0;

    setErrorMsg(null);
    setPreview({
      sourceLabel,
      hrSource,
      mergeResult,
      computedTrimp: trimp,
    });
  };

  const handleRunDemoOpticalHrMerge = () => {
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const samples = buildDemoOpticalHrSamples(activity, restingHr, maxHr);
      buildPreviewFromInput(
        samples,
        locale === 'zh-CN'
          ? '光学心率与步频传感器 (.fit 模拟流)'
          : 'Optical HR & Cadence Sensor (.fit Demo Stream)',
        'fit_merge',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePickSensorFile = async () => {
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: true,
      });

      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        setIsProcessing(false);
        return;
      }

      const assets = picked.assets.filter(Boolean);
      if (assets.length === 0) {
        setIsProcessing(false);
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
            ignoreFitCrc: false,
          });
          parsedList.push(parsed);
        } catch (err) {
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

      if (parsedList.length === 1) {
        const first = parsedList[0]!;
        buildPreviewFromInput(first.activity, first.fileName, first.hrMergeSource);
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
        buildPreviewFromInput(combinedSamples, sourceLabel, parsedList[0]!.hrMergeSource);
        return;
      }

      // Fallback when all selected files are summary-only (e.g. treadmill/flat-HR TCX)
      const targetStartMs = Date.parse(activity.startedAt);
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

      buildPreviewFromInput(bestSummary.activity, sourceLabel, bestSummary.hrMergeSource);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : locale === 'zh-CN'
            ? '文件解析失败，请确认格式为 .gpx / .fit / .tcx。'
            : 'Failed to parse file. Please select a valid .gpx, .fit, or .tcx sensor export.',
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleParsePastedXml = () => {
    const raw = pastedXml.trim();
    if (!raw) {
      setErrorMsg(locale === 'zh-CN' ? '请先粘贴 .gpx 或 .tcx 内容' : 'Paste .gpx or .tcx XML first.');
      return;
    }
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const isTcx = /<TrainingCenterDatabase\b|<Trackpoint\b/i.test(raw);
      const parsed = isTcx ? parseTcxActivity(raw) : parseGpxActivity(raw);
      buildPreviewFromInput(
        parsed,
        isTcx ? 'Pasted .tcx Sensor XML' : 'Pasted .gpx Sensor XML',
        isTcx ? 'tcx_merge' : 'gpx_merge',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCommitMerge = async () => {
    if (!preview) return;
    setIsCommitting(true);
    try {
      const mergedAct = preview.mergeResult.activity;
      const updated = await mergeActivitySensors(activity.id, {
        hrSource: preview.hrSource,
        avgHr: mergedAct.avgHr,
        maxHr: mergedAct.maxHr,
        avgCadenceSpm: mergedAct.avgCadenceSpm,
        computedTrimp: preview.computedTrimp > 0 ? preview.computedTrimp : mergedAct.computedTrimp,
        trackpoints: mergedAct.trackpoints,
        laps: mergedAct.laps,
      });
      if (updated) {
        onMerged?.(updated);
      }
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCommitting(false);
    }
  };

  const formatOffset = (sec: number): string => {
    if (sec === 0) return locale === 'zh-CN' ? '0s（已精准对齐）' : '0s (Synced)';
    return `${sec > 0 ? '+' : ''}${sec}s`;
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
            <Text style={[typography.body, { color: colors.textSecondary }]}>
              {t('stats.watchHrMergeDesc')}
            </Text>

            {/* Primary Source Actions */}
            <View style={styles.actionsStack}>
              {/* 1-Tap Demo .fit Optical HR Stream */}
              <Pressable
                onPress={handleRunDemoOpticalHrMerge}
                disabled={isProcessing}
                style={({ pressed }) => [
                  styles.demoBtn,
                  {
                    backgroundColor: pressed ? colors.accentPressed : colors.accent,
                    borderRadius: surface.buttonRadius,
                    opacity: isProcessing ? 0.65 : 1,
                  },
                ]}
              >
                <Ionicons name="heart-circle-outline" size={20} color={colors.accentText} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[typography.bodyStrong, { color: colors.accentText }]}>
                    {locale === 'zh-CN'
                      ? '演示：模拟融合 .fit 心率与步频流'
                      : 'Demo: Simulate .fit Optical HR Stream'}
                  </Text>
                  <Text
                    style={[
                      typography.micro,
                      { color: colors.accentText, opacity: 0.82 },
                    ]}
                  >
                    {locale === 'zh-CN'
                      ? '生成时间戳对齐的心率/步频样本并通过真实传感器融合引擎回填'
                      : 'Generates timestamp-aligned HR & cadence via real sensor merge engine'}
                  </Text>
                </View>
              </Pressable>

              {/* Pick Local .GPX / .FIT / .TCX File */}
              <View style={styles.secondaryActionRow}>
                <Pressable
                  onPress={() => void handlePickSensorFile()}
                  disabled={isProcessing}
                  style={({ pressed }) => [
                    surface.subtleWellStyle,
                    styles.filePickBtn,
                    {
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.8 : 1,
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
                  onPress={() => setShowPasteBox((prev) => !prev)}
                  style={[
                    surface.subtleWellStyle,
                    styles.pasteToggleBtn,
                    {
                      borderRadius: surface.buttonRadius,
                      backgroundColor: showPasteBox
                        ? colors.skySoft
                        : surface.subtleWellStyle.backgroundColor,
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
                  onPress={handleParsePastedXml}
                  style={[
                    styles.parseBtn,
                    {
                      backgroundColor: colors.sky,
                      borderRadius: surface.buttonRadius,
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

                {/* Alignment Diagnostics Ledger */}
                <View
                  style={[
                    styles.previewLedgerRow,
                    {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <View style={styles.previewLedgerCol}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {locale === 'zh-CN' ? '匹配轨迹点' : 'MATCHED POINTS'}
                    </Text>
                    <Text style={[typography.monoStrong, { color: colors.emerald }]}>
                      {preview.mergeResult.matchedHrPoints} / {preview.mergeResult.totalTrackpoints}{' '}
                      ({Math.round(preview.mergeResult.coverageRatio * 100)}%)
                    </Text>
                  </View>

                  <View style={[styles.previewVerticalRule, { backgroundColor: colors.border }]} />

                  <View style={styles.previewLedgerCol}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {locale === 'zh-CN' ? '时钟偏移对齐' : 'CLOCK OFFSET'}
                    </Text>
                    <Text style={[typography.monoStrong, { color: colors.sky }]}>
                      {formatOffset(preview.mergeResult.detectedOffsetSec)}
                    </Text>
                  </View>
                </View>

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
                  disabled={isCommitting}
                  onPress={() => void handleCommitMerge()}
                  style={({ pressed }) => [
                    styles.commitBtn,
                    {
                      backgroundColor: pressed ? colors.success : colors.emerald,
                      borderRadius: surface.buttonRadius,
                      opacity: isCommitting ? 0.65 : 1,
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
                        ? '确认写入本次跑步记录并更新 TRIMP'
                        : 'Confirm & Commit HR into Run'}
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
