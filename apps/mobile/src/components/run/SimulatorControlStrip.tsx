import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { UnitSystem } from '@openrunner/core';
import { useI18n, useTheme } from '../../store/AppContext';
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
  const { theme } = useTheme();
  const { locale } = useI18n();
  const { colors } = theme;
  const hud = getHudSemanticPalette(theme);

  const onPaceActive = !isStopped && activePreset === 'on_pace';
  const tooFastActive = !isStopped && activePreset === 'too_fast';
  const tooSlowActive = !isStopped && activePreset === 'too_slow';

  const items: Array<{
    key: string;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    active: boolean;
    activeBg: string;
    activeFg: string;
    onPress: () => void;
  }> = [
    {
      key: 'on_pace',
      label: locale === 'zh-CN' ? '达标' : 'On Pace',
      icon: 'checkmark',
      active: onPaceActive,
      activeBg: hud.good,
      activeFg: hud.onGoodFg,
      onPress: onSetOnPace,
    },
    {
      key: 'fast',
      label: locale === 'zh-CN' ? '偏快' : 'Fast',
      icon: 'arrow-up',
      active: tooFastActive,
      activeBg: hud.danger,
      activeFg: hud.onDangerFg,
      onPress: onSetTooFast,
    },
    {
      key: 'slow',
      label: locale === 'zh-CN' ? '偏慢' : 'Slow',
      icon: 'arrow-down',
      active: tooSlowActive,
      activeBg: hud.warn,
      activeFg: hud.onWarnFg,
      onPress: onSetTooSlow,
    },
    {
      key: 'pause',
      label: locale === 'zh-CN' ? '红绿灯' : 'Stop',
      icon: 'pause',
      active: isStopped,
      activeBg: hud.warn,
      activeFg: hud.onWarnFg,
      onPress: onToggleRedLightStop,
    },
  ];

  return (
    <View style={styles.row}>
      {items.map((item) => {
        const fg = item.active ? item.activeFg : colors.hudTextPrimary;
        return (
          <Pressable
            key={item.key}
            onPress={item.onPress}
            hitSlop={4}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.pill,
              {
                backgroundColor: item.active ? item.activeBg : hud.pillBg,
                borderRadius: hud.simPillRadius,
                borderWidth: hud.isZine ? 1.5 : 0,
                borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                opacity: pressed ? 0.78 : 1,
                transform: [{ scale: pressed ? 0.98 : 1 }],
              },
            ]}
          >
            <Ionicons name={item.icon} size={14} color={fg} />
            <Text style={[styles.label, { color: fg }]} numberOfLines={1}>
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: 8,
    width: '100%',
  },
  pill: {
    flex: 1,
    height: 48,
    flexDirection: 'row',
    gap: 4,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '600',
  },
});
