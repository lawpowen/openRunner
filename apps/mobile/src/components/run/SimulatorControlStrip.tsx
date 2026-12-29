import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { UnitSystem } from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { getHudSemanticPalette } from './hudPalette';

export type SimPacePreset = 'on_pace' | 'too_fast' | 'too_slow';

export interface SimulatorControlStripProps {
  activePreset: SimPacePreset;
  isStopped: boolean;
  speedMultiplier?: 1 | 5;
  simPaceSecPerKm?: number;
  unitSystem?: UnitSystem;
  simMode?: 'simulated_outdoor' | 'simulated_track';
  onSetOnPace: () => void;
  onSetTooFast: () => void;
  onSetTooSlow: () => void;
  onToggleRedLightStop: () => void;
  onToggleSpeed5x?: () => void;
}

export function SimulatorControlStrip({
  activePreset,
  isStopped,
  onSetOnPace,
  onSetTooFast,
  onSetTooSlow,
  onToggleRedLightStop,
}: SimulatorControlStripProps): React.ReactElement {
  const { theme, locale } = useApp();
  const { colors } = theme;
  const hud = getHudSemanticPalette(theme);

  const onPaceActive = !isStopped && activePreset === 'on_pace';
  const tooFastActive = !isStopped && activePreset === 'too_fast';
  const tooSlowActive = !isStopped && activePreset === 'too_slow';

  const items: Array<{
    key: string;
    label: string;
    active: boolean;
    activeBg: string;
    activeFg: string;
    onPress: () => void;
  }> = [
    {
      key: 'on_pace',
      label: locale === 'zh-CN' ? '达标' : 'On Pace',
      active: onPaceActive,
      activeBg: hud.good,
      activeFg: hud.onGoodFg,
      onPress: onSetOnPace,
    },
    {
      key: 'fast',
      label: locale === 'zh-CN' ? '偏快' : 'Fast',
      active: tooFastActive,
      activeBg: hud.danger,
      activeFg: hud.onDangerFg,
      onPress: onSetTooFast,
    },
    {
      key: 'slow',
      label: locale === 'zh-CN' ? '偏慢' : 'Slow',
      active: tooSlowActive,
      activeBg: hud.warn,
      activeFg: hud.onWarnFg,
      onPress: onSetTooSlow,
    },
    {
      key: 'pause',
      label: locale === 'zh-CN' ? '红绿灯' : 'Pause',
      active: isStopped,
      activeBg: hud.warn,
      activeFg: hud.onWarnFg,
      onPress: onToggleRedLightStop,
    },
  ];

  return (
    <View style={styles.row}>
      {items.map((item) => (
        <Pressable
          key={item.key}
          onPress={item.onPress}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.pill,
            {
              backgroundColor: item.active ? item.activeBg : hud.pillBg,
              borderRadius: hud.simPillRadius,
              borderWidth: hud.isZine ? 1.5 : 0,
              borderColor: hud.isZine ? colors.hudBorder : 'transparent',
              opacity: pressed ? 0.78 : 1,
            },
          ]}
        >
          <Text
            style={[
              styles.label,
              { color: item.active ? item.activeFg : colors.hudTextPrimary },
            ]}
            numberOfLines={1}
          >
            {item.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: 6,
    width: '100%',
  },
  pill: {
    flex: 1,
    paddingVertical: 6,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
  },
});
