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
 * Intensity-scaled horizontal workout profile bar.
 * Each block's width reflects relative duration/distance and its height & color reflect its resolved PaceZone.
 */
export function WorkoutStepBar({
  steps,
  height = 18,
  maxSegments = 28,
}: WorkoutStepBarProps): React.ReactElement | null {
  const { theme } = useTheme();

  if (steps.length === 0) {
    return null;
  }

  // Cap very large step counts gracefully while preserving visual rhythm
  const visibleSteps = steps.length > maxSegments ? steps.slice(0, maxSegments) : steps;

  const rawWeights = visibleSteps.map((step) => {
    if (step.estimatedDurationSec > 0) return step.estimatedDurationSec;
    if (step.estimatedDistanceMeters > 0) return step.estimatedDistanceMeters / 3.2;
    return 180;
  });

  const totalWeight = rawWeights.reduce((acc, w) => acc + w, 0) || 1;
  // Give very short strides/recoveries a minimum visual weight so they remain clearly visible
  const minWeight = totalWeight * 0.035;

  return (
    <View
      style={[
        styles.container,
        {
          height,
          backgroundColor: theme.colors.surfaceMuted,
          borderRadius: Math.max(4, Math.min(8, Math.round(height / 3))),
        },
      ]}
    >
      {visibleSteps.map((step, idx) => {
        const zone = getStepPaceZone(step);
        const zoneColor = theme.colors.paceZones[zone];
        const weight = Math.max(rawWeights[idx] ?? minWeight, minWeight);
        const ratio = getStepIntensityHeightRatio(step);
        const barHeight = Math.max(4, Math.round((height - 4) * ratio));

        return (
          <View
            key={`${step.index}-${idx}`}
            style={[
              styles.segment,
              {
                flex: weight,
                height: barHeight,
                backgroundColor: zoneColor.solid,
                opacity: step.role === 'recovery' || step.role === 'rest' ? 0.72 : 0.95,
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
    borderRadius: 2,
    minWidth: 3,
  },
});
