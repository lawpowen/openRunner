import React, { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import type {
  ActivityRecord,
  ExpandedStep,
  PaceZoneTable,
  PlannedWorkout,
  VariantChoice,
  WorkoutStatus,
  WorkoutStepNode,
} from '@openrunner/core';
import {
  expandWorkout,
  formatDistance,
  formatDuration,
  formatPace,
  formatPaceRange,
} from '@openrunner/core';
import { useCoreApp, useTheme } from '../../store/AppContext';
import {
  formatDigitsAsPace,
  formatSecToPaceInput,
  parsePaceInput,
} from '../../utils/digitTimeInput';
import { getWorkoutTypePaceZone } from '../../theme/tokens';
import {
  formatShortDate,
  formatStepDuration,
  getStepPaceZone,
  getStepRoleLabel,
  getSurfaceLabel,
  getWeekdayLabel,
  getWorkoutStatusLabel,
  getWorkoutTypeLabel,
  pl,
} from './planHelpers';
import { WorkoutStepBar } from './WorkoutStepBar';

export interface WorkoutDetailModalProps {
  visible: boolean;
  workout: PlannedWorkout | null;
  paceZones: PaceZoneTable | null;
  linkedActivity?: ActivityRecord | null;
  onClose: () => void;
  onToggleVariant: (choice: VariantChoice) => void;
  onUpdateStatus: (status: WorkoutStatus) => void;
  onOpenLogModal: () => void;
  onStartWorkout: (workout: PlannedWorkout) => void;
  onViewActivity?: (activity: ActivityRecord) => void;
  onShareActivity?: (activity: ActivityRecord) => void;
}

const KM_PER_MILE = 1.609344;

function findAtomicStepPath(
  nodes: readonly WorkoutStepNode[],
  targetExpandedIndex: number,
): number[] | null {
  let cursor = 0;
  const walk = (list: readonly WorkoutStepNode[], prefix: number[]): number[] | null => {
    for (let i = 0; i < list.length; i++) {
      const node = list[i]!;
      const nextPath = [...prefix, i];
      if (node.kind === 'repeat') {
        const count = Math.max(0, Math.floor(node.repeats));
        for (let iter = 0; iter < count; iter++) {
          const hit = walk(node.steps, nextPath);
          if (hit) return hit;
        }
      } else {
        if (cursor === targetExpandedIndex) return nextPath;
        cursor += 1;
      }
    }
    return null;
  };
  return walk(nodes, []);
}

function updateAtomicStepPaceAtPath(
  nodes: readonly WorkoutStepNode[],
  path: number[],
  nextRangeSecPerKm: [number, number] | null,
): WorkoutStepNode[] {
  if (path.length === 0) return [...nodes];
  const [head, ...rest] = path;
  return nodes.map((node, idx) => {
    if (idx !== head) return node;
    if (rest.length === 0) {
      if (node.kind !== 'step') return node;
      if (nextRangeSecPerKm === null) {
        const { paceRangeSecPerKm: _removed, ...remainingTarget } = node.target ?? {};
        return {
          ...node,
          target: Object.keys(remainingTarget).length > 0 ? remainingTarget : undefined,
        };
      }
      const fast = Math.min(nextRangeSecPerKm[0], nextRangeSecPerKm[1]);
      const slow = Math.max(nextRangeSecPerKm[0], nextRangeSecPerKm[1]);
      return {
        ...node,
        target: {
          ...(node.target ?? {}),
          paceRangeSecPerKm: [fast, slow],
        },
      };
    }
    if (node.kind === 'repeat') {
      return {
        ...node,
        steps: updateAtomicStepPaceAtPath(node.steps, rest, nextRangeSecPerKm),
      };
    }
    return node;
  });
}

function formatKmhRangeFromPace(rangeSecPerKm: [number, number]): string {
  const fastSec = Math.min(rangeSecPerKm[0], rangeSecPerKm[1]);
  const slowSec = Math.max(rangeSecPerKm[0], rangeSecPerKm[1]);
  if (fastSec <= 0 || slowSec <= 0) return '';
  const minKmh = 3600 / slowSec;
  const maxKmh = 3600 / fastSec;
  if (Math.abs(maxKmh - minKmh) < 0.05) {
    return `${maxKmh.toFixed(1)} km/h`;
  }
  return `${minKmh.toFixed(1)}–${maxKmh.toFixed(1)} km/h`;
}

export function WorkoutDetailModal({
  visible,
  workout,
  paceZones,
  linkedActivity,
  onClose,
  onToggleVariant,
  onUpdateStatus,
  onOpenLogModal,
  onStartWorkout,
  onViewActivity,
  onShareActivity,
}: WorkoutDetailModalProps): React.ReactElement | null {
  const { activePlan, savePlan, unitSystem, locale, t } = useCoreApp();
  const { theme } = useTheme();
  const isZh = locale === 'zh-CN';

  const [editingStepIndex, setEditingStepIndex] = useState<number | null>(null);
  const [editMode, setEditMode] = useState<'pace' | 'speed'>('pace');
  const [fastPaceInput, setFastPaceInput] = useState('');
  const [slowPaceInput, setSlowPaceInput] = useState('');
  const [minSpeedInput, setMinSpeedInput] = useState('');
  const [maxSpeedInput, setMaxSpeedInput] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [savingStep, setSavingStep] = useState(false);

  useEffect(() => {
    if (!visible) {
      setEditingStepIndex(null);
      setEditError(null);
    }
  }, [visible, workout?.id]);

  if (!workout || !paceZones) {
    return null;
  }

  const activeChoice: VariantChoice =
    workout.activeVariant === 'B' && workout.alternative ? 'B' : 'A';
  const activeVariantObj =
    activeChoice === 'B' && workout.alternative ? workout.alternative : workout.primary;
  const isTreadmillWorkout = activeVariantObj.surface === 'treadmill';
  const expanded = expandWorkout(workout, paceZones, activeChoice);
  const status: WorkoutStatus = workout.status ?? 'planned';
  const isCompleted = status === 'completed';
  const isSkipped = status === 'skipped';
  const isRest = workout.type === 'rest';
  const isCrossTraining = workout.type === 'cross_training';
  const typeToken = theme.colors.paceZones[getWorkoutTypePaceZone(workout.type)];
  const surfaceLabel = getSurfaceLabel(activeVariantObj.surface, locale);

  const openStepPaceEditor = (step: ExpandedStep) => {
    setEditError(null);
    setEditingStepIndex(step.index);
    const defaultMode: 'pace' | 'speed' = isTreadmillWorkout ? 'speed' : 'pace';
    setEditMode(defaultMode);

    if (step.resolvedPaceRangeSecPerKm) {
      const fastSecKm = Math.min(
        step.resolvedPaceRangeSecPerKm[0],
        step.resolvedPaceRangeSecPerKm[1],
      );
      const slowSecKm = Math.max(
        step.resolvedPaceRangeSecPerKm[0],
        step.resolvedPaceRangeSecPerKm[1],
      );
      const fastUnit =
        unitSystem === 'imperial' ? Math.round(fastSecKm * KM_PER_MILE) : fastSecKm;
      const slowUnit =
        unitSystem === 'imperial' ? Math.round(slowSecKm * KM_PER_MILE) : slowSecKm;
      setFastPaceInput(formatSecToPaceInput(fastUnit));
      setSlowPaceInput(formatSecToPaceInput(slowUnit));
      setMinSpeedInput((3600 / slowSecKm).toFixed(1));
      setMaxSpeedInput((3600 / fastSecKm).toFixed(1));
    } else {
      setFastPaceInput('');
      setSlowPaceInput('');
      setMinSpeedInput('');
      setMaxSpeedInput('');
    }
  };

  const resolveEditedRangeSecPerKm = (): [number, number] | null => {
    if (editMode === 'speed') {
      const s1 = Number(minSpeedInput.replace(',', '.'));
      const s2 = Number(maxSpeedInput.replace(',', '.'));
      const valid1 = Number.isFinite(s1) && s1 >= 2 && s1 <= 30;
      const valid2 = Number.isFinite(s2) && s2 >= 2 && s2 <= 30;
      if (!valid1 && !valid2) return null;
      const lowKmh = valid1 && valid2 ? Math.min(s1, s2) : valid1 ? s1 : s2;
      const highKmh = valid1 && valid2 ? Math.max(s1, s2) : valid1 ? s1 : s2;
      const fastSec = Math.round(3600 / highKmh);
      const slowSec = Math.round(3600 / lowKmh);
      return [fastSec, slowSec];
    }

    const p1 = parsePaceInput(fastPaceInput).seconds;
    const p2 = parsePaceInput(slowPaceInput).seconds;
    if (!p1 && !p2) return null;
    const fastUnit = p1 && p2 ? Math.min(p1, p2) : (p1 ?? p2)!;
    const slowUnit = p1 && p2 ? Math.max(p1, p2) : (p1 ?? p2)!;
    const fastSecKm =
      unitSystem === 'imperial' ? Math.round(fastUnit / KM_PER_MILE) : fastUnit;
    const slowSecKm =
      unitSystem === 'imperial' ? Math.round(slowUnit / KM_PER_MILE) : slowUnit;
    return [fastSecKm, slowSecKm];
  };

  const persistStepPaceOverride = async (
    targetExpandedIndex: number,
    nextRangeSecPerKm: [number, number] | null,
  ): Promise<void> => {
    if (!activePlan) return;
    const treePath = findAtomicStepPath(activeVariantObj.steps, targetExpandedIndex);
    if (!treePath) {
      setEditError(isZh ? '未找到对应分段节点。' : 'Could not locate workout step.');
      return;
    }

    setSavingStep(true);
    setEditError(null);
    try {
      const updatedSteps = updateAtomicStepPaceAtPath(
        activeVariantObj.steps,
        treePath,
        nextRangeSecPerKm,
      );
      const nextWeeks = activePlan.plan.weeks.map((week) => ({
        ...week,
        workouts: week.workouts.map((wo) => {
          if (wo.id !== workout.id) return wo;
          if (activeChoice === 'B' && wo.alternative) {
            return {
              ...wo,
              alternative: { ...wo.alternative, steps: updatedSteps },
            };
          }
          return {
            ...wo,
            primary: { ...wo.primary, steps: updatedSteps },
          };
        }),
      }));
      const updatedPlan = { ...activePlan.plan, weeks: nextWeeks };
      await savePlan(
        {
          ...activePlan,
          plan: updatedPlan,
          rawSourceJson: JSON.stringify(updatedPlan, null, 2),
          updatedAt: new Date().toISOString(),
        },
        { setActive: true },
      );
      setEditingStepIndex(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingStep(false);
    }
  };

  const displayedTss = Math.round(
    expanded.estimatedTss > 0 ? expanded.estimatedTss : (workout.estimatedTss ?? 0),
  );

  const isAngularSkin = theme.skinId === 'zine' || theme.skinId === 'chrono';
  const btnRadius = isAngularSkin ? 6 : 10;
  const chipRadius = isAngularSkin ? 6 : 8;

  /**
   * Vertical Transit-Rail Timeline Step Renderer
   * Colored station dot + continuous thin connecting rail from Warmup -> Repeat Set -> Cooldown.
   */
  const renderTransitRailStep = (step: ExpandedStep, idx: number) => {
    const isFirst = idx === 0;
    const isLast = idx === expanded.steps.length - 1;
    const prevStep = idx > 0 ? expanded.steps[idx - 1] : null;
    const nextStep = !isLast ? expanded.steps[idx + 1] : null;

    const stepZone = getStepPaceZone(step);
    const zoneToken = theme.colors.paceZones[stepZone];
    const hrToken = step.target?.hrZone ? theme.colors.hrZones[step.target.hrZone] : null;
    const isOverride = step.paceSource === 'override';
    const isZonePace = step.paceSource === 'zone';
    const isRecoveryStep = step.role === 'recovery' || step.role === 'rest';
    const isTerminus = step.role === 'warmup' || step.role === 'cooldown';

    // Detect start of a repeat set block to show an unmistakable branch label on the rail
    const startsRepeatBlock =
      Boolean(step.repeatContext) &&
      (!prevStep?.repeatContext ||
        prevStep.repeatContext.blockLabel !== step.repeatContext?.blockLabel);

    const railAboveInRepeat = Boolean(step.repeatContext && prevStep?.repeatContext);
    const railBelowInRepeat = Boolean(step.repeatContext && nextStep?.repeatContext);

    const companionEstimate = (() => {
      if (step.duration.kind === 'distance' && step.estimatedDurationSec > 0) {
        return `~${formatDuration(step.estimatedDurationSec)}`;
      }
      if (step.duration.kind === 'time' && step.estimatedDistanceMeters > 0) {
        return `~${formatDistance(step.estimatedDistanceMeters, unitSystem, 2)}`;
      }
      return null;
    })();

    return (
      <View key={step.index}>
        {/* Optional Repeat Set Branch Header along the Transit Rail */}
        {startsRepeatBlock && step.repeatContext && (
          <View style={styles.railRepeatHeaderRow}>
            <View style={styles.railCol}>
              <View
                style={[
                  styles.railSegmentFull,
                  {
                    backgroundColor: isFirst ? 'transparent' : theme.colors.borderStrong,
                  },
                ]}
              />
            </View>
            <View style={styles.repeatBranchBadgeRow}>
              <Ionicons name="repeat" size={11} color={theme.colors.accent} />
              <Text style={[theme.typography.label, { color: theme.colors.accent }]}>
                {step.repeatContext.blockLabel
                  ? step.repeatContext.blockLabel
                  : t('plan.repeats', { count: step.repeatContext.totalRepeats })}
              </Text>
            </View>
          </View>
        )}

        <View style={styles.railStepRow}>
          {/* Left Vertical Transit Rail Column */}
          <View style={styles.railCol}>
            {/* Upper vertical connecting line */}
            <View
              style={[
                styles.railLineTop,
                {
                  backgroundColor: isFirst
                    ? 'transparent'
                    : railAboveInRepeat
                      ? theme.colors.accent
                      : theme.colors.borderStrong,
                  opacity: railAboveInRepeat ? 0.45 : 0.85,
                },
              ]}
            />

            {/* Station Dot: solid for work, ring terminus for warmup/cooldown, hollow small for recovery */}
            {isRecoveryStep ? (
              <View
                style={[
                  styles.railDotRecovery,
                  {
                    borderColor: zoneToken.solid,
                    backgroundColor: theme.colors.surface,
                  },
                ]}
              />
            ) : isTerminus ? (
              <View
                style={[
                  styles.railDotTerminus,
                  { backgroundColor: zoneToken.solid },
                ]}
              >
                <View
                  style={[
                    styles.railDotInnerCore,
                    { backgroundColor: theme.colors.surface },
                  ]}
                />
              </View>
            ) : (
              <View
                style={[
                  styles.railDotWork,
                  { backgroundColor: zoneToken.solid },
                ]}
              />
            )}

            {/* Lower vertical connecting line */}
            <View
              style={[
                styles.railLineBottom,
                {
                  backgroundColor: isLast
                    ? 'transparent'
                    : railBelowInRepeat
                      ? theme.colors.accent
                      : theme.colors.borderStrong,
                  opacity: railBelowInRepeat ? 0.45 : 0.85,
                },
              ]}
            />
          </View>

          {/* Right Step Content Column */}
          <View
            style={[
              styles.railStepContent,
              !isLast && {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: theme.colors.border,
              },
              isLast && { paddingBottom: 4 },
            ]}
          >
            {/* Top Role / Repeat Index + Duration Row */}
            <View style={styles.stepTopRow}>
              <View style={styles.stepRoleCluster}>
                <Text
                  style={[
                    theme.typography.label,
                    {
                      color: isRecoveryStep ? theme.colors.textMuted : zoneToken.fg,
                      letterSpacing: 0.7,
                    },
                  ]}
                >
                  {getStepRoleLabel(step.role, t)}
                </Text>

                {step.repeatContext && (
                  <Text
                    style={[
                      theme.typography.mono,
                      {
                        color: theme.colors.textMuted,
                        fontSize: 11,
                      },
                    ]}
                  >
                    ·{' '}
                    {pl(
                      locale,
                      `Rep ${step.repeatContext.iteration}/${step.repeatContext.totalRepeats}`,
                      `第 ${step.repeatContext.iteration}/${step.repeatContext.totalRepeats} 组`,
                    )}
                  </Text>
                )}
              </View>

              <View style={styles.stepDurationCol}>
                <Text
                  style={[
                    theme.typography.monoStrong,
                    {
                      color: isRecoveryStep
                        ? theme.colors.textSecondary
                        : theme.colors.textPrimary,
                      fontSize: 13,
                    },
                  ]}
                >
                  {formatStepDuration(step.duration, unitSystem, t)}
                </Text>
                {companionEstimate && (
                  <Text
                    style={[
                      theme.typography.micro,
                      { color: theme.colors.textMuted, fontVariant: ['tabular-nums'] },
                    ]}
                  >
                    {companionEstimate}
                  </Text>
                )}
              </View>
            </View>

            {/* Step Title */}
            <Text
              style={[
                isRecoveryStep ? theme.typography.body : theme.typography.bodyStrong,
                {
                  color: isRecoveryStep
                    ? theme.colors.textSecondary
                    : theme.colors.textPrimary,
                },
              ]}
            >
              {step.label}
            </Text>

            {/* Borderless Pace & Secondary Target Chips (tap pace pill to edit pace or treadmill km/h!) */}
            <View style={styles.targetsWrap}>
              {step.resolvedPaceRangeSecPerKm ? (
                <Pressable
                  onPress={() =>
                    editingStepIndex === step.index
                      ? setEditingStepIndex(null)
                      : openStepPaceEditor(step)
                  }
                  style={({ pressed }) => [
                    styles.paceChip,
                    {
                      backgroundColor: isOverride
                        ? theme.colors.accentSoft
                        : zoneToken.bg,
                      borderRadius: chipRadius,
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.paceChipDot,
                      {
                        backgroundColor: isOverride
                          ? theme.colors.accent
                          : zoneToken.solid,
                      },
                    ]}
                  />
                  <Text
                    style={[
                      theme.typography.monoStrong,
                      {
                        color:
                          isOverride && theme.skinId === 'zine'
                            ? '#0D0D0D'
                            : isOverride
                              ? theme.colors.accent
                              : zoneToken.fg,
                        fontSize: 12,
                      },
                    ]}
                  >
                    {formatPaceRange(step.resolvedPaceRangeSecPerKm, unitSystem)}
                  </Text>
                  {isTreadmillWorkout ? (
                    <Text
                      style={[
                        theme.typography.mono,
                        { color: theme.colors.textSecondary, fontSize: 10 },
                      ]}
                    >
                      ({formatKmhRangeFromPace(step.resolvedPaceRangeSecPerKm)})
                    </Text>
                  ) : null}
                  <Text
                    style={[
                      theme.typography.micro,
                      {
                        color:
                          isOverride && theme.skinId === 'zine'
                            ? '#0D0D0D'
                            : theme.colors.textMuted,
                        fontSize: 9,
                      },
                    ]}
                  >
                    {isOverride
                      ? pl(locale, 'OVERRIDE', '指定配速')
                      : isZonePace && step.target?.paceZone
                        ? `VDOT ${step.target.paceZone}`
                        : pl(locale, 'ZONE', '区间')}
                  </Text>
                  <Ionicons
                    name="create-outline"
                    size={11}
                    color={isOverride ? theme.colors.accent : theme.colors.textMuted}
                  />
                </Pressable>
              ) : (
                <Pressable
                  onPress={() =>
                    editingStepIndex === step.index
                      ? setEditingStepIndex(null)
                      : openStepPaceEditor(step)
                  }
                  style={({ pressed }) => [
                    styles.quietChip,
                    {
                      backgroundColor: theme.colors.surfaceMuted,
                      borderRadius: chipRadius,
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                    {t('zone.FREE')}
                  </Text>
                  <Ionicons name="create-outline" size={11} color={theme.colors.textMuted} />
                </Pressable>
              )}

              {step.target?.hrZone && hrToken && (
                <View
                  style={[
                    styles.quietChip,
                    { backgroundColor: theme.colors.surfaceMuted, borderRadius: chipRadius },
                  ]}
                >
                  <Ionicons name="heart" size={10} color={hrToken.solid} />
                  <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                    {step.target.hrZone}
                  </Text>
                </View>
              )}

              {step.target?.hrBpmRange && (
                <View
                  style={[
                    styles.quietChip,
                    { backgroundColor: theme.colors.surfaceMuted, borderRadius: chipRadius },
                  ]}
                >
                  <Ionicons name="heart-outline" size={10} color={theme.colors.danger} />
                  <Text
                    style={[
                      theme.typography.micro,
                      { color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] },
                    ]}
                  >
                    {step.target.hrBpmRange[0]}–{step.target.hrBpmRange[1]} {t('common.bpm')}
                  </Text>
                </View>
              )}

              {step.target?.rpeRange && (
                <View
                  style={[
                    styles.quietChip,
                    { backgroundColor: theme.colors.surfaceMuted, borderRadius: chipRadius },
                  ]}
                >
                  <Text
                    style={[
                      theme.typography.micro,
                      { color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] },
                    ]}
                  >
                    {t('common.rpe')} {step.target.rpeRange[0]}–{step.target.rpeRange[1]}
                  </Text>
                </View>
              )}
            </View>

            {/* Inline Step Target Pace / Treadmill Speed (km/h) Editor */}
            {editingStepIndex === step.index ? (
              <View
                style={{
                  marginTop: 8,
                  padding: 10,
                  borderRadius: Math.max(6, btnRadius - 2),
                  backgroundColor: theme.colors.surfaceMuted,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: theme.colors.accent,
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
                    {isZh ? '修改目标配速' : 'Edit Target Pace'}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 4 }}>
                    {(
                      [
                        { id: 'pace' as const, label: isZh ? '配速 分:秒' : 'Pace' },
                        { id: 'speed' as const, label: isZh ? '跑步机 km/h' : 'Treadmill km/h' },
                      ] as const
                    ).map((m) => (
                      <Pressable
                        key={m.id}
                        onPress={() => {
                          setEditMode(m.id);
                          setEditError(null);
                        }}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: chipRadius,
                          backgroundColor:
                            editMode === m.id ? theme.colors.accent : theme.colors.surface,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 10.5,
                            fontWeight: '700',
                            color:
                              editMode === m.id
                                ? theme.colors.accentText
                                : theme.colors.textSecondary,
                          }}
                        >
                          {m.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                {editMode === 'pace' ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <TextInput
                      value={fastPaceInput}
                      onChangeText={(txt) => {
                        setFastPaceInput(formatDigitsAsPace(txt));
                        setEditError(null);
                      }}
                      keyboardType="number-pad"
                      placeholder={isZh ? '最快如 510' : 'Fast 510'}
                      placeholderTextColor={theme.colors.textMuted}
                      style={{
                        flex: 1,
                        backgroundColor: theme.colors.surface,
                        color: theme.colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        fontSize: 13,
                        fontFamily: theme.typography.mono.fontFamily,
                      }}
                    />
                    <Text style={{ color: theme.colors.textMuted, fontWeight: '700' }}>–</Text>
                    <TextInput
                      value={slowPaceInput}
                      onChangeText={(txt) => {
                        setSlowPaceInput(formatDigitsAsPace(txt));
                        setEditError(null);
                      }}
                      keyboardType="number-pad"
                      placeholder={isZh ? '最慢如 530' : 'Slow 530'}
                      placeholderTextColor={theme.colors.textMuted}
                      style={{
                        flex: 1,
                        backgroundColor: theme.colors.surface,
                        color: theme.colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        fontSize: 13,
                        fontFamily: theme.typography.mono.fontFamily,
                      }}
                    />
                  </View>
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <TextInput
                      value={minSpeedInput}
                      onChangeText={(txt) => {
                        setMinSpeedInput(txt);
                        setEditError(null);
                      }}
                      keyboardType="decimal-pad"
                      placeholder={isZh ? '最低如 10.0' : 'Min 10.0'}
                      placeholderTextColor={theme.colors.textMuted}
                      style={{
                        flex: 1,
                        backgroundColor: theme.colors.surface,
                        color: theme.colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        fontSize: 13,
                        fontFamily: theme.typography.mono.fontFamily,
                      }}
                    />
                    <Text style={{ color: theme.colors.textMuted, fontWeight: '700' }}>–</Text>
                    <TextInput
                      value={maxSpeedInput}
                      onChangeText={(txt) => {
                        setMaxSpeedInput(txt);
                        setEditError(null);
                      }}
                      keyboardType="decimal-pad"
                      placeholder={isZh ? '最高如 11.5' : 'Max 11.5'}
                      placeholderTextColor={theme.colors.textMuted}
                      style={{
                        flex: 1,
                        backgroundColor: theme.colors.surface,
                        color: theme.colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        fontSize: 13,
                        fontFamily: theme.typography.mono.fontFamily,
                      }}
                    />
                  </View>
                )}

                {(() => {
                  const previewRange = resolveEditedRangeSecPerKm();
                  if (!previewRange) return null;
                  return (
                    <Text
                      style={{
                        fontSize: 11,
                        color: theme.colors.emerald,
                        fontWeight: '700',
                        fontFamily: theme.typography.mono.fontFamily,
                      }}
                    >
                      {formatPaceRange(previewRange, unitSystem)} · {formatKmhRangeFromPace(previewRange)}
                    </Text>
                  );
                })()}

                {step.repeatContext ? (
                  <Text style={{ fontSize: 10.5, color: theme.colors.textMuted }}>
                    {isZh
                      ? `保存后将同步更新全部 ${step.repeatContext.totalRepeats} 组「${step.label}」的目标配速。`
                      : `Applies to all ${step.repeatContext.totalRepeats} reps of "${step.label}".`}
                  </Text>
                ) : (
                  <Text style={{ fontSize: 10.5, color: theme.colors.textMuted }}>
                    {editMode === 'pace'
                      ? isZh
                        ? '纯数字自动补冒号（如 510 → 5:10），只填一格则设为固定配速。'
                        : 'Digits auto-format (510 -> 5:10). Leave one box empty for single pace.'
                      : isZh
                        ? '填跑步机时速（km/h），自动换算为对应配速；只填一格则设为恒定速度。'
                        : 'Enter treadmill speed (km/h); auto-converts to pace.'}
                  </Text>
                )}

                {editError ? (
                  <Text style={{ fontSize: 11, color: theme.colors.danger }}>{editError}</Text>
                ) : null}

                <View style={{ flexDirection: 'row', gap: 6, justifyContent: 'flex-end' }}>
                  {isOverride ? (
                    <Pressable
                      disabled={savingStep}
                      onPress={() => void persistStepPaceOverride(step.index, null)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 8,
                        backgroundColor: theme.colors.surface,
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: '700', color: theme.colors.textSecondary }}>
                        {isZh ? '恢复 VDOT' : 'Reset VDOT'}
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => setEditingStepIndex(null)}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 8,
                      backgroundColor: theme.colors.surface,
                    }}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: '600', color: theme.colors.textSecondary }}>
                      {isZh ? '取消' : 'Cancel'}
                    </Text>
                  </Pressable>
                  <Pressable
                    disabled={savingStep}
                    onPress={() => {
                      const nextRange = resolveEditedRangeSecPerKm();
                      if (!nextRange) {
                        setEditError(
                          editMode === 'speed'
                            ? isZh
                              ? '请输入有效的跑步机速度（2.0–30.0 km/h）'
                              : 'Enter valid speed (2.0-30.0 km/h).'
                            : isZh
                              ? '请输入有效配速数字（如 510 → 5:10）'
                              : 'Enter valid pace digits (e.g. 510 -> 5:10).',
                        );
                        return;
                      }
                      void persistStepPaceOverride(step.index, nextRange);
                    }}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 8,
                      backgroundColor: theme.colors.accent,
                      opacity: savingStep ? 0.6 : 1,
                    }}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: '700', color: theme.colors.accentText }}>
                      {isZh ? '保存配速' : 'Save Pace'}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {/* Quiet Audio Cue Line */}
            {step.audioCue ? (
              <View style={styles.audioCueLine}>
                <Ionicons
                  name="volume-high-outline"
                  size={12}
                  color={theme.colors.textMuted}
                />
                <Text
                  style={[
                    theme.typography.caption,
                    { color: theme.colors.textSecondary, flex: 1, fontStyle: 'italic' },
                  ]}
                >
                  “{step.audioCue}”
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </View>
    );
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardSafeView isModal style={[styles.backdrop, { backgroundColor: theme.colors.overlay }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <View
          style={[
            styles.sheet,
            theme.surface.cardStyle,
            theme.shadows.elevated,
          ]}
        >
          {/* Modal Header */}
          <View
            style={[
              styles.modalHeader,
              { borderBottomColor: theme.colors.border },
            ]}
          >
            <View style={styles.headerMeta}>
              <View style={styles.headerLabelRow}>
                <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                  {getWeekdayLabel(workout.dayOfWeek, t)}
                  {workout.date ? ` · ${formatShortDate(workout.date, locale)}` : ''}
                </Text>
                <Text style={[theme.typography.label, { color: theme.colors.borderStrong }]}>
                  /
                </Text>
                <View style={styles.headerTypeInline}>
                  <View style={[styles.headerDot, { backgroundColor: typeToken.solid }]} />
                  <Text style={[theme.typography.label, { color: theme.colors.textSecondary }]}>
                    {getWorkoutTypeLabel(workout.type, t)}
                  </Text>
                </View>
                <Text style={[theme.typography.label, { color: theme.colors.borderStrong }]}>
                  /
                </Text>
                <Text
                  style={[
                    theme.typography.label,
                    {
                      color: isCompleted
                        ? theme.colors.emerald
                        : isSkipped
                          ? theme.colors.textMuted
                          : theme.colors.textSecondary,
                    },
                  ]}
                >
                  {getWorkoutStatusLabel(status, t)}
                </Text>
              </View>

              <Text style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
                {expanded.title}
              </Text>
            </View>

            <Pressable
              onPress={onClose}
              style={[styles.closeBtn, theme.surface.subtleWellStyle]}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
            >
              <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
            </Pressable>
          </View>

          {/* Scrollable Detail Content */}
          <ScrollView
            style={styles.scrollArea}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
          >
            {/* Linked Actual Activity Banner (when logged manually or bound to watch export) */}
            {linkedActivity ? (
              <View
                style={{
                  backgroundColor: theme.colors.emeraldSoft,
                  borderRadius: btnRadius,
                  padding: 12,
                  gap: 6,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="checkmark-circle" size={16} color={theme.colors.emerald} />
                    <Text style={[theme.typography.captionStrong, { color: theme.colors.emerald }]}>
                      {pl(locale, 'Logged Actual Run', '实跑完成成绩')}
                    </Text>
                  </View>
                  <Pressable onPress={onOpenLogModal} hitSlop={8}>
                    <Text style={[theme.typography.captionStrong, { color: theme.colors.accent }]}>
                      {pl(locale, 'Edit / Rebind', '修改 / 换绑')}
                    </Text>
                  </Pressable>
                </View>
                <Text
                  style={[
                    theme.typography.bodyStrong,
                    {
                      color: theme.colors.textPrimary,
                      fontFamily: theme.typography.mono.fontFamily,
                    },
                  ]}
                >
                  {formatDistance(linkedActivity.distanceMeters, unitSystem, 2)} ·{' '}
                  {formatPace(linkedActivity.avgPaceSecPerKm, unitSystem)} ·{' '}
                  {formatDuration(linkedActivity.movingSec || linkedActivity.elapsedSec)}
                </Text>
                {(linkedActivity.avgHr || linkedActivity.avgCadenceSpm) ? (
                  <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                    {linkedActivity.avgHr ? `♥ ${linkedActivity.avgHr} bpm` : ''}
                    {linkedActivity.avgHr && linkedActivity.avgCadenceSpm ? ' · ' : ''}
                    {linkedActivity.avgCadenceSpm
                      ? `${linkedActivity.avgCadenceSpm} ${pl(locale, 'spm', '步/分')}`
                      : ''}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {/* Clean Plan A / Plan B Switcher inside Modal */}
            {workout.alternative && (
              <View style={[styles.variantSwitcherBox, theme.surface.subtleWellStyle]}>
                <View style={styles.variantSwitcherHeader}>
                  <Text style={[theme.typography.label, { color: theme.colors.textSecondary }]}>
                    {t('plan.activeVariantBadge', { variant: activeChoice })}
                  </Text>
                  <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                    {pl(locale, 'Tap to switch A/B variant', '点击即时切换 A/B 方案')}
                  </Text>
                </View>

                <View style={styles.variantCardsRow}>
                  {(['A', 'B'] as const).map((choice) => {
                    const variantObj = choice === 'A' ? workout.primary : workout.alternative!;
                    const selected = activeChoice === choice;
                    const vSurface = getSurfaceLabel(variantObj.surface, locale);

                    return (
                      <Pressable
                        key={choice}
                        onPress={() => onToggleVariant(choice)}
                        style={[
                          styles.variantChoiceCard,
                          {
                            backgroundColor: selected
                              ? theme.colors.surface
                              : 'transparent',
                            borderRadius: Math.max(6, btnRadius - 2),
                          },
                          selected && theme.shadows.card,
                        ]}
                      >
                        <View style={styles.variantChoiceTop}>
                          <View
                            style={[
                              styles.variantChoiceTag,
                              {
                                backgroundColor: selected
                                  ? theme.colors.accent
                                  : theme.colors.surfaceMuted,
                                borderRadius: Math.max(4, chipRadius - 1),
                              },
                            ]}
                          >
                            <Text
                              style={[
                                theme.typography.micro,
                                {
                                  color: selected
                                    ? theme.colors.accentText
                                    : theme.colors.textSecondary,
                                },
                              ]}
                            >
                              {choice === 'A' ? t('plan.primaryOption') : t('plan.alternateOption')}
                            </Text>
                          </View>
                          {vSurface && (
                            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                              {vSurface}
                            </Text>
                          )}
                        </View>
                        <Text
                          numberOfLines={2}
                          style={[
                            theme.typography.captionStrong,
                            {
                              color: selected
                                ? theme.colors.textPrimary
                                : theme.colors.textSecondary,
                            },
                          ]}
                        >
                          {variantObj.title}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Unified 3-Column Typographic Telemetry Strip */}
            <View style={[styles.telemetryStrip, theme.surface.subtleWellStyle]}>
              <View style={styles.telemetryCell}>
                <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                  {t('common.distance').toUpperCase()}
                </Text>
                <Text
                  style={[
                    theme.typography.monoStrong,
                    { color: theme.colors.textPrimary, fontSize: 16 },
                  ]}
                >
                  {expanded.totalEstimatedDistanceMeters > 0
                    ? formatDistance(expanded.totalEstimatedDistanceMeters, unitSystem, 2)
                    : '—'}
                </Text>
              </View>

              <View
                style={[styles.telemetryDivider, { backgroundColor: theme.colors.border }]}
              />

              <View style={styles.telemetryCell}>
                <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                  {t('common.duration').toUpperCase()}
                </Text>
                <Text
                  style={[
                    theme.typography.monoStrong,
                    { color: theme.colors.textPrimary, fontSize: 16 },
                  ]}
                >
                  {expanded.totalEstimatedDurationSec > 0
                    ? formatDuration(expanded.totalEstimatedDurationSec)
                    : '—'}
                </Text>
              </View>

              <View
                style={[styles.telemetryDivider, { backgroundColor: theme.colors.border }]}
              />

              <View style={styles.telemetryCell}>
                <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                  {t('common.tss').toUpperCase()}
                </Text>
                <Text
                  style={[
                    theme.typography.monoStrong,
                    { color: theme.colors.accent, fontSize: 16 },
                  ]}
                >
                  {displayedTss > 0 ? `${displayedTss}` : '0'}
                </Text>
              </View>
            </View>

            {/* Summary & Surface */}
            {(activeVariantObj.summary || surfaceLabel) && (
              <View style={styles.summaryBlock}>
                {activeVariantObj.summary ? (
                  <Text style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
                    {activeVariantObj.summary}
                  </Text>
                ) : null}
                {surfaceLabel && (
                  <View style={styles.surfaceLine}>
                    <Ionicons name="location-outline" size={13} color={theme.colors.textMuted} />
                    <Text style={[theme.typography.caption, { color: theme.colors.textMuted }]}>
                      {pl(locale, 'Recommended surface:', '推荐场地:')} {surfaceLabel}
                    </Text>
                  </View>
                )}
              </View>
            )}

            {/* Expanded Intensity Profile Bar */}
            {expanded.steps.length > 0 && (
              <View style={styles.profileBarWrap}>
                <WorkoutStepBar steps={expanded.steps} height={28} maxSegments={40} />
              </View>
            )}

            {/* Vertical Transit-Rail Timeline */}
            <View style={styles.stepsSection}>
              <View style={styles.stepsSectionHeader}>
                <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                  {t('plan.workoutSteps')}
                </Text>
                <Text
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.textMuted, fontVariant: ['tabular-nums'] },
                  ]}
                >
                  {expanded.steps.length}{' '}
                  {pl(locale, expanded.steps.length === 1 ? 'step' : 'steps', '个分段')}
                  {' · '}
                  {pl(locale, 'Tap pace to edit', '点配速可改')}
                </Text>
              </View>

              {expanded.steps.length > 0 ? (
                <View style={styles.transitRailList}>
                  {expanded.steps.map(renderTransitRailStep)}
                </View>
              ) : (
                <View style={[styles.emptyStepsBox, theme.surface.subtleWellStyle]}>
                  <Ionicons name="leaf-outline" size={17} color={theme.colors.emerald} />
                  <Text
                    style={[
                      theme.typography.body,
                      { color: theme.colors.textSecondary, flex: 1 },
                    ]}
                  >
                    {t('plan.restDayTip')}
                  </Text>
                </View>
              )}
            </View>
          </ScrollView>

          {/* Footer Action Buttons — State-aware lifecycle */}
          <View
            style={[
              styles.footerActions,
              { borderTopColor: theme.colors.border },
            ]}
          >
            {isCompleted ? (
              <>
                {linkedActivity ? (
                  <Pressable
                    onPress={() => {
                      onClose();
                      if (onViewActivity) {
                        onViewActivity(linkedActivity);
                      } else {
                        onOpenLogModal();
                      }
                    }}
                    style={({ pressed }) => [
                      styles.primaryCta,
                      {
                        backgroundColor: pressed
                          ? theme.colors.accentPressed
                          : theme.colors.accent,
                        borderRadius: btnRadius,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={pl(locale, 'View Activity', '查看本次记录')}
                  >
                    <Ionicons name="stats-chart-outline" size={16} color={theme.colors.accentText} />
                    <Text style={[theme.typography.bodyStrong, { color: theme.colors.accentText }]}>
                      {pl(locale, 'View Activity', '查看本次记录')}
                    </Text>
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={onOpenLogModal}
                    style={({ pressed }) => [
                      styles.primaryCta,
                      {
                        backgroundColor: pressed
                          ? theme.colors.accentPressed
                          : theme.colors.accent,
                        borderRadius: btnRadius,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={pl(locale, 'Log / Bind Import File', '补录成绩 / 绑定导入文件')}
                  >
                    <Ionicons name="create-outline" size={16} color={theme.colors.accentText} />
                    <Text style={[theme.typography.bodyStrong, { color: theme.colors.accentText }]}>
                      {pl(locale, 'Log / Bind Import File', '补录成绩 / 绑定导入文件')}
                    </Text>
                  </Pressable>
                )}

                <View style={styles.secondaryActionsRow}>
                  {linkedActivity && onShareActivity ? (
                    <Pressable
                      onPress={() => {
                        onClose();
                        onShareActivity(linkedActivity);
                      }}
                      style={({ pressed }) => [
                        styles.secondaryBtn,
                        theme.surface.subtleWellStyle,
                        {
                          backgroundColor: theme.colors.accentSoft,
                          borderRadius: btnRadius,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <Ionicons name="share-outline" size={15} color={theme.colors.accent} />
                      <Text
                        numberOfLines={1}
                        style={[theme.typography.captionStrong, { color: theme.colors.accent }]}
                      >
                        {pl(locale, 'Share Card', '分享卡片')}
                      </Text>
                    </Pressable>
                  ) : null}

                  <Pressable
                    onPress={() => onUpdateStatus('planned')}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      theme.surface.subtleWellStyle,
                      {
                        borderRadius: btnRadius,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Ionicons
                      name="refresh-outline"
                      size={15}
                      color={theme.colors.textSecondary}
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        theme.typography.captionStrong,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      {pl(locale, 'Reset to Planned', '恢复为待执行')}
                    </Text>
                  </Pressable>
                </View>
              </>
            ) : isSkipped ? (
              <Pressable
                onPress={() => onUpdateStatus('planned')}
                style={({ pressed }) => [
                  styles.primaryCta,
                  theme.surface.subtleWellStyle,
                  {
                    borderRadius: btnRadius,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={pl(locale, 'Reset to Planned', '恢复为待执行')}
              >
                <Ionicons name="refresh-outline" size={16} color={theme.colors.textPrimary} />
                <Text style={[theme.typography.bodyStrong, { color: theme.colors.textPrimary }]}>
                  {pl(locale, 'Reset to Planned', '恢复为待执行')}
                </Text>
              </Pressable>
            ) : isRest || isCrossTraining ? (
              <>
                <Pressable
                  onPress={() => onUpdateStatus('completed')}
                  style={({ pressed }) => [
                    styles.primaryCta,
                    {
                      backgroundColor: pressed
                        ? theme.colors.surfaceMuted
                        : theme.colors.emeraldSoft,
                      borderRadius: btnRadius,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isRest
                      ? pl(locale, 'Complete Rest Day', '打卡完成休息')
                      : pl(locale, 'Complete Cross-Training', '打卡完成交叉训练')
                  }
                >
                  <Ionicons
                    name="checkmark-circle-outline"
                    size={16}
                    color={theme.colors.emerald}
                  />
                  <Text style={[theme.typography.bodyStrong, { color: theme.colors.emerald }]}>
                    {isRest
                      ? pl(locale, 'Complete Rest Day', '打卡完成休息')
                      : pl(locale, 'Complete Cross-Training', '打卡完成交叉训练')}
                  </Text>
                </Pressable>
                <View style={styles.secondaryActionsRow}>
                  <Pressable
                    onPress={() => onUpdateStatus('skipped')}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      theme.surface.subtleWellStyle,
                      {
                        borderRadius: btnRadius,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Ionicons
                      name="play-skip-forward-outline"
                      size={15}
                      color={theme.colors.textSecondary}
                    />
                    <Text
                      style={[
                        theme.typography.captionStrong,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      {t('plan.markSkipped')}
                    </Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <Pressable
                  onPress={() => {
                    onClose();
                    onStartWorkout(workout);
                  }}
                  style={({ pressed }) => [
                    styles.primaryCta,
                    {
                      backgroundColor: pressed
                        ? theme.colors.accentPressed
                        : theme.colors.accent,
                      borderRadius: btnRadius,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={t('plan.startWorkout')}
                >
                  <Ionicons name="play" size={15} color={theme.colors.accentText} />
                  <Text style={[theme.typography.bodyStrong, { color: theme.colors.accentText }]}>
                    {t('plan.startWorkout')}
                  </Text>
                </Pressable>

                <View style={styles.secondaryActionsRow}>
                  <Pressable
                    onPress={onOpenLogModal}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      theme.surface.subtleWellStyle,
                      {
                        backgroundColor: theme.colors.accentSoft,
                        borderRadius: btnRadius,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Ionicons
                      name="create-outline"
                      size={15}
                      color={theme.colors.accent}
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        theme.typography.captionStrong,
                        { color: theme.colors.accent },
                      ]}
                    >
                      {linkedActivity
                        ? pl(locale, 'Edit Result', '修改实跑')
                        : pl(locale, 'Log / Bind', '补录实跑')}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => onUpdateStatus('completed')}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      theme.surface.subtleWellStyle,
                      {
                        backgroundColor: theme.colors.emeraldSoft,
                        borderRadius: btnRadius,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Ionicons
                      name="checkmark-circle-outline"
                      size={15}
                      color={theme.colors.emerald}
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        theme.typography.captionStrong,
                        { color: theme.colors.emerald },
                      ]}
                    >
                      {t('plan.markCompleted')}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => onUpdateStatus('skipped')}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      theme.surface.subtleWellStyle,
                      {
                        borderRadius: btnRadius,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Ionicons
                      name="play-skip-forward-outline"
                      size={15}
                      color={theme.colors.textSecondary}
                    />
                    <Text
                      style={[
                        theme.typography.captionStrong,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      {t('plan.markSkipped')}
                    </Text>
                  </Pressable>
                </View>
              </>
            )}
          </View>
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 14,
  },
  sheet: {
    width: '100%',
    maxWidth: 640,
    maxHeight: '90%',
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerMeta: {
    flex: 1,
    gap: 4,
  },
  headerLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  headerTypeInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  headerDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollArea: {
    flexGrow: 0,
  },
  scrollContent: {
    padding: 16,
    gap: 14,
  },
  variantSwitcherBox: {
    padding: 10,
    gap: 8,
  },
  variantSwitcherHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  variantCardsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  variantChoiceCard: {
    flex: 1,
    padding: 10,
    gap: 5,
  },
  variantChoiceTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
    flexWrap: 'wrap',
  },
  variantChoiceTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  telemetryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 11,
    paddingHorizontal: 8,
  },
  telemetryCell: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  telemetryDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
  },
  summaryBlock: {
    gap: 5,
  },
  surfaceLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  profileBarWrap: {
    width: '100%',
  },
  stepsSection: {
    gap: 8,
  },
  stepsSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  transitRailList: {
    paddingTop: 2,
  },
  railRepeatHeaderRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    minHeight: 24,
  },
  railStepRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  railCol: {
    width: 24,
    alignItems: 'center',
  },
  railSegmentFull: {
    width: 2,
    flex: 1,
  },
  railLineTop: {
    width: 2,
    height: 10,
  },
  railLineBottom: {
    width: 2,
    flex: 1,
    minHeight: 16,
  },
  railDotWork: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  railDotTerminus: {
    width: 12,
    height: 12,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railDotInnerCore: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  railDotRecovery: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 2,
  },
  repeatBranchBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingLeft: 10,
    paddingTop: 6,
    paddingBottom: 2,
  },
  railStepContent: {
    flex: 1,
    paddingLeft: 10,
    paddingTop: 3,
    paddingBottom: 13,
    gap: 5,
  },
  stepTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  stepRoleCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexWrap: 'wrap',
    flex: 1,
  },
  stepDurationCol: {
    alignItems: 'flex-end',
  },
  targetsWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
    marginTop: 1,
  },
  paceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3.5,
  },
  paceChipDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  quietChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3.5,
  },
  audioCueLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 1,
  },
  emptyStepsBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
  },
  footerActions: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  primaryCta: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  secondaryActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 8,
  },
});
