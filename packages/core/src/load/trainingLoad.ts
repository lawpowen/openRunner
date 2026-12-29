import type { ActivityRecord, PlanWeek, PlannedWorkout } from '../types';

export type AthleteSex = 'male' | 'female' | 'unspecified';

export interface WeeklyTrainingSummary {
  weekNumber: number;
  phaseId: string;
  plannedWorkoutsCount: number;
  completedWorkoutsCount: number;
  skippedWorkoutsCount: number;
  plannedDistanceMeters: number;
  actualDistanceMeters: number;
  maxDistanceMeters?: number;
  exceedsVolumeCap: boolean;
  volumeCompletionPct: number;
  workoutCompliancePct: number;
  plannedTss: number;
  actualLoad: number;
  actualRtss: number;
  actualTrimp: number;
  totalMovingSec: number;
  totalElapsedSec: number;
  totalElevationGainMeters: number;
  activityCount: number;
}

/**
 * Compute Running Training Stress Score (rTSS) from duration, normalized graded pace (or pace),
 * and athlete Functional Threshold Pace (all paces in `sec/km`).
 *
 *   IF   = thresholdPaceSecPerKm / normalizedGapOrPaceSecPerKm
 *   rTSS = (durationSec / 3600) * IF^2 * 100
 *
 * Running 1 hour exactly at threshold pace yields rTSS = 100.
 */
export function computeRtss(
  durationSec: number,
  normalizedGapOrPaceSecPerKm: number,
  thresholdPaceSecPerKm: number,
): number {
  if (
    !Number.isFinite(durationSec) ||
    !Number.isFinite(normalizedGapOrPaceSecPerKm) ||
    !Number.isFinite(thresholdPaceSecPerKm) ||
    durationSec <= 0 ||
    normalizedGapOrPaceSecPerKm <= 0 ||
    thresholdPaceSecPerKm <= 0
  ) {
    return 0;
  }

  const intensityFactor = thresholdPaceSecPerKm / normalizedGapOrPaceSecPerKm;
  return (durationSec / 3600) * intensityFactor * intensityFactor * 100;
}

/**
 * Compute Banister Exponential TRIMP (1991) from duration and heart rate metrics.
 *
 *   dHR   = clamp((avgHr - restingHr) / (maxHr - restingHr), 0, 1.1)
 *   TRIMP = durationMin * dHR * k1 * exp(k2 * dHR)
 *
 * Male:   k1 = 0.64, k2 = 1.92
 * Female: k1 = 0.86, k2 = 1.67
 */
export function computeTrimp(
  durationSec: number,
  avgHr: number,
  restingHr: number,
  maxHr: number,
  sex: AthleteSex = 'male',
): number {
  if (
    !Number.isFinite(durationSec) ||
    !Number.isFinite(avgHr) ||
    !Number.isFinite(restingHr) ||
    !Number.isFinite(maxHr) ||
    durationSec <= 0 ||
    maxHr <= restingHr ||
    avgHr <= restingHr
  ) {
    return 0;
  }

  const durationMin = durationSec / 60;
  const hrReserveRatio = Math.min(1.1, Math.max(0, (avgHr - restingHr) / (maxHr - restingHr)));

  const [k1, k2] =
    sex === 'female' ? [0.86, 1.67] : sex === 'unspecified' ? [0.75, 1.8] : [0.64, 1.92];

  return durationMin * hrReserveRatio * k1 * Math.exp(k2 * hrReserveRatio);
}

/**
 * Extract the primary training load for an activity, preferring HR-informed TRIMP
 * over pace-only rTSS when available.
 */
export function getActivityPrimaryLoad(
  activity: Pick<ActivityRecord, 'computedTrimp' | 'computedRtss'>,
): number {
  const load = activity.computedTrimp ?? activity.computedRtss ?? 0;
  return Number.isFinite(load) && load > 0 ? load : 0;
}

function getWorkoutPlannedDistance(workout: PlannedWorkout): number {
  const variant =
    workout.activeVariant === 'B' && workout.alternative ? workout.alternative : workout.primary;
  return variant.estimatedDistanceMeters ?? 0;
}

/**
 * Aggregate planned vs. actual mileage, compliance, volume cap status, and training load
 * for a single training plan week.
 */
export function computeWeeklySummary(
  week: PlanWeek,
  activities: readonly ActivityRecord[],
): WeeklyTrainingSummary {
  const linkedWorkoutIds = new Set<string>();
  let actualDistanceMeters = 0;
  let actualLoad = 0;
  let actualRtss = 0;
  let actualTrimp = 0;
  let totalMovingSec = 0;
  let totalElapsedSec = 0;
  let totalElevationGainMeters = 0;

  for (const act of activities) {
    if (act.plannedWorkoutId) {
      linkedWorkoutIds.add(act.plannedWorkoutId);
    }
    actualDistanceMeters += Number.isFinite(act.distanceMeters) ? Math.max(0, act.distanceMeters) : 0;
    const rtss = act.computedRtss && Number.isFinite(act.computedRtss) ? Math.max(0, act.computedRtss) : 0;
    const trimp = act.computedTrimp && Number.isFinite(act.computedTrimp) ? Math.max(0, act.computedTrimp) : 0;
    actualRtss += rtss;
    actualTrimp += trimp;
    actualLoad += getActivityPrimaryLoad(act);
    totalMovingSec += Number.isFinite(act.movingSec) ? Math.max(0, act.movingSec) : 0;
    totalElapsedSec += Number.isFinite(act.elapsedSec) ? Math.max(0, act.elapsedSec) : 0;
    totalElevationGainMeters += Number.isFinite(act.elevationGainMeters)
      ? Math.max(0, act.elevationGainMeters)
      : 0;
  }

  let plannedWorkoutsCount = 0;
  let completedWorkoutsCount = 0;
  let skippedWorkoutsCount = 0;
  let summedWorkoutDistance = 0;
  let summedWorkoutTss = 0;

  for (const workout of week.workouts) {
    if (workout.type === 'rest') {
      continue;
    }
    plannedWorkoutsCount++;
    summedWorkoutDistance += getWorkoutPlannedDistance(workout);
    summedWorkoutTss += workout.estimatedTss ?? 0;

    const isCompleted =
      workout.status === 'completed' ||
      Boolean(workout.linkedActivityId) ||
      linkedWorkoutIds.has(workout.id);

    if (isCompleted) {
      completedWorkoutsCount++;
    } else if (workout.status === 'skipped') {
      skippedWorkoutsCount++;
    }
  }

  const plannedDistanceMeters = week.targetDistanceMeters ?? summedWorkoutDistance;
  const plannedTss = week.targetTss ?? summedWorkoutTss;
  const exceedsVolumeCap =
    week.maxDistanceMeters !== undefined && actualDistanceMeters > week.maxDistanceMeters;

  const volumeCompletionPct =
    plannedDistanceMeters > 0
      ? Math.round((actualDistanceMeters / plannedDistanceMeters) * 1000) / 10
      : 0;

  const workoutCompliancePct =
    plannedWorkoutsCount > 0
      ? Math.round((completedWorkoutsCount / plannedWorkoutsCount) * 1000) / 10
      : 100;

  return {
    weekNumber: week.weekNumber,
    phaseId: week.phaseId,
    plannedWorkoutsCount,
    completedWorkoutsCount,
    skippedWorkoutsCount,
    plannedDistanceMeters,
    actualDistanceMeters,
    ...(week.maxDistanceMeters !== undefined ? { maxDistanceMeters: week.maxDistanceMeters } : {}),
    exceedsVolumeCap,
    volumeCompletionPct,
    workoutCompliancePct,
    plannedTss: Math.round(plannedTss * 10) / 10,
    actualLoad: Math.round(actualLoad * 10) / 10,
    actualRtss: Math.round(actualRtss * 10) / 10,
    actualTrimp: Math.round(actualTrimp * 10) / 10,
    totalMovingSec,
    totalElapsedSec,
    totalElevationGainMeters,
    activityCount: activities.length,
  };
}
