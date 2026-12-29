import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  formatDistance,
  formatDuration,
  formatPaceRange,
  type ExpandedStep,
  type UnitSystem,
  type WorkoutRunnerSnapshot,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { DARK_PACE_ZONES } from '../../theme/tokens';

export type RunExecutionMode = 'gps_live' | 'sim_hills' | 'sim_track' | 'treadmill';

export interface StepProgressPanelProps {
  snapshot: WorkoutRunnerSnapshot;
  runMode: RunExecutionMode;
  gpsAccuracyM?: number;
  isAutoPaused: boolean;
  isManualPaused: boolean;
  unitSystem: UnitSystem;
  voiceEnabled: boolean;
  useGapAlerts: boolean;
  onToggleVoice: () => void;
  onToggleGap: () => void;
  workoutTitle: string;
}

function formatStepTargetBadge(step: ExpandedStep, unitSystem: UnitSystem, lapButtonLabel: string): string {
  if (step.duration.kind === 'distance') {
    if (step.duration.meters < 1000 && unitSystem === 'metric') {
      return `${Math.round(step.duration.meters)}m`;
    }
    return formatDistance(step.duration.meters, unitSystem, step.duration.meters % 1000 === 0 ? 1 : 2);
  }
  if (step.duration.kind === 'time') {
    return formatDuration(step.duration.seconds);
  }
  return lapButtonLabel;
}

export function StepProgressPanel({
  snapshot,
  runMode,
  gpsAccuracyM,
  isAutoPaused,
  isManualPaused,
  unitSystem,
  voiceEnabled,
  useGapAlerts,
  onToggleVoice,
  onToggleGap,
  workoutTitle,
}: StepProgressPanelProps): React.ReactElement {
  const { theme, t, locale } = useApp();
  const { colors, spacing, radius, typography } = theme;

  const currentStep = snapshot.currentStep;
  const nextStep = snapshot.nextStep;
  const activeZone = currentStep?.target?.paceZone ?? 'FREE';
  const zoneColors = DARK_PACE_ZONES[activeZone];

  const modeBadgeLabel =
    runMode === 'gps_live'
      ? gpsAccuracyM !== undefined
        ? t('run.gpsReady', { acc: Math.round(gpsAccuracyM) })
        : t('run.gpsAcquiring')
      : runMode === 'sim_track'
        ? t('run.gpsSimulatedTrack')
        : runMode === 'sim_hills'
          ? t('run.gpsSimulatedOutdoor')
          : t('run.treadmillMode');

  const modeBadgeColor =
    runMode === 'gps_live'
      ? colors.emerald
      : runMode === 'treadmill'
        ? colors.purple
        : colors.sky;

  const stepHeaderParts: string[] = [];
  if (!snapshot.isFreeRun && snapshot.totalSteps > 0) {
    stepHeaderParts.push(
      t('run.stepProgress', {
        current: Math.min(snapshot.currentStepIndex + 1, snapshot.totalSteps),
        total: snapshot.totalSteps,
      }),
    );
    if (currentStep?.repeatContext) {
      const repLabel =
        locale === 'zh-CN'
          ? `第 ${currentStep.repeatContext.iteration}/${currentStep.repeatContext.totalRepeats} 组`
          : `Rep ${currentStep.repeatContext.iteration}/${currentStep.repeatContext.totalRepeats}`;
      stepHeaderParts.push(repLabel);
    }
  } else {
    stepHeaderParts.push(
      locale === 'zh-CN'
        ? `自由跑 · 第 ${snapshot.laps.length + 1} 圈`
        : `${t('run.freeRun')} · Lap ${snapshot.laps.length + 1}`,
    );
  }

  const stepTitle = currentStep ? currentStep.label : workoutTitle || t('run.freeRun');

  const remainingText = (() => {
    if (!currentStep) return null;
    if (snapshot.stepRemainingMeters !== undefined) {
      if (snapshot.stepRemainingMeters < 1000 && unitSystem === 'metric') {
        return `${Math.round(snapshot.stepRemainingMeters)}m`;
      }
      return formatDistance(snapshot.stepRemainingMeters, unitSystem, 2);
    }
    if (snapshot.stepRemainingSec !== undefined) {
      return formatDuration(snapshot.stepRemainingSec);
    }
    return t('plan.lapButton');
  })();

  const progressPct = Math.round(Math.max(0, Math.min(1, snapshot.stepProgress)) * 100);

  return (
    <View style={styles.wrapper}>
      {/* Top Status Bar: Mode Pill + Auto-Pause Indicator + Quick Audio/GAP Controls */}
      <View style={styles.topRow}>
        <View style={styles.statusLeft}>
          <View
            style={[
              styles.modePill,
              {
                backgroundColor: 'rgba(15, 23, 42, 0.92)',
                borderColor: colors.hudBorder,
                borderRadius: radius.pill,
              },
            ]}
          >
            <View style={[styles.signalDot, { backgroundColor: modeBadgeColor }]} />
            <Text style={[typography.captionStrong, { color: colors.hudTextPrimary, fontSize: 11 }]}>
              {modeBadgeLabel}
            </Text>
          </View>

          {isAutoPaused && !isManualPaused && (
            <View
              style={[
                styles.pausePill,
                {
                  backgroundColor: 'rgba(245, 158, 11, 0.24)',
                  borderColor: colors.amber,
                  borderRadius: radius.pill,
                },
              ]}
            >
              <Ionicons name="pause-circle" size={13} color={colors.amber} />
              <Text style={[typography.label, { color: colors.amber, fontSize: 10 }]}>
                {t('run.autoPaused')}
              </Text>
            </View>
          )}

          {isManualPaused && (
            <View
              style={[
                styles.pausePill,
                {
                  backgroundColor: 'rgba(239, 68, 68, 0.24)',
                  borderColor: colors.danger,
                  borderRadius: radius.pill,
                },
              ]}
            >
              <Ionicons name="pause" size={12} color={colors.danger} />
              <Text style={[typography.label, { color: colors.danger, fontSize: 10 }]}>
                {locale === 'zh-CN' ? '已暂停' : 'PAUSED'}
              </Text>
            </View>
          )}
        </View>

        <View style={styles.quickToggles}>
          {runMode !== 'treadmill' && (
            <Pressable
              onPress={onToggleGap}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.iconToggle,
                {
                  backgroundColor: useGapAlerts ? 'rgba(16, 185, 129, 0.20)' : colors.hudSurface,
                  borderColor: useGapAlerts ? colors.emerald : colors.hudBorder,
                  borderRadius: radius.pill,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Text
                style={[
                  typography.label,
                  {
                    color: useGapAlerts ? colors.emerald : colors.hudTextSecondary,
                    fontSize: 10,
                  },
                ]}
              >
                GAP
              </Text>
            </Pressable>
          )}

          <Pressable
            onPress={onToggleVoice}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.iconToggle,
              {
                backgroundColor: voiceEnabled ? 'rgba(255, 90, 31, 0.20)' : colors.hudSurface,
                borderColor: voiceEnabled ? colors.accent : colors.hudBorder,
                borderRadius: radius.pill,
                opacity: pressed ? 0.75 : 1,
              },
            ]}
          >
            <Ionicons
              name={voiceEnabled ? 'volume-high' : 'volume-mute'}
              size={15}
              color={voiceEnabled ? colors.accentText : colors.hudTextSecondary}
            />
          </Pressable>
        </View>
      </View>

      {/* Active Step Execution Card */}
      <View
        style={[
          styles.stepCard,
          {
            backgroundColor: colors.hudSurface,
            borderColor: currentStep ? zoneColors.border : colors.hudBorder,
            borderRadius: radius.md,
            padding: spacing.md,
          },
        ]}
      >
        <View style={styles.stepHeaderRow}>
          <View style={styles.stepBadgeCluster}>
            <View
              style={[
                styles.zoneChip,
                {
                  backgroundColor: zoneColors.bg,
                  borderColor: zoneColors.border,
                  borderRadius: radius.xs,
                },
              ]}
            >
              <Text style={[typography.label, { color: zoneColors.fg, fontSize: 10 }]}>
                {activeZone === 'RECOVERY' ? 'REC' : activeZone}
              </Text>
            </View>
            <Text style={[typography.captionStrong, { color: colors.hudTextSecondary }]}>
              {stepHeaderParts.join(' · ')}
            </Text>
          </View>

          {remainingText && (
            <View style={styles.remainingChip}>
              <Text style={[typography.monoStrong, { color: zoneColors.fg, fontSize: 13 }]}>
                {remainingText}
              </Text>
            </View>
          )}
        </View>

        {/* Active Step Main Label & Target */}
        <View style={styles.stepTitleRow}>
          <Text
            style={[typography.h2, { color: colors.hudTextPrimary, flex: 1 }]}
            numberOfLines={1}
          >
            {stepTitle}
          </Text>
          {currentStep?.resolvedPaceRangeSecPerKm && (
            <Text style={[typography.mono, { color: zoneColors.fg, fontSize: 12 }]}>
              {formatPaceRange(currentStep.resolvedPaceRangeSecPerKm, unitSystem)}
            </Text>
          )}
        </View>

        {/* Live Step Progress Bar */}
        {!snapshot.isFreeRun && currentStep && (
          <View style={styles.progressSection}>
            <View style={styles.progressTrack}>
              <View
                style={[
                  styles.progressFill,
                  {
                    width: `${progressPct}%`,
                    backgroundColor: zoneColors.solid,
                  },
                ]}
              />
            </View>
            <Text style={[typography.mono, { color: colors.hudTextSecondary, fontSize: 11 }]}>
              {progressPct}%
            </Text>
          </View>
        )}

        {/* Next Step Preview */}
        {!snapshot.isFreeRun && (
          <View style={[styles.nextRow, { borderTopColor: colors.hudBorder }]}>
            <Ionicons name="arrow-forward-circle-outline" size={14} color={colors.hudTextSecondary} />
            {nextStep ? (
              <Text
                style={[typography.caption, { color: colors.hudTextSecondary, flex: 1 }]}
                numberOfLines={1}
              >
                {t('run.nextStep', {
                  label: `${nextStep.label} (${formatStepTargetBadge(
                    nextStep,
                    unitSystem,
                    t('plan.lapButton'),
                  )})`,
                })}
                {nextStep.resolvedPaceRangeSecPerKm
                  ? ` · ${formatPaceRange(nextStep.resolvedPaceRangeSecPerKm, unitSystem, false)}`
                  : ''}
              </Text>
            ) : (
              <Text style={[typography.caption, { color: colors.emerald, flex: 1 }]}>
                {locale === 'zh-CN' ? '最后一段课表，冲刺完成！' : 'Final step of workout — finish strong!'}
              </Text>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    gap: 10,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  statusLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    flex: 1,
  },
  modePill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 6,
  },
  signalDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  pausePill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 4,
    gap: 4,
  },
  quickToggles: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  iconToggle: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    minHeight: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepCard: {
    borderWidth: 1,
    gap: 8,
  },
  stepHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stepBadgeCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  zoneChip: {
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  remainingChip: {
    paddingLeft: 8,
  },
  stepTitleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 8,
  },
  progressSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  progressTrack: {
    flex: 1,
    height: 7,
    borderRadius: 999,
    backgroundColor: '#1E293B',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  nextRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
