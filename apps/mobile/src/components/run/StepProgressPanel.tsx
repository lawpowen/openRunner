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
import { getHudSemanticPalette, getHudZoneToken } from './hudPalette';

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

function formatStepTargetBadge(
  step: ExpandedStep,
  unitSystem: UnitSystem,
  lapButtonLabel: string,
): string {
  if (step.duration.kind === 'distance') {
    if (step.duration.meters < 1000 && unitSystem === 'metric') {
      return `${Math.round(step.duration.meters)}m`;
    }
    return formatDistance(
      step.duration.meters,
      unitSystem,
      step.duration.meters % 1000 === 0 ? 1 : 2,
    );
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
  const { colors, surface, typography } = theme;
  const hud = getHudSemanticPalette(theme);

  const currentStep = snapshot.currentStep;
  const nextStep = snapshot.nextStep;
  const activeZone = currentStep?.target?.paceZone ?? 'FREE';
  const zoneColors = getHudZoneToken(theme, activeZone);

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
      ? hud.good
      : runMode === 'treadmill'
        ? colors.hudAccent
        : hud.info;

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
        return `${Math.round(snapshot.stepRemainingMeters)} m`;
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
      {/* Top Status Strip: Mode Pill + Pause State + Quick GAP/Voice Toggles */}
      <View style={styles.topRow}>
        <View style={styles.statusLeft}>
          <View
            style={[
              styles.modePill,
              {
                backgroundColor: colors.hudSurface,
                borderRadius: surface.pillRadius,
                borderWidth: hud.isZine ? 1.5 : 0,
                borderColor: hud.isZine ? colors.hudBorder : 'transparent',
              },
            ]}
          >
            <View style={[styles.signalDot, { backgroundColor: modeBadgeColor }]} />
            <Text
              style={[typography.captionStrong, { color: colors.hudTextPrimary, fontSize: 11 }]}
              numberOfLines={1}
            >
              {modeBadgeLabel}
            </Text>
          </View>

          {isAutoPaused && !isManualPaused && (
            <View
              style={[
                styles.pausePill,
                {
                  backgroundColor: hud.warnBg,
                  borderRadius: surface.pillRadius,
                },
              ]}
            >
              <Ionicons name="pause-circle" size={12} color={hud.warnPillFg} />
              <Text style={[typography.label, { color: hud.warnPillFg, fontSize: 10 }]}>
                {t('run.autoPaused')}
              </Text>
            </View>
          )}

          {isManualPaused && (
            <View
              style={[
                styles.pausePill,
                {
                  backgroundColor: hud.dangerBg,
                  borderRadius: surface.pillRadius,
                },
              ]}
            >
              <Ionicons name="pause" size={11} color={hud.dangerPillFg} />
              <Text style={[typography.label, { color: hud.dangerPillFg, fontSize: 10 }]}>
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
                  backgroundColor: useGapAlerts ? colors.hudAccent : colors.hudSurface,
                  borderRadius: surface.pillRadius,
                  borderWidth: hud.isZine ? 1.5 : 0,
                  borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Text
                style={[
                  typography.label,
                  {
                    color: useGapAlerts ? colors.hudAccentFg : colors.hudTextSecondary,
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
                backgroundColor: voiceEnabled ? colors.hudAccent : colors.hudSurface,
                borderRadius: surface.pillRadius,
                borderWidth: hud.isZine ? 1.5 : 0,
                borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                opacity: pressed ? 0.75 : 1,
              },
            ]}
          >
            <Ionicons
              name={voiceEnabled ? 'volume-high' : 'volume-mute'}
              size={14}
              color={voiceEnabled ? colors.hudAccentFg : colors.hudTextSecondary}
            />
          </Pressable>
        </View>
      </View>

      {/* Borderless Active Step Band */}
      <View
        style={[
          styles.stepBand,
          {
            borderBottomColor: colors.hudBorder,
            borderBottomWidth: hud.dividerWidth,
          },
        ]}
      >
        <View style={styles.stepEyebrowRow}>
          <View style={styles.stepBadgeCluster}>
            <View
              style={[
                styles.zoneChip,
                {
                  backgroundColor: zoneColors.bg,
                  borderRadius: surface.pillRadius,
                },
              ]}
            >
              <Text style={[typography.label, { color: zoneColors.fg, fontSize: 9 }]}>
                {activeZone === 'RECOVERY' ? 'REC' : activeZone}
              </Text>
            </View>
            <Text style={[typography.caption, { color: colors.hudTextSecondary }]} numberOfLines={1}>
              {stepHeaderParts.join(' · ')}
            </Text>
          </View>

          {currentStep?.resolvedPaceRangeSecPerKm && (
            <Text style={[typography.mono, { color: colors.hudTextSecondary, fontSize: 11 }]}>
              {formatPaceRange(currentStep.resolvedPaceRangeSecPerKm, unitSystem)}
            </Text>
          )}
        </View>

        {/* Step Title + Remaining Distance/Time */}
        <View style={styles.stepMainRow}>
          <Text
            style={[typography.h2, { color: colors.hudTextPrimary, flex: 1 }]}
            numberOfLines={1}
          >
            {stepTitle}
          </Text>
          {remainingText && (
            <Text style={[typography.hudSubMetric, { color: colors.hudAccent }]}>
              {remainingText}
            </Text>
          )}
        </View>

        {/* Slim 4px Accent Progress Bar */}
        {!snapshot.isFreeRun && currentStep && (
          <View
            style={[
              styles.progressTrack,
              {
                backgroundColor: hud.trackBg,
                borderRadius: surface.pillRadius,
              },
            ]}
          >
            <View
              style={[
                styles.progressFill,
                {
                  width: `${progressPct}%`,
                  backgroundColor: colors.hudAccent,
                  borderRadius: surface.pillRadius,
                },
              ]}
            />
          </View>
        )}

        {/* Subtle Next-Step Whisper */}
        {!snapshot.isFreeRun && (
          <View style={styles.nextWhisperRow}>
            <Ionicons
              name="return-down-forward-outline"
              size={13}
              color={colors.hudTextSecondary}
            />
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
              <Text style={[typography.caption, { color: hud.good, flex: 1 }]}>
                {locale === 'zh-CN'
                  ? '最后一段课表，保持节奏完赛'
                  : 'Final step of workout — finish strong'}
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
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 6,
  },
  signalDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  pausePill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    gap: 4,
  },
  quickToggles: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  iconToggle: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    minHeight: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBand: {
    paddingBottom: 12,
    gap: 6,
  },
  stepEyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stepBadgeCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  zoneChip: {
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  stepMainRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 10,
  },
  progressTrack: {
    height: 4,
    width: '100%',
    overflow: 'hidden',
    marginTop: 2,
  },
  progressFill: {
    height: '100%',
  },
  nextWhisperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 1,
  },
});
