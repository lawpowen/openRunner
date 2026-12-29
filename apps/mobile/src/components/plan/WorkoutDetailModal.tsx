import React from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type {
  ExpandedStep,
  PaceZoneTable,
  PlannedWorkout,
  VariantChoice,
  WorkoutStatus,
} from '@openrunner/core';
import {
  expandWorkout,
  formatDistance,
  formatDuration,
  formatPaceRange,
} from '@openrunner/core';
import { useApp, useTheme } from '../../store/AppContext';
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
  onClose: () => void;
  onToggleVariant: (choice: VariantChoice) => void;
  onUpdateStatus: (status: WorkoutStatus) => void;
  onStartWorkout: (workout: PlannedWorkout) => void;
}

export function WorkoutDetailModal({
  visible,
  workout,
  paceZones,
  onClose,
  onToggleVariant,
  onUpdateStatus,
  onStartWorkout,
}: WorkoutDetailModalProps): React.ReactElement | null {
  const { unitSystem, locale, t } = useApp();
  const { theme } = useTheme();

  if (!workout || !paceZones) {
    return null;
  }

  const activeChoice: VariantChoice =
    workout.activeVariant === 'B' && workout.alternative ? 'B' : 'A';
  const activeVariantObj =
    activeChoice === 'B' && workout.alternative ? workout.alternative : workout.primary;
  const expanded = expandWorkout(workout, paceZones, activeChoice);
  const status: WorkoutStatus = workout.status ?? 'planned';
  const isCompleted = status === 'completed';
  const isSkipped = status === 'skipped';
  const typeToken = theme.colors.paceZones[getWorkoutTypePaceZone(workout.type)];
  const surfaceLabel = getSurfaceLabel(activeVariantObj.surface, locale);

  const displayedTss = Math.round(
    expanded.estimatedTss > 0 ? expanded.estimatedTss : (workout.estimatedTss ?? 0),
  );

  const btnRadius = theme.surface.buttonRadius;
  const chipRadius = Math.max(5, btnRadius - 4);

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

            {/* Borderless Pace & Secondary Target Chips */}
            <View style={styles.targetsWrap}>
              {step.resolvedPaceRangeSecPerKm ? (
                <View
                  style={[
                    styles.paceChip,
                    {
                      backgroundColor: isOverride
                        ? theme.colors.accentSoft
                        : zoneToken.bg,
                      borderRadius: chipRadius,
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
                </View>
              ) : (
                <View
                  style={[
                    styles.quietChip,
                    {
                      backgroundColor: theme.colors.surfaceMuted,
                      borderRadius: chipRadius,
                    },
                  ]}
                >
                  <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                    {t('zone.FREE')}
                  </Text>
                </View>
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
      <View style={[styles.backdrop, { backgroundColor: theme.colors.overlay }]}>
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
            showsVerticalScrollIndicator={false}
          >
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

          {/* Footer Action Buttons */}
          <View
            style={[
              styles.footerActions,
              { borderTopColor: theme.colors.border },
            ]}
          >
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
                onPress={() => onUpdateStatus(isCompleted ? 'planned' : 'completed')}
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  theme.surface.subtleWellStyle,
                  {
                    backgroundColor: isCompleted
                      ? theme.colors.surfaceMuted
                      : theme.colors.emeraldSoft,
                    borderRadius: btnRadius,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Ionicons
                  name={isCompleted ? 'refresh-outline' : 'checkmark-circle-outline'}
                  size={15}
                  color={isCompleted ? theme.colors.textSecondary : theme.colors.emerald}
                />
                <Text
                  style={[
                    theme.typography.captionStrong,
                    {
                      color: isCompleted ? theme.colors.textSecondary : theme.colors.emerald,
                    },
                  ]}
                >
                  {isCompleted ? t('plan.markPlanned') : t('plan.markCompleted')}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => onUpdateStatus(isSkipped ? 'planned' : 'skipped')}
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
                  name={isSkipped ? 'refresh-outline' : 'play-skip-forward-outline'}
                  size={15}
                  color={isSkipped ? theme.colors.amber : theme.colors.textSecondary}
                />
                <Text
                  style={[
                    theme.typography.captionStrong,
                    {
                      color: isSkipped ? theme.colors.amber : theme.colors.textSecondary,
                    },
                  ]}
                >
                  {isSkipped ? t('plan.markPlanned') : t('plan.markSkipped')}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </View>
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
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
  },
  secondaryActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
  },
});
