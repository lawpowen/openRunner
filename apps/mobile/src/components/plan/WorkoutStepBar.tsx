import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { ExpandedStep } from '@openrunner/core';
import { useTheme } from '../../store/AppContext';
import { getStepIntensityHeightRatio, getStepPaceZone } from './planHelpers';

export interface WorkoutStepBarProps {
  steps: ExpandedStep[];
  height?: number;
  maxSegments?: number;
}

/**
 * Minimalist intensity-scaled horizontal workout profile bar.
 * Width reflects relative duration/distance; height & color reflect resolved PaceZone.
 */
export function WorkoutStepBar({
  steps,
  height = 14,
  maxSegments = 28,
}: WorkoutStepBarProps): React.ReactElement | null {
  const { theme } = useTheme();

  if (steps.length === 0) {
    return null;
  }

  const visibleSteps = steps.length > maxSegments ? steps.slice(0, maxSegments) : steps;

  const rawWeights = visibleSteps.map((step) => {
    if (step.estimatedDurationSec > 0) return step.estimatedDurationSec;
    if (step.estimatedDistanceMeters > 0) return step.estimatedDistanceMeters / 3.2;
    return 180;
  });

  const totalWeight = rawWeights.reduce((acc, w) => acc + w, 0) || 1;
  const minWeight = totalWeight * 0.035;

  const isSharpSkin = theme.skinId === 'zine' || theme.skinId === 'chrono';
  const containerRadius = isSharpSkin ? 3 : Math.max(4, Math.min(8, Math.round(height / 3)));
  const segRadius = isSharpSkin ? 1 : 2.5;

  return (
    <View
      style={[
        styles.container,
        {
          height,
          backgroundColor: theme.colors.surfaceMuted,
          borderRadius: containerRadius,
        },
      ]}
    >
      {visibleSteps.map((step, idx) => {
        const zone = getStepPaceZone(step);
        const zoneColor = theme.colors.paceZones[zone];
        const weight = Math.max(rawWeights[idx] ?? minWeight, minWeight);
        const ratio = getStepIntensityHeightRatio(step);
        const barHeight = Math.max(3, Math.round((height - 4) * ratio));

        return (
          <View
            key={`${step.index}-${idx}`}
            style={[
              styles.segment,
              {
                flex: weight,
                height: barHeight,
                borderRadius: segRadius,
                backgroundColor: zoneColor.solid,
                opacity: step.role === 'recovery' || step.role === 'rest' ? 0.52 : 0.94,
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
    paddingHorizontal: 3,
    paddingVertical: 2,
    gap: 2,
    overflow: 'hidden',
  },
  segment: {
    minWidth: 3,
  },
});
