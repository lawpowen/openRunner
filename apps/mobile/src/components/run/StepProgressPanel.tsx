import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  formatDistance,
  formatDuration,
  METERS_PER_MILE,
  type PaceConfidence,
  type PaceVelocitySource,
  type UnitSystem,
  type WorkoutRunnerSnapshot,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { getHudSemanticPalette } from './hudPalette';

export type RunExecutionMode = 'gps_live' | 'sim_hills' | 'sim_track' | 'treadmill';

export interface StepProgressPanelProps {
  snapshot: WorkoutRunnerSnapshot;
  runMode: RunExecutionMode;
  gpsAccuracyM?: number;
  paceConfidence?: PaceConfidence;
  velocitySource?: PaceVelocitySource;
  satellitesUsed?: number;
  hasDualBandL5?: boolean;
  isAutoPaused: boolean;
  isManualPaused: boolean;
  unitSystem: UnitSystem;
  voiceEnabled: boolean;
  useGapAlerts: boolean;
  onToggleVoice: () => void;
  onToggleGap: () => void;
  workoutTitle: string;
  speedMultiplier?: 1 | 5;
  onToggleSpeed5x?: () => void;
}

export function StepProgressPanel({
  snapshot,
  runMode,
  gpsAccuracyM,
  paceConfidence,
  hasDualBandL5,
  unitSystem,
  voiceEnabled,
  useGapAlerts,
  onToggleVoice,
  onToggleGap,
  workoutTitle,
  speedMultiplier = 1,
  onToggleSpeed5x,
}: StepProgressPanelProps): React.ReactElement {
  const { theme, t, locale } = useCoreApp();
  const { colors, surface } = theme;
  const hud = getHudSemanticPalette(theme);

  const currentStep = snapshot.currentStep;
  const isSimulatorMode = runMode === 'sim_hills' || runMode === 'sim_track';
  const is5x = speedMultiplier === 5;

  // Row 1 Left: e.g. "STEP 2/12 · REP 1/5" or "第 2/12 段 · 重复 1/5"
  let eyebrowText: string;
  if (!snapshot.isFreeRun && snapshot.totalSteps > 0) {
    const curIdx = Math.min(snapshot.currentStepIndex + 1, snapshot.totalSteps);
    const stepPart =
      locale === 'zh-CN'
        ? `第 ${curIdx}/${snapshot.totalSteps} 段`
        : `STEP ${curIdx}/${snapshot.totalSteps}`;
    if (currentStep?.repeatContext) {
      const repPart =
        locale === 'zh-CN'
          ? `重复 ${currentStep.repeatContext.iteration}/${currentStep.repeatContext.totalRepeats}`
          : `REP ${currentStep.repeatContext.iteration}/${currentStep.repeatContext.totalRepeats}`;
      eyebrowText = `${stepPart} · ${repPart}`;
    } else {
      eyebrowText = stepPart;
    }
  } else {
    eyebrowText =
      locale === 'zh-CN'
        ? `自由跑 · 第 ${snapshot.laps.length + 1} 圈`
        : `FREE RUN · LAP ${snapshot.laps.length + 1}`;
  }

  // Row 1 Right: compact mode badge with explicit semantic signal icon (interface-craft-25 Rule 21)
  const isImuBridge = runMode === 'gps_live' && paceConfidence === 'imu_bridge';
  const modePillLabel =
    runMode === 'gps_live'
      ? isImuBridge
        ? locale === 'zh-CN'
          ? '步频估算'
          : 'CADENCE'
        : gpsAccuracyM !== undefined
          ? `${hasDualBandL5 ? 'L5' : 'GPS'} ${Math.round(gpsAccuracyM)}m`
          : locale === 'zh-CN'
            ? '搜星中'
            : 'GPS ...'
      : runMode === 'treadmill'
        ? locale === 'zh-CN'
          ? '跑步机'
          : 'TM'
        : runMode === 'sim_track'
          ? 'SIM 400m'
          : 'SIM';

  const gpsSignalIcon: keyof typeof Ionicons.glyphMap | null =
    runMode !== 'gps_live'
      ? null
      : isImuBridge
        ? 'footsteps-outline'
        : gpsAccuracyM !== undefined && gpsAccuracyM <= 10
          ? 'radio'
          : gpsAccuracyM !== undefined && gpsAccuracyM <= 20
            ? 'radio-outline'
            : 'locate-outline';

  const gpsSignalColor =
    runMode !== 'gps_live'
      ? colors.hudTextPrimary
      : isImuBridge
        ? colors.hudAccent
        : gpsAccuracyM !== undefined && gpsAccuracyM <= 10
          ? hud.good
          : gpsAccuracyM !== undefined && gpsAccuracyM <= 25
            ? hud.warn
            : colors.hudTextSecondary;

  // Row 2 Left: bold 16px step title (serif on heritage)
  const stepTitle = currentStep ? currentStep.label : workoutTitle || t('run.freeRun');

  // Row 2 Right: bold 14px tabular remaining distance/time (or current split remaining in free run)
  const remainingText = (() => {
    if (currentStep) {
      if (snapshot.stepRemainingMeters !== undefined) {
        if (snapshot.stepRemainingMeters < 1000 && unitSystem === 'metric') {
          return `${Math.round(snapshot.stepRemainingMeters)} m`;
        }
        return formatDistance(snapshot.stepRemainingMeters, unitSystem, 2);
      }
      if (snapshot.stepRemainingSec !== undefined) {
        return formatDuration(snapshot.stepRemainingSec);
      }
      return locale === 'zh-CN' ? '手动计圈' : 'LAP';
    }
    const splitDist = unitSystem === 'imperial' ? METERS_PER_MILE : 1000;
    const remSplitM = Math.max(0, splitDist - (snapshot.totalDistanceMeters % splitDist));
    if (unitSystem === 'metric') {
      return `${Math.round(remSplitM)} m`;
    }
    return formatDistance(remSplitM, unitSystem, 2);
  })();

  // Row 3: 4px progress bar fill
  const progressRatio = (() => {
    if (!snapshot.isFreeRun && currentStep) {
      return Math.max(0, Math.min(1, snapshot.stepProgress));
    }
    const splitDist = unitSystem === 'imperial' ? METERS_PER_MILE : 1000;
    return Math.max(0, Math.min(1, (snapshot.totalDistanceMeters % splitDist) / splitDist));
  })();
  const progressPct = Math.round(progressRatio * 1000) / 10;

  return (
    <View style={styles.container}>
      {/* Row 1: Eyebrow + Compact Status Pills */}
      <View style={styles.row1}>
        <Text
          style={[
            styles.eyebrow,
            {
              color: colors.hudTextSecondary,
            },
          ]}
          numberOfLines={1}
        >
          {eyebrowText}
        </Text>

        <View style={styles.pillsRow}>
          {runMode !== 'treadmill' && (
            <Pressable
              onPress={onToggleGap}
              hitSlop={8}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.actionShell,
                {
                  backgroundColor: useGapAlerts ? hud.softAccentBg : hud.pillBg,
                  borderRadius: hud.hudButtonRadius,
                  borderWidth: hud.isZine ? 1.5 : 0,
                  borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.pillText,
                  {
                    color: useGapAlerts ? hud.softAccentFg : colors.hudTextSecondary,
                  },
                ]}
              >
                {useGapAlerts
                  ? locale === 'zh-CN'
                    ? 'GAP 开启'
                    : 'GAP ON'
                  : locale === 'zh-CN'
                    ? 'GAP 关闭'
                    : 'GAP OFF'}
              </Text>
            </Pressable>
          )}

          {isSimulatorMode && onToggleSpeed5x && (
            <Pressable
              onPress={onToggleSpeed5x}
              hitSlop={8}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.actionShell,
                {
                  backgroundColor: is5x ? hud.softAccentBg : hud.pillBg,
                  borderRadius: hud.hudButtonRadius,
                  borderWidth: hud.isZine ? 1.5 : 0,
                  borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.pillText,
                  {
                    color: is5x ? hud.softAccentFg : colors.hudTextSecondary,
                  },
                ]}
              >
                {is5x ? (locale === 'zh-CN' ? '5倍速开' : '5x ON') : locale === 'zh-CN' ? '5倍速' : '5x'}
              </Text>
            </Pressable>
          )}

          <View
            style={[
              styles.statusTagShell,
              {
                backgroundColor: hud.pillBg,
                borderRadius: hud.statusTagRadius,
                borderWidth: hud.isZine ? 1.5 : 0,
                borderColor: hud.isZine ? colors.hudBorder : 'transparent',
              },
            ]}
          >
            {gpsSignalIcon ? (
              <Ionicons name={gpsSignalIcon} size={14} color={gpsSignalColor} />
            ) : null}
            <Text style={[styles.pillText, { color: colors.hudTextPrimary }]}>
              {modePillLabel}
            </Text>
          </View>

          <Pressable
            onPress={onToggleVoice}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={
              voiceEnabled
                ? locale === 'zh-CN'
                  ? '关闭语音教练'
                  : 'Mute voice coach'
                : locale === 'zh-CN'
                  ? '开启语音教练'
                  : 'Unmute voice coach'
            }
            style={({ pressed }) => [
              styles.iconActionShell,
              {
                backgroundColor: hud.pillBg,
                borderRadius: hud.hudButtonRadius,
                borderWidth: hud.isZine ? 1.5 : 0,
                borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Ionicons
              name={voiceEnabled ? 'volume-high' : 'volume-mute'}
              size={18}
              color={voiceEnabled ? colors.hudTextPrimary : colors.hudTextSecondary}
            />
          </Pressable>
        </View>
      </View>

      {/* Row 2: Bold 16px Step Title + Bold 14px Remaining */}
      <View style={styles.row2}>
        <Text
          style={[
            styles.stepTitle,
            {
              color: colors.hudTextPrimary,
              fontFamily: surface.displayFontFamily,
            },
          ]}
          numberOfLines={1}
        >
          {stepTitle}
        </Text>

        <Text
          style={[
            styles.remainingValue,
            {
              color: colors.hudAccent,
              fontFamily: surface.numericFontFamily,
            },
          ]}
          numberOfLines={1}
        >
          {remainingText}
        </Text>
      </View>

      {/* Row 3: Ultra-Slim 4px Full-Width Progress Bar */}
      <View style={[styles.progressTrack, { backgroundColor: hud.pillBg }]}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${progressPct}%`,
              backgroundColor: colors.hudAccent,
            },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  row1: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 40,
  },
  eyebrow: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    flexShrink: 1,
  },
  pillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  actionShell: {
    height: 40,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusTagShell: {
    height: 40,
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconActionShell: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  row2: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
    marginTop: 8,
  },
  stepTitle: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '700',
    flex: 1,
  },
  remainingValue: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    width: '100%',
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: 8,
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
});
