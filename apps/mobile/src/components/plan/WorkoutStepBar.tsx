import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { ExpandedStep } from '@openrunner/core';
import { useTheme } from '../../store/AppContext';
import { getStepPaceZone } from './planHelpers';

export interface WorkoutStepBarProps {
  steps: ExpandedStep[];
  height?: number;
  maxSegments?: number;
}

/**
 * Minimalist vertical bar profile matching the openRunner showcase blueprint:
 * thin subtle muted bars for warmup/recovery/cooldown, tall accent bars for work intervals.
 * Sits directly on the card surface with zero outer box clutter.
 */
export function WorkoutStepBar({
  steps,
  height = 16,
  maxSegments = 28,
}: WorkoutStepBarProps): React.ReactElement | null {
  const { theme } = useTheme();
  const { colors, skinId } = theme;

  if (steps.length === 0) {
    return null;
  }

  const visibleSteps = steps.length > maxSegments ? steps.slice(0, maxSegments) : steps;

  const rawWeights = visibleSteps.map((step) => {
    if (step.estimatedDistanceMeters > 0) return step.estimatedDistanceMeters;
    if (step.estimatedDurationSec > 0) return step.estimatedDurationSec * 3.2;
    return 400;
  });

  const totalWeight = rawWeights.reduce((acc, w) => acc + w, 0) || 1;
  // Cap individual warmup/cooldown width so interval teeth stay sharp & legible
  const maxSingleWeight = totalWeight * 0.24;
  const minWeight = totalWeight * 0.04;

  const isSharp = skinId === 'zine' || skinId === 'chrono';
  const barRadius = isSharp ? 1 : 2;

  return (
    <View style={[styles.container, { height }]}>
      {visibleSteps.map((step, idx) => {
        const weight = Math.min(
          maxSingleWeight,
          Math.max(rawWeights[idx] ?? minWeight, minWeight),
        );
        const zone = getStepPaceZone(step);
        const isWarmCool = step.role === 'warmup' || step.role === 'cooldown';
        const isRecovery = step.role === 'recovery' || step.role === 'rest';

        let barHeight: number;
        let barColor: string;

        if (isRecovery) {
          barHeight = Math.max(3, Math.round(height * 0.25));
          barColor = colors.surfaceMuted;
        } else if (isWarmCool) {
          barHeight = Math.max(4, Math.round(height * 0.375));
          barColor = colors.surfaceMuted;
        } else {
          const zoneScale =
            zone === 'I' || zone === 'R' || step.role === 'strides'
              ? 1.0
              : zone === 'T'
                ? 0.9
                : zone === 'M'
                  ? 0.78
                  : 0.62;
          barHeight = Math.max(6, Math.round(height * zoneScale));
          barColor =
            zone === 'RECOVERY'
              ? colors.surfaceMuted
              : zone === 'E' && visibleSteps.some((s) => s.role === 'strides' || getStepPaceZone(s) === 'I' || getStepPaceZone(s) === 'T' || getStepPaceZone(s) === 'M')
                ? colors.surfaceMuted
                : colors.accent;
        }

        return (
          <View
            key={`${step.index}-${idx}`}
            style={[
              styles.segment,
              {
                flex: weight,
                height: barHeight,
                borderRadius: barRadius,
                backgroundColor: barColor,
              },
            ]}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
  },
  segment: {
    minWidth: 3,
  },
});
