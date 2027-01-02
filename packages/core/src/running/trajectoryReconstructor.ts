import type { TrackPoint } from '../types';
import {
  MAX_GAP_GRADE,
  MIN_GAP_GRADE,
  calculateGapSecPerKm,
  smoothElevationByDistance,
} from '../pace/gap';

/**
 * Post-run global trajectory reconstruction using a forward robust Kalman filter followed by a
 * backward Rauch-Tung-Striebel (RTS) smoother on a 4-state constant-velocity model
 * `[E, N, vE, vN]` in a per-segment local tangent plane.
 *
 * Design notes:
 * - Exact variable-interval continuous white-acceleration process noise
 *   `Q(dt) = q * [[dt^3/3 I, dt^2/2 I], [dt^2/2 I, dt I]]` (handles 1-6s Smart Recording).
 * - Huber/Mahalanobis measurement-noise inflation on outliers (`zScore > 2.2`), Joseph-form
 *   covariance update and explicit symmetrization.
 * - Backward gains solved via 4x4 Cholesky factorization + triangular solves with scale-aware
 *   diagonal regularization; any numerical failure falls back to forward-filtered states.
 * - Arc length integrates a piecewise cubic Hermite curve (4-point Gauss-Legendre) with a
 *   tangent/overshoot guard so U-turns and near-stationary jitter never fabricate distance.
 * - All per-point state lives in flat `Float64Array`s (no per-point matrix/object allocations
 *   beyond the output trackpoint copies).
 */

export interface RtsReconstructOptions {
  /** Standard deviation of white acceleration noise in m/s^2 (q = value^2). Default 0.8. */
  processNoiseAccelMps2?: number;
  /** Time gap (seconds) that splits continuous moving segments. Default 15. */
  maxGapSec?: number;
  /** Horizontal accuracy (meters) assumed when `accuracyM` is missing. Default 5. */
  defaultAccuracyM?: number;
  /** Elevation sensor source used for the distance-domain elevation smoother. Default 'gps'. */
  elevationSource?: 'gps' | 'barometric';
  /** Add smoothed elevation change to distance (`sqrt(ds^2 + dz^2)`). Default true. */
  applySlope3d?: boolean;
  /** Teleport threshold (m/s) splitting segments / rejecting isolated spikes. Default 35. */
  maxSegmentSpeedMps?: number;
}

export interface RtsReconstructResult {
  trackpoints: TrackPoint[];
  rawDistanceMeters: number;
  reconstructedDistanceMeters: number;
  /** 0..1 heuristic confidence (posterior position sigma, outlier fraction, fallbacks). */
  qualityScore: number;
  /** Number of smoothed moving segments (length >= 2). */
  segmentCount: number;
  smoothedElevationMeters: Array<number | undefined>;
  usedFallbackSegments: number;
}

const EARTH_RADIUS_M = 6371008.8;
const DEG = Math.PI / 180;
const DEFAULT_ACCEL_STD_MPS2 = 0.8;
const DEFAULT_MAX_GAP_SEC = 15;
const DEFAULT_ACCURACY_M = 5;
const DEFAULT_MAX_SEGMENT_SPEED_MPS = 35;
const HUBER_Z = 2.2;
const POS_JITTER_FLOOR = 1e-4;
const VEL_JITTER_FLOOR = 1e-5;
const MAX_CHOLESKY_RETRIES = 5;
const STATIONARY_CHORD_M = 0.5;
const MIN_PACE_SPEED_MPS = 0.5;
const GRADE_HALF_WINDOW_M = 5;

// 4-point Gauss-Legendre nodes / weights mapped onto [0, 1].
const GL_T = [
  0.5 - 0.5 * 0.8611363115940526,
  0.5 - 0.5 * 0.3399810435848563,
  0.5 + 0.5 * 0.3399810435848563,
  0.5 + 0.5 * 0.8611363115940526,
] as const;
const GL_W = [
  0.5 * 0.3478548451374538,
  0.5 * 0.6521451548625461,
  0.5 * 0.6521451548625461,
  0.5 * 0.3478548451374538,
] as const;

function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLon / 2);
  const a = s1 * s1 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * s2 * s2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

function hasValidCoords(tp: TrackPoint | undefined): tp is TrackPoint & { lat: number; lon: number } {
  return (
    tp !== undefined &&
    typeof tp.lat === 'number' &&
    typeof tp.lon === 'number' &&
    Number.isFinite(tp.lat) &&
    Number.isFinite(tp.lon) &&
    Math.abs(tp.lat) <= 90 &&
    Math.abs(tp.lon) <= 180 &&
    Number.isFinite(tp.timestampMs)
  );
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Arc length of the cubic Hermite curve over one interval with an overshoot guard.
 * Inputs are the chord `(cE, cN) = p1 - p0` (meters), endpoint velocities (m/s) and `dt` (s).
 */
export function guardedHermiteArcLength(
  cE: number,
  cN: number,
  v0E: number,
  v0N: number,
  v1E: number,
  v1N: number,
  dt: number,
  maxSpeedMps: number,
): number {
  const c = Math.sqrt(cE * cE + cN * cN);
  if (!Number.isFinite(c)) {
    return 0;
  }
  // Near-coincident endpoints (stationary jitter or an unresolved U-turn): chord fallback.
  if (c < STATIONARY_CHORD_M || !(dt > 0)) {
    return c;
  }
  const maxArc = maxSpeedMps * dt;
  if (c >= maxArc) {
    return c;
  }

  // Clamp Hermite tangents relative to chord length and physical speed.
  const tangentCap = Math.min(1.5 * c, maxArc);
  let m0E = v0E * dt;
  let m0N = v0N * dt;
  let m1E = v1E * dt;
  let m1N = v1N * dt;
  const m0 = Math.sqrt(m0E * m0E + m0N * m0N);
  const m1 = Math.sqrt(m1E * m1E + m1N * m1N);
  if (m0 > tangentCap) {
    const f = tangentCap / m0;
    m0E *= f;
    m0N *= f;
  }
  if (m1 > tangentCap) {
    const f = tangentCap / m1;
    m1E *= f;
    m1N *= f;
  }

  let arc = 0;
  for (let g = 0; g < 4; g++) {
    const t = GL_T[g]!;
    const t2 = t * t;
    // H'(t) = (6t^2-6t) p0 + (3t^2-4t+1) m0 + (6t-6t^2) p1 + (3t^2-2t) m1
    const a = 6 * t - 6 * t2; // coefficient of (p1 - p0)
    const b = 3 * t2 - 4 * t + 1;
    const e = 3 * t2 - 2 * t;
    const dE = a * cE + b * m0E + e * m1E;
    const dN = a * cN + b * m0N + e * m1N;
    arc += GL_W[g]! * Math.sqrt(dE * dE + dN * dN);
  }
  if (!Number.isFinite(arc)) {
    return c;
  }

  const s0 = Math.sqrt(v0E * v0E + v0N * v0N);
  const s1 = Math.sqrt(v1E * v1E + v1N * v1N);
  const dot = v0E * v1E + v0N * v1N;
  if (dot < 0 && c < 0.35 * (s0 + s1) * 0.5 * dt) {
    arc = Math.min(arc, c * 1.35, maxArc);
  }
  arc = Math.min(arc, Math.max(c, Math.min(c * (Math.PI / 2), maxArc)));
  return Math.max(arc, c);
}

/** In-place 4x4 Cholesky (lower) of `a` (offset `ao`) + jitter into `l`. Returns success. */
function cholesky4(a: Float64Array, ao: number, l: Float64Array, jPos: number, jVel: number): boolean {
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j <= i; j++) {
      let s = a[ao + i * 4 + j]!;
      if (i === j) {
        s += i < 2 ? jPos : jVel;
      }
      for (let m = 0; m < j; m++) {
        s -= l[i * 4 + m]! * l[j * 4 + m]!;
      }
      if (i === j) {
        if (!(s > 0) || !Number.isFinite(s)) {
          return false;
        }
        l[i * 4 + i] = Math.sqrt(s);
      } else {
        l[i * 4 + j] = s / l[j * 4 + j]!;
      }
    }
    for (let j = i + 1; j < 4; j++) {
      l[i * 4 + j] = 0;
    }
  }
  return true;
}

/** Solve `L L^T X = B` (4x4, column by column) writing `X` into `x`. */
function choleskySolve4(l: Float64Array, b: Float64Array, x: Float64Array): void {
  for (let c = 0; c < 4; c++) {
    // Forward substitution L y = b
    const y0 = b[c]! / l[0]!;
    const y1 = (b[4 + c]! - l[4]! * y0) / l[5]!;
    const y2 = (b[8 + c]! - l[8]! * y0 - l[9]! * y1) / l[10]!;
    const y3 = (b[12 + c]! - l[12]! * y0 - l[13]! * y1 - l[14]! * y2) / l[15]!;
    // Back substitution L^T x = y
    const x3 = y3 / l[15]!;
    const x2 = (y2 - l[14]! * x3) / l[10]!;
    const x1 = (y1 - l[9]! * x2 - l[13]! * x3) / l[5]!;
    const x0 = (y0 - l[4]! * x1 - l[8]! * x2 - l[12]! * x3) / l[0]!;
    x[c] = x0;
    x[4 + c] = x1;
    x[8 + c] = x2;
    x[12 + c] = x3;
  }
}

function symmetrize4(p: Float64Array, o: number): void {
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const v = 0.5 * (p[o + i * 4 + j]! + p[o + j * 4 + i]!);
      p[o + i * 4 + j] = v;
      p[o + j * 4 + i] = v;
    }
  }
}

function allFinite(arr: Float64Array, o: number, len: number): boolean {
  for (let i = 0; i < len; i++) {
    if (!Number.isFinite(arr[o + i]!)) return false;
  }
  return true;
}

/**
 * Reconstruct a post-run trajectory with a global bidirectional RTS smoother.
 *
 * Paused points, missing coordinates, `dt <= 0`, gaps `> maxGapSec` and unphysical teleports
 * split the track into independent moving segments. Paused points and timestamps are preserved
 * verbatim and no movement is credited across pauses or teleports; plausible GPS gaps are bridged
 * with their straight-line chord. Isolated single-sample spikes are kept as predict-only samples.
 */
export function reconstructTrajectoryRts(
  trackpoints: readonly TrackPoint[],
  options: RtsReconstructOptions = {},
): RtsReconstructResult {
  const n = trackpoints.length;
  const accelStd =
    options.processNoiseAccelMps2 !== undefined &&
    Number.isFinite(options.processNoiseAccelMps2) &&
    options.processNoiseAccelMps2 > 0
      ? options.processNoiseAccelMps2
      : DEFAULT_ACCEL_STD_MPS2;
  const q = accelStd * accelStd;
  const maxGapSec =
    options.maxGapSec !== undefined && Number.isFinite(options.maxGapSec) && options.maxGapSec > 0
      ? options.maxGapSec
      : DEFAULT_MAX_GAP_SEC;
  const defaultAccuracyM =
    options.defaultAccuracyM !== undefined &&
    Number.isFinite(options.defaultAccuracyM) &&
    options.defaultAccuracyM > 0
      ? options.defaultAccuracyM
      : DEFAULT_ACCURACY_M;
  const maxSpeed =
    options.maxSegmentSpeedMps !== undefined &&
    Number.isFinite(options.maxSegmentSpeedMps) &&
    options.maxSegmentSpeedMps > 0
      ? options.maxSegmentSpeedMps
      : DEFAULT_MAX_SEGMENT_SPEED_MPS;
  const applySlope3d = options.applySlope3d !== false;

  const out: TrackPoint[] = new Array<TrackPoint>(n);
  for (let i = 0; i < n; i++) {
    out[i] = { ...trackpoints[i]! };
  }
  if (n === 0) {
    return {
      trackpoints: out,
      rawDistanceMeters: 0,
      reconstructedDistanceMeters: 0,
      qualityScore: 0,
      segmentCount: 0,
      smoothedElevationMeters: [],
      usedFallbackSegments: 0,
    };
  }

  // ---------------------------------------------------------------------------
  // 1. Segmentation
  // ---------------------------------------------------------------------------
  const segStart = new Int32Array(n);
  const segEnd = new Int32Array(n);
  const bridgeFrom = new Int32Array(n);
  const measValid = new Uint8Array(n);
  let segTotal = 0;
  let rawDist = 0;

  let curStart = -1;
  let lastAcc = -1;
  let lastSegEnd = -1;
  let pausedSince = false;

  const closeSeg = (): void => {
    if (curStart >= 0) {
      segEnd[segTotal] = lastAcc;
      segTotal++;
      lastSegEnd = lastAcc;
      curStart = -1;
    }
  };

  const openSeg = (i: number): void => {
    const tp = trackpoints[i] as TrackPoint & { lat: number; lon: number };
    segStart[segTotal] = i;
    bridgeFrom[segTotal] = -1;
    if (lastSegEnd >= 0 && !pausedSince) {
      const a = trackpoints[lastSegEnd] as TrackPoint & { lat: number; lon: number };
      const d = haversine(a.lat, a.lon, tp.lat, tp.lon);
      const dt = (tp.timestampMs - a.timestampMs) / 1000;
      const plausible = dt > 0 ? d <= maxSpeed * dt : d <= 5;
      if (plausible) {
        bridgeFrom[segTotal] = lastSegEnd;
        rawDist += d;
      }
    }
    curStart = i;
    lastAcc = i;
    measValid[i] = 1;
    pausedSince = false;
  };

  for (let i = 0; i < n; i++) {
    const tp = trackpoints[i]!;
    if (tp.isPaused === true || !hasValidCoords(tp)) {
      closeSeg();
      if (tp.isPaused === true) {
        pausedSince = true;
      }
      continue;
    }
    if (curStart < 0) {
      openSeg(i);
      continue;
    }
    const prev = trackpoints[i - 1] as TrackPoint & { lat: number; lon: number };
    const dtPrev = (tp.timestampMs - prev.timestampMs) / 1000;
    if (!(dtPrev > 0) || dtPrev > maxGapSec) {
      closeSeg();
      openSeg(i);
      continue;
    }
    const la = trackpoints[lastAcc] as TrackPoint & { lat: number; lon: number };
    const dA = haversine(la.lat, la.lon, tp.lat, tp.lon);
    const dtA = (tp.timestampMs - la.timestampMs) / 1000;
    const legRaw = haversine(prev.lat, prev.lon, tp.lat, tp.lon);
    if (dA <= maxSpeed * dtA) {
      measValid[i] = 1;
      rawDist += legRaw;
      lastAcc = i;
      continue;
    }
    // Teleport relative to last accepted sample: isolated spike or genuine relocation?
    const nx = trackpoints[i + 1];
    let isolated = false;
    if (nx && nx.isPaused !== true && hasValidCoords(nx)) {
      const dtN = (nx.timestampMs - tp.timestampMs) / 1000;
      if (dtN > 0 && dtN <= maxGapSec) {
        const dAN = haversine(la.lat, la.lon, nx.lat, nx.lon);
        const dtAN = (nx.timestampMs - la.timestampMs) / 1000;
        isolated = dAN <= maxSpeed * dtAN;
      }
    }
    if (isolated) {
      measValid[i] = 0;
      rawDist += legRaw;
      continue;
    }
    closeSeg();
    openSeg(i);
  }
  closeSeg();

  // ---------------------------------------------------------------------------
  // 2. Flat state storage (allocated once per call)
  // ---------------------------------------------------------------------------
  const xf = new Float64Array(4 * n);
  const xp = new Float64Array(4 * n);
  const xs = new Float64Array(4 * n);
  const Pf = new Float64Array(16 * n);
  const Pp = new Float64Array(16 * n);
  const zE = new Float64Array(n);
  const zN = new Float64Array(n);
  const rVar = new Float64Array(n);
  const inc = new Float64Array(n);
  const isBridge = new Uint8Array(n);
  const speed = new Float64Array(n).fill(Number.NaN);
  const smoothedIdx = new Uint8Array(n);
  const segOf = new Int32Array(n).fill(-1);

  const T = new Float64Array(16);
  const L = new Float64Array(16);
  const B = new Float64Array(16);
  const X = new Float64Array(16);
  const D = new Float64Array(16);
  const psNext = new Float64Array(16);
  const psCur = new Float64Array(16);
  const K = new Float64Array(8);

  let segmentCount = 0;
  let usedFallbackSegments = 0;
  let measCount = 0;
  let outlierCount = 0;
  let sigmaSum = 0;
  let sigmaCount = 0;

  const predict = (from: number, to: number, dt: number): void => {
    const xo = from * 4;
    const xt = to * 4;
    xp[xt] = xf[xo]! + dt * xf[xo + 2]!;
    xp[xt + 1] = xf[xo + 1]! + dt * xf[xo + 3]!;
    xp[xt + 2] = xf[xo + 2]!;
    xp[xt + 3] = xf[xo + 3]!;

    const po = from * 16;
    // T = F P
    for (let j = 0; j < 4; j++) {
      T[j] = Pf[po + j]! + dt * Pf[po + 8 + j]!;
      T[4 + j] = Pf[po + 4 + j]! + dt * Pf[po + 12 + j]!;
      T[8 + j] = Pf[po + 8 + j]!;
      T[12 + j] = Pf[po + 12 + j]!;
    }
    // Pp = T F^T + Q
    const pt = to * 16;
    for (let i = 0; i < 4; i++) {
      const r = i * 4;
      Pp[pt + r] = T[r]! + dt * T[r + 2]!;
      Pp[pt + r + 1] = T[r + 1]! + dt * T[r + 3]!;
      Pp[pt + r + 2] = T[r + 2]!;
      Pp[pt + r + 3] = T[r + 3]!;
    }
    const q33 = (q * dt * dt * dt) / 3;
    const q22 = (q * dt * dt) / 2;
    const q11 = q * dt;
    Pp[pt] = Pp[pt]! + q33;
    Pp[pt + 5] = Pp[pt + 5]! + q33;
    Pp[pt + 2] = Pp[pt + 2]! + q22;
    Pp[pt + 8] = Pp[pt + 8]! + q22;
    Pp[pt + 7] = Pp[pt + 7]! + q22;
    Pp[pt + 13] = Pp[pt + 13]! + q22;
    Pp[pt + 10] = Pp[pt + 10]! + q11;
    Pp[pt + 15] = Pp[pt + 15]! + q11;
    symmetrize4(Pp, pt);
  };

  /** Robust Joseph-form measurement update applied in place on (xf_k, Pf_k). */
  const update = (k: number): void => {
    const xo = k * 4;
    const po = k * 16;
    const yE = zE[k]! - xf[xo]!;
    const yN = zN[k]! - xf[xo + 1]!;
    const p00 = Pf[po]!;
    const p01 = Pf[po + 1]!;
    const p11 = Pf[po + 5]!;
    let r = rVar[k]!;

    let s00 = p00 + r;
    let s11 = p11 + r;
    let det = s00 * s11 - p01 * p01;
    if (!(det > 0)) return;
    const d2 = (s11 * yE * yE - 2 * p01 * yE * yN + s00 * yN * yN) / det;
    const zScore = Math.sqrt(Math.max(0, d2));
    measCount++;
    if (zScore > HUBER_Z) {
      outlierCount++;
      let infl = zScore / HUBER_Z;
      if (zScore > 3 * HUBER_Z) infl *= zScore / HUBER_Z;
      r *= infl;
      s00 = p00 + r;
      s11 = p11 + r;
      det = s00 * s11 - p01 * p01;
      if (!(det > 0)) return;
    }
    const i00 = s11 / det;
    const i01 = -p01 / det;
    const i11 = s00 / det;

    for (let i = 0; i < 4; i++) {
      const pi0 = Pf[po + i * 4]!;
      const pi1 = Pf[po + i * 4 + 1]!;
      K[i * 2] = pi0 * i00 + pi1 * i01;
      K[i * 2 + 1] = pi0 * i01 + pi1 * i11;
    }
    for (let i = 0; i < 4; i++) {
      xf[xo + i] = xf[xo + i]! + K[i * 2]! * yE + K[i * 2 + 1]! * yN;
    }
    // AP = (I - K H) P
    for (let i = 0; i < 4; i++) {
      const k0 = K[i * 2]!;
      const k1 = K[i * 2 + 1]!;
      for (let j = 0; j < 4; j++) {
        T[i * 4 + j] = Pf[po + i * 4 + j]! - k0 * Pf[po + j]! - k1 * Pf[po + 4 + j]!;
      }
    }
    // P = AP (I - K H)^T + K R K^T
    for (let i = 0; i < 4; i++) {
      const a0 = T[i * 4]!;
      const a1 = T[i * 4 + 1]!;
      const ki0 = K[i * 2]!;
      const ki1 = K[i * 2 + 1]!;
      for (let j = 0; j < 4; j++) {
        const kj0 = K[j * 2]!;
        const kj1 = K[j * 2 + 1]!;
        Pf[po + i * 4 + j] = T[i * 4 + j]! - a0 * kj0 - a1 * kj1 + r * (ki0 * kj0 + ki1 * kj1);
      }
    }
    symmetrize4(Pf, po);
  };

  // ---------------------------------------------------------------------------
  // 3. Per-segment forward filter + backward RTS smoother + Hermite arc length
  // ---------------------------------------------------------------------------
  for (let s = 0; s < segTotal; s++) {
    const start = segStart[s]!;
    const end = segEnd[s]!;
    for (let i = start; i <= end; i++) segOf[i] = s;
    if (end <= start) {
      continue;
    }
    segmentCount++;

    const origin = trackpoints[start] as TrackPoint & { lat: number; lon: number };
    const lat0 = origin.lat;
    const lon0 = origin.lon;
    const cosLat0 = Math.max(1e-6, Math.cos(lat0 * DEG));
    const kN = EARTH_RADIUS_M * DEG;
    const kE = kN * cosLat0;

    for (let k = start; k <= end; k++) {
      const tp = trackpoints[k] as TrackPoint & { lat: number; lon: number };
      let dLon = tp.lon - lon0;
      while (dLon > 180) dLon -= 360;
      while (dLon < -180) dLon += 360;
      zE[k] = dLon * kE;
      zN[k] = (tp.lat - lat0) * kN;
      const acc =
        tp.accuracyM !== undefined && Number.isFinite(tp.accuracyM) && tp.accuracyM > 0
          ? Math.min(tp.accuracyM, 200)
          : defaultAccuracyM;
      const sigma = Math.max(1, acc) / 1.5;
      rVar[k] = sigma * sigma;
    }

    // Forward pass
    let forwardOk = true;
    {
      const xo = start * 4;
      const po = start * 16;
      xp[xo] = zE[start]!;
      xp[xo + 1] = zN[start]!;
      xp[xo + 2] = 0;
      xp[xo + 3] = 0;
      for (let j = 0; j < 16; j++) Pp[po + j] = 0;
      Pp[po] = 4 * rVar[start]! + 1;
      Pp[po + 5] = 4 * rVar[start]! + 1;
      Pp[po + 10] = 25;
      Pp[po + 15] = 25;
    }
    for (let k = start; k <= end; k++) {
      if (k > start) {
        const dt = (trackpoints[k]!.timestampMs - trackpoints[k - 1]!.timestampMs) / 1000;
        predict(k - 1, k, dt);
      }
      const xo = k * 4;
      const po = k * 16;
      for (let j = 0; j < 4; j++) xf[xo + j] = xp[xo + j]!;
      for (let j = 0; j < 16; j++) Pf[po + j] = Pp[po + j]!;
      if (measValid[k] === 1) {
        update(k);
      }
      if (!allFinite(xf, xo, 4) || !allFinite(Pf, po, 16)) {
        forwardOk = false;
        break;
      }
    }

    if (!forwardOk) {
      // Degenerate numerics: fall back to raw measured positions with finite-difference velocity.
      usedFallbackSegments++;
      let lastMeas = start;
      for (let k = start; k <= end; k++) {
        const xo = k * 4;
        if (measValid[k] === 1) lastMeas = k;
        xs[xo] = zE[lastMeas]!;
        xs[xo + 1] = zN[lastMeas]!;
        const kn = k < end ? k + 1 : k;
        const kp = k < end ? k : k - 1;
        const dt = (trackpoints[kn]!.timestampMs - trackpoints[kp]!.timestampMs) / 1000;
        xs[xo + 2] = dt > 0 ? (zE[kn]! - zE[kp]!) / dt : 0;
        xs[xo + 3] = dt > 0 ? (zN[kn]! - zN[kp]!) / dt : 0;
      }
    } else {
      // Backward RTS pass
      let backwardOk = true;
      const eo = end * 4;
      for (let j = 0; j < 4; j++) xs[eo + j] = xf[eo + j]!;
      for (let j = 0; j < 16; j++) psNext[j] = Pf[end * 16 + j]!;
      let segSigmaSum = Math.sqrt(Math.max(0, (psNext[0]! + psNext[5]!) / 2));
      let segSigmaCount = 1;

      for (let k = end - 1; k >= start; k--) {
        const dt = (trackpoints[k + 1]!.timestampMs - trackpoints[k]!.timestampMs) / 1000;
        const po = k * 16;
        const pn = (k + 1) * 16;
        // B = F(dt) Pf_k
        for (let j = 0; j < 4; j++) {
          B[j] = Pf[po + j]! + dt * Pf[po + 8 + j]!;
          B[4 + j] = Pf[po + 4 + j]! + dt * Pf[po + 12 + j]!;
          B[8 + j] = Pf[po + 8 + j]!;
          B[12 + j] = Pf[po + 12 + j]!;
        }
        // Cholesky of Pp_{k+1} with bounded, scale-aware diagonal regularization.
        let factored = false;
        for (let attempt = 0; attempt < MAX_CHOLESKY_RETRIES && !factored; attempt++) {
          const scale = attempt === 0 ? 0 : Math.pow(10, attempt - 1);
          const jPos =
            scale * Math.max(POS_JITTER_FLOOR, 1e-9 * Math.max(Pp[pn]!, Pp[pn + 5]!));
          const jVel =
            scale * Math.max(VEL_JITTER_FLOOR, 1e-9 * Math.max(Pp[pn + 10]!, Pp[pn + 15]!));
          factored = cholesky4(Pp, pn, L, jPos, jVel);
        }
        if (!factored) {
          backwardOk = false;
          break;
        }
        choleskySolve4(L, B, X); // X = G^T
        if (!allFinite(X, 0, 16)) {
          backwardOk = false;
          break;
        }

        const xo = k * 4;
        const xno = (k + 1) * 4;
        const d0 = xs[xno]! - xp[xno]!;
        const d1 = xs[xno + 1]! - xp[xno + 1]!;
        const d2 = xs[xno + 2]! - xp[xno + 2]!;
        const d3 = xs[xno + 3]! - xp[xno + 3]!;
        for (let i = 0; i < 4; i++) {
          // G[i][j] = X[j][i]
          xs[xo + i] =
            xf[xo + i]! + X[i]! * d0 + X[4 + i]! * d1 + X[8 + i]! * d2 + X[12 + i]! * d3;
        }

        // Ps_k = Pf_k + G (Ps_{k+1} - Pp_{k+1}) G^T
        for (let j = 0; j < 16; j++) D[j] = psNext[j]! - Pp[pn + j]!;
        for (let i = 0; i < 4; i++) {
          for (let j = 0; j < 4; j++) {
            T[i * 4 + j] =
              X[i]! * D[j]! + X[4 + i]! * D[4 + j]! + X[8 + i]! * D[8 + j]! + X[12 + i]! * D[12 + j]!;
          }
        }
        for (let i = 0; i < 4; i++) {
          for (let j = 0; j < 4; j++) {
            psCur[i * 4 + j] =
              Pf[po + i * 4 + j]! +
              T[i * 4]! * X[j]! +
              T[i * 4 + 1]! * X[4 + j]! +
              T[i * 4 + 2]! * X[8 + j]! +
              T[i * 4 + 3]! * X[12 + j]!;
          }
        }
        symmetrize4(psCur, 0);
        if (!allFinite(xs, xo, 4) || !allFinite(psCur, 0, 16)) {
          backwardOk = false;
          break;
        }
        segSigmaSum += Math.sqrt(Math.max(0, (psCur[0]! + psCur[5]!) / 2));
        segSigmaCount++;
        psNext.set(psCur);
      }

      if (!backwardOk) {
        usedFallbackSegments++;
        for (let k = start * 4; k <= end * 4 + 3; k++) xs[k] = xf[k]!;
      } else {
        sigmaSum += segSigmaSum;
        sigmaCount += segSigmaCount;
      }
    }

    // Convert smoothed ENU back to lat/lon, compute speeds and Hermite arc lengths.
    for (let k = start; k <= end; k++) {
      const xo = k * 4;
      const lat = lat0 + xs[xo + 1]! / kN;
      let lon = lon0 + xs[xo]! / kE;
      while (lon > 180) lon -= 360;
      while (lon < -180) lon += 360;
      const o = out[k]!;
      o.lat = lat;
      o.lon = lon;
      const sE = Math.cos(lat * DEG) / cosLat0;
      const vE = xs[xo + 2]! * sE;
      const vN = xs[xo + 3]!;
      speed[k] = Math.sqrt(vE * vE + vN * vN);
      smoothedIdx[k] = 1;
      if (k > start) {
        const po = (k - 1) * 4;
        const dt = (trackpoints[k]!.timestampMs - trackpoints[k - 1]!.timestampMs) / 1000;
        const latMid = 0.5 * (lat + (out[k - 1]!.lat as number));
        const sMid = Math.cos(latMid * DEG) / cosLat0;
        const arc = guardedHermiteArcLength(
          (xs[xo]! - xs[po]!) * sMid,
          xs[xo + 1]! - xs[po + 1]!,
          xs[po + 2]! * sMid,
          xs[po + 3]!,
          xs[xo + 2]! * sMid,
          xs[xo + 3]!,
          dt,
          maxSpeed,
        );
        inc[k] = arc;
      }
    }
  }

  // Bridges across plausible gaps (chord between smoothed segment endpoints).
  for (let s = 0; s < segTotal; s++) {
    const a = bridgeFrom[s]!;
    if (a < 0) continue;
    const b = segStart[s]!;
    const pa = out[a]!;
    const pb = out[b]!;
    if (hasValidCoords(pa) && hasValidCoords(pb)) {
      inc[b] = inc[b]! + haversine(pa.lat, pa.lon, pb.lat, pb.lon);
      isBridge[b] = 1;
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Horizontal cumulative distance -> elevation smoothing -> 3D distance
  // ---------------------------------------------------------------------------
  const first = trackpoints[0]!;
  const base = Number.isFinite(first.cumDistanceM) ? Math.max(0, first.cumDistanceM) : 0;
  const hcum = new Float64Array(n);
  let cum = base;
  for (let i = 0; i < n; i++) {
    cum += inc[i]!;
    hcum[i] = cum;
    out[i]!.cumDistanceM = cum;
  }

  const smoothedElevationMeters = smoothElevationByDistance(out, {
    elevationSource: options.elevationSource,
    maxGapSec,
  });

  if (applySlope3d) {
    cum = base;
    for (let i = 0; i < n; i++) {
      let d = inc[i]!;
      if (d > 0 && i > 0 && isBridge[i] === 0 && smoothedIdx[i] === 1 && smoothedIdx[i - 1] === 1) {
        const z1 = smoothedElevationMeters[i];
        const z0 = smoothedElevationMeters[i - 1];
        if (z1 !== undefined && z0 !== undefined) {
          const dz = z1 - z0;
          d = Math.sqrt(d * d + dz * dz);
        }
      }
      cum += d;
      out[i]!.cumDistanceM = cum;
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Per-point smoothed pace & GAP
  // ---------------------------------------------------------------------------
  for (let i = 0; i < n; i++) {
    if (smoothedIdx[i] !== 1) continue;
    const o = out[i]!;
    const spd = speed[i]!;
    if (!(spd >= MIN_PACE_SPEED_MPS) || !Number.isFinite(spd)) {
      delete o.smoothedPaceSecPerKm;
      delete o.gapSecPerKm;
      continue;
    }
    const pace = 1000 / spd;
    o.smoothedPaceSecPerKm = Math.round(pace * 10) / 10;

    const s = segOf[i]!;
    const start = segStart[s]!;
    const end = segEnd[s]!;
    let a = i;
    let b = i;
    while (a > start && hcum[i]! - hcum[a]! < GRADE_HALF_WINDOW_M) a--;
    while (b < end && hcum[b]! - hcum[i]! < GRADE_HALF_WINDOW_M) b++;
    const dh = hcum[b]! - hcum[a]!;
    const za = smoothedElevationMeters[a];
    const zb = smoothedElevationMeters[b];
    let grade = 0;
    if (dh >= 2 && za !== undefined && zb !== undefined) {
      grade = Math.max(MIN_GAP_GRADE, Math.min(MAX_GAP_GRADE, (zb - za) / dh));
    }
    o.gapSecPerKm = Math.round(calculateGapSecPerKm(pace, grade) * 10) / 10;
  }

  // ---------------------------------------------------------------------------
  // 6. Quality score
  // ---------------------------------------------------------------------------
  let qualityScore = 0;
  if (segmentCount > 0) {
    const meanSigma = sigmaCount > 0 ? sigmaSum / sigmaCount : defaultAccuracyM;
    const sigmaTerm = 1 / (1 + (meanSigma / 5) * (meanSigma / 5));
    const outlierFrac = measCount > 0 ? outlierCount / measCount : 0;
    const fallbackFrac = usedFallbackSegments / segmentCount;
    const raw = (0.6 * sigmaTerm + 0.4 * (1 - outlierFrac)) * (1 - 0.5 * fallbackFrac);
    qualityScore = Math.round(Math.max(0, Math.min(1, raw)) * 1000) / 1000;
  }

  return {
    trackpoints: out,
    rawDistanceMeters: round2(rawDist),
    reconstructedDistanceMeters: round2(cum - base),
    qualityScore,
    segmentCount,
    smoothedElevationMeters,
    usedFallbackSegments,
  };
}
