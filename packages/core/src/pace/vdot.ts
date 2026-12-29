import type { PaceRangeSecPerKm, PaceZoneTable } from '../types';

/**
 * Jack Daniels & Jimmy Gilbert (1979) VDOT running physiology model.
 *
 * Oxygen cost (mL/kg/min) as a function of velocity v (m/min):
 *   VO2(v) = -4.60 + 0.182258 * v + 0.000104 * v^2
 *
 * Fraction of VO2max sustainable for duration t (minutes):
 *   %VO2max(t) = 0.8 + 0.1894393 * exp(-0.012778 * t) + 0.2989558 * exp(-0.1932605 * t)
 *
 * VDOT = VO2(v) / %VO2max(t)
 */

const VO2_C0 = -4.6;
const VO2_C1 = 0.182258;
const VO2_C2 = 0.000104;

const PCT_BASE = 0.8;
const PCT_A1 = 0.1894393;
const PCT_K1 = -0.012778;
const PCT_A2 = 0.2989558;
const PCT_K2 = -0.1932605;

const MARATHON_METERS = 42195;
const THRESHOLD_VDOT_FRACTION = 0.88;

/** Oxygen cost of running in mL/kg/min at velocity `v` (meters per minute). */
export function calculateOxygenCost(velocityMetersPerMin: number): number {
  if (!Number.isFinite(velocityMetersPerMin) || velocityMetersPerMin <= 0) {
    throw new RangeError('velocityMetersPerMin must be a positive finite number');
  }
  return VO2_C0 + VO2_C1 * velocityMetersPerMin + VO2_C2 * velocityMetersPerMin * velocityMetersPerMin;
}

/** Sustainable fraction of VO2max for a maximal race of `durationMin` minutes. */
export function calculatePercentVo2Max(durationMin: number): number {
  if (!Number.isFinite(durationMin) || durationMin <= 0) {
    throw new RangeError('durationMin must be a positive finite number');
  }
  return (
    PCT_BASE +
    PCT_A1 * Math.exp(PCT_K1 * durationMin) +
    PCT_A2 * Math.exp(PCT_K2 * durationMin)
  );
}

/** Inverse of `calculateOxygenCost`: velocity (m/min) for a given VO2 (mL/kg/min). */
function velocityFromOxygenCost(vo2: number): number {
  const discriminant = VO2_C1 * VO2_C1 - 4 * VO2_C2 * (VO2_C0 - vo2);
  if (discriminant < 0) {
    throw new RangeError(`Cannot solve velocity for VO2=${vo2}`);
  }
  return (-VO2_C1 + Math.sqrt(discriminant)) / (2 * VO2_C2);
}

/** Pace in sec/km corresponding to a target fraction of VDOT (e.g. 0.88 for Threshold). */
function paceSecPerKmAtVdotFraction(vdot: number, fraction: number): number {
  const targetVo2 = vdot * fraction;
  const velocityMPerMin = velocityFromOxygenCost(targetVo2);
  return 60000 / velocityMPerMin;
}

/**
 * Calculate Jack Daniels VDOT from a race (or all-out time trial) performance.
 */
export function calculateVdotFromRace(distanceMeters: number, durationSec: number): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) {
    throw new RangeError('distanceMeters must be a positive finite number');
  }
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new RangeError('durationSec must be a positive finite number');
  }

  const durationMin = durationSec / 60;
  const velocityMPerMin = distanceMeters / durationMin;
  const vo2 = calculateOxygenCost(velocityMPerMin);
  const pctVo2Max = calculatePercentVo2Max(durationMin);

  return vo2 / pctVo2Max;
}

/**
 * Predict equivalent race duration (in seconds) for `distanceMeters` given a `vdot`.
 * Uses binary search over `calculateVdotFromRace` to achieve sub-millisecond accuracy.
 */
export function predictRaceTimeFromVdot(vdot: number, distanceMeters: number): number {
  if (!Number.isFinite(vdot) || vdot <= 0) {
    throw new RangeError('vdot must be a positive finite number');
  }
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) {
    throw new RangeError('distanceMeters must be a positive finite number');
  }

  // Establish bracket [lowSec, highSec] where vdot(lowSec) >= target >= vdot(highSec).
  let lowSec = Math.max(1, distanceMeters / 12); // ~12 m/s upper speed bound
  let highSec = Math.max(lowSec * 2, distanceMeters / 0.5); // 0.5 m/s lower speed bound

  let guard = 0;
  while (calculateVdotFromRace(distanceMeters, lowSec) < vdot && lowSec > 0.1 && guard < 30) {
    lowSec /= 2;
    guard++;
  }
  guard = 0;
  while (calculateVdotFromRace(distanceMeters, highSec) > vdot && guard < 30) {
    highSec *= 2;
    guard++;
  }

  for (let i = 0; i < 64; i++) {
    const mid = (lowSec + highSec) / 2;
    const midVdot = calculateVdotFromRace(distanceMeters, mid);
    if (midVdot > vdot) {
      lowSec = mid;
    } else {
      highSec = mid;
    }
    if (highSec - lowSec < 1e-4) {
      break;
    }
  }

  return (lowSec + highSec) / 2;
}

/** Estimate Lactate Threshold pace (sec/km) from VDOT (~88% VDOT). */
export function estimateThresholdPaceFromVdot(vdot: number): number {
  if (!Number.isFinite(vdot) || vdot <= 0) {
    throw new RangeError('vdot must be a positive finite number');
  }
  return Math.round(paceSecPerKmAtVdotFraction(vdot, THRESHOLD_VDOT_FRACTION));
}

/** Estimate equivalent VDOT from a known Lactate Threshold pace (sec/km). */
export function estimateVdotFromThresholdPace(thresholdPaceSecPerKm: number): number {
  if (!Number.isFinite(thresholdPaceSecPerKm) || thresholdPaceSecPerKm <= 0) {
    throw new RangeError('thresholdPaceSecPerKm must be a positive finite number');
  }
  const velocityMPerMin = 60000 / thresholdPaceSecPerKm;
  const vo2AtThreshold = calculateOxygenCost(velocityMPerMin);
  return vo2AtThreshold / THRESHOLD_VDOT_FRACTION;
}

function makeRange(fast: number, slow: number): PaceRangeSecPerKm {
  const f = Math.round(fast);
  const s = Math.round(slow);
  return f <= s ? [f, s] : [s, f];
}

/**
 * Compute Jack Daniels training pace zones from VDOT.
 * Every range is `[fastestSecPerKm, slowestSecPerKm]` and preserves strict physiological ordering:
 *   R < I < T < M < E < RECOVERY
 */
export function calculatePaceZonesFromVdot(vdot: number): PaceZoneTable {
  if (!Number.isFinite(vdot) || vdot <= 0) {
    throw new RangeError('vdot must be a positive finite number');
  }

  const thresholdPaceSecPerKm = Math.round(
    paceSecPerKmAtVdotFraction(vdot, THRESHOLD_VDOT_FRACTION),
  );

  // Daniels training intensity bands (% of VDOT):
  //   R:        105% - 109%  (fast anaerobic / running economy reps)
  //   I:        96.5% - 100% (VO2max intervals)
  //   T:        86.5% - 89.5% (lactate threshold / cruise intervals)
  //   M:        predicted marathon race pace +/- 1.5%
  //   E:        65% - 74%    (aerobic easy / long run)
  //   RECOVERY: 58% - 64%    (very easy recovery jog)
  const rRange = makeRange(
    paceSecPerKmAtVdotFraction(vdot, 1.09),
    paceSecPerKmAtVdotFraction(vdot, 1.05),
  );
  const iRange = makeRange(
    paceSecPerKmAtVdotFraction(vdot, 1.0),
    paceSecPerKmAtVdotFraction(vdot, 0.965),
  );
  const tRange = makeRange(
    paceSecPerKmAtVdotFraction(vdot, 0.895),
    paceSecPerKmAtVdotFraction(vdot, 0.865),
  );

  const marathonPace = predictRaceTimeFromVdot(vdot, MARATHON_METERS) / (MARATHON_METERS / 1000);
  const eRange = makeRange(
    paceSecPerKmAtVdotFraction(vdot, 0.74),
    paceSecPerKmAtVdotFraction(vdot, 0.65),
  );
  const recoveryRange = makeRange(
    paceSecPerKmAtVdotFraction(vdot, 0.64),
    paceSecPerKmAtVdotFraction(vdot, 0.58),
  );

  // Ensure M never overlaps T or E even at extreme VDOT values (>85)
  const rawMFast = Math.round(marathonPace * 0.985);
  const rawMSlow = Math.round(marathonPace * 1.015);
  const mFast = Math.max(rawMFast, tRange[1] + 1);
  const mSlow = Math.max(mFast, Math.min(rawMSlow, eRange[0] - 1));
  const mRange: PaceRangeSecPerKm = [mFast, mSlow];

  return {
    vdot: Math.round(vdot * 10) / 10,
    thresholdPaceSecPerKm,
    zones: {
      RECOVERY: recoveryRange,
      E: eRange,
      M: mRange,
      T: tRange,
      I: iRange,
      R: rRange,
    },
  };
}

/**
 * Alternative Threshold-Percentage pace zone system derived directly from a known
 * Lactate Threshold pace (`sec/km`). Speed bands are expressed as % of threshold speed:
 *   R:        114% - 120%
 *   I:        106% - 111%
 *   T:        98%  - 102%
 *   M:        92%  - 96%
 *   E:        78%  - 87%
 *   RECOVERY: 70%  - 77%
 */
export function calculatePaceZonesFromThreshold(thresholdPaceSecPerKm: number): PaceZoneTable {
  if (!Number.isFinite(thresholdPaceSecPerKm) || thresholdPaceSecPerKm <= 0) {
    throw new RangeError('thresholdPaceSecPerKm must be a positive finite number');
  }

  const paceAtSpeedPct = (pct: number): number => thresholdPaceSecPerKm / pct;
  const equivalentVdot = estimateVdotFromThresholdPace(thresholdPaceSecPerKm);

  return {
    vdot: Math.round(equivalentVdot * 10) / 10,
    thresholdPaceSecPerKm: Math.round(thresholdPaceSecPerKm),
    zones: {
      RECOVERY: makeRange(paceAtSpeedPct(0.77), paceAtSpeedPct(0.7)),
      E: makeRange(paceAtSpeedPct(0.87), paceAtSpeedPct(0.78)),
      M: makeRange(paceAtSpeedPct(0.96), paceAtSpeedPct(0.92)),
      T: makeRange(paceAtSpeedPct(1.02), paceAtSpeedPct(0.98)),
      I: makeRange(paceAtSpeedPct(1.11), paceAtSpeedPct(1.06)),
      R: makeRange(paceAtSpeedPct(1.2), paceAtSpeedPct(1.14)),
    },
  };
}
