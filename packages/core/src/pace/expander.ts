import type {
  AtomicStep,
  ExpandedStep,
  ExpandedWorkout,
  OpenRunnerPlanV1,
  PaceRangeSecPerKm,
  PaceZoneTable,
  PlannedWorkout,
  StepRole,
  VariantChoice,
  WorkoutStepNode,
} from '../types';
import { computeRtss } from '../load/trainingLoad';
import { calculatePaceZonesFromThreshold, calculatePaceZonesFromVdot } from './vdot';

const DEFAULT_ROLE_LABELS: Record<StepRole, string> = {
  warmup: 'Warmup',
  work: 'Work',
  recovery: 'Recovery',
  rest: 'Rest',
  cooldown: 'Cooldown',
  strides: 'Strides',
};

function midpoint(range: PaceRangeSecPerKm): number {
  return (range[0] + range[1]) / 2;
}

function normalizePaceRange(range: [number, number]): PaceRangeSecPerKm {
  const [a, b] = range;
  return a <= b ? [a, b] : [b, a];
}

function fallbackPaceForRole(role: StepRole, paceZones: PaceZoneTable): number {
  switch (role) {
    case 'recovery':
    case 'rest':
      return midpoint(paceZones.zones.RECOVERY);
    case 'strides':
      return midpoint(paceZones.zones.R);
    case 'warmup':
    case 'cooldown':
    case 'work':
    default:
      return midpoint(paceZones.zones.E);
  }
}

interface RepeatContextState {
  iteration: number;
  totalRepeats: number;
  blockLabel?: string;
}

function resolveStep(
  step: AtomicStep,
  index: number,
  paceZones: PaceZoneTable,
  repeatContext?: RepeatContextState,
): { expanded: ExpandedStep; stepRtss: number } {
  let resolvedPaceRangeSecPerKm: PaceRangeSecPerKm | undefined;
  let paceSource: ExpandedStep['paceSource'] = 'none';

  const override = step.target?.paceRangeSecPerKm;
  if (
    override &&
    Number.isFinite(override[0]) &&
    Number.isFinite(override[1]) &&
    override[0] > 0 &&
    override[1] > 0
  ) {
    resolvedPaceRangeSecPerKm = normalizePaceRange(override);
    paceSource = 'override';
  } else if (step.target?.paceZone && step.target.paceZone !== 'FREE') {
    const zoneRange = paceZones.zones[step.target.paceZone];
    resolvedPaceRangeSecPerKm = [zoneRange[0], zoneRange[1]];
    paceSource = 'zone';
  }

  const refPace =
    resolvedPaceRangeSecPerKm !== undefined
      ? midpoint(resolvedPaceRangeSecPerKm)
      : fallbackPaceForRole(step.role, paceZones);

  let estimatedDistanceMeters = 0;
  let estimatedDurationSec = 0;

  if (step.duration.kind === 'distance') {
    estimatedDistanceMeters = Math.max(0, step.duration.meters);
    estimatedDurationSec = (estimatedDistanceMeters / 1000) * refPace;
  } else if (step.duration.kind === 'time') {
    estimatedDurationSec = Math.max(0, step.duration.seconds);
    if (step.role === 'rest' && paceSource === 'none') {
      // Standing rest interval contributes 0 running distance.
      estimatedDistanceMeters = 0;
    } else {
      estimatedDistanceMeters = (estimatedDurationSec / refPace) * 1000;
    }
  } else {
    // 'lap_button': open-ended until manually advanced by the runner.
    estimatedDistanceMeters = 0;
    estimatedDurationSec = 0;
  }

  // Standing rest steps (0 distance) contribute 0 rTSS.
  const stepRtss =
    estimatedDurationSec > 0 && estimatedDistanceMeters > 0
      ? computeRtss(estimatedDurationSec, refPace, paceZones.thresholdPaceSecPerKm)
      : 0;

  const expanded: ExpandedStep = {
    index,
    role: step.role,
    label: step.label ?? DEFAULT_ROLE_LABELS[step.role],
    ...(repeatContext ? { repeatContext: { ...repeatContext } } : {}),
    duration: step.duration,
    ...(step.target ? { target: step.target } : {}),
    ...(resolvedPaceRangeSecPerKm ? { resolvedPaceRangeSecPerKm } : {}),
    paceSource,
    estimatedDistanceMeters,
    estimatedDurationSec,
    ...(step.audioCue !== undefined ? { audioCue: step.audioCue } : {}),
  };

  return { expanded, stepRtss };
}

/**
 * Flatten a structured `PlannedWorkout` (supporting nested `RepeatBlock`s and `AtomicStep`s)
 * into concrete `ExpandedStep[]` with resolved pace ranges, distance/duration estimates, and rTSS.
 */
export function expandWorkout(
  workout: PlannedWorkout,
  paceZones: PaceZoneTable,
  variantChoice?: VariantChoice,
): ExpandedWorkout {
  const requested = variantChoice ?? workout.activeVariant ?? 'A';
  const useAlt = requested === 'B' && workout.alternative !== undefined;
  const activeVariant: VariantChoice = useAlt ? 'B' : 'A';
  const variant = useAlt && workout.alternative ? workout.alternative : workout.primary;

  const expandedSteps: ExpandedStep[] = [];
  let totalDistance = 0;
  let totalDuration = 0;
  let totalRtss = 0;

  const walk = (nodes: readonly WorkoutStepNode[], parentRepeat?: RepeatContextState): void => {
    for (const node of nodes) {
      if (node.kind === 'repeat') {
        const count = Math.max(0, Math.floor(node.repeats));
        for (let iter = 1; iter <= count; iter++) {
          let combinedLabel = node.label;
          if (parentRepeat) {
            const parentPrefix = parentRepeat.blockLabel
              ? `${parentRepeat.blockLabel} (${parentRepeat.iteration}/${parentRepeat.totalRepeats})`
              : `${parentRepeat.iteration}/${parentRepeat.totalRepeats}`;
            combinedLabel = node.label ? `${parentPrefix} · ${node.label}` : parentPrefix;
          }
          const ctx: RepeatContextState = {
            iteration: iter,
            totalRepeats: count,
            ...(combinedLabel !== undefined ? { blockLabel: combinedLabel } : {}),
          };
          walk(node.steps, ctx);
        }
      } else {
        const { expanded, stepRtss } = resolveStep(
          node,
          expandedSteps.length,
          paceZones,
          parentRepeat,
        );
        expandedSteps.push(expanded);
        totalDistance += expanded.estimatedDistanceMeters;
        totalDuration += expanded.estimatedDurationSec;
        totalRtss += stepRtss;
      }
    }
  };

  walk(variant.steps);

  // Fallback to variant-level estimates when workout has no explicit steps (e.g. rest or summary-only)
  if (expandedSteps.length === 0) {
    totalDistance = variant.estimatedDistanceMeters ?? 0;
    totalDuration = variant.estimatedDurationSec ?? 0;
    if (workout.estimatedTss !== undefined) {
      totalRtss = workout.estimatedTss;
    } else if (totalDistance > 0 && totalDuration > 0) {
      const avgPace = totalDuration / (totalDistance / 1000);
      totalRtss = computeRtss(totalDuration, avgPace, paceZones.thresholdPaceSecPerKm);
    }
  }

  return {
    workoutId: workout.id,
    variant: activeVariant,
    title: variant.title,
    type: workout.type,
    steps: expandedSteps,
    totalEstimatedDistanceMeters: Math.round(totalDistance),
    totalEstimatedDurationSec: Math.round(totalDuration),
    estimatedTss: Math.round(totalRtss * 10) / 10,
  };
}

/**
 * Determine the effective `PaceZoneTable` for a training plan, honoring `plan.meta.pacePolicy`:
 * - `'locked'`: uses `plan.meta.referenceVdot` (falling back to `athleteVdot` if unset).
 * - `'dynamic'` (default): uses `customThresholdPace` if provided, else `athleteVdot`.
 */
export function resolvePlanPaceZones(
  plan: OpenRunnerPlanV1,
  athleteVdot: number,
  customThresholdPace?: number,
): PaceZoneTable {
  const policy = plan.meta.pacePolicy ?? 'dynamic';

  if (policy === 'locked') {
    const lockedVdot = plan.meta.referenceVdot ?? athleteVdot;
    return calculatePaceZonesFromVdot(lockedVdot);
  }

  if (
    customThresholdPace !== undefined &&
    Number.isFinite(customThresholdPace) &&
    customThresholdPace > 0
  ) {
    return calculatePaceZonesFromThreshold(customThresholdPace);
  }

  return calculatePaceZonesFromVdot(athleteVdot);
}

/**
 * Expand all workouts across every week of a plan using the plan's pace policy and athlete fitness anchor.
 */
export function expandPlanWorkouts(
  plan: OpenRunnerPlanV1,
  athleteVdot: number,
  customThresholdPace?: number,
): ExpandedWorkout[] {
  const paceZones = resolvePlanPaceZones(plan, athleteVdot, customThresholdPace);
  const expanded: ExpandedWorkout[] = [];

  for (const week of plan.weeks) {
    for (const workout of week.workouts) {
      expanded.push(expandWorkout(workout, paceZones));
    }
  }

  return expanded;
}
