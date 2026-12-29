import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatPace, type UnitSystem } from '@openrunner/core';
import { useApp } from '../../store/AppContext';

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
  const { colors, spacing, radius, typography } = theme;

  const is5x = speedMultiplier === 5;

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: 'rgba(15, 23, 42, 0.96)',
          borderColor: 'rgba(56, 189, 248, 0.35)',
          borderRadius: radius.md,
          padding: spacing.sm,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.titleCluster}>
          <Ionicons name="hardware-chip-outline" size={14} color={colors.sky} />
          <Text style={[typography.label, { color: colors.sky, fontSize: 10 }]}>
            {t('run.simControls')} · {simMode === 'simulated_track' ? '400m' : locale === 'zh-CN' ? '坡道' : 'Hills'}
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

      <View style={styles.buttonRow}>
        {/* On Pace */}
        <Pressable
          onPress={onSetOnPace}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.simBtn,
            {
              backgroundColor:
                !isStopped && activePreset === 'on_pace'
                  ? 'rgba(16, 185, 129, 0.25)'
                  : '#1E293B',
              borderColor:
                !isStopped && activePreset === 'on_pace' ? colors.emerald : '#334155',
              borderRadius: radius.sm,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Text
            style={[
              typography.captionStrong,
              {
                color: !isStopped && activePreset === 'on_pace' ? colors.emerald : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
            numberOfLines={1}
          >
            {locale === 'zh-CN' ? '目标配速' : 'On Pace'}
          </Text>
        </Pressable>

        {/* Too Fast (-25s) */}
        <Pressable
          onPress={onSetTooFast}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.simBtn,
            {
              backgroundColor:
                !isStopped && activePreset === 'too_fast'
                  ? 'rgba(239, 68, 68, 0.25)'
                  : '#1E293B',
              borderColor:
                !isStopped && activePreset === 'too_fast' ? colors.danger : '#334155',
              borderRadius: radius.sm,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Text
            style={[
              typography.captionStrong,
              {
                color: !isStopped && activePreset === 'too_fast' ? '#FCA5A5' : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
            numberOfLines={1}
          >
            {locale === 'zh-CN' ? '过快 (-25s)' : 'Too Fast (-25s)'}
          </Text>
        </Pressable>

        {/* Too Slow (+30s) */}
        <Pressable
          onPress={onSetTooSlow}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.simBtn,
            {
              backgroundColor:
                !isStopped && activePreset === 'too_slow'
                  ? 'rgba(245, 158, 11, 0.25)'
                  : '#1E293B',
              borderColor:
                !isStopped && activePreset === 'too_slow' ? colors.amber : '#334155',
              borderRadius: radius.sm,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Text
            style={[
              typography.captionStrong,
              {
                color: !isStopped && activePreset === 'too_slow' ? '#FDE68A' : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
            numberOfLines={1}
          >
            {locale === 'zh-CN' ? '偏慢 (+30s)' : 'Too Slow (+30s)'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.buttonRow}>
        {/* Red Light Stop */}
        <Pressable
          onPress={onToggleRedLightStop}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.simBtnWide,
            {
              backgroundColor: isStopped ? 'rgba(245, 158, 11, 0.28)' : '#1E293B',
              borderColor: isStopped ? colors.amber : '#334155',
              borderRadius: radius.sm,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Ionicons
            name={isStopped ? 'play-circle' : 'hand-left-outline'}
            size={14}
            color={isStopped ? colors.amber : colors.hudTextSecondary}
          />
          <Text
            style={[
              typography.captionStrong,
              {
                color: isStopped ? '#FDE68A' : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
            numberOfLines={1}
          >
            {isStopped
              ? locale === 'zh-CN'
                ? '绿灯起步 (解除红灯)'
                : 'Resume From Red Light'
              : locale === 'zh-CN'
                ? '等红灯停止 (测自动暂停)'
                : 'Red Light Stop'}
          </Text>
        </Pressable>

        {/* 5x Speed */}
        <Pressable
          onPress={onToggleSpeed5x}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.simBtn5x,
            {
              backgroundColor: is5x ? 'rgba(168, 85, 247, 0.28)' : '#1E293B',
              borderColor: is5x ? colors.purple : '#334155',
              borderRadius: radius.sm,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <Ionicons
            name="flash"
            size={13}
            color={is5x ? '#D8B4FE' : colors.hudTextSecondary}
          />
          <Text
            style={[
              typography.captionStrong,
              {
                color: is5x ? '#E9D5FF' : colors.hudTextPrimary,
                fontSize: 11,
              },
            ]}
          >
            {is5x ? '5x ON' : '5x Speed'}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1,
    gap: 8,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  titleCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 6,
  },
  simBtn: {
    flex: 1,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  simBtnWide: {
    flex: 1.7,
    flexDirection: 'row',
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  simBtn5x: {
    flex: 1,
    flexDirection: 'row',
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
});
