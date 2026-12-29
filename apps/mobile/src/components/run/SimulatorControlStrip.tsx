import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatPace, type UnitSystem } from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { getHudSemanticPalette } from './hudPalette';

export type SimPacePreset = 'on_pace' | 'too_fast' | 'too_slow';

export interface SimulatorControlStripProps {
  activePreset: SimPacePreset;
  isStopped: boolean;
  speedMultiplier: 1 | 5;
  simPaceSecPerKm: number;
  unitSystem: UnitSystem;
  simMode: 'simulated_outdoor' | 'simulated_track';
  onSetOnPace: () => void;
  onSetTooFast: () => void;
  onSetTooSlow: () => void;
  onToggleRedLightStop: () => void;
  onToggleSpeed5x: () => void;
}

export function SimulatorControlStrip({
  activePreset,
  isStopped,
  speedMultiplier,
  simPaceSecPerKm,
  unitSystem,
  simMode,
  onSetOnPace,
  onSetTooFast,
  onSetTooSlow,
  onToggleRedLightStop,
  onToggleSpeed5x,
}: SimulatorControlStripProps): React.ReactElement {
  const { theme, t, locale } = useApp();
  const { colors, surface, typography } = theme;
  const hud = getHudSemanticPalette(theme);

  const is5x = speedMultiplier === 5;
  const onPaceActive = !isStopped && activePreset === 'on_pace';
  const tooFastActive = !isStopped && activePreset === 'too_fast';
  const tooSlowActive = !isStopped && activePreset === 'too_slow';

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.hudSurface,
          borderColor: colors.hudBorder,
          borderWidth: hud.dividerWidth,
          borderRadius: surface.cardRadius,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.titleCluster}>
          <Ionicons name="hardware-chip-outline" size={12} color={colors.hudTextSecondary} />
          <Text style={[typography.label, { color: colors.hudTextSecondary, fontSize: 9 }]}>
            {t('run.simControls')} ·{' '}
            {simMode === 'simulated_track' ? '400m' : locale === 'zh-CN' ? '坡道' : 'Hills'}
          </Text>
        </View>
        <Text style={[typography.mono, { color: colors.hudTextSecondary, fontSize: 11 }]}>
          {isStopped
            ? locale === 'zh-CN'
              ? '静止 0 m/s'
              : 'STOPPED 0 m/s'
            : `${formatPace(simPaceSecPerKm, unitSystem)} · ${speedMultiplier}x`}
        </Text>
      </View>

      <View style={styles.pillRow}>
        <Pressable
          onPress={onSetOnPace}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.pillBtn,
            {
              backgroundColor: onPaceActive ? hud.goodBg : colors.hudBg,
              borderColor: onPaceActive ? hud.good : colors.hudBorder,
              borderRadius: surface.pillRadius,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Text
            style={[
              typography.captionStrong,
              {
                color: onPaceActive ? hud.goodPillFg : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
            numberOfLines={1}
          >
            {locale === 'zh-CN' ? '目标配速' : 'On Pace'}
          </Text>
        </Pressable>

        <Pressable
          onPress={onSetTooFast}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.pillBtn,
            {
              backgroundColor: tooFastActive ? hud.dangerBg : colors.hudBg,
              borderColor: tooFastActive ? hud.danger : colors.hudBorder,
              borderRadius: surface.pillRadius,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Text
            style={[
              typography.captionStrong,
              {
                color: tooFastActive ? hud.dangerPillFg : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
            numberOfLines={1}
          >
            {locale === 'zh-CN' ? '过快 -25s' : 'Fast -25s'}
          </Text>
        </Pressable>

        <Pressable
          onPress={onSetTooSlow}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.pillBtn,
            {
              backgroundColor: tooSlowActive ? hud.warnBg : colors.hudBg,
              borderColor: tooSlowActive ? hud.warn : colors.hudBorder,
              borderRadius: surface.pillRadius,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Text
            style={[
              typography.captionStrong,
              {
                color: tooSlowActive ? hud.warnPillFg : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
            numberOfLines={1}
          >
            {locale === 'zh-CN' ? '偏慢 +30s' : 'Slow +30s'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.pillRow}>
        <Pressable
          onPress={onToggleRedLightStop}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.pillBtnWide,
            {
              backgroundColor: isStopped ? hud.warnBg : colors.hudBg,
              borderColor: isStopped ? hud.warn : colors.hudBorder,
              borderRadius: surface.pillRadius,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Ionicons
            name={isStopped ? 'play-circle-outline' : 'hand-left-outline'}
            size={13}
            color={isStopped ? hud.warnPillFg : colors.hudTextSecondary}
          />
          <Text
            style={[
              typography.captionStrong,
              {
                color: isStopped ? hud.warnPillFg : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
            numberOfLines={1}
          >
            {isStopped
              ? locale === 'zh-CN'
                ? '绿灯起步'
                : 'Resume Moving'
              : locale === 'zh-CN'
                ? '等红灯停止'
                : 'Red Light Stop'}
          </Text>
        </Pressable>

        <Pressable
          onPress={onToggleSpeed5x}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.pillBtn5x,
            {
              backgroundColor: is5x ? colors.hudAccent : colors.hudBg,
              borderColor: is5x ? colors.hudAccent : colors.hudBorder,
              borderRadius: surface.pillRadius,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Ionicons
            name="flash"
            size={12}
            color={is5x ? colors.hudAccentFg : colors.hudTextSecondary}
          />
          <Text
            style={[
              typography.captionStrong,
              {
                color: is5x ? colors.hudAccentFg : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
          >
            {is5x ? '5x ON' : '5x'}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  titleCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  pillRow: {
    flexDirection: 'row',
    gap: 6,
  },
  pillBtn: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillBtnWide: {
    flex: 1.8,
    flexDirection: 'row',
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  pillBtn5x: {
    flex: 1,
    flexDirection: 'row',
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
});
