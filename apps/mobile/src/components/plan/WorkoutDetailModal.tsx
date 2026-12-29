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

  const renderStepRow = (step: ExpandedStep) => {
    const stepZone = getStepPaceZone(step);
    const zoneToken = theme.colors.paceZones[stepZone];
    const hrToken = step.target?.hrZone ? theme.colors.hrZones[step.target.hrZone] : null;
    const isOverride = step.paceSource === 'override';
    const isZonePace = step.paceSource === 'zone';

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
      <View
        key={step.index}
        style={[
          styles.stepRow,
          {
            backgroundColor: theme.colors.surfaceMuted,
            borderColor: theme.colors.border,
            borderRadius: theme.radius.md,
          },
        ]}
      >
        {/* Left semantic color bar */}
        <View style={[styles.stepLeftBar, { backgroundColor: zoneToken.solid }]} />

        <View style={styles.stepContent}>
          {/* Step header line: index + role + repeat context + duration */}
          <View style={styles.stepHeaderRow}>
            <View style={styles.stepTagsLeft}>
              <Text
                style={[
                  theme.typography.mono,
                  { color: theme.colors.textMuted, fontSize: 11 },
                ]}
              >
                #{step.index + 1}
              </Text>

              <View
                style={[
                  styles.rolePill,
                  {
                    backgroundColor: zoneToken.bg,
                    borderColor: zoneToken.border,
                  },
                ]}
              >
                <Text style={[theme.typography.micro, { color: zoneToken.fg }]}>
                  {getStepRoleLabel(step.role, t)}
                </Text>
              </View>

              {step.repeatContext && (
                <View
                  style={[
                    styles.repeatPill,
                    {
                      backgroundColor: theme.colors.accentSoft,
                      borderColor: theme.colors.accentBorder,
                    },
                  ]}
                >
                  <Ionicons name="repeat" size={10} color={theme.colors.accentText} />
                  <Text
                    style={[
                      theme.typography.micro,
                      {
                        color: theme.colors.accentText,
                        fontVariant: ['tabular-nums'],
                      },
                    ]}
                  >
                    {pl(
                      locale,
                      `Rep ${step.repeatContext.iteration}/${step.repeatContext.totalRepeats}`,
                      `第 ${step.repeatContext.iteration}/${step.repeatContext.totalRepeats} 组`,
                    )}
                  </Text>
                </View>
              )}
            </View>

            <View style={styles.durationCol}>
              <Text
                style={[
                  theme.typography.monoStrong,
                  { color: theme.colors.textPrimary, fontSize: 13 },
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

          {/* Step label & repeat block label */}
          <View style={styles.stepTitleLine}>
            <Text
              style={[
                theme.typography.bodyStrong,
                { color: theme.colors.textPrimary },
              ]}
            >
              {step.label}
            </Text>
            {step.repeatContext?.blockLabel ? (
              <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                {step.repeatContext.blockLabel}
              </Text>
            ) : null}
          </View>

          {/* Pace Target & Secondary Targets (HR Zone, HR BPM, RPE) */}
          <View style={styles.targetsWrap}>
            {step.resolvedPaceRangeSecPerKm ? (
              <View
                style={[
                  styles.paceTargetPill,
                  {
                    backgroundColor: isOverride ? theme.colors.purpleSoft : zoneToken.bg,
                    borderColor: isOverride ? theme.colors.purple : zoneToken.border,
                  },
                ]}
              >
                <Text
                  style={[
                    theme.typography.monoStrong,
                    {
                      color: isOverride ? theme.colors.purple : zoneToken.fg,
                      fontSize: 12,
                    },
                  ]}
                >
                  {formatPaceRange(step.resolvedPaceRangeSecPerKm, unitSystem)}
                </Text>
                <View
                  style={[
                    styles.paceSourceChip,
                    {
                      backgroundColor: isOverride ? theme.colors.purple : zoneToken.solid,
                    },
                  ]}
                >
                  <Text style={[theme.typography.micro, { color: '#FFFFFF', fontSize: 9 }]}>
                    {isOverride
                      ? pl(locale, 'OVERRIDE', '指定配速')
                      : isZonePace && step.target?.paceZone
                        ? `${pl(locale, 'VDOT', 'VDOT')} ${step.target.paceZone}`
                        : pl(locale, 'ZONE', '区间')}
                  </Text>
                </View>
              </View>
            ) : (
              <View
                style={[
                  styles.secondaryPill,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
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
                  styles.secondaryPill,
                  { backgroundColor: hrToken.bg, borderColor: hrToken.border },
                ]}
              >
                <Ionicons name="heart" size={10} color={hrToken.fg} />
                <Text style={[theme.typography.micro, { color: hrToken.fg }]}>
                  {step.target.hrZone}
                </Text>
              </View>
            )}

            {step.target?.hrBpmRange && (
              <View
                style={[
                  styles.secondaryPill,
                  { backgroundColor: theme.colors.dangerSoft, borderColor: theme.colors.danger },
                ]}
              >
                <Ionicons name="heart-outline" size={10} color={theme.colors.danger} />
                <Text
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.danger, fontVariant: ['tabular-nums'] },
                  ]}
                >
                  {step.target.hrBpmRange[0]}–{step.target.hrBpmRange[1]} {t('common.bpm')}
                </Text>
              </View>
            )}

            {step.target?.rpeRange && (
              <View
                style={[
                  styles.secondaryPill,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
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

          {/* Audio Cue Strip */}
          {step.audioCue ? (
            <View
              style={[
                styles.audioCueBox,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
            >
              <Ionicons name="volume-high-outline" size={13} color={theme.colors.accentText} />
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
            theme.shadows.elevated,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.borderStrong,
              borderRadius: theme.radius.xl,
            },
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
              <View style={styles.headerPillsRow}>
                <Text style={[theme.typography.captionStrong, { color: theme.colors.textSecondary }]}>
                  {getWeekdayLabel(workout.dayOfWeek, t)}
                  {workout.date ? ` · ${formatShortDate(workout.date, locale)}` : ''}
                </Text>

                <View
                  style={[
                    styles.headerBadge,
                    { backgroundColor: typeToken.bg, borderColor: typeToken.border },
                  ]}
                >
                  <Text style={[theme.typography.micro, { color: typeToken.fg }]}>
                    {getWorkoutTypeLabel(workout.type, t)}
                  </Text>
                </View>

                <View
                  style={[
                    styles.headerBadge,
                    {
                      backgroundColor: isCompleted
                        ? theme.colors.emeraldSoft
                        : theme.colors.surfaceMuted,
                      borderColor: isCompleted ? theme.colors.emerald : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      theme.typography.micro,
                      { color: isCompleted ? theme.colors.emerald : theme.colors.textSecondary },
                    ]}
                  >
                    {getWorkoutStatusLabel(status, t)}
                  </Text>
                </View>
              </View>

              <Text style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
                {expanded.title}
              </Text>
            </View>

            <Pressable
              onPress={onClose}
              style={[
                styles.closeBtn,
                { backgroundColor: theme.colors.surfaceMuted },
              ]}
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
            {/* Full Plan A / Plan B Switcher inside Modal */}
            {workout.alternative && (
              <View
                style={[
                  styles.variantSwitcherBox,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radius.md,
                  },
                ]}
              >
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
                    const accentColor = choice === 'A' ? theme.colors.accent : theme.colors.purple;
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
                            borderColor: selected ? accentColor : theme.colors.border,
                            borderWidth: selected ? 1.5 : 1,
                            borderRadius: theme.radius.sm,
                          },
                        ]}
                      >
                        <View style={styles.variantChoiceTop}>
                          <View
                            style={[
                              styles.variantChoiceTag,
                              {
                                backgroundColor: selected
                                  ? accentColor
                                  : theme.colors.surface,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                theme.typography.micro,
                                { color: selected ? '#FFFFFF' : theme.colors.textSecondary },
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

            {/* Hero Telemetry Strip */}
            <View style={styles.heroStatsRow}>
              <View
                style={[
                  styles.heroStatCard,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radius.md,
                  },
                ]}
              >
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
                style={[
                  styles.heroStatCard,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radius.md,
                  },
                ]}
              >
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
                style={[
                  styles.heroStatCard,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: theme.colors.border,
                    borderRadius: theme.radius.md,
                  },
                ]}
              >
                <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                  {t('common.tss').toUpperCase()}
                </Text>
                <Text
                  style={[
                    theme.typography.monoStrong,
                    { color: theme.colors.sky, fontSize: 16 },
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

            {/* Expanded Intensity Step Bar */}
            {expanded.steps.length > 0 && (
              <View style={styles.profileBarWrap}>
                <WorkoutStepBar steps={expanded.steps} height={34} maxSegments={40} />
              </View>
            )}

            {/* Complete Expanded Step-by-Step Table */}
            <View style={styles.stepsSection}>
              <View style={styles.stepsSectionHeader}>
                <Text style={[theme.typography.label, { color: theme.colors.textSecondary }]}>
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
                <View style={styles.stepsList}>
                  {expanded.steps.map(renderStepRow)}
                </View>
              ) : (
                <View
                  style={[
                    styles.emptyStepsBox,
                    {
                      backgroundColor: theme.colors.surfaceMuted,
                      borderColor: theme.colors.border,
                      borderRadius: theme.radius.md,
                    },
                  ]}
                >
                  <Ionicons name="leaf-outline" size={18} color={theme.colors.emerald} />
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
                theme.shadows.accentGlow,
                {
                  backgroundColor: pressed
                    ? theme.colors.accentPressed
                    : theme.colors.accent,
                  borderRadius: theme.radius.md,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={t('plan.startWorkout')}
            >
              <Ionicons name="play" size={16} color="#FFFFFF" />
              <Text style={[theme.typography.bodyStrong, { color: '#FFFFFF' }]}>
                {t('plan.startWorkout')}
              </Text>
            </Pressable>

            <View style={styles.secondaryActionsRow}>
              <Pressable
                onPress={() => onUpdateStatus(isCompleted ? 'planned' : 'completed')}
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  {
                    backgroundColor: isCompleted
                      ? theme.colors.surfaceMuted
                      : theme.colors.emeraldSoft,
                    borderColor: isCompleted ? theme.colors.border : theme.colors.emerald,
                    borderRadius: theme.radius.sm,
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
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderColor: isSkipped ? theme.colors.amber : theme.colors.border,
                    borderRadius: theme.radius.sm,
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
    borderWidth: 1,
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  headerMeta: {
    flex: 1,
    gap: 5,
  },
  headerPillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  headerBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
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
    borderWidth: 1,
    padding: 11,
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
    padding: 9,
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
    borderRadius: 6,
  },
  heroStatsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  heroStatCard: {
    flex: 1,
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 10,
    gap: 3,
    alignItems: 'center',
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
  stepsList: {
    gap: 8,
  },
  stepRow: {
    flexDirection: 'row',
    borderWidth: 1,
    overflow: 'hidden',
  },
  stepLeftBar: {
    width: 4,
  },
  stepContent: {
    flex: 1,
    padding: 11,
    gap: 6,
  },
  stepHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  stepTagsLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
    flex: 1,
  },
  rolePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  repeatPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  durationCol: {
    alignItems: 'flex-end',
  },
  stepTitleLine: {
    gap: 1,
  },
  targetsWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  paceTargetPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 8,
    paddingRight: 4,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1,
  },
  paceSourceChip: {
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 5,
  },
  secondaryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 7,
    borderWidth: 1,
  },
  audioCueBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyStepsBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderWidth: 1,
  },
  footerActions: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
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
    borderWidth: 1,
  },
});
