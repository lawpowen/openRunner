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
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import {
  computeTrimp,
  formatDistance,
  formatPace,
  mergeWatchSensorsIntoActivity,
  parseFitActivity,
  parseGpxActivity,
  parseTcxActivity,
  type ActivityRecord,
  type HrMergeSource,
  type SensorMergeResult,
  type WatchSensorSample,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { decodeBase64ToBytes, formatHrSourceLabel } from './statsHelpers';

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
 * Builds a realistic Xiaomi Watch / Mi Fitness optical HR & cadence telemetry stream
 * covering the activity's [startedAt, endedAt] window with a simulated +3s watch clock drift
 * so the real `mergeWatchSensorsIntoActivity` auto-offset detector & linear interpolator
 * are exercised end-to-end.
 */
function buildDemoXiaomiWatchSamples(
  activity: ActivityRecord,
  restingHr: number,
  maxHr: number,
): WatchSensorSample[] {
  const startMs = Date.parse(activity.startedAt);
  const endMs = Date.parse(activity.endedAt);
  const totalMs = Math.max(60_000, endMs - startMs);
  const simulatedClockShiftMs = -3000; // Watch clock lags phone by 3s -> auto-detector yields +3s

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
    watchInput: ActivityRecord | ReadonlyArray<WatchSensorSample>,
    sourceLabel: string,
    hrSource: HrMergeSource,
  ) => {
    const mergeResult = mergeWatchSensorsIntoActivity(activity, watchInput, {
      source: hrSource,
      autoDetectOffset: true,
      maxOffsetSearchSec: 60,
      maxDriftSec: 15,
      overwriteExisting: true,
    });

    if (mergeResult.matchedHrPoints === 0 && !mergeResult.activity.avgHr) {
      setErrorMsg(
        locale === 'zh-CN'
          ? '未能匹配到重叠时间段的心率样本，请确认手表文件对应本次跑步时间。'
          : 'No overlapping heart-rate timestamps matched this activity window. Verify the watch file matches this run.',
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

  const handleRunDemoXiaomiMerge = () => {
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const samples = buildDemoXiaomiWatchSamples(activity, restingHr, maxHr);
      buildPreviewFromInput(
        samples,
        locale === 'zh-CN'
          ? '小米手表 S3 / 小米运动健康 (模拟心率流)'
          : 'Xiaomi Watch S3 / Mi Fitness (Demo Stream)',
        'fit_merge',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePickWatchFile = async () => {
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        setIsProcessing(false);
        return;
      }

      const asset = picked.assets[0];
      if (!asset) {
        setIsProcessing(false);
        return;
      }

      const lowerName = (asset.name || '').toLowerCase();
      const isFit = lowerName.endsWith('.fit');
      const isTcx = lowerName.endsWith('.tcx');

      let parsedWatchActivity: ActivityRecord;
      let hrSource: HrMergeSource;

      if (isFit) {
        let bytes: Uint8Array;
        if (Platform.OS === 'web') {
          if (asset.file) {
            bytes = new Uint8Array(await asset.file.arrayBuffer());
          } else if (asset.base64) {
            bytes = decodeBase64ToBytes(asset.base64);
          } else {
            const resp = await fetch(asset.uri);
            bytes = new Uint8Array(await resp.arrayBuffer());
          }
        } else {
          const nativeFile = new ExpoFile(asset.uri);
          bytes = await nativeFile.bytes();
        }
        parsedWatchActivity = parseFitActivity(bytes, { ignoreCrc: false });
        hrSource = 'fit_merge';
      } else {
        let text: string;
        if (Platform.OS === 'web') {
          if (asset.file) {
            text = await asset.file.text();
          } else if (asset.base64) {
            const bytes = decodeBase64ToBytes(asset.base64);
            text = new TextDecoder().decode(bytes);
          } else {
            const resp = await fetch(asset.uri);
            text = await resp.text();
          }
        } else {
          const nativeFile = new ExpoFile(asset.uri);
          text = await nativeFile.text();
        }

        if (isTcx || /<TrainingCenterDatabase\b/i.test(text)) {
          parsedWatchActivity = parseTcxActivity(text);
          hrSource = 'tcx_merge';
        } else {
          parsedWatchActivity = parseGpxActivity(text);
          hrSource = 'gpx_merge';
        }
      }

      buildPreviewFromInput(parsedWatchActivity, asset.name || 'Watch Export', hrSource);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : locale === 'zh-CN'
            ? '文件解析失败，请确认格式为 GPX / TCX / FIT。'
            : 'Failed to parse file. Please select a valid .gpx, .tcx, or .fit watch export.',
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleParsePastedXml = () => {
    const raw = pastedXml.trim();
    if (!raw) {
      setErrorMsg(locale === 'zh-CN' ? '请先粘贴 GPX 或 TCX 内容' : 'Paste GPX or TCX XML first.');
      return;
    }
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const isTcx = /<TrainingCenterDatabase\b|<Trackpoint\b/i.test(raw);
      const parsed = isTcx ? parseTcxActivity(raw) : parseGpxActivity(raw);
      buildPreviewFromInput(
        parsed,
        isTcx ? 'Pasted TCX Watch XML' : 'Pasted GPX Watch XML',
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
      <View style={[styles.backdrop, { backgroundColor: theme.colors.overlay }]}>
        <View
          style={[
            styles.sheet,
            theme.shadows.elevated,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.borderStrong,
              borderRadius: theme.radius.xl,
            },
          ]}
        >
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={styles.titleLine}>
                <Ionicons name="watch-outline" size={20} color={theme.colors.amber} />
                <Text style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
                  {t('stats.watchHrMergeTitle')}
                </Text>
              </View>
              <Text numberOfLines={1} style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                {activity.title || 'Run'} · {formatDistance(activity.distanceMeters, unitSystem, 2)} ·{' '}
                {formatPace(activity.avgPaceSecPerKm, unitSystem)}
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={22} color={theme.colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Text style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
              {t('stats.watchHrMergeDesc')}
            </Text>

            {/* Primary Source Actions */}
            <View style={styles.actionsStack}>
              {/* 1-Tap Demo Xiaomi Watch HR Stream */}
              <Pressable
                onPress={handleRunDemoXiaomiMerge}
                disabled={isProcessing}
                style={({ pressed }) => [
                  styles.demoBtn,
                  {
                    backgroundColor: pressed ? theme.colors.accentPressed : theme.colors.accent,
                    opacity: isProcessing ? 0.65 : 1,
                  },
                ]}
              >
                <Ionicons name="heart-circle-outline" size={20} color="#FFFFFF" />
                <View style={{ flex: 1 }}>
                  <Text style={[theme.typography.bodyStrong, { color: '#FFFFFF' }]}>
                    {locale === 'zh-CN'
                      ? '演示：合并小米手表心率与步频流'
                      : 'Demo: Merge Xiaomi Watch HR Stream'}
                  </Text>
                  <Text style={[theme.typography.micro, { color: 'rgba(255,255,255,0.84)' }]}>
                    {locale === 'zh-CN'
                      ? '生成时间戳对齐的心率/步频样本并通过真实传感器合并引擎回填'
                      : 'Generates timestamp-aligned HR & cadence via real mergeWatchSensorsIntoActivity'}
                  </Text>
                </View>
              </Pressable>

              {/* Pick Local .FIT / .TCX / .GPX File */}
              <View style={styles.secondaryActionRow}>
                <Pressable
                  onPress={() => void handlePickWatchFile()}
                  disabled={isProcessing}
                  style={[
                    styles.filePickBtn,
                    {
                      backgroundColor: theme.colors.surfaceElevated,
                      borderColor: theme.colors.borderStrong,
                    },
                  ]}
                >
                  <Ionicons name="document-attach-outline" size={18} color={theme.colors.sky} />
                  <Text style={[theme.typography.bodyStrong, { color: theme.colors.textPrimary }]}>
                    {locale === 'zh-CN' ? '导入 .FIT / .TCX / .GPX' : 'Pick .FIT / .TCX / .GPX'}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => setShowPasteBox((prev) => !prev)}
                  style={[
                    styles.pasteToggleBtn,
                    {
                      backgroundColor: showPasteBox
                        ? theme.colors.skySoft
                        : theme.colors.surfaceMuted,
                      borderColor: showPasteBox ? theme.colors.sky : theme.colors.border,
                    },
                  ]}
                >
                  <Ionicons name="code-slash-outline" size={16} color={theme.colors.sky} />
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.sky }]}>
                    XML
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* Optional Paste GPX/TCX Box */}
            {showPasteBox && (
              <View
                style={[
                  styles.pasteCard,
                  { backgroundColor: theme.colors.surfaceMuted, borderColor: theme.colors.border },
                ]}
              >
                <Text style={[theme.typography.captionStrong, { color: theme.colors.textSecondary }]}>
                  {locale === 'zh-CN' ? '粘贴手表 GPX / TCX XML 内容' : 'Paste Watch GPX / TCX XML'}
                </Text>
                <TextInput
                  multiline
                  numberOfLines={4}
                  value={pastedXml}
                  onChangeText={setPastedXml}
                  placeholder="<gpx ...> or <TrainingCenterDatabase ...>"
                  placeholderTextColor={theme.colors.textMuted}
                  style={[
                    styles.xmlInput,
                    theme.typography.mono,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: theme.colors.borderStrong,
                      color: theme.colors.textPrimary,
                    },
                  ]}
                />
                <Pressable
                  onPress={handleParsePastedXml}
                  style={[styles.parseBtn, { backgroundColor: theme.colors.sky }]}
                >
                  <Text style={[theme.typography.captionStrong, { color: '#FFFFFF' }]}>
                    {locale === 'zh-CN' ? '解析并预览对齐结果' : 'Parse & Preview Alignment'}
                  </Text>
                </Pressable>
              </View>
            )}

            {isProcessing && (
              <View style={styles.loadingRow}>
                <ActivityIndicator color={theme.colors.accent} />
                <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                  {t('common.loading')}
                </Text>
              </View>
            )}

            {errorMsg && (
              <View
                style={[
                  styles.errorBox,
                  { backgroundColor: theme.colors.dangerSoft, borderColor: theme.colors.danger },
                ]}
              >
                <Ionicons name="alert-circle-outline" size={18} color={theme.colors.danger} />
                <Text style={[theme.typography.caption, { color: theme.colors.danger, flex: 1 }]}>
                  {errorMsg}
                </Text>
              </View>
            )}

            {/* Live Merge Alignment Preview */}
            {preview && (
              <View
                style={[
                  styles.previewCard,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: theme.colors.emerald,
                  },
                ]}
              >
                <View style={styles.previewHeader}>
                  <View style={[styles.previewBadge, { backgroundColor: theme.colors.emeraldSoft }]}>
                    <Ionicons name="checkmark-circle" size={14} color={theme.colors.emerald} />
                    <Text style={[theme.typography.captionStrong, { color: theme.colors.emerald }]}>
                      {locale === 'zh-CN' ? '时间戳对齐成功' : 'Timestamp Alignment Ready'}
                    </Text>
                  </View>
                  <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                    {formatHrSourceLabel(preview.hrSource, locale)}
                  </Text>
                </View>

                <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
                  {preview.sourceLabel}
                </Text>

                {/* Alignment Diagnostics */}
                <View style={styles.diagGrid}>
                  <View
                    style={[
                      styles.diagBox,
                      { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                    ]}
                  >
                    <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                      {locale === 'zh-CN' ? '匹配轨迹点' : 'MATCHED POINTS'}
                    </Text>
                    <Text style={[theme.typography.monoStrong, { color: theme.colors.emerald }]}>
                      {preview.mergeResult.matchedHrPoints} / {preview.mergeResult.totalTrackpoints}{' '}
                      ({Math.round(preview.mergeResult.coverageRatio * 100)}%)
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.diagBox,
                      { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                    ]}
                  >
                    <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                      {locale === 'zh-CN' ? '手表时钟偏移' : 'CLOCK OFFSET'}
                    </Text>
                    <Text style={[theme.typography.monoStrong, { color: theme.colors.sky }]}>
                      {formatOffset(preview.mergeResult.detectedOffsetSec)}
                    </Text>
                  </View>
                </View>

                {/* Before -> After Telemetry Metrics */}
                <View style={styles.metricsCompareGrid}>
                  <View
                    style={[
                      styles.metricPill,
                      { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                    ]}
                  >
                    <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                      AVG HR
                    </Text>
                    <Text style={[theme.typography.h3, { color: theme.colors.danger }]}>
                      {preview.mergeResult.activity.avgHr ?? '--'} {t('common.bpm')}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.metricPill,
                      { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                    ]}
                  >
                    <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                      MAX HR
                    </Text>
                    <Text style={[theme.typography.h3, { color: theme.colors.textPrimary }]}>
                      {preview.mergeResult.activity.maxHr ?? '--'} {t('common.bpm')}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.metricPill,
                      { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                    ]}
                  >
                    <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                      {t('common.cadence').toUpperCase()}
                    </Text>
                    <Text style={[theme.typography.h3, { color: theme.colors.sky }]}>
                      {preview.mergeResult.activity.avgCadenceSpm ?? '--'} {t('common.spm')}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.metricPill,
                      { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                    ]}
                  >
                    <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                      TRIMP LOAD
                    </Text>
                    <Text style={[theme.typography.h3, { color: theme.colors.emerald }]}>
                      {preview.computedTrimp > 0 ? preview.computedTrimp.toFixed(1) : '--'}
                    </Text>
                  </View>
                </View>

                <Pressable
                  disabled={isCommitting}
                  onPress={() => void handleCommitMerge()}
                  style={({ pressed }) => [
                    styles.commitBtn,
                    {
                      backgroundColor: pressed ? theme.colors.success : theme.colors.emerald,
                      opacity: isCommitting ? 0.65 : 1,
                    },
                  ]}
                >
                  <Ionicons name="checkmark-done" size={18} color="#FFFFFF" />
                  <Text style={[theme.typography.bodyStrong, { color: '#FFFFFF' }]}>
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
      </View>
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
    borderWidth: 1,
    maxHeight: '88%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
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
    borderRadius: 14,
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
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  pasteToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  pasteCard: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  xmlInput: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    minHeight: 84,
    textAlignVertical: 'top',
  },
  parseBtn: {
    paddingVertical: 10,
    borderRadius: 10,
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
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  previewCard: {
    borderWidth: 1.5,
    borderRadius: 16,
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
    borderRadius: 9999,
  },
  diagGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  diagBox: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    gap: 3,
  },
  metricsCompareGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  metricPill: {
    width: '48.2%',
    flexGrow: 1,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    gap: 2,
  },
  commitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    paddingHorizontal: 16,
    borderRadius: 12,
  },
});
