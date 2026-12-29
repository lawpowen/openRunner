import type { TrackPoint } from '../types';

/**
 * Grade Adjusted Pace (GAP) based on Minetti et al. (2002),
 * "Energy cost of walking and running at extreme uphill and downhill slopes",
 * Journal of Applied Physiology 93(3): 1039-1046.
 *
 * Cr(i) = 155.4*i^5 - 30.4*i^4 - 43.3*i^3 + 46.3*i^2 + 19.5*i + 3.6  [J / (kg * m)]
 * Valid over slope domain i in [-0.45, +0.45].
 */

export const MIN_GAP_GRADE = -0.45;
export const MAX_GAP_GRADE = 0.45;
export const FLAT_RUNNING_COST = 3.6;

const MAX_VALID_SPEED_MPS = 11.0;
const MIN_GRADE_SEGMENT_METERS = 10;

function clampGrade(gradeDecimal: number): number {
  if (!Number.isFinite(gradeDecimal)) {
    return 0;
  }
  return Math.max(MIN_GAP_GRADE, Math.min(MAX_GAP_GRADE, gradeDecimal));
}

/**
 * Minetti metabolic energy cost of running Cr(g) in J/(kg*m) for grade `gradeDecimal`
 * (e.g. `0.05` for +5% uphill, `-0.08` for -8% downhill). Clamped to [-0.45, +0.45].
 */
export function minettiEnergyCost(gradeDecimal: number): number {
  const g = clampGrade(gradeDecimal);
  const g2 = g * g;
  const g3 = g2 * g;
  const g4 = g2 * g2;
  const g5 = g4 * g;
  return 155.4 * g5 - 30.4 * g4 - 43.3 * g3 + 46.3 * g2 + 19.5 * g + FLAT_RUNNING_COST;
}

/**
 * Ratio of energy cost on slope `gradeDecimal` relative to flat ground (`Cr(g) / Cr(0)`).
 * - Flat (0%): `1.0`
 * - Uphill (>0%): `> 1.0` (higher cost per meter)
 * - Moderate downhill (-20%..0%): `< 1.0` (lower cost per meter)
 * - Steep downhill (<-35%): rises back toward and above `1.0` due to eccentric braking
 */
export function gradeCostRatio(gradeDecimal: number): number {
  return minettiEnergyCost(gradeDecimal) / FLAT_RUNNING_COST;
}

/**
 * Calculate Grade Adjusted Pace (flat-equivalent `sec/km`) from raw pace (`sec/km`)
 * and slope `gradeDecimal` (rise/run).
 *
 * Uphill (`ratio > 1`) produces a faster (lower) equivalent flat pace;
 * gentle/moderate downhill (`ratio < 1`) produces a slower (higher) equivalent flat pace.
 */
export function calculateGapSecPerKm(paceSecPerKm: number, gradeDecimal: number): number {
  if (!Number.isFinite(paceSecPerKm) || paceSecPerKm <= 0) {
    throw new RangeError('paceSecPerKm must be a positive finite number');
  }
  return paceSecPerKm / gradeCostRatio(gradeDecimal);
}

/**
 * Compute the distance-weighted average Grade Adjusted Pace (`sec/km`) over an activity's
 * trackpoints.
 *
 * - Skips paused segments (`isPaused === true`) and physically impossible speed spikes (`> 11 m/s`).
 * - Accumulates segments to at least 10m before evaluating grade to damp 1Hz elevation jitter.
 * - Falls back to flat grade (`0`) when elevation data is unavailable.
 * - Returns `null` if there is insufficient valid moving distance or time.
 */
export function computeActivityAverageGap(trackpoints: readonly TrackPoint[]): number | null {
  if (trackpoints.length < 2) {
    return null;
  }

  let totalMovingTimeSec = 0;
  let totalEquivalentFlatDistanceM = 0;

  let bucketDistM = 0;
  let bucketTimeSec = 0;
  let bucketElevStart: number | undefined;
  let bucketElevEnd: number | undefined;

  const flushBucket = (): void => {
    if (bucketDistM <= 0 || bucketTimeSec <= 0) {
      bucketDistM = 0;
      bucketTimeSec = 0;
      bucketElevStart = undefined;
      bucketElevEnd = undefined;
      return;
    }

    const grade =
      bucketElevStart !== undefined && bucketElevEnd !== undefined
        ? (bucketElevEnd - bucketElevStart) / bucketDistM
        : 0;
    const ratio = gradeCostRatio(grade);

    totalMovingTimeSec += bucketTimeSec;
    totalEquivalentFlatDistanceM += bucketDistM * ratio;

    bucketDistM = 0;
    bucketTimeSec = 0;
    bucketElevStart = undefined;
    bucketElevEnd = undefined;
  };

  for (let i = 1; i < trackpoints.length; i++) {
    const prev = trackpoints[i - 1];
    const curr = trackpoints[i];
    if (!prev || !curr) {
      continue;
    }

    if (prev.isPaused || curr.isPaused) {
      flushBucket();
      continue;
    }

    const dtSec = (curr.timestampMs - prev.timestampMs) / 1000;
    const ddM = curr.cumDistanceM - prev.cumDistanceM;

    if (dtSec <= 0 || ddM <= 0) {
      continue;
    }

    if (ddM / dtSec > MAX_VALID_SPEED_MPS) {
      flushBucket();
      continue;
    }

    if (bucketDistM === 0) {
      bucketElevStart = prev.elevationM;
    }
    bucketDistM += ddM;
    bucketTimeSec += dtSec;
    if (curr.elevationM !== undefined) {
      if (bucketElevStart === undefined) {
        bucketElevStart = prev.elevationM ?? curr.elevationM;
      }
      bucketElevEnd = curr.elevationM;
    }

    if (bucketDistM >= MIN_GRADE_SEGMENT_METERS) {
      flushBucket();
    }
  }

  flushBucket();

  if (totalMovingTimeSec <= 0 || totalEquivalentFlatDistanceM <= 0) {
    return null;
  }

  return (totalMovingTimeSec * 1000) / totalEquivalentFlatDistanceM;
}
