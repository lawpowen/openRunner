import type { TrackPoint } from '../types';
import { detectAndCalibrateRepeatedLoops } from '../formats/loopCalibrator';

const EARTH_RADIUS_METERS = 6371000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface TrackOvalFit {
  centerLat: number;
  centerLon: number;
  /** Principal axis orientation angle in local ENU radians */
  angleRad: number;
  /** Half length of the straightaway (m); total straight = 2 * halfStraightM */
  halfStraightM: number;
  /** End semicircle radius (m) */
  radiusM: number;
  /** Fitted inner-lane perimeter: 4 * halfStraightM + 2 * PI * radiusM */
  perimeterM: number;
  /** Median radial error before alignment across moving points (m) */
  medianRadialErrorM: number;
  /** 90th-percentile radial error before alignment across moving points (m) */
  p90RadialErrorM: number;
  /** Median radial error after alignment across moving points (m) */
  alignedMedianRadialErrorM: number;
  /** 90th-percentile radial error after alignment across moving points (m) */
  alignedP90RadialErrorM: number;
  healthyLapCount: number;
  detectedLoops: number;
}

export interface TrackOvalAlignOptions {
  /** Radial blend factor toward the fitted stadium oval (0..1). Default: 0.85 */
  pullStrength?: number;
  /** Max radial distance (m) from the fitted oval that will be snapped. Default: 8.0 */
  maxSnapDistanceM?: number;
}

export interface TrackOvalAlignResult {
  applied: boolean;
  trackpoints: TrackPoint[];
  fit?: TrackOvalFit;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  return sorted[idx]!;
}

function huberLoss(absErr: number, delta = 2.0): number {
  if (absErr <= delta) return 0.5 * absErr * absErr;
  return delta * (absErr - 0.5 * delta);
}

/**
 * Signed radial distance from point `(u, v)` to the stadium (discorectangle) boundary
 * parameterized by center `(u0, v0)`, relative rotation `dTheta`, half-straight `L`, radius `R`.
 */
function stadiumSignedError(
  u: number,
  v: number,
  u0: number,
  v0: number,
  cosD: number,
  sinD: number,
  L: number,
  R: number,
): number {
  const dx = u - u0;
  const dy = v - v0;
  const du = dx * cosD + dy * sinD;
  const dv = -dx * sinD + dy * cosD;
  const adu = Math.abs(du);
  const distToSpine = adu <= L ? Math.abs(dv) : Math.hypot(adu - L, dv);
  return distToSpine - R;
}

/**
 * Projects point `(u, v)` onto the nearest point on the stadium boundary in the PCA frame.
 */
function projectToStadium(
  u: number,
  v: number,
  u0: number,
  v0: number,
  cosD: number,
  sinD: number,
  L: number,
  R: number,
): { uSnap: number; vSnap: number; absErr: number } {
  const dx = u - u0;
  const dy = v - v0;
  const du = dx * cosD + dy * sinD;
  const dv = -dx * sinD + dy * cosD;

  let sDu: number;
  let sDv: number;
  let absErr: number;

  if (Math.abs(du) <= L) {
    const signV = dv >= 0 ? 1 : -1;
    sDu = du;
    sDv = signV * R;
    absErr = Math.abs(Math.abs(dv) - R);
  } else {
    const signU = du >= 0 ? 1 : -1;
    const cx = signU * L;
    const rx = du - cx;
    const ry = dv;
    const dist = Math.hypot(rx, ry);
    if (dist > 1e-6) {
      sDu = cx + (rx / dist) * R;
      sDv = (ry / dist) * R;
      absErr = Math.abs(dist - R);
    } else {
      sDu = cx + signU * R;
      sDv = 0;
      absErr = R;
    }
  }

  // Rotate back from shifted/rotated stadium frame to PCA `(u, v)`
  const uSnap = u0 + sDu * cosD - sDv * sinD;
  const vSnap = v0 + sDu * sinD + sDv * cosD;
  return { uSnap, vSnap, absErr };
}

/**
 * Non-destructive stadium oval manifold aligner for repeated 400 m track runs.
 *
 * Strictly gated by `detectAndCalibrateRepeatedLoops` (`topology === 'oval'`, >= 3 healthy laps,
 * confidence >= 0.78, reference lap 370..460 m) AND fitted radial-error quality checks, ensuring
 * zero distortion on point-to-point road runs, out-and-backs, or figure-8 park loops.
 * Preserves all timestamps, `cumDistanceM`, HR, cadence, elevation, pace, GAP, and pause flags.
 */
export function alignTrackOvalTrajectory(
  trackpoints: readonly TrackPoint[],
  options: TrackOvalAlignOptions = {},
): TrackOvalAlignResult {
  const passthrough = (): TrackOvalAlignResult => ({
    applied: false,
    trackpoints: trackpoints.slice(),
  });

  if (trackpoints.length < 40) {
    return passthrough();
  }

  const loop = detectAndCalibrateRepeatedLoops(trackpoints);
  if (
    !loop ||
    loop.topology !== 'oval' ||
    loop.healthyLapCount < 3 ||
    loop.confidence < 0.78 ||
    loop.referenceLapMeters < 370 ||
    loop.referenceLapMeters > 460
  ) {
    return passthrough();
  }

  const pullStrength = clamp(options.pullStrength ?? 0.85, 0, 1);
  const maxSnapDistanceM = Math.max(1, options.maxSnapDistanceM ?? 8.0);
  const rampStartM = Math.min(6, maxSnapDistanceM * 0.75);

  const movingGeo = trackpoints.filter(
    (tp): tp is TrackPoint & { lat: number; lon: number } =>
      tp.isPaused !== true &&
      tp.lat !== undefined &&
      tp.lon !== undefined &&
      Number.isFinite(tp.lat) &&
      Number.isFinite(tp.lon),
  );
  if (movingGeo.length < 40) {
    return passthrough();
  }

  // Local ENU frame centered at mean moving coordinate
  let latSum = 0;
  let lonSum = 0;
  for (const tp of movingGeo) {
    latSum += tp.lat;
    lonSum += tp.lon;
  }
  const lat0 = latSum / movingGeo.length;
  const lon0 = lonSum / movingGeo.length;
  const cosLat0 = Math.max(1e-6, Math.cos(lat0 * DEG_TO_RAD));
  const mPerDegLat = EARTH_RADIUS_METERS * DEG_TO_RAD;
  const mPerDegLon = mPerDegLat * cosLat0;

  const toEnu = (lat: number, lon: number): { x: number; y: number } => ({
    x: (lon - lon0) * mPerDegLon,
    y: (lat - lat0) * mPerDegLat,
  });

  // PCA major axis orientation
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  const enuPts = movingGeo.map((tp) => {
    const p = toEnu(tp.lat, tp.lon);
    sxx += p.x * p.x;
    syy += p.y * p.y;
    sxy += p.x * p.y;
    return p;
  });
  const baseAngle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const cosB = Math.cos(baseAngle);
  const sinB = Math.sin(baseAngle);

  const pcaPts = enuPts.map((p) => ({
    u: p.x * cosB + p.y * sinB,
    v: -p.x * sinB + p.y * cosB,
  }));

  const sortedU = pcaPts.map((p) => p.u).sort((a, b) => a - b);
  const sortedV = pcaPts.map((p) => p.v).sort((a, b) => a - b);

  // Sample strictly <= 400 evenly-spaced points for ultra-fast coordinate descent (< 1 ms)
  const sampleCount = 400;
  const fitPts: Array<{ u: number; v: number }> = [];
  if (pcaPts.length <= sampleCount) {
    fitPts.push(...pcaPts);
  } else {
    for (let k = 0; k < sampleCount; k++) {
      const idx = Math.round((k * (pcaPts.length - 1)) / (sampleCount - 1));
      fitPts.push(pcaPts[idx]!);
    }
  }

  let u0 = 0;
  let v0 = 0;
  let dTheta = 0;
  let R = clamp((percentile(sortedV, 0.95) - percentile(sortedV, 0.05)) / 2, 28, 48);
  let L = clamp((percentile(sortedU, 0.95) - percentile(sortedU, 0.05)) / 2 - R, 30, 55);

  const evaluateLoss = (cu: number, cv: number, dt: number, hL: number, rad: number): number => {
    const c = Math.cos(dt);
    const s = Math.sin(dt);
    let total = 0;
    for (let i = 0; i < fitPts.length; i++) {
      const p = fitPts[i]!;
      const err = Math.abs(stadiumSignedError(p.u, p.v, cu, cv, c, s, hL, rad));
      total += huberLoss(err, 2.0);
    }
    return total;
  };

  let bestLoss = evaluateLoss(u0, v0, dTheta, L, R);

  const scales = [
    { pos: 1.5, ang: 0.06, dim: 1.5, passes: 9 },
    { pos: 0.5, ang: 0.02, dim: 0.5, passes: 9 },
    { pos: 0.15, ang: 0.006, dim: 0.15, passes: 8 },
  ];

  for (const sc of scales) {
    for (let pass = 0; pass < sc.passes; pass++) {
      let improved = false;

      // Try shifts in u0, v0, dTheta, L, R
      for (const dir of [-1, 1] as const) {
        const candU = u0 + dir * sc.pos;
        const lossU = evaluateLoss(candU, v0, dTheta, L, R);
        if (lossU < bestLoss) {
          u0 = candU;
          bestLoss = lossU;
          improved = true;
        }
      }
      for (const dir of [-1, 1] as const) {
        const candV = v0 + dir * sc.pos;
        const lossV = evaluateLoss(u0, candV, dTheta, L, R);
        if (lossV < bestLoss) {
          v0 = candV;
          bestLoss = lossV;
          improved = true;
        }
      }
      for (const dir of [-1, 1] as const) {
        const candA = clamp(dTheta + dir * sc.ang, -0.35, 0.35);
        const lossA = evaluateLoss(u0, v0, candA, L, R);
        if (lossA < bestLoss) {
          dTheta = candA;
          bestLoss = lossA;
          improved = true;
        }
      }
      for (const dir of [-1, 1] as const) {
        const candL = clamp(L + dir * sc.dim, 30, 55);
        const lossL = evaluateLoss(u0, v0, dTheta, candL, R);
        if (lossL < bestLoss) {
          L = candL;
          bestLoss = lossL;
          improved = true;
        }
      }
      for (const dir of [-1, 1] as const) {
        const candR = clamp(R + dir * sc.dim, 28, 48);
        const lossR = evaluateLoss(u0, v0, dTheta, L, candR);
        if (lossR < bestLoss) {
          R = candR;
          bestLoss = lossR;
          improved = true;
        }
      }

      if (!improved) break;
    }
  }

  const perimeterM = 4 * L + 2 * Math.PI * R;
  if (
    perimeterM < 370 ||
    perimeterM > 460 ||
    Math.abs(perimeterM - loop.referenceLapMeters) / loop.referenceLapMeters > 0.05
  ) {
    return passthrough();
  }

  const cosD = Math.cos(dTheta);
  const sinD = Math.sin(dTheta);

  // Strict radial-error quality gate across all moving points
  const beforeErrors: number[] = new Array<number>(pcaPts.length);
  for (let i = 0; i < pcaPts.length; i++) {
    const p = pcaPts[i]!;
    beforeErrors[i] = Math.abs(stadiumSignedError(p.u, p.v, u0, v0, cosD, sinD, L, R));
  }
  beforeErrors.sort((a, b) => a - b);
  const medianRadialErrorM = percentile(beforeErrors, 0.5);
  const p90RadialErrorM = percentile(beforeErrors, 0.9);
  if (medianRadialErrorM > 3.2 || p90RadialErrorM > 7.0) {
    return passthrough();
  }

  // Soft radial projection preserving all non-coordinate fields verbatim
  const alignedErrors: number[] = [];
  const alignedTrackpoints: TrackPoint[] = trackpoints.map((tp) => {
    if (
      tp.isPaused === true ||
      tp.lat === undefined ||
      tp.lon === undefined ||
      !Number.isFinite(tp.lat) ||
      !Number.isFinite(tp.lon)
    ) {
      return { ...tp };
    }
    const enu = toEnu(tp.lat, tp.lon);
    const u = enu.x * cosB + enu.y * sinB;
    const v = -enu.x * sinB + enu.y * cosB;
    const proj = projectToStadium(u, v, u0, v0, cosD, sinD, L, R);

    if (proj.absErr > maxSnapDistanceM) {
      alignedErrors.push(proj.absErr);
      return { ...tp };
    }

    const ramp =
      proj.absErr <= rampStartM
        ? 1
        : Math.max(0, (maxSnapDistanceM - proj.absErr) / Math.max(1e-6, maxSnapDistanceM - rampStartM));
    const w = pullStrength * ramp;
    const uNew = u + w * (proj.uSnap - u);
    const vNew = v + w * (proj.vSnap - v);

    alignedErrors.push(Math.abs(stadiumSignedError(uNew, vNew, u0, v0, cosD, sinD, L, R)));

    const xNew = uNew * cosB - vNew * sinB;
    const yNew = uNew * sinB + vNew * cosB;
    return {
      ...tp,
      lat: Number((lat0 + yNew / mPerDegLat).toFixed(7)),
      lon: Number((lon0 + xNew / mPerDegLon).toFixed(7)),
    };
  });

  alignedErrors.sort((a, b) => a - b);
  const centerX = u0 * cosB - v0 * sinB;
  const centerY = u0 * sinB + v0 * cosB;

  return {
    applied: true,
    trackpoints: alignedTrackpoints,
    fit: {
      centerLat: lat0 + centerY / mPerDegLat,
      centerLon: lon0 + centerX / mPerDegLon,
      angleRad: baseAngle + dTheta,
      halfStraightM: Math.round(L * 100) / 100,
      radiusM: Math.round(R * 100) / 100,
      perimeterM: Math.round(perimeterM * 100) / 100,
      medianRadialErrorM: Math.round(medianRadialErrorM * 100) / 100,
      p90RadialErrorM: Math.round(p90RadialErrorM * 100) / 100,
      alignedMedianRadialErrorM: Math.round(percentile(alignedErrors, 0.5) * 100) / 100,
      alignedP90RadialErrorM: Math.round(percentile(alignedErrors, 0.9) * 100) / 100,
      healthyLapCount: loop.healthyLapCount,
      detectedLoops: loop.detectedLoops,
    },
  };
}

export { RAD_TO_DEG };
