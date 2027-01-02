import type {
  ActivityRecord,
  HrMergeSource,
  LapSplit,
  PlannedWorkout,
  TrackPoint,
  WorkoutStepNode,
} from '../types';
import { toActivityDayKey } from '../utils/localDate';

export interface WatchSensorSample {
  timestampMs: number;
  hrBpm?: number;
  cadenceSpm?: number;
}

export interface SensorMergeOptions {
  /** Maximum timestamp tolerance for interpolating/matching a watch sample (seconds). Default: 10 */
  maxDriftSec?: number;
  /** Explicit hrSource label to set on the merged activity */
  source?: HrMergeSource;
  /** Automatically search for watch clock offset up to +/- maxOffsetSearchSec. Default: false (prevents late-start/late-stop shifting on synced watches) */
  autoDetectOffset?: boolean;
  /** Maximum clock offset search window in seconds (default: 60) */
  maxOffsetSearchSec?: number;
  /** Overwrite existing phone HR/cadence values when watch provides samples. Default: true */
  overwriteExisting?: boolean;
}

export interface SensorMergeResult {
  activity: ActivityRecord;
  matchedHrPoints: number;
  matchedCadencePoints: number;
  totalTrackpoints: number;
  coverageRatio: number;
  /** Detected clock shift applied to watch timestamps (seconds) to align with phone timeline */
  detectedOffsetSec: number;
}

function isActivityRecordInput(
  input: ActivityRecord | ReadonlyArray<WatchSensorSample>,
): input is ActivityRecord {
  return !Array.isArray(input) && typeof input === 'object' && input !== null && 'startedAt' in input;
}

function inferMergeSource(input: ActivityRecord | ReadonlyArray<WatchSensorSample>): HrMergeSource {
  if (!isActivityRecordInput(input)) {
    return 'health_connect_merge';
  }
  switch (input.source) {
    case 'fit_import':
      return 'fit_merge';
    case 'tcx_import':
      return 'tcx_merge';
    case 'gpx_import':
      return 'gpx_merge';
    case 'healthkit':
      return 'healthkit_merge';
    case 'health_connect':
      return 'health_connect_merge';
    default:
      return 'health_connect_merge';
  }
}

function extractSortedSamples(
  input: ActivityRecord | ReadonlyArray<WatchSensorSample>,
): WatchSensorSample[] {
  const rawList: ReadonlyArray<WatchSensorSample> = isActivityRecordInput(input)
    ? (input.trackpoints ?? []).map((tp) => ({
        timestampMs: tp.timestampMs,
        hrBpm: tp.hrBpm,
        cadenceSpm: tp.cadenceSpm,
      }))
    : input;

  return rawList
    .filter(
      (s) =>
        Number.isFinite(s.timestampMs) &&
        ((s.hrBpm !== undefined && Number.isFinite(s.hrBpm) && s.hrBpm > 0) ||
          (s.cadenceSpm !== undefined && Number.isFinite(s.cadenceSpm) && s.cadenceSpm > 0)),
    )
    .map((s) => ({
      timestampMs: s.timestampMs,
      hrBpm: s.hrBpm !== undefined && s.hrBpm > 0 ? s.hrBpm : undefined,
      cadenceSpm: s.cadenceSpm !== undefined && s.cadenceSpm > 0 ? s.cadenceSpm : undefined,
    }))
    .sort((a, b) => a.timestampMs - b.timestampMs);
}

/**
 * Binary search returning index of the first sample with timestampMs >= targetMs.
 */
function lowerBound(samples: ReadonlyArray<WatchSensorSample>, targetMs: number): number {
  let lo = 0;
  let hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid]!.timestampMs < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Finds the best watch-to-phone clock offset within [-maxOffsetSearchSec, +maxOffsetSearchSec]
 * by maximizing strict time-interval overlap and centering boundaries with L2 error.
 * Preserves 0s offset whenever zero offset already achieves maximum overlap (e.g. synced watch
 * that merely started late or stopped early).
 */
function detectBestClockOffsetSec(
  phoneTrackpoints: ReadonlyArray<TrackPoint>,
  watchSamples: ReadonlyArray<WatchSensorSample>,
  maxDriftMs: number,
  maxOffsetSearchSec: number,
): number {
  if (phoneTrackpoints.length === 0 || watchSamples.length === 0 || maxOffsetSearchSec <= 0) {
    return 0;
  }

  const pStart = phoneTrackpoints[0]!.timestampMs;
  const pEnd = phoneTrackpoints[phoneTrackpoints.length - 1]!.timestampMs;
  const wStart = watchSamples[0]!.timestampMs;
  const wEnd = watchSamples[watchSamples.length - 1]!.timestampMs;

  const computeOverlapMs = (offsetMs: number): number =>
    Math.max(0, Math.min(pEnd, wEnd + offsetMs) - Math.max(pStart, wStart + offsetMs));

  const zeroOverlap = computeOverlapMs(0);

  // If phone and watch don't even overlap within the search window + drift margin, don't force an offset
  const maxSearchMs = maxOffsetSearchSec * 1000 + maxDriftMs;
  if (wStart - pEnd > maxSearchMs || pStart - wEnd > maxSearchMs) {
    return 0;
  }

  let bestOverlap = zeroOverlap;
  let bestOffsetSec = 0;
  let bestBoundaryError = (wStart - pStart) ** 2 + (wEnd - pEnd) ** 2;

  for (let offsetSec = -maxOffsetSearchSec; offsetSec <= maxOffsetSearchSec; offsetSec++) {
    if (offsetSec === 0) {
      continue;
    }
    const offsetMs = offsetSec * 1000;
    const overlap = computeOverlapMs(offsetMs);
    const boundaryError =
      (wStart + offsetMs - pStart) ** 2 + (wEnd + offsetMs - pEnd) ** 2;

    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestOffsetSec = offsetSec;
      bestBoundaryError = boundaryError;
    } else if (overlap === bestOverlap && overlap > zeroOverlap) {
      if (
        boundaryError < bestBoundaryError ||
        (boundaryError === bestBoundaryError && Math.abs(offsetSec) < Math.abs(bestOffsetSec))
      ) {
        bestOffsetSec = offsetSec;
        bestBoundaryError = boundaryError;
      }
    }
  }

  // Only apply a non-zero offset if it actually improves timeline overlap
  if (bestOverlap <= zeroOverlap) {
    return 0;
  }

  return bestOffsetSec;
}

function interpolateMetric(
  watchSamples: ReadonlyArray<WatchSensorSample>,
  queryMs: number,
  maxDriftMs: number,
  selector: (s: WatchSensorSample) => number | undefined,
  bounds?: { minTs: number; maxTs: number } | null,
): number | undefined {
  // Never backfill outside the watch's actual recorded range for this metric
  if (bounds === null) {
    return undefined;
  }
  if (bounds !== undefined && (queryMs < bounds.minTs || queryMs > bounds.maxTs)) {
    return undefined;
  }

  const idx = lowerBound(watchSamples, queryMs);

  // Find nearest valid sample at or before queryMs within maxDriftMs
  let leftSample: WatchSensorSample | undefined;
  let leftVal: number | undefined;
  for (let i = idx - 1; i >= 0; i--) {
    const s = watchSamples[i]!;
    if (queryMs - s.timestampMs > maxDriftMs) {
      break;
    }
    const v = selector(s);
    if (v !== undefined) {
      leftSample = s;
      leftVal = v;
      break;
    }
  }

  // Find nearest valid sample at or after queryMs within maxDriftMs
  let rightSample: WatchSensorSample | undefined;
  let rightVal: number | undefined;
  for (let i = idx; i < watchSamples.length; i++) {
    const s = watchSamples[i]!;
    if (s.timestampMs - queryMs > maxDriftMs) {
      break;
    }
    const v = selector(s);
    if (v !== undefined) {
      rightSample = s;
      rightVal = v;
      break;
    }
  }

  if (leftSample && rightSample && leftVal !== undefined && rightVal !== undefined) {
    const span = rightSample.timestampMs - leftSample.timestampMs;
    if (span <= 0) {
      return Math.round(rightVal);
    }
    const ratio = (queryMs - leftSample.timestampMs) / span;
    return Math.round(leftVal + ratio * (rightVal - leftVal));
  }

  if (leftSample && leftVal !== undefined) {
    return Math.round(leftVal);
  }
  if (rightSample && rightVal !== undefined) {
    return Math.round(rightVal);
  }
  return undefined;
}

function recomputeLapSensorStats(laps: LapSplit[], trackpoints: TrackPoint[]): LapSplit[] {
  if (laps.length === 0 || trackpoints.length === 0) {
    return laps.map((l) => ({ ...l }));
  }

  const allHaveStepIndex =
    trackpoints.every((tp) => tp.stepIndex !== undefined) &&
    laps.every((l) => l.stepIndex !== undefined);
  const startMs = trackpoints[0]!.timestampMs;

  let cumDistBoundary = 0;
  let cumElapsedBoundarySec = 0;

  return laps.map((lap, lapIdx) => {
    const isLast = lapIdx === laps.length - 1;
    let slice: TrackPoint[];

    if (allHaveStepIndex) {
      slice = trackpoints.filter((tp) => tp.stepIndex === lap.stepIndex);
    } else if (lap.distanceMeters > 0) {
      const loDist = cumDistBoundary;
      const hiDist = cumDistBoundary + lap.distanceMeters;
      slice = trackpoints.filter((tp) =>
        isLast
          ? tp.cumDistanceM >= loDist - 1e-3 && tp.cumDistanceM <= hiDist + 1e-3
          : tp.cumDistanceM >= loDist - 1e-3 && tp.cumDistanceM < hiDist - 1e-3,
      );
    } else {
      const loMs = lap.startedAtMs ?? startMs + cumElapsedBoundarySec * 1000;
      const hiMs = lap.endedAtMs ?? loMs + lap.elapsedSec * 1000;
      slice = trackpoints.filter((tp) =>
        isLast
          ? tp.timestampMs >= loMs && tp.timestampMs <= hiMs
          : tp.timestampMs >= loMs && tp.timestampMs < hiMs,
      );
    }

    cumDistBoundary += lap.distanceMeters;
    cumElapsedBoundarySec += lap.elapsedSec;

    const movingSlice = slice.filter((tp) => tp.isPaused !== true);
    const activeSlice = movingSlice.length > 0 ? movingSlice : slice;

    let hrSum = 0;
    let hrCount = 0;
    let maxHr = 0;
    let cadSum = 0;
    let cadCount = 0;

    for (const tp of activeSlice) {
      if (tp.hrBpm !== undefined && tp.hrBpm > 0) {
        hrSum += tp.hrBpm;
        hrCount++;
        if (tp.hrBpm > maxHr) {
          maxHr = tp.hrBpm;
        }
      }
      if (tp.cadenceSpm !== undefined && tp.cadenceSpm > 0) {
        cadSum += tp.cadenceSpm;
        cadCount++;
      }
    }

    return {
      ...lap,
      avgHr: hrCount > 0 ? Math.round(hrSum / hrCount) : lap.avgHr,
      maxHr: hrCount > 0 ? Math.round(maxHr) : lap.maxHr,
      avgCadenceSpm: cadCount > 0 ? Math.round(cadSum / cadCount) : lap.avgCadenceSpm,
    };
  });
}

/**
 * Dual-Source Xiaomi Watch / External Watch Sensor Merge.
 * Aligns watch HR & cadence timestamps (with optional automatic ±60s clock drift detection
 * and linear interpolation / nearest-neighbor fallback) onto a phone-recorded GPS ActivityRecord,
 * recomputes activity and per-lap HR/cadence averages, and sets `hrSource`.
 */
export function mergeWatchSensorsIntoActivity(
  phoneActivity: ActivityRecord,
  watchSamplesInput: ActivityRecord | ReadonlyArray<WatchSensorSample>,
  options: SensorMergeOptions = {},
): SensorMergeResult {
  const maxDriftSec = options.maxDriftSec ?? 10;
  const maxDriftMs = maxDriftSec * 1000;
  const autoDetectOffset = options.autoDetectOffset ?? false;
  const maxOffsetSearchSec = options.maxOffsetSearchSec ?? 60;
  const overwriteExisting = options.overwriteExisting ?? true;
  const hrSource = options.source ?? inferMergeSource(watchSamplesInput);

  const phoneTrackpoints = phoneActivity.trackpoints ?? [];
  const watchSamples = extractSortedSamples(watchSamplesInput);

  if (phoneTrackpoints.length === 0 || watchSamples.length === 0) {
    // Fallback: if phone has no trackpoints (e.g. treadmill summary) but watch has summary HR, backfill top-level stats
    if (phoneTrackpoints.length === 0 && watchSamples.length > 0) {
      let hrSum = 0;
      let hrCount = 0;
      let maxHr = 0;
      let cadSum = 0;
      let cadCount = 0;
      for (const s of watchSamples) {
        if (s.hrBpm !== undefined) {
          hrSum += s.hrBpm;
          hrCount++;
          if (s.hrBpm > maxHr) maxHr = s.hrBpm;
        }
        if (s.cadenceSpm !== undefined) {
          cadSum += s.cadenceSpm;
          cadCount++;
        }
      }
      const hasHr = hrCount > 0;
      const hasCad = cadCount > 0;
      const shouldWriteHr = hasHr && (overwriteExisting || phoneActivity.avgHr === undefined);
      const shouldWriteMaxHr = hasHr && (overwriteExisting || phoneActivity.maxHr === undefined);
      const shouldWriteCad = hasCad && (overwriteExisting || phoneActivity.avgCadenceSpm === undefined);
      const updatedActivity: ActivityRecord = {
        ...phoneActivity,
        hrSource: shouldWriteHr ? hrSource : phoneActivity.hrSource,
        avgHr: shouldWriteHr ? Math.round(hrSum / hrCount) : phoneActivity.avgHr,
        maxHr: shouldWriteMaxHr ? Math.round(maxHr) : phoneActivity.maxHr,
        avgCadenceSpm: shouldWriteCad ? Math.round(cadSum / cadCount) : phoneActivity.avgCadenceSpm,
      };
      return {
        activity: updatedActivity,
        matchedHrPoints: shouldWriteHr ? hrCount : 0,
        matchedCadencePoints: shouldWriteCad ? cadCount : 0,
        totalTrackpoints: 0,
        coverageRatio: 0,
        detectedOffsetSec: 0,
      };
    }

    // Fallback 2: watch input is a summary-only ActivityRecord (e.g. indoor treadmill TCX with avgHr/cadence but no per-second trackpoints)
    if (watchSamples.length === 0 && !Array.isArray(watchSamplesInput)) {
      const summaryAct = watchSamplesInput as ActivityRecord;
      const hasSummaryHr = summaryAct.avgHr !== undefined && summaryAct.avgHr > 0;
      const hasSummaryCad = summaryAct.avgCadenceSpm !== undefined && summaryAct.avgCadenceSpm > 0;
      if (hasSummaryHr || hasSummaryCad) {
        const updatedActivity: ActivityRecord = {
          ...phoneActivity,
          hrSource: hasSummaryHr ? hrSource : phoneActivity.hrSource,
          avgHr:
            hasSummaryHr && (overwriteExisting || phoneActivity.avgHr === undefined)
              ? summaryAct.avgHr
              : phoneActivity.avgHr,
          maxHr:
            summaryAct.maxHr !== undefined &&
            summaryAct.maxHr > 0 &&
            (overwriteExisting || phoneActivity.maxHr === undefined)
              ? summaryAct.maxHr
              : phoneActivity.maxHr,
          avgCadenceSpm:
            hasSummaryCad && (overwriteExisting || phoneActivity.avgCadenceSpm === undefined)
              ? summaryAct.avgCadenceSpm
              : phoneActivity.avgCadenceSpm,
        };
        return {
          activity: updatedActivity,
          matchedHrPoints: hasSummaryHr ? 1 : 0,
          matchedCadencePoints: hasSummaryCad ? 1 : 0,
          totalTrackpoints: phoneTrackpoints.length,
          coverageRatio: 0,
          detectedOffsetSec: 0,
        };
      }
    }

    return {
      activity: { ...phoneActivity },
      matchedHrPoints: 0,
      matchedCadencePoints: 0,
      totalTrackpoints: phoneTrackpoints.length,
      coverageRatio: 0,
      detectedOffsetSec: 0,
    };
  }

  const detectedOffsetSec = autoDetectOffset
    ? detectBestClockOffsetSec(phoneTrackpoints, watchSamples, maxDriftMs, maxOffsetSearchSec)
    : 0;
  const detectedOffsetMs = detectedOffsetSec * 1000;

  const hrBounds = (() => {
    let minTs = Infinity;
    let maxTs = -Infinity;
    for (const s of watchSamples) {
      if (s.hrBpm !== undefined) {
        if (s.timestampMs < minTs) minTs = s.timestampMs;
        if (s.timestampMs > maxTs) maxTs = s.timestampMs;
      }
    }
    return Number.isFinite(minTs) ? { minTs, maxTs } : null;
  })();
  const cadBounds = (() => {
    let minTs = Infinity;
    let maxTs = -Infinity;
    for (const s of watchSamples) {
      if (s.cadenceSpm !== undefined) {
        if (s.timestampMs < minTs) minTs = s.timestampMs;
        if (s.timestampMs > maxTs) maxTs = s.timestampMs;
      }
    }
    return Number.isFinite(minTs) ? { minTs, maxTs } : null;
  })();

  let matchedHrPoints = 0;
  let matchedCadencePoints = 0;
  let matchedUnionPoints = 0;

  const mergedTrackpoints: TrackPoint[] = phoneTrackpoints.map((tp) => {
    const queryMs = tp.timestampMs - detectedOffsetMs;
    const mergedHr = interpolateMetric(watchSamples, queryMs, maxDriftMs, (s) => s.hrBpm, hrBounds);
    const mergedCad = interpolateMetric(watchSamples, queryMs, maxDriftMs, (s) => s.cadenceSpm, cadBounds);

    let nextHr = tp.hrBpm;
    let hrMatched = false;
    if (mergedHr !== undefined && (overwriteExisting || nextHr === undefined)) {
      nextHr = mergedHr;
      matchedHrPoints++;
      hrMatched = true;
    }

    let nextCad = tp.cadenceSpm;
    let cadMatched = false;
    if (mergedCad !== undefined && (overwriteExisting || nextCad === undefined)) {
      nextCad = mergedCad;
      matchedCadencePoints++;
      cadMatched = true;
    }

    if (hrMatched || cadMatched) {
      matchedUnionPoints++;
    }

    return {
      ...tp,
      hrBpm: nextHr,
      cadenceSpm: nextCad,
    };
  });

  // Recompute top-level HR / cadence summaries
  let hrSum = 0;
  let hrCount = 0;
  let maxHr = 0;
  let cadSum = 0;
  let cadCount = 0;

  for (const tp of mergedTrackpoints) {
    if (tp.hrBpm !== undefined && tp.hrBpm > 0) {
      hrSum += tp.hrBpm;
      hrCount++;
      if (tp.hrBpm > maxHr) {
        maxHr = tp.hrBpm;
      }
    }
    if (tp.cadenceSpm !== undefined && tp.cadenceSpm > 0) {
      cadSum += tp.cadenceSpm;
      cadCount++;
    }
  }

  const updatedLaps = recomputeLapSensorStats(phoneActivity.laps, mergedTrackpoints);

  const mergedActivity: ActivityRecord = {
    ...phoneActivity,
    hrSource: matchedHrPoints > 0 ? hrSource : phoneActivity.hrSource,
    avgHr: hrCount > 0 ? Math.round(hrSum / hrCount) : phoneActivity.avgHr,
    maxHr: hrCount > 0 ? Math.round(maxHr) : phoneActivity.maxHr,
    avgCadenceSpm: cadCount > 0 ? Math.round(cadSum / cadCount) : phoneActivity.avgCadenceSpm,
    laps: updatedLaps,
    trackpoints: mergedTrackpoints,
  };

  const coverageRatio =
    phoneTrackpoints.length > 0
      ? Math.round((matchedUnionPoints / phoneTrackpoints.length) * 1000) / 1000
      : 0;

  return {
    activity: mergedActivity,
    matchedHrPoints,
    matchedCadencePoints,
    totalTrackpoints: phoneTrackpoints.length,
    coverageRatio,
    detectedOffsetSec,
  };
}

// ---------------------------------------------------------------------------
// Watch-Only Imported Run -> PlannedWorkout Auto-Matcher
// ---------------------------------------------------------------------------

export interface MatchWorkoutOptions {
  /** Maximum difference in calendar days between activity date and planned workout date. Default: 1 */
  maxDateDiffDays?: number;
  /** Minimum similarity score [0..1] required to return a match. Default: 0.35 */
  minScore?: number;
}

export interface WorkoutMatchResult {
  workoutId: string;
  workout: PlannedWorkout;
  /** Similarity score in [0, 1] combining date proximity and distance similarity */
  score: number;
  dateDiffDays: number;
  distanceRatio?: number;
}

function estimateStepsDistanceMeters(nodes: ReadonlyArray<WorkoutStepNode>): number {
  let total = 0;
  for (const node of nodes) {
    if (node.kind === 'repeat') {
      total += node.repeats * estimateStepsDistanceMeters(node.steps);
    } else if (node.duration.kind === 'distance') {
      total += node.duration.meters;
    } else if (node.duration.kind === 'time') {
      // Conservative 5:30/km fallback for time-based steps when estimatedDistanceMeters is absent
      total += (node.duration.seconds / 330) * 1000;
    }
  }
  return total;
}

function parseYyyyMmDdUtcMs(dateStr: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (!match) {
    return undefined;
  }
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/**
 * Matches a watch-only (or standalone imported) running activity to the most likely
 * uncompleted PlannedWorkout using calendar date proximity and distance similarity.
 */
export function matchActivityToPlannedWorkout(
  activity: ActivityRecord,
  workouts: ReadonlyArray<PlannedWorkout>,
  options: MatchWorkoutOptions = {},
): WorkoutMatchResult | null {
  const maxDateDiffDays = options.maxDateDiffDays ?? 1;
  const minScore = options.minScore ?? 0.35;

  const activityDateMs = parseYyyyMmDdUtcMs(toActivityDayKey(activity.startedAt));
  if (activityDateMs === undefined) {
    return null;
  }

  let best: WorkoutMatchResult | null = null;

  for (const workout of workouts) {
    if (workout.status === 'completed' || workout.status === 'skipped') {
      continue;
    }
    if (workout.type === 'rest' || workout.type === 'cross_training') {
      continue;
    }
    if (!workout.date) {
      continue;
    }

    const workoutDateMs = parseYyyyMmDdUtcMs(workout.date);
    if (workoutDateMs === undefined) {
      continue;
    }

    const dateDiffDays = Math.abs(Math.round((activityDateMs - workoutDateMs) / 86400000));
    if (dateDiffDays > maxDateDiffDays) {
      continue;
    }

    const activeVariant =
      workout.activeVariant === 'B' && workout.alternative ? workout.alternative : workout.primary;
    const plannedDistM =
      activeVariant.estimatedDistanceMeters ??
      (activeVariant.steps.length > 0 ? estimateStepsDistanceMeters(activeVariant.steps) : undefined);

    const dateScore =
      dateDiffDays === 0
        ? 0.6
        : Math.max(0.1, 0.6 * (1 - dateDiffDays / (maxDateDiffDays + 1)));

    let distanceScore = 0.2;
    let distanceRatio: number | undefined;

    if (plannedDistM !== undefined && plannedDistM > 0 && activity.distanceMeters > 0) {
      distanceRatio = Math.round((activity.distanceMeters / plannedDistM) * 1000) / 1000;
      const denom = Math.max(activity.distanceMeters, plannedDistM, 1000);
      const similarity = Math.max(0, 1 - Math.abs(activity.distanceMeters - plannedDistM) / denom);
      distanceScore = 0.4 * similarity;
    }

    const totalScore = Math.round((dateScore + distanceScore) * 1000) / 1000;
    if (totalScore >= minScore && (best === null || totalScore > best.score)) {
      best = {
        workoutId: workout.id,
        workout,
        score: totalScore,
        dateDiffDays,
        distanceRatio,
      };
    }
  }

  return best;
}
