import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  computeRtss,
  computeShoeMileageStats,
  computeTrimp,
  distanceUnitLabel,
  estimateThresholdPaceFromVdot,
  formatDistance,
  formatDuration,
  formatPace,
  kmToMeters,
  metersToKm,
  metersToMiles,
  milesToMeters,
  reconcileLapsWithActivity,
  type ActivityDistanceAudit,
  type ActivityRecord,
  type BestEffortCandidate,
  type HrMergeSource,
  type LapSplit,
  type PersonalRecord,
  type PlannedWorkout,
  type PrEvaluationResult,
  type TrackPoint,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import { InfoTipButton } from '../common/InfoTipButton';
import type { ThemeColors } from '../../theme/tokens';
import type { RunExecutionMode } from './StepProgressPanel';

export interface CompletedRunDraft {
  mode: RunExecutionMode;
  defaultTitle: string;
  startedAt: string;
  endedAt: string;
  elapsedSec: number;
  movingSec: number;
  distanceMeters: number;
  avgPaceSecPerKm: number;
  avgGapSecPerKm?: number;
  elevationGainMeters: number;
  elevationLossMeters: number;
  avgHr?: number;
  maxHr?: number;
  avgCadenceSpm?: number;
  hrSource?: HrMergeSource;
  laps: LapSplit[];
  trackpoints: TrackPoint[];
  linkedWorkout?: PlannedWorkout;
  linkedPlanId?: string;
  initialShoeId?: string;
  bestEfforts: BestEffortCandidate[];
  prEvaluation: PrEvaluationResult;
  /** Distance provenance (live smoother vs RTS-reconstructed) for outdoor GPS runs */
  distanceAudit?: ActivityDistanceAudit;
  /** True when the run came from the built-in simulator rather than real sensors */
  isSimulated?: boolean;
}

export interface PostRunSummaryModalProps {
  visible: boolean;
  draft: CompletedRunDraft | null;
  onSavedAndDone: () => void;
  onSavedAndViewStats: (activityId: string) => void;
  onDiscard: () => void;
}

const RPE_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

function getRpeColor(level: number, colors: ThemeColors): string {
  if (level <= 3) return colors.emerald;
  if (level <= 5) return colors.sky;
  if (level <= 7) return colors.amber;
  if (level <= 8) return colors.accent;
  return colors.danger;
}

function getRpeDescription(level: number, locale: 'en' | 'zh-CN'): string {
  if (locale === 'zh-CN') {
    if (level <= 2) return '非常轻松 · 恢复慢跑';
    if (level <= 4) return '轻松舒适 · 可顺畅对话';
    if (level <= 6) return '中等强度 · 稳定呼吸';
    if (level <= 8) return '高强度 · 阈值/间歇发力';
    return '极限输出 · 全力冲刺';
  }
  if (level <= 2) return 'Very Easy · Recovery flush';
  if (level <= 4) return 'Easy · Conversational effort';
  if (level <= 6) return 'Moderate · Steady aerobic work';
  if (level <= 8) return 'Hard · Threshold / Interval effort';
  return 'Maximal · All-out race effort';
}

export function PostRunSummaryModal({
  visible,
  draft,
  onSavedAndDone,
  onSavedAndViewStats,
  onDiscard,
}: PostRunSummaryModalProps): React.ReactElement {
  const {
    profile,
    activities,
    shoes,
    unitSystem,
    locale,
    theme,
    t,
    saveActivity,
    updateWorkoutStatus,
    upsertPr,
    updateProfile,
  } = useCoreApp();
  const { colors, surface, spacing, typography, shadows, skinId } = theme;
  const insets = useSafeAreaInsets();
  const topSafePad =
    Platform.OS === 'android'
      ? Math.max(insets.top, StatusBar.currentHeight ?? 0)
      : insets.top;
  const isZine = skinId === 'zine';
  const dividerWidth = isZine ? 1.5 : StyleSheet.hairlineWidth;

  const activeShoes = useMemo(() => shoes.filter((s) => !s.isRetired), [shoes]);

  const [title, setTitle] = useState('');
  const [rpe, setRpe] = useState<number>(6);
  const [notes, setNotes] = useState('');
  const [selectedShoeId, setSelectedShoeId] = useState<string | undefined>(undefined);
  const [treadmillDistInput, setTreadmillDistInput] = useState('');
  const [initialAnchorVdot, setInitialAnchorVdot] = useState<number>(profile.fitnessVdot);
  const [anchorChoice, setAnchorChoice] = useState<'pending' | 'kept' | 'updated'>('pending');
  const [isUpdatingAnchor, setIsUpdatingAnchor] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedActivityId, setSavedActivityId] = useState<string | null>(null);
  const [showLaps, setShowLaps] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const lastInitializedDraftRef = useRef<CompletedRunDraft | null>(null);

  useEffect(() => {
    if (!draft) {
      lastInitializedDraftRef.current = null;
      return;
    }
    if (lastInitializedDraftRef.current === draft) return;
    lastInitializedDraftRef.current = draft;

    setTitle(draft.defaultTitle);
    setRpe(
      draft.linkedWorkout?.type === 'recovery' || draft.linkedWorkout?.type === 'easy'
        ? 4
        : draft.linkedWorkout?.type === 'interval' ||
            draft.linkedWorkout?.type === 'repetition' ||
            draft.linkedWorkout?.type === 'race'
          ? 8
          : 6,
    );
    setNotes('');
    setSelectedShoeId(draft.initialShoeId ?? activeShoes[0]?.id);
    const initDistUnits =
      unitSystem === 'imperial'
        ? metersToMiles(draft.distanceMeters)
        : metersToKm(draft.distanceMeters);
    setTreadmillDistInput(initDistUnits > 0 ? initDistUnits.toFixed(2) : '');
    setInitialAnchorVdot(profile.fitnessVdot);
    setAnchorChoice('pending');
    setIsUpdatingAnchor(false);
    setIsSaving(false);
    setSavedActivityId(null);
    setShowLaps(false);
    setConfirmDiscard(false);
    setSaveError(null);
  }, [draft, activeShoes, unitSystem, profile.fitnessVdot]);

  const isTreadmill = draft?.mode === 'treadmill';
  const isSimulated =
    Boolean(draft?.isSimulated) || draft?.mode === 'sim_hills' || draft?.mode === 'sim_track';

  const effectiveDistanceMeters = useMemo(() => {
    if (!draft) return 0;
    if (!isTreadmill) return draft.distanceMeters;
    const parsed = Number.parseFloat(treadmillDistInput.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed < 0) return draft.distanceMeters;
    return Math.round(unitSystem === 'imperial' ? milesToMeters(parsed) : kmToMeters(parsed));
  }, [draft, isTreadmill, treadmillDistInput, unitSystem]);

  const effectiveAvgPaceSecPerKm = useMemo(() => {
    if (!draft) return 0;
    if (effectiveDistanceMeters > 10 && draft.movingSec > 0) {
      return Math.round((draft.movingSec / effectiveDistanceMeters) * 1000);
    }
    return draft.avgPaceSecPerKm;
  }, [draft, effectiveDistanceMeters]);

  const thresholdPaceSecPerKm = useMemo(
    () => profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot),
    [profile.thresholdPaceSecPerKm, profile.fitnessVdot],
  );

  const computedRtss = useMemo(() => {
    if (!draft) return 0;
    const paceForLoad = draft.avgGapSecPerKm ?? effectiveAvgPaceSecPerKm;
    if (paceForLoad <= 0 || draft.movingSec <= 0) return 0;
    return Math.round(computeRtss(draft.movingSec, paceForLoad, thresholdPaceSecPerKm) * 10) / 10;
  }, [draft, effectiveAvgPaceSecPerKm, thresholdPaceSecPerKm]);

  const previewLaps = useMemo(() => {
    if (!draft) return [];
    return reconcileLapsWithActivity(
      draft.laps,
      isTreadmill ? undefined : draft.trackpoints,
      Math.round(effectiveDistanceMeters),
      Math.round(draft.movingSec),
    );
  }, [draft, isTreadmill, effectiveDistanceMeters]);

  const handleUpdateAnchor = async () => {
    if (!draft?.prEvaluation.suggestedVdot) return;
    setIsUpdatingAnchor(true);
    try {
      const nextVdot = draft.prEvaluation.suggestedVdot;
      await updateProfile({
        fitnessVdot: nextVdot,
        thresholdPaceSecPerKm: estimateThresholdPaceFromVdot(nextVdot),
      });
      setAnchorChoice('updated');
    } finally {
      setIsUpdatingAnchor(false);
    }
  };

  const persistRun = async (): Promise<ActivityRecord | null> => {
    if (!draft) return null;
    if (savedActivityId) {
      return null;
    }
    setIsSaving(true);
    setSaveError(null);
    try {
      const cadenceSamples = draft.trackpoints
        .map((tp) => tp.cadenceSpm)
        .filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c >= 60 && c <= 240);
      const computedAvgCadenceSpm =
        draft.avgCadenceSpm && draft.avgCadenceSpm >= 60 && draft.avgCadenceSpm <= 240
          ? Math.round(draft.avgCadenceSpm)
          : cadenceSamples.length > 0
            ? Math.round(cadenceSamples.reduce((acc, c) => acc + c, 0) / cadenceSamples.length)
            : undefined;

      const hrSamples = draft.trackpoints
        .map((tp) => tp.hrBpm)
        .filter((h): h is number => typeof h === 'number' && Number.isFinite(h) && h >= 35 && h <= 240);
      const resolvedAvgHr =
        draft.avgHr && draft.avgHr > 0
          ? Math.round(draft.avgHr)
          : hrSamples.length > 0
            ? Math.round(hrSamples.reduce((acc, h) => acc + h, 0) / hrSamples.length)
            : undefined;
      const resolvedMaxHr =
        draft.maxHr && draft.maxHr > 0
          ? Math.round(draft.maxHr)
          : hrSamples.length > 0
            ? Math.round(Math.max(...hrSamples))
            : resolvedAvgHr;
      const resolvedHrSource: HrMergeSource | undefined =
        draft.hrSource ?? (hrSamples.length > 0 ? 'ble_hr' : undefined);
      const resolvedTrimp =
        resolvedAvgHr !== undefined && draft.movingSec > 0
          ? Math.round(
              computeTrimp(
                draft.movingSec,
                resolvedAvgHr,
                profile.restingHr ?? 50,
                profile.maxHr ?? 190,
                profile.gender === 'female'
                  ? 'female'
                  : profile.gender === 'male'
                    ? 'male'
                    : 'unspecified',
              ) * 10,
            ) / 10
          : undefined;

      const activityId = `act-${Date.now()}`;
      const record: ActivityRecord = {
        id: activityId,
        plannedWorkoutId: isSimulated ? undefined : draft.linkedWorkout?.id,
        shoeId: isSimulated ? undefined : selectedShoeId,
        source: isTreadmill ? 'treadmill' : 'phone_gps',
        hrSource: resolvedHrSource,
        title: title.trim() || draft.defaultTitle,
        startedAt: draft.startedAt,
        endedAt: draft.endedAt,
        elapsedSec: Math.round(draft.elapsedSec),
        movingSec: Math.round(draft.movingSec),
        distanceMeters: Math.round(effectiveDistanceMeters),
        avgPaceSecPerKm: effectiveAvgPaceSecPerKm,
        avgGapSecPerKm: !isTreadmill ? draft.avgGapSecPerKm : undefined,
        avgHr: resolvedAvgHr,
        maxHr: resolvedMaxHr,
        avgCadenceSpm: computedAvgCadenceSpm,
        elevationGainMeters: Math.round(draft.elevationGainMeters),
        elevationLossMeters: Math.round(draft.elevationLossMeters),
        rpe,
        computedRtss,
        computedTrimp: resolvedTrimp && resolvedTrimp > 0 ? resolvedTrimp : undefined,
        laps: previewLaps,
        trackpoints: !isTreadmill && draft.trackpoints.length > 0 ? draft.trackpoints : undefined,
        notes: notes.trim() || undefined,
        distanceAudit: !isTreadmill ? draft.distanceAudit : undefined,
        isSimulated: isSimulated ? true : undefined,
      };

      const saved = await saveActivity(record);

      if (!isSimulated && draft.linkedPlanId && draft.linkedWorkout) {
        await updateWorkoutStatus(
          draft.linkedPlanId,
          draft.linkedWorkout.id,
          'completed',
          saved.id,
        );
      }

      if (!isTreadmill && !isSimulated && draft.prEvaluation.newPrs.length > 0) {
        for (const candidate of draft.prEvaluation.newPrs) {
          const newPr: PersonalRecord = {
            id: `pr-${candidate.distanceCategory.toLowerCase()}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            distanceCategory: candidate.distanceCategory,
            distanceMeters: candidate.distanceMeters,
            durationSec: Math.round(candidate.durationSec),
            avgPaceSecPerKm: Math.round(candidate.avgPaceSecPerKm),
            estimatedVdot: Math.round(candidate.estimatedVdot * 10) / 10,
            achievedAt: draft.startedAt,
            source: 'gps_auto',
            activityId: saved.id,
            isAllTimeBest: true,
          };
          await upsertPr(newPr);
        }
      }

      setSavedActivityId(saved.id);
      return saved;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveOnly = async () => {
    await persistRun();
  };

  const handleSaveAndView = async () => {
    if (savedActivityId) {
      onSavedAndViewStats(savedActivityId);
      return;
    }
    const saved = await persistRun();
    if (saved) {
      onSavedAndViewStats(saved.id);
    }
  };

  if (!draft) {
    return <Modal visible={false} transparent animationType="none" />;
  }

  const newPrs = isSimulated ? [] : draft.prEvaluation.newPrs;
  const primaryNewPr = newPrs[0];
  const hasPausedGap = Math.abs(draft.elapsedSec - draft.movingSec) >= 2;
  const prBadgeFg = isZine ? colors.textPrimary : colors.amber;
  const activeRpeColor = getRpeColor(rpe, colors);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (savedActivityId) {
          onSavedAndDone();
        }
      }}
    >
      <KeyboardSafeView isModal style={[styles.root, { backgroundColor: colors.bg }]}>
        {/* Top Modal Header */}
        <View
          style={[
            styles.modalHeader,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
              borderBottomWidth: dividerWidth,
              paddingHorizontal: spacing.lg,
              paddingTop: topSafePad + spacing.md,
              paddingBottom: spacing.md,
            },
          ]}
        >
          <View style={styles.headerTitleCluster}>
            <View
              style={[
                styles.headerIconBadge,
                {
                  backgroundColor: newPrs.length > 0 ? colors.amberSoft : colors.emeraldSoft,
                  borderRadius: surface.pillRadius,
                },
              ]}
            >
              <Ionicons
                name={newPrs.length > 0 ? 'trophy' : 'checkmark-done'}
                size={19}
                color={newPrs.length > 0 ? prBadgeFg : colors.emerald}
              />
            </View>
            <View>
              <Text style={[typography.h2, { color: colors.textPrimary }]}>
                {newPrs.length > 0
                  ? locale === 'zh-CN'
                    ? '刷新个人最佳成绩!'
                    : 'New Personal Record!'
                  : t('run.summaryTitle')}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary }]}>
                {isTreadmill
                  ? t('run.treadmillMode')
                  : draft.linkedWorkout
                    ? `${t(`workoutType.${draft.linkedWorkout.type}`)} · ${t('run.structuredRun')}`
                    : t('run.freeRun')}
              </Text>
            </View>
          </View>

          {savedActivityId && (
            <Pressable onPress={onSavedAndDone} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </Pressable>
          )}
        </View>

        <ScrollView
          contentContainerStyle={[styles.scrollContent, { padding: spacing.lg, gap: spacing.lg }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        >
          {isSimulated && (
            <View
              style={[
                surface.subtleWellStyle,
                {
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.sm,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.sm,
                },
              ]}
            >
              <Ionicons name="shield-checkmark-outline" size={16} color={colors.amber} />
              <Text style={[typography.caption, { color: colors.textSecondary, flex: 1 }]}>
                {locale === 'zh-CN'
                  ? '模拟模式 · 不计入 PR 与跑鞋里程'
                  : 'Simulator · Excluded from PRs & Shoes'}
              </Text>
            </View>
          )}

          {/* PR CELEBRATION CARD (Zero Rainbow Borders) */}
          {newPrs.length > 0 && (
            <View style={[surface.cardStyle, styles.cardBody, { padding: spacing.lg }]}>
              <View style={styles.prHeader}>
                <View
                  style={[
                    styles.prMedalIcon,
                    {
                      backgroundColor: colors.amberSoft,
                      borderRadius: surface.pillRadius,
                    },
                  ]}
                >
                  <Ionicons name="trophy" size={16} color={prBadgeFg} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[typography.h2, { color: colors.textPrimary }]}>
                    {locale === 'zh-CN'
                      ? `恭喜解锁 ${newPrs.length} 项历史最佳 PR`
                      : `${newPrs.length} New All-Time PR${newPrs.length > 1 ? 's' : ''} Unlocked`}
                  </Text>
                </View>
              </View>

              <View style={styles.prBadgesWrap}>
                {newPrs.map((pr) => (
                  <View
                    key={pr.distanceCategory}
                    style={[surface.subtleWellStyle, styles.prWellTile]}
                  >
                    <View style={styles.prWellTop}>
                      <Ionicons name="medal-outline" size={13} color={colors.amber} />
                      <Text style={[typography.label, { color: colors.amber }]}>
                        {pr.distanceCategory} PR
                      </Text>
                    </View>
                    <Text style={[typography.hudSubMetric, { color: colors.textPrimary }]}>
                      {formatDuration(pr.durationSec)}
                    </Text>
                    <Text style={[typography.mono, { color: colors.textSecondary, fontSize: 11 }]}>
                      {formatPace(pr.avgPaceSecPerKm, unitSystem)} · VDOT {pr.estimatedVdot.toFixed(1)}
                    </Text>
                  </View>
                ))}
              </View>

              {/* FITNESS ANCHOR UPDATE PROMPT */}
              {draft.prEvaluation.shouldPromptAnchorUpdate &&
                draft.prEvaluation.suggestedVdot !== null &&
                primaryNewPr && (
                  <View
                    style={[
                      surface.subtleWellStyle,
                      styles.anchorPromptBox,
                      { padding: spacing.md },
                    ]}
                  >
                    <View style={styles.anchorTitleRow}>
                      <Ionicons name="trending-up" size={16} color={colors.accent} />
                      <Text style={[typography.h3, { color: colors.textPrimary, flex: 1 }]}>
                        {t('stats.anchorPromptTitle')}
                      </Text>
                    </View>
                    <Text style={[typography.body, { color: colors.textSecondary }]}>
                      {t('stats.anchorPromptBody', {
                        category: primaryNewPr.distanceCategory,
                        time: formatDuration(primaryNewPr.durationSec),
                        newVdot: draft.prEvaluation.suggestedVdot.toFixed(1),
                        oldVdot: initialAnchorVdot.toFixed(1),
                      })}
                    </Text>

                    {anchorChoice === 'pending' ? (
                      <View style={styles.anchorBtnRow}>
                        <Pressable
                          onPress={() => setAnchorChoice('kept')}
                          style={({ pressed }) => [
                            styles.anchorBtnSecondary,
                            {
                              backgroundColor: colors.surface,
                              borderRadius: surface.buttonRadius,
                              borderWidth: isZine ? 1.5 : 0,
                              borderColor: isZine ? colors.border : 'transparent',
                              opacity: pressed ? 0.75 : 1,
                            },
                          ]}
                        >
                          <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
                            {locale === 'zh-CN'
                              ? `保持 VDOT ${initialAnchorVdot.toFixed(1)}`
                              : 'Keep Current VDOT'}
                          </Text>
                        </Pressable>

                        <Pressable
                          onPress={() => void handleUpdateAnchor()}
                          disabled={isUpdatingAnchor}
                          style={({ pressed }) => [
                            styles.anchorBtnPrimary,
                            {
                              backgroundColor: colors.accent,
                              borderRadius: surface.buttonRadius,
                              opacity: pressed || isUpdatingAnchor ? 0.8 : 1,
                            },
                          ]}
                        >
                          <Text style={[typography.captionStrong, { color: colors.accentText }]}>
                            {locale === 'zh-CN'
                              ? `更新至 VDOT ${draft.prEvaluation.suggestedVdot.toFixed(1)}`
                              : `Update to VDOT ${draft.prEvaluation.suggestedVdot.toFixed(1)}`}
                          </Text>
                        </Pressable>
                      </View>
                    ) : (
                      <View
                        style={[
                          styles.anchorFeedback,
                          {
                            backgroundColor:
                              anchorChoice === 'updated' ? colors.emeraldSoft : colors.surface,
                            borderRadius: surface.buttonRadius,
                          },
                        ]}
                      >
                        <Ionicons
                          name={anchorChoice === 'updated' ? 'checkmark-circle' : 'shield-checkmark'}
                          size={16}
                          color={anchorChoice === 'updated' ? colors.emerald : colors.textSecondary}
                        />
                        <Text
                          style={[
                            typography.captionStrong,
                            {
                              color:
                                anchorChoice === 'updated' ? colors.emerald : colors.textSecondary,
                              flex: 1,
                            },
                          ]}
                        >
                          {anchorChoice === 'updated'
                            ? locale === 'zh-CN'
                              ? `已更新跑力锚点至 VDOT ${draft.prEvaluation.suggestedVdot.toFixed(1)}，动态课表配速已刷新！`
                              : `Fitness Anchor updated to VDOT ${draft.prEvaluation.suggestedVdot.toFixed(1)}!`
                            : locale === 'zh-CN'
                              ? `保持当前锚点 VDOT ${initialAnchorVdot.toFixed(1)} 不变。`
                              : `Kept current anchor at VDOT ${initialAnchorVdot.toFixed(1)}.`}
                        </Text>
                      </View>
                    )}
                  </View>
                )}
            </View>
          )}

          {/* TREADMILL ACTUAL DISTANCE EDITOR */}
          {isTreadmill && (
            <View style={[surface.cardStyle, styles.cardBody, { padding: spacing.md }]}>
              <View style={styles.sectionLabelRow}>
                <Ionicons name="fitness-outline" size={16} color={colors.accent} />
                <Text style={[typography.h3, { color: colors.textPrimary }]}>
                  {t('run.treadmillFinalDistance', { unit: distanceUnitLabel(unitSystem) })}
                </Text>
              </View>
              <View style={styles.treadmillInputRow}>
                <TextInput
                  value={treadmillDistInput}
                  onChangeText={setTreadmillDistInput}
                  keyboardType="decimal-pad"
                  editable={!savedActivityId}
                  placeholder="0.00"
                  placeholderTextColor={colors.textMuted}
                  style={[
                    surface.subtleWellStyle,
                    styles.treadmillInput,
                    typography.hudSubMetric,
                    {
                      color: colors.textPrimary,
                      borderRadius: surface.buttonRadius,
                    },
                  ]}
                />
                <Text style={[typography.h2, { color: colors.textSecondary }]}>
                  {distanceUnitLabel(unitSystem)}
                </Text>
              </View>
            </View>
          )}

          {/* SUMMARY TELEMETRY LEDGER (3-Col Typographic Strip + Recessed Secondary Strip) */}
          <View style={[surface.cardStyle, styles.cardBody, { padding: spacing.lg }]}>
            <View style={styles.primarySummaryStrip}>
              <View style={styles.summaryCol}>
                <Text style={[typography.label, { color: colors.textMuted, fontSize: 10 }]}>
                  {t('common.distance')}
                </Text>
                <Text
                  style={[typography.hudSubMetric, { color: colors.textPrimary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {formatDistance(effectiveDistanceMeters, unitSystem, 2)}
                </Text>
              </View>

              <View
                style={[
                  styles.summaryDivider,
                  { width: dividerWidth, backgroundColor: colors.border },
                ]}
              />

              <View style={styles.summaryCol}>
                <Text style={[typography.label, { color: colors.textMuted, fontSize: 10 }]}>
                  {t('run.movingTime')}
                </Text>
                <Text
                  style={[typography.hudSubMetric, { color: colors.textPrimary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {formatDuration(draft.movingSec)}
                </Text>
                {hasPausedGap && (
                  <Text style={[typography.micro, { color: colors.textMuted }]}>
                    {t('run.elapsedTime')} {formatDuration(draft.elapsedSec)}
                  </Text>
                )}
              </View>

              <View
                style={[
                  styles.summaryDivider,
                  { width: dividerWidth, backgroundColor: colors.border },
                ]}
              />

              <View style={styles.summaryCol}>
                <Text style={[typography.label, { color: colors.textMuted, fontSize: 10 }]}>
                  {t('run.avgPace')}
                </Text>
                <Text
                  style={[typography.hudSubMetric, { color: colors.textPrimary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {formatPace(effectiveAvgPaceSecPerKm, unitSystem, false)}
                </Text>
              </View>
            </View>

            <View style={[surface.subtleWellStyle, styles.secondarySummaryWell]}>
              <View style={styles.secondarySummaryItem}>
                <Text style={[typography.label, { color: colors.textMuted, fontSize: 9 }]}>
                  {t('common.gap')}
                </Text>
                <Text style={[typography.monoStrong, { color: colors.emerald }]}>
                  {draft.avgGapSecPerKm && !isTreadmill
                    ? formatPace(draft.avgGapSecPerKm, unitSystem, false)
                    : '--:--'}
                </Text>
              </View>

              <View style={styles.secondarySummaryItem}>
                <Text style={[typography.label, { color: colors.textMuted, fontSize: 9 }]}>
                  {t('common.elevation')}
                </Text>
                <Text style={[typography.monoStrong, { color: colors.textPrimary }]}>
                  {unitSystem === 'imperial'
                    ? `+${Math.round(draft.elevationGainMeters * 3.28084)} ft`
                    : `+${Math.round(draft.elevationGainMeters)} m`}
                </Text>
              </View>

              <View style={styles.secondarySummaryItem}>
                <Text style={[typography.label, { color: colors.textMuted, fontSize: 9 }]}>
                  r{t('common.tss')}
                </Text>
                <Text style={[typography.monoStrong, { color: colors.accent }]}>
                  {computedRtss.toFixed(1)}
                </Text>
              </View>

              {draft.avgHr && draft.avgHr > 0 ? (
                <View style={styles.secondarySummaryItem}>
                  <Text style={[typography.label, { color: colors.textMuted, fontSize: 9 }]}>
                    {locale === 'zh-CN' ? '心率' : 'HR'}
                  </Text>
                  <Text style={[typography.monoStrong, { color: colors.danger }]}>
                    {Math.round(draft.avgHr)}
                    {draft.maxHr && draft.maxHr > 0 ? ` / ${Math.round(draft.maxHr)}` : ''}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>

          {/* RUN TITLE */}
          <View style={styles.fieldGroup}>
            <Text style={[typography.label, { color: colors.textSecondary }]}>
              {locale === 'zh-CN' ? '训练标题' : 'Activity Title'}
            </Text>
            <TextInput
              value={title}
              onChangeText={setTitle}
              editable={!savedActivityId}
              placeholder={draft.defaultTitle}
              placeholderTextColor={colors.textMuted}
              style={[
                surface.cardStyle,
                styles.textInput,
                typography.bodyStrong,
                {
                  color: colors.textPrimary,
                  borderRadius: surface.buttonRadius,
                },
              ]}
            />
          </View>

          {/* EDITABLE RPE 1-10 PILL SELECTOR */}
          <View style={[surface.cardStyle, styles.cardBody, { padding: spacing.md }]}>
            <View style={styles.rpeHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={[typography.h3, { color: colors.textPrimary }]}>
                  {t('run.rateEffort')}
                </Text>
                <InfoTipButton
                  title={locale === 'zh-CN' ? '体感强度 RPE 参考' : 'RPE 1–10 Guide'}
                  accessibilityLabel={locale === 'zh-CN' ? 'RPE 参考说明' : 'RPE guide'}
                  items={
                    locale === 'zh-CN'
                      ? [
                          '1–2 极轻松：极慢恢复跑，呼吸毫无负担',
                          '3–4 轻松有氧：可以完整聊天，对应轻松跑 / LSD',
                          '5–6 中等稳态：只能说短句，接近马拉松配速',
                          '7–8 较吃力：呼吸急促但可控，对应阈值 / 节奏跑',
                          '9–10 极限强度：高强度间歇或比赛全力冲刺',
                        ]
                      : [
                          '1–2 Very Easy: Recovery jog, effortless breathing',
                          '3–4 Easy Aerobic: Full-sentence conversation (Easy / LSD)',
                          '5–6 Moderate: Short phrases only (Steady / Marathon pace)',
                          '7–8 Hard: Controlled discomfort (Threshold / Tempo)',
                          '9–10 Max Effort: Hard intervals or all-out race finish',
                        ]
                  }
                />
              </View>
              <Text style={[typography.captionStrong, { color: activeRpeColor }]}>
                RPE {rpe}/10
              </Text>
            </View>

            <View style={styles.rpePillRow}>
              {RPE_LEVELS.map((level) => {
                const selected = rpe === level;
                const pillColor = getRpeColor(level, colors);
                const selectedFg =
                  pillColor === colors.accent ? colors.accentText : colors.textInverse;
                return (
                  <Pressable
                    key={level}
                    onPress={() => !savedActivityId && setRpe(level)}
                    accessibilityRole="button"
                    style={[
                      !selected && surface.subtleWellStyle,
                      styles.rpePill,
                      {
                        backgroundColor: selected
                          ? pillColor
                          : surface.subtleWellStyle.backgroundColor,
                        borderRadius: surface.buttonRadius,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        typography.monoStrong,
                        {
                          color: selected ? selectedFg : colors.textPrimary,
                          fontSize: 13,
                        },
                      ]}
                    >
                      {level}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={[typography.caption, { color: colors.textSecondary }]}>
              {getRpeDescription(rpe, locale)}
            </Text>
          </View>

          {/* SHOE SELECTOR */}
          {activeShoes.length > 0 && (
            <View style={[surface.cardStyle, styles.cardBody, { padding: spacing.md }]}>
              <Text style={[typography.label, { color: colors.textSecondary }]}>
                {t('run.selectShoe')}
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.shoeChipRow}
              >
                {activeShoes.map((shoe) => {
                  const selected = selectedShoeId === shoe.id;
                  const usedDist = computeShoeMileageStats(shoe, activities).totalMeters;
                  return (
                    <Pressable
                      key={shoe.id}
                      onPress={() => !savedActivityId && setSelectedShoeId(shoe.id)}
                      style={[
                        !selected && surface.subtleWellStyle,
                        styles.shoeChip,
                        {
                          backgroundColor: selected
                            ? colors.accent
                            : surface.subtleWellStyle.backgroundColor,
                          borderRadius: surface.buttonRadius,
                        },
                      ]}
                    >
                      <Ionicons
                        name="footsteps-outline"
                        size={15}
                        color={selected ? colors.accentText : colors.textSecondary}
                      />
                      <View>
                        <Text
                          style={[
                            typography.captionStrong,
                            { color: selected ? colors.accentText : colors.textPrimary },
                          ]}
                        >
                          {shoe.name}
                        </Text>
                        <Text
                          style={[
                            typography.micro,
                            {
                              color: selected ? colors.accentText : colors.textMuted,
                              opacity: selected ? 0.82 : 1,
                            },
                          ]}
                        >
                          {formatDistance(usedDist, unitSystem, 0)} /{' '}
                          {formatDistance(shoe.maxDistanceMeters, unitSystem, 0)}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          )}

          {/* NOTES */}
          <View style={styles.fieldGroup}>
            <Text style={[typography.label, { color: colors.textSecondary }]}>
              {t('common.notes')}
            </Text>
            <TextInput
              value={notes}
              onChangeText={setNotes}
              editable={!savedActivityId}
              multiline
              numberOfLines={3}
              placeholder={t('run.notesPlaceholder')}
              placeholderTextColor={colors.textMuted}
              style={[
                surface.cardStyle,
                styles.notesInput,
                typography.body,
                {
                  color: colors.textPrimary,
                  borderRadius: surface.buttonRadius,
                },
              ]}
            />
          </View>

          {/* COLLAPSIBLE LAPS / SPLITS */}
          {previewLaps.length > 0 && (
            <View style={[surface.cardStyle, styles.cardBody, { padding: spacing.md }]}>
              <Pressable
                onPress={() => setShowLaps((prev) => !prev)}
                style={styles.lapsHeaderBtn}
              >
                <Text style={[typography.h3, { color: colors.textPrimary }]}>
                  {t('run.splits')} ({previewLaps.length})
                </Text>
                <Ionicons
                  name={showLaps ? 'chevron-up' : 'chevron-down'}
                  size={18}
                  color={colors.textSecondary}
                />
              </Pressable>

              {showLaps && (
                <View style={styles.lapsList}>
                  {previewLaps.map((lap) => (
                    <View
                      key={`${lap.lapIndex}-${lap.label}`}
                      style={[
                        styles.lapRow,
                        { borderTopColor: colors.border, borderTopWidth: dividerWidth },
                      ]}
                    >
                      <Text
                        style={[typography.captionStrong, { color: colors.textPrimary, flex: 1 }]}
                        numberOfLines={1}
                      >
                        {lap.label}
                      </Text>
                      <Text
                        style={[
                          typography.mono,
                          { color: colors.textSecondary, width: 68, textAlign: 'right' },
                        ]}
                      >
                        {formatDistance(lap.distanceMeters, unitSystem, 2)}
                      </Text>
                      <Text
                        style={[
                          typography.mono,
                          { color: colors.textSecondary, width: 58, textAlign: 'right' },
                        ]}
                      >
                        {formatDuration(lap.movingSec)}
                      </Text>
                      <Text
                        style={[
                          typography.monoStrong,
                          { color: colors.accent, width: 72, textAlign: 'right' },
                        ]}
                      >
                        {formatPace(lap.avgPaceSecPerKm, unitSystem, false)}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          )}

          {saveError && (
            <View
              style={[
                styles.errorBanner,
                {
                  backgroundColor: colors.dangerSoft,
                  borderRadius: surface.buttonRadius,
                },
              ]}
            >
              <Text style={[typography.captionStrong, { color: colors.danger }]}>{saveError}</Text>
            </View>
          )}
        </ScrollView>

        {/* STICKY FOOTER ACTIONS */}
        <View
          style={[
            styles.footer,
            {
              backgroundColor: colors.surface,
              borderTopColor: colors.border,
              borderTopWidth: dividerWidth,
              paddingHorizontal: spacing.lg,
              paddingTop: spacing.lg,
              paddingBottom: Math.max(insets.bottom, spacing.lg),
            },
          ]}
        >
          {savedActivityId ? (
            <View style={styles.savedFooterCol}>
              <View style={styles.savedNoticeRow}>
                <Ionicons name="checkmark-circle" size={18} color={colors.emerald} />
                <Text style={[typography.bodyStrong, { color: colors.emerald, flex: 1 }]}>
                  {isSimulated
                    ? locale === 'zh-CN'
                      ? '模拟跑已保存（不计入 PR 与跑鞋里程）'
                      : 'Simulated run saved (excluded from PRs & shoe mileage).'
                    : locale === 'zh-CN'
                      ? '已保存到本地记录并更新跑鞋与体能曲线！'
                      : 'Activity saved! Shoe mileage & fitness curve updated.'}
                </Text>
              </View>
              <View style={styles.footerBtnRow}>
                <Pressable
                  onPress={onSavedAndDone}
                  style={({ pressed }) => [
                    surface.subtleWellStyle,
                    styles.secondaryCta,
                    {
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                    {t('common.done')}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => onSavedAndViewStats(savedActivityId)}
                  style={({ pressed }) => [
                    styles.primaryCta,
                    isZine ? shadows.card : shadows.accentGlow,
                    {
                      backgroundColor: colors.accent,
                      borderRadius: surface.buttonRadius,
                      borderWidth: isZine ? 2 : 0,
                      borderColor: isZine ? colors.border : 'transparent',
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Ionicons name="share-social-outline" size={18} color={colors.accentText} />
                  <Text style={[typography.bodyStrong, { color: colors.accentText }]}>
                    {locale === 'zh-CN' ? '查看详情与分享卡片' : 'View Details & Share Card'}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.savedFooterCol}>
              <View style={styles.footerBtnRow}>
                <Pressable
                  onPress={() => void handleSaveOnly()}
                  disabled={isSaving}
                  style={({ pressed }) => [
                    surface.subtleWellStyle,
                    styles.secondaryCta,
                    {
                      borderRadius: surface.buttonRadius,
                      opacity: pressed || isSaving ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                    {isSaving ? t('common.loading') : t('run.saveActivity')}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => void handleSaveAndView()}
                  disabled={isSaving}
                  style={({ pressed }) => [
                    styles.primaryCta,
                    isZine ? shadows.card : shadows.accentGlow,
                    {
                      backgroundColor: colors.accent,
                      borderRadius: surface.buttonRadius,
                      borderWidth: isZine ? 2 : 0,
                      borderColor: isZine ? colors.border : 'transparent',
                      opacity: pressed || isSaving ? 0.85 : 1,
                    },
                  ]}
                >
                  <Ionicons name="stats-chart" size={17} color={colors.accentText} />
                  <Text style={[typography.bodyStrong, { color: colors.accentText }]}>
                    {locale === 'zh-CN' ? '保存并查看分享卡' : 'Save & Share Card'}
                  </Text>
                </Pressable>
              </View>

              {!confirmDiscard ? (
                <Pressable onPress={() => setConfirmDiscard(true)} style={styles.discardLink}>
                  <Text style={[typography.captionStrong, { color: colors.textMuted }]}>
                    {t('run.discard')}
                  </Text>
                </Pressable>
              ) : (
                <View style={styles.discardConfirmRow}>
                  <Text style={[typography.caption, { color: colors.danger }]}>
                    {locale === 'zh-CN' ? '确定放弃本次记录？' : 'Discard this run permanently?'}
                  </Text>
                  <Pressable onPress={() => setConfirmDiscard(false)}>
                    <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
                      {t('common.cancel')}
                    </Text>
                  </Pressable>
                  <Pressable onPress={onDiscard}>
                    <Text style={[typography.captionStrong, { color: colors.danger }]}>
                      {t('run.discard')}
                    </Text>
                  </Pressable>
                </View>
              )}
            </View>
          )}
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitleCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  headerIconBadge: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtn: {
    padding: 6,
  },
  scrollContent: {
    paddingBottom: 32,
  },
  cardBody: {
    gap: 12,
  },
  prHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  prMedalIcon: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  prBadgesWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  prWellTile: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    minWidth: 140,
    flexGrow: 1,
    gap: 2,
  },
  prWellTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  anchorPromptBox: {
    gap: 10,
    marginTop: 2,
  },
  anchorTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  anchorBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  anchorBtnSecondary: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  anchorBtnPrimary: {
    flex: 1.4,
    paddingVertical: 10,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  anchorFeedback: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
  },
  sectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  treadmillInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  treadmillInput: {
    flex: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  primarySummaryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  summaryCol: {
    flex: 1,
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 4,
  },
  summaryDivider: {
    alignSelf: 'stretch',
    marginVertical: 4,
  },
  secondarySummaryWell: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: 10,
    paddingHorizontal: 10,
  },
  secondarySummaryItem: {
    alignItems: 'center',
    gap: 2,
    flex: 1,
  },
  fieldGroup: {
    gap: 6,
  },
  textInput: {
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  notesInput: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 76,
    textAlignVertical: 'top',
  },
  rpeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rpePillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  rpePill: {
    width: '18%',
    flexGrow: 1,
    minWidth: 32,
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shoeChipRow: {
    gap: 8,
    paddingVertical: 2,
  },
  shoeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  lapsHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  lapsList: {
    gap: 4,
  },
  lapRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 8,
  },
  errorBanner: {
    padding: 10,
  },
  footer: {},
  savedFooterCol: {
    gap: 10,
  },
  savedNoticeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  footerBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryCta: {
    flex: 1,
    paddingVertical: 14,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryCta: {
    flex: 1.4,
    flexDirection: 'row',
    gap: 7,
    paddingVertical: 14,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  discardLink: {
    alignItems: 'center',
    paddingVertical: 4,
  },
  discardConfirmRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingVertical: 4,
  },
});
