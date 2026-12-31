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

export interface SmoothElevationOptions {
  /** Elevation sensor source. Barometric altimeters get a lighter (~12m FWHM) kernel. Default `'gps'` (~32m FWHM). */
  elevationSource?: 'gps' | 'barometric';
  /** Explicit Gaussian kernel full-width-at-half-maximum in meters (overrides the source default). */
  bandwidthMeters?: number;
  /** Time gap (seconds) that splits smoothing segments (default 15s). */
  maxGapSec?: number;
}

const DEFAULT_GPS_ELEVATION_FWHM_M = 32;
const DEFAULT_BARO_ELEVATION_FWHM_M = 12;
const DEFAULT_ELEVATION_MAX_GAP_SEC = 15;
const FWHM_TO_SIGMA = 2.355;
const MIN_SMOOTH_SEGMENT_SPAN_M = 15;
const MIN_SMOOTH_SEGMENT_POINTS = 4;
const MIN_SMOOTH_ACTIVITY_SPAN_M = 20;

function isFiniteNumber(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Zero-phase distance-domain Gaussian elevation smoother.
 *
 * Uses kernel-weighted **local linear** regression over `cumDistanceM` (Gaussian kernel with
 * `sigma = FWHM / 2.355`, FWHM defaults to 32m for GPS and 12m for barometric altitude). Local
 * linear fitting reproduces constant grades exactly (including at segment boundaries, where the
 * truncated kernel is renormalized), so true hills keep their grade while +/-1.2m GPS jitter on
 * flat ground is suppressed to well under 2% grade noise.
 *
 * Smoothing never bleeds across discontinuities: segments split on `isPaused` points and
 * on time gaps `> maxGapSec` (default 15s). Paused points and points without a finite elevation
 * keep their original value. Segments that are too short to smooth meaningfully
 * (`<= 3` points or `< 15m` span) return their original elevations unchanged.
 */
export function smoothElevationByDistance(
  trackpoints: readonly TrackPoint[],
  options?: SmoothElevationOptions,
): Array<number | undefined> {
  const n = trackpoints.length;
  const out: Array<number | undefined> = new Array<number | undefined>(n);
  for (let i = 0; i < n; i++) {
    const ev = trackpoints[i]?.elevationM;
    out[i] = isFiniteNumber(ev) ? ev : undefined;
  }
  if (n < 2) {
    return out;
  }

  const fwhm =
    options?.bandwidthMeters !== undefined &&
    Number.isFinite(options.bandwidthMeters) &&
    options.bandwidthMeters > 0
      ? options.bandwidthMeters
      : options?.elevationSource === 'barometric'
        ? DEFAULT_BARO_ELEVATION_FWHM_M
        : DEFAULT_GPS_ELEVATION_FWHM_M;
  const sigma = fwhm / FWHM_TO_SIGMA;
  const maxGapSec =
    options?.maxGapSec !== undefined && Number.isFinite(options.maxGapSec) && options.maxGapSec > 0
      ? options.maxGapSec
      : DEFAULT_ELEVATION_MAX_GAP_SEC;

  // Compact index buffer of the points (with finite elevation & distance) in the current segment.
  const idx = new Int32Array(n);
  let segLen = 0;

  const flushSegment = (): void => {
    if (segLen >= MIN_SMOOTH_SEGMENT_POINTS) {
      smoothSegmentLocalLinear(trackpoints, idx, segLen, sigma, out);
    }
    segLen = 0;
  };

  let prevTs: number | undefined;
  for (let i = 0; i < n; i++) {
    const tp = trackpoints[i];
    if (!tp || tp.isPaused) {
      flushSegment();
      prevTs = undefined;
      continue;
    }
    if (prevTs !== undefined) {
      const dtSec = (tp.timestampMs - prevTs) / 1000;
      if (!Number.isFinite(dtSec) || dtSec > maxGapSec) {
        flushSegment();
      }
    }
    prevTs = tp.timestampMs;
    if (isFiniteNumber(tp.elevationM) && isFiniteNumber(tp.cumDistanceM)) {
      idx[segLen++] = i;
    }
  }
  flushSegment();

  return out;
}

function smoothSegmentLocalLinear(
  trackpoints: readonly TrackPoint[],
  idx: Int32Array,
  len: number,
  sigma: number,
  out: Array<number | undefined>,
): void {
  const xs = new Float64Array(len);
  const zs = new Float64Array(len);
  let minX = Infinity;
  let maxX = -Infinity;
  for (let k = 0; k < len; k++) {
    const tp = trackpoints[idx[k]!]!;
    xs[k] = tp.cumDistanceM;
    zs[k] = tp.elevationM as number;
    if (xs[k]! < minX) minX = xs[k]!;
    if (xs[k]! > maxX) maxX = xs[k]!;
  }
  if (!(maxX - minX >= MIN_SMOOTH_SEGMENT_SPAN_M)) {
    return;
  }

  const reach = 3 * sigma;
  const inv2s2 = 1 / (2 * sigma * sigma);
  let lo = 0;
  let hi = 0;
  const monotonic = isNonDecreasing(xs);

  for (let k = 0; k < len; k++) {
    const x0 = xs[k]!;
    let start = 0;
    let end = len - 1;
    if (monotonic) {
      while (lo < k && xs[lo]! < x0 - reach) lo++;
      if (hi < k) hi = k;
      while (hi + 1 < len && xs[hi + 1]! <= x0 + reach) hi++;
      start = lo;
      end = hi;
    }

    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let t0 = 0;
    let t1 = 0;
    for (let j = start; j <= end; j++) {
      const d = xs[j]! - x0;
      if (d > reach || d < -reach) continue;
      const w = Math.exp(-d * d * inv2s2);
      const z = zs[j]!;
      s0 += w;
      s1 += w * d;
      s2 += w * d * d;
      t0 += w * z;
      t1 += w * d * z;
    }

    const det = s0 * s2 - s1 * s1;
    let est: number;
    if (s0 > 0 && det > 1e-9 * s0 * s0 * sigma * sigma) {
      est = (s2 * t0 - s1 * t1) / det;
    } else {
      est = s0 > 0 ? t0 / s0 : zs[k]!;
    }
    out[idx[k]!] = Number.isFinite(est) ? est : zs[k]!;
  }
}

function isNonDecreasing(xs: Float64Array): boolean {
  for (let k = 1; k < xs.length; k++) {
    if (xs[k]! < xs[k - 1]!) return false;
  }
  return true;
}

/**
 * Compute the distance-weighted average Grade Adjusted Pace (`sec/km`) over an activity's
 * trackpoints.
 *
 * - Elevations are first denoised with the zero-phase distance-domain smoother
 *   ({@link smoothElevationByDistance}) when the activity spans at least 20m.
 * - Skips paused segments (`isPaused === true`) and physically impossible speed spikes (`> 11 m/s`).
 * - Accumulates segments to at least 10m before evaluating horizontal-distance grade.
 * - Falls back to flat grade (`0`) when elevation data is unavailable.
 * - Returns `null` if there is insufficient valid moving distance or time.
 */
export function computeActivityAverageGap(
  trackpoints: readonly TrackPoint[],
  options?: SmoothElevationOptions,
): number | null {
  if (trackpoints.length < 2) {
    return null;
  }

  const elevations = resolveGapElevations(trackpoints, options);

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

    const prevElev = elevations[i - 1];
    const currElev = elevations[i];
    if (bucketDistM === 0) {
      bucketElevStart = prevElev;
    }
    bucketDistM += ddM;
    bucketTimeSec += dtSec;
    if (currElev !== undefined) {
      if (bucketElevStart === undefined) {
        bucketElevStart = prevElev ?? currElev;
      }
      bucketElevEnd = currElev;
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

function resolveGapElevations(
  trackpoints: readonly TrackPoint[],
  options?: SmoothElevationOptions,
): Array<number | undefined> {
  let hasElevation = false;
  let minD = Infinity;
  let maxD = -Infinity;
  for (const tp of trackpoints) {
    if (isFiniteNumber(tp.elevationM)) hasElevation = true;
    if (isFiniteNumber(tp.cumDistanceM)) {
      if (tp.cumDistanceM < minD) minD = tp.cumDistanceM;
      if (tp.cumDistanceM > maxD) maxD = tp.cumDistanceM;
    }
  }
  if (hasElevation && maxD - minD >= MIN_SMOOTH_ACTIVITY_SPAN_M) {
    return smoothElevationByDistance(trackpoints, options);
  }
  return trackpoints.map((tp) => tp.elevationM);
}

export interface ElevationDespikeResult {
  elevations: Array<number | undefined>;
  stepJumps: number;
  minEle: number;
  maxEle: number;
  medianEle: number;
}

/**
 * Removes physically impossible vertical step jumps (e.g. dual-provider WGS84 ellipsoid vs
 * geoid datum toggling or GPS altitude glitches) by clamping step deltas exceeding both
 * `0.45 * max(dd, 4)` and `1.6 * max(dt, 1)` (with a `1.8 m` floor) and re-anchoring cleanly.
 */
export function despikeElevationStepJumps(
  trackpoints: readonly TrackPoint[],
): ElevationDespikeResult {
  const n = trackpoints.length;
  const elevations: Array<number | undefined> = new Array(n);
  const validRaw: number[] = [];

  let prevRaw: number | undefined;
  let prevClean: number | undefined;
  let prevIdx = -1;
  let stepJumps = 0;
  let minEle = Infinity;
  let maxEle = -Infinity;

  for (let i = 0; i < n; i++) {
    const tp = trackpoints[i];
    if (!tp || !isFiniteNumber(tp.elevationM)) {
      elevations[i] = undefined;
      continue;
    }
    const rawEle = tp.elevationM;
    validRaw.push(rawEle);
    if (rawEle < minEle) minEle = rawEle;
    if (rawEle > maxEle) maxEle = rawEle;

    const prevTp = prevIdx >= 0 ? trackpoints[prevIdx] : undefined;
    const dtSec =
      prevTp !== undefined ? (tp.timestampMs - prevTp.timestampMs) / 1000 : Infinity;

    if (
      prevRaw === undefined ||
      prevClean === undefined ||
      !prevTp ||
      tp.isPaused ||
      prevTp.isPaused ||
      !Number.isFinite(dtSec) ||
      dtSec > DEFAULT_ELEVATION_MAX_GAP_SEC
    ) {
      prevRaw = rawEle;
      prevClean = rawEle;
      prevIdx = i;
      elevations[i] = prevClean;
      continue;
    }

    const dt = Math.max(0.1, dtSec);
    const dd = Math.max(0, tp.cumDistanceM - prevTp.cumDistanceM);
    const dz = rawEle - prevRaw;
    const maxDz = Math.max(1.8, Math.min(0.45 * Math.max(dd, 4), 1.6 * Math.max(dt, 1)));

    if (Math.abs(dz) > maxDz) {
      stepJumps += 1;
      elevations[i] = prevClean;
    } else {
      prevClean += dz;
      elevations[i] = prevClean;
    }
    prevRaw = rawEle;
    prevIdx = i;
  }

  let medianEle = NaN;
  if (validRaw.length > 0) {
    validRaw.sort((a, b) => a - b);
    const mid = validRaw.length >> 1;
    medianEle =
      validRaw.length % 2 === 1
        ? validRaw[mid]!
        : (validRaw[mid - 1]! + validRaw[mid]!) / 2;
  }

  return { elevations, stepJumps, minEle, maxEle, medianEle };
}
