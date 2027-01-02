import type { TrackPoint } from '../types';

const EARTH_RADIUS_METERS = 6371000;
const DEG_TO_RAD = Math.PI / 180;
const METERS_PER_DEG_LAT = 111320;

export type PaceSmoothingProfile = 'steady' | 'balanced' | 'responsive';

export type PaceConfidence = 'warming' | 'high' | 'medium' | 'low' | 'imu_bridge';

export type PaceVelocitySource =
  | 'gnss_imu_fusion'
  | 'gnss_doppler'
  | 'gnss_pos'
  | 'imu_cadence'
  | 'none';

interface ProfileDefaults {
  rollingWindowSec: number;
  kalmanQ: number;
  kalmanR: number;
  medianWindowSize: number;
  displayHysteresisSec: number;
}

const SMOOTHING_PROFILES: Record<PaceSmoothingProfile, ProfileDefaults> = {
  steady: {
    rollingWindowSec: 15,
    kalmanQ: 0.05,
    kalmanR: 1.5,
    medianWindowSize: 5,
    displayHysteresisSec: 2,
  },
  balanced: {
    rollingWindowSec: 10,
    kalmanQ: 0.12,
    kalmanR: 1.0,
    medianWindowSize: 5,
    displayHysteresisSec: 2,
  },
  responsive: {
    rollingWindowSec: 6,
    kalmanQ: 0.28,
    kalmanR: 0.72,
    medianWindowSize: 3,
    displayHysteresisSec: 0,
  },
};

/**
 * Great-circle distance between two WGS-84 coordinates in meters.
 */
export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return 0;
  }
  if (lat1 === lat2 && lon1 === lon2) {
    return 0;
  }

  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const rLat1 = lat1 * DEG_TO_RAD;
  const rLat2 = lat2 * DEG_TO_RAD;

  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const a =
    sinDLat * sinDLat +
    Math.cos(rLat1) * Math.cos(rLat2) * sinDLon * sinDLon;
  const c = 2 * Math.atan2(Math.sqrt(Math.min(1, a)), Math.sqrt(Math.max(0, 1 - a)));

  return EARTH_RADIUS_METERS * c;
}

/**
 * Computes elevation gain and loss over a series of elevation samples using a
 * hysteresis deadband (default 2m) to suppress barometric/GPS altitude jitter.
 */
export function computeElevationGainLoss(
  elevations: ReadonlyArray<number | undefined>,
  deadbandM = 2,
): { gainMeters: number; lossMeters: number } {
  let anchor: number | undefined;
  let gainMeters = 0;
  let lossMeters = 0;

  for (const ele of elevations) {
    if (ele === undefined || !Number.isFinite(ele)) {
      continue;
    }
    if (anchor === undefined) {
      anchor = ele;
      continue;
    }
    const delta = ele - anchor;
    if (delta >= deadbandM) {
      gainMeters += delta;
      anchor = ele;
    } else if (delta <= -deadbandM) {
      lossMeters += -delta;
      anchor = ele;
    }
  }

  return {
    gainMeters: Math.round(gainMeters * 10) / 10,
    lossMeters: Math.round(lossMeters * 10) / 10,
  };
}

export interface GpsSample {
  timestampMs: number;
  lat: number;
  lon: number;
  elevationM?: number;
  accuracyM?: number;
  /** Optional GNSS hardware Doppler speed in m/s (Android/iOS LocationObject.coords.speed) */
  speedMps?: number | null;
  /** Optional Android API 26+ hardware Doppler speed 1-sigma accuracy in m/s */
  speedAccuracyMps?: number | null;
  /** Optional GNSS heading in degrees (0-360) */
  headingDeg?: number | null;
  hrBpm?: number;
  /** Optional live cadence in steps per minute (from phone hardware IMU step detector or watch) */
  cadenceSpm?: number;
  /** Optional explicit hardware IMU motion flag (false when zero footsteps detected for >2.5s) */
  isStepping?: boolean;
  stepIndex?: number;

  // ---------------------------------------------------------------------------
  // Gen-2 optional fusion hints (all optional; when omitted behavior is identical to v0.1.32)
  // ---------------------------------------------------------------------------
  /** Optional monotonic clock (e.g. Android elapsedRealtimeNanos / 1e6) used for GNSS fix spacing */
  monotonicMs?: number;
  /** Gyro-integrated CCW-positive ENU heading change since the previous GPS sample (radians) */
  deltaHeadingRad?: number;
  /** Stride-smoothed CCW-positive ENU yaw rate (rad/s) */
  yawRateRadPerSec?: number;
  /** 0..1 confidence in the gyro heading signal (deltaHeadingRad / yawRateRadPerSec). Default when omitted: 0.6 */
  gyroConfidence?: number;
  /** RMS of band-passed vertical acceleration in g over ~1.5s (impact / vertical oscillation proxy) */
  verticalOscillationRmsG?: number;
  /** Mean CN0 (dB-Hz) of the 4 strongest unique satellites used in fix */
  top4AvgCn0DbHz?: number;
  /** Number of L5/E5a dual-frequency signals used in fix */
  l5UsedCount?: number;
  /** Barometric altitude relative to session start (meters) */
  baroRelativeAltM?: number;
  /** Device carry-mode classification from the IMU kinematics processor */
  carryModeHint?: 'pelvis_pocket' | 'arm_or_hand' | 'unknown';
  /** True while phone handling transient (pulling out / re-inserting) or initial settling gate is active */
  isHandlingTransient?: boolean;
  /** Optional GNSS altitude datum source; switching re-anchors the elevation LPF to prevent ellipsoid/geoid jumps */
  altitudeSource?: 'native_gnss' | 'expo_fused';
}

/** Gen-2 IMU kinematics window fields that can be merged into a {@link GpsSample}. */
export interface GpsSampleImuHints {
  cadenceSpm?: number;
  isStepping?: boolean;
  deltaHeadingRad?: number;
  yawRateRadPerSec?: number;
  gyroConfidence?: number;
  verticalOscillationRmsG?: number;
  baroRelativeAltM?: number;
  carryModeHint?: 'pelvis_pocket' | 'arm_or_hand' | 'unknown';
  isHandlingTransient?: boolean;
}

/**
 * Merges IMU kinematics hints (e.g. the accumulated `ImuKinematicsWindow` fields covering the interval
 * since the previous GPS fix) into a GPS sample without overriding fields already present on the sample.
 * Note: `deltaHeadingRad` must cover the interval since the previous GPS fix (sum the 1 s windows).
 */
export function mergeImuHintsIntoGpsSample(sample: GpsSample, hints: GpsSampleImuHints): GpsSample {
  const merged: GpsSample = { ...sample };
  const keys: Array<keyof GpsSampleImuHints> = [
    'cadenceSpm',
    'isStepping',
    'deltaHeadingRad',
    'yawRateRadPerSec',
    'gyroConfidence',
    'verticalOscillationRmsG',
    'baroRelativeAltM',
    'carryModeHint',
    'isHandlingTransient',
  ];
  for (const key of keys) {
    const value = hints[key];
    if (value !== undefined && merged[key] === undefined) {
      (merged as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return merged;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** True when the sample carries any Gen-2 fusion hint (monotonicMs alone does not count). */
function hasGen2Signals(sample: GpsSample): boolean {
  return (
    sample.deltaHeadingRad !== undefined ||
    sample.yawRateRadPerSec !== undefined ||
    sample.gyroConfidence !== undefined ||
    sample.verticalOscillationRmsG !== undefined ||
    sample.top4AvgCn0DbHz !== undefined ||
    sample.l5UsedCount !== undefined ||
    sample.baroRelativeAltM !== undefined ||
    sample.carryModeHint !== undefined ||
    sample.isHandlingTransient !== undefined
  );
}

/**
 * Exact coordinated-turn (constant speed, constant turn-rate) displacement coefficients:
 * returns [sin(theta)/theta, (1 - cos(theta))/theta] with small-angle Taylor expansion.
 */
export function coordinatedTurnCoefficients(theta: number): [number, number] {
  if (Math.abs(theta) < 1e-4) {
    const t2 = theta * theta;
    return [1 - t2 / 6, theta / 2 - (t2 * theta) / 24];
  }
  return [Math.sin(theta) / theta, (1 - Math.cos(theta)) / theta];
}

/**
 * Coordinated-turn 2D ENU constant-speed propagation. `vEast/vNorth` are rotated CCW by `theta`
 * (CCW-positive ENU heading change) while position integrates along the exact circular arc.
 */
export function propagateCoordinatedTurn(
  east: number,
  north: number,
  vEast: number,
  vNorth: number,
  dtSec: number,
  theta: number,
): { east: number; north: number; vEast: number; vNorth: number } {
  const [sOverT, cOverT] = coordinatedTurnCoefficients(theta);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return {
    east: east + dtSec * (sOverT * vEast - cOverT * vNorth),
    north: north + dtSec * (cOverT * vEast + sOverT * vNorth),
    vEast: c * vEast - s * vNorth,
    vNorth: s * vEast + c * vNorth,
  };
}

/**
 * Controlled chord-to-arc distance factor with heading-noise variance shrinkage.
 * Returns 1 when the (noise-debiased) heading change is negligible. Capped at 1.06.
 */
export function chordToArcFactor(thetaRad: number, dtSec: number): number {
  if (!isFiniteNum(thetaRad)) return 1;
  const sigmaTheta = 0.035 * Math.sqrt(Math.max(1, dtSec));
  const thetaEffSq = Math.max(0, thetaRad * thetaRad - sigmaTheta * sigmaTheta);
  const thetaEff = Math.sqrt(thetaEffSq);
  if (thetaEff < 1e-6) return 1;
  const half = thetaEff / 2;
  const s = Math.sin(half);
  if (!(s > 1e-9)) return 1.06;
  return Math.min(1.06, half / s);
}

export interface PaceSmootherConfig {
  /** Preset smoothing behavior ('steady' | 'balanced' | 'responsive'). Default: 'balanced' */
  smoothingProfile?: PaceSmoothingProfile;
  /** Quantize hero display pace to 1s (exact) or 5s (sports-watch steady mode). Default: 1 */
  paceDisplayRoundingSec?: 1 | 5;
  /** Reject GPS samples with horizontal accuracy worse than this (meters). Default: 25 */
  maxAccuracyM?: number;
  /** Accuracy threshold above which fixes are damped more strongly by ENU Kalman & Doppler. Default: min(20, maxAccuracyM) */
  softAccuracyM?: number;
  /** Reject/clamp instantaneous speed spikes above this threshold (m/s). Default: 7.2 (~2:19/km) */
  maxSpeedMps?: number;
  /** Rolling velocity window duration in seconds. Default: profile preset (10s for balanced) */
  rollingWindowSec?: number;
  /** 1D Kalman process noise (m^2/s^2 per second). Default: profile preset (0.12 for balanced) */
  kalmanProcessNoise?: number;
  /** 1D Kalman measurement noise (m^2/s^2). Default: profile preset (1.0 for balanced) */
  kalmanMeasurementNoise?: number;
  /** Maximum physical running acceleration/deceleration rate (m/s^2). Default: 1.2 */
  maxAccelMps2?: number;
  /** Minimum timestamp spacing between accepted fixes to reject OS micro-bursts (seconds). Default: 0.35 */
  minDeltaSec?: number;
  /** Enable automatic pausing when stopped. Default: true */
  autoPauseEnabled?: boolean;
  /** Speed threshold below which standstill timer accumulates (m/s). Default: 0.7 */
  autoPauseSpeedThresholdMps?: number;
  /** Sustained low-speed duration before auto-pause activates (seconds). Default: 3 */
  autoPauseSustainedSec?: number;
  /** Hysteresis deadband for elevation gain/loss tracking (meters). Default: 2 */
  elevationDeadbandM?: number;
  /** Minimum horizontal distance window for smoothed grade calculation (meters). Default: 30 */
  gradeWindowMeters?: number;
}

export type GpsRejectReason = 'poor_accuracy' | 'speed_spike' | 'non_monotonic_time';

export interface GpsSmootherUpdate {
  accepted: boolean;
  rejectReason?: GpsRejectReason;
  isPaused: boolean;
  elapsedSec: number;
  movingSec: number;
  cumDistanceM: number;
  deltaDistanceM: number;
  instantSpeedMps: number;
  smoothedSpeedMps: number;
  /** Exact smoothed pace in sec/km */
  smoothedPaceSecPerKm?: number;
  /** Calmer 15-second pace (sec/km) intended for voice pace alerts */
  alertPaceSecPerKm?: number;
  /** Hysteresis-stabilized (and optionally 5s-quantized) pace for calm Hero HUD display */
  displayPaceSecPerKm?: number;
  /** Current pace confidence & sensor fusion health */
  paceConfidence: PaceConfidence;
  /** Dominant velocity source backing the current pace */
  velocitySource: PaceVelocitySource;
  /** Live cadence in spm when IMU/watch cadence is active */
  liveCadenceSpm?: number;
  /** Self-calibrated stride length in meters (once >= 6 clean GNSS+IMU samples collected) */
  calibratedStrideLengthM?: number;
  /** Smoothed elevation grade in percent (e.g. +5.0 for 5% uphill) */
  gradePercent: number;
  elevationGainM: number;
  elevationLossM: number;
  trackPoint?: TrackPoint;
}

export interface GpsSmootherSnapshot {
  sampleCount: number;
  rejectedCount: number;
  isPaused: boolean;
  elapsedSec: number;
  movingSec: number;
  cumDistanceM: number;
  smoothedSpeedMps: number;
  smoothedPaceSecPerKm?: number;
  displayPaceSecPerKm?: number;
  paceConfidence: PaceConfidence;
  velocitySource: PaceVelocitySource;
  liveCadenceSpm?: number;
  calibratedStrideLengthM?: number;
  gradePercent: number;
  elevationGainM: number;
  elevationLossM: number;
}

interface EnuGen2Options {
  /** CCW-positive ENU heading change over this GPS interval (rad); undefined -> constant-velocity prediction */
  turnTheta?: number;
  /** Heading-change variance (rad^2) used for coordinated-turn covariance propagation */
  headingVar: number;
  /** Multiplicative ENU measurement-noise inflation (CN0 canopy x U-turn damping) */
  rFactor: number;
  /** U-turn satellite-switch damping active: also protect gyro/PDR-propagated velocity from position jumps */
  uTurnDamp?: boolean;
  /** Top-4 CN0 >= 32 dB-Hz: do not over-penalize moderate accuracyM (torso shadowing) */
  strongSky: boolean;
  /** Dual-frequency L5 multipath robustness */
  l5Boost: boolean;
}

interface RollingSpeedEntry {
  timestampMs: number;
  dtSec: number;
  distM: number;
  kalmanSpeedMps: number;
}

interface ElevationPoint {
  cumDistanceM: number;
  elevationM: number;
}

interface StrideBin {
  strideM: number;
  count: number;
}

interface StrideObservationFeatures {
  /** Gen-2 sample: also train the log-linear dynamic step-length model */
  gen2: boolean;
  /** Vertical oscillation RMS (g) impact proxy; only used when > 0.05 */
  impactG?: number;
}

const LOG_LINEAR_PRIOR_ALPHA = 0.55;
const LOG_LINEAR_PRIOR_BETA = 0.18;
const LOG_LINEAR_MIN_SAMPLES_FOR_EXPONENTS = 20;
const LOG_LINEAR_MIN_PREDICT_SAMPLES = 6;

/**
 * Online self-calibrating cadence -> stride-length model.
 * - Legacy per-band fallback (5 cadence bands) learned while GNSS confidence is high.
 * - Gen-2 log-linear dynamic step-length model (only engaged once Gen-2 samples train it):
 *     log(L) = b + alpha * log(c / 170) + beta * log(impact / refImpact), clamped to [0.52, 2.0] m
 *   starting from conservative fixed exponents (alpha 0.55, beta 0.18). The intercept b is learned first
 *   (regularized EWMA); exponents adapt via regularized RLS only after >= 20 samples with sufficient
 *   cadence-feature variance.
 */
class StrideCalibrator {
  // 5 bins: <155, 155-165, 165-175, 175-185, >=185 spm
  private bins: StrideBin[] = [
    { strideM: 0.92, count: 0 },
    { strideM: 1.0, count: 0 },
    { strideM: 1.08, count: 0 },
    { strideM: 1.18, count: 0 },
    { strideM: 1.32, count: 0 },
  ];
  private globalStrideM = 1.05;
  private totalSamples = 0;

  // Gen-2 log-linear model
  private gen2Active = false;
  private llCount = 0;
  private llB = Math.log(1.05);
  private llAlpha = LOG_LINEAR_PRIOR_ALPHA;
  private llBeta = LOG_LINEAR_PRIOR_BETA;
  private refImpactG: number | undefined = undefined;
  private impactCount = 0;
  private x1Mean = 0;
  private x1M2 = 0;
  private x1Count = 0;
  private x2Mean = 0;
  private x2M2 = 0;
  private x2Count = 0;
  /** 3x3 row-major RLS covariance over [b, alpha, beta]; null until exponents may adapt */
  private rlsP: number[] | null = null;

  private getBinIndex(cadenceSpm: number): number {
    if (cadenceSpm < 155) return 0;
    if (cadenceSpm < 165) return 1;
    if (cadenceSpm < 175) return 2;
    if (cadenceSpm < 185) return 3;
    return 4;
  }

  public observe(gnssSpeedMps: number, cadenceSpm: number, features?: StrideObservationFeatures): void {
    if (
      !Number.isFinite(gnssSpeedMps) ||
      !Number.isFinite(cadenceSpm) ||
      gnssSpeedMps < 1.3 ||
      cadenceSpm < 115 ||
      cadenceSpm > 230
    ) {
      return;
    }
    const obsStrideM = gnssSpeedMps / (cadenceSpm / 60);
    if (obsStrideM < 0.52 || obsStrideM > 2.0) {
      return;
    }

    const idx = this.getBinIndex(cadenceSpm);
    const bin = this.bins[idx]!;
    if (bin.count === 0) {
      bin.strideM = obsStrideM;
    } else {
      const alpha = bin.count < 5 ? 0.3 : 0.09;
      bin.strideM = bin.strideM * (1 - alpha) + obsStrideM * alpha;
    }
    bin.count++;

    if (this.totalSamples === 0) {
      this.globalStrideM = obsStrideM;
    } else {
      const gAlpha = this.totalSamples < 8 ? 0.25 : 0.06;
      this.globalStrideM = this.globalStrideM * (1 - gAlpha) + obsStrideM * gAlpha;
    }
    this.totalSamples++;

    if (features?.gen2) {
      this.observeLogLinear(obsStrideM, cadenceSpm, features.impactG);
    }
  }

  private impactTerm(impactG?: number): number {
    if (impactG === undefined || !Number.isFinite(impactG) || impactG <= 0.05 || this.refImpactG === undefined) {
      return 0;
    }
    return Math.log(clampNum(impactG / this.refImpactG, 0.4, 2.5));
  }

  private observeLogLinear(strideM: number, cadenceSpm: number, impactG?: number): void {
    this.gen2Active = true;
    const useImpact = impactG !== undefined && Number.isFinite(impactG) && impactG > 0.05;
    if (useImpact) {
      if (this.refImpactG === undefined) {
        this.refImpactG = impactG;
      } else if (this.impactCount < LOG_LINEAR_MIN_SAMPLES_FOR_EXPONENTS) {
        // Reference impact settles during warm-up, then freezes so beta keeps a stable meaning
        this.refImpactG = this.refImpactG * 0.85 + impactG * 0.15;
      }
      this.impactCount++;
    }

    const y = Math.log(strideM);
    const x1 = Math.log(cadenceSpm / 170);
    const x2 = useImpact ? this.impactTerm(impactG) : 0;

    // Welford feature variance tracking
    this.x1Count++;
    const d1 = x1 - this.x1Mean;
    this.x1Mean += d1 / this.x1Count;
    this.x1M2 += d1 * (x1 - this.x1Mean);
    if (useImpact) {
      this.x2Count++;
      const d2 = x2 - this.x2Mean;
      this.x2Mean += d2 / this.x2Count;
      this.x2M2 += d2 * (x2 - this.x2Mean);
    }

    const pred = this.llB + this.llAlpha * x1 + this.llBeta * x2;
    const residual = y - pred;

    if (this.llCount === 0) {
      this.llB = y - this.llAlpha * x1 - this.llBeta * x2;
    } else if (this.rlsP === null) {
      // Phase 1: learn intercept only (regularized EWMA)
      const k = this.llCount < 8 ? 1 / (this.llCount + 1) : 0.06;
      this.llB += k * residual;
      const x1Var = this.x1Count > 1 ? this.x1M2 / (this.x1Count - 1) : 0;
      if (this.llCount + 1 >= LOG_LINEAR_MIN_SAMPLES_FOR_EXPONENTS && x1Var >= 0.03 * 0.03) {
        this.rlsP = [0.02, 0, 0, 0, 0.05, 0, 0, 0, 0.03];
      }
    } else {
      // Phase 2: regularized RLS on [b, alpha, beta] (beta frozen until impact variance is sufficient)
      const x2Var = this.x2Count > 1 ? this.x2M2 / (this.x2Count - 1) : 0;
      const betaAdapt = useImpact && this.x2Count >= 10 && x2Var >= 0.05 * 0.05;
      const phi = [1, x1, betaAdapt ? x2 : 0];
      const P = this.rlsP;
      const lambda = 0.995;
      const Pphi = [
        P[0]! * phi[0]! + P[1]! * phi[1]! + P[2]! * phi[2]!,
        P[3]! * phi[0]! + P[4]! * phi[1]! + P[5]! * phi[2]!,
        P[6]! * phi[0]! + P[7]! * phi[1]! + P[8]! * phi[2]!,
      ];
      const measVar = 0.004; // ~6% log-stride noise
      const denom = lambda * measVar + phi[0]! * Pphi[0]! + phi[1]! * Pphi[1]! + phi[2]! * Pphi[2]!;
      if (denom > 1e-12) {
        const K = [Pphi[0]! / denom, Pphi[1]! / denom, Pphi[2]! / denom];
        const resid = residual;
        this.llB += K[0]! * resid;
        this.llAlpha = clampNum(this.llAlpha + K[1]! * resid, 0.25, 0.95);
        if (betaAdapt) {
          this.llBeta = clampNum(this.llBeta + K[2]! * resid, 0, 0.45);
        }
        const caps = [0.02, 0.05, 0.03];
        const next: number[] = new Array(9).fill(0);
        for (let i = 0; i < 3; i++) {
          for (let j = 0; j < 3; j++) {
            next[i * 3 + j] = (P[i * 3 + j]! - K[i]! * Pphi[j]!) / lambda;
          }
        }
        // Anti-windup: bound diagonal by the prior covariance (keeps regularization toward priors)
        for (let i = 0; i < 3; i++) {
          const di = next[i * 3 + i]!;
          if (!(di > 0) || di > caps[i]!) {
            const scale = di > 0 ? Math.sqrt(caps[i]! / di) : 0;
            for (let j = 0; j < 3; j++) {
              next[i * 3 + j] = next[i * 3 + j]! * scale;
              next[j * 3 + i] = next[j * 3 + i]! * scale;
            }
            next[i * 3 + i] = di > 0 ? caps[i]! : caps[i]! * 0.5;
          }
        }
        this.rlsP = next;
      }
    }
    this.llCount++;
  }

  /** True once the Gen-2 log-linear model has enough clean Gen-2 training samples to predict. */
  public isLogLinearActive(): boolean {
    return this.gen2Active && this.llCount >= LOG_LINEAR_MIN_PREDICT_SAMPLES;
  }

  public isCalibrated(): boolean {
    return this.totalSamples >= 6;
  }

  public getStrideLengthM(cadenceSpm?: number, impactG?: number): number | undefined {
    if (!this.isCalibrated()) return undefined;
    if (cadenceSpm === undefined || cadenceSpm < 100) {
      return this.globalStrideM;
    }
    if (this.isLogLinearActive()) {
      const logL =
        this.llB + this.llAlpha * Math.log(cadenceSpm / 170) + this.llBeta * this.impactTerm(impactG);
      return clampNum(Math.exp(logL), 0.52, 2.0);
    }
    const idx = this.getBinIndex(cadenceSpm);
    const bin = this.bins[idx]!;
    if (bin.count >= 2) {
      return bin.strideM;
    }
    // Smooth linear interpolation from nearest calibrated bin or global stride
    return this.globalStrideM;
  }

  public predictSpeedMps(cadenceSpm: number, impactG?: number): number | undefined {
    if (!this.isCalibrated() || cadenceSpm < 100 || cadenceSpm > 235) {
      return undefined;
    }
    const stride = this.getStrideLengthM(cadenceSpm, impactG);
    if (stride === undefined) return undefined;
    return (cadenceSpm / 60) * stride;
  }

  public reset(): void {
    this.bins = [
      { strideM: 0.92, count: 0 },
      { strideM: 1.0, count: 0 },
      { strideM: 1.08, count: 0 },
      { strideM: 1.18, count: 0 },
      { strideM: 1.32, count: 0 },
    ];
    this.globalStrideM = 1.05;
    this.totalSamples = 0;
    this.gen2Active = false;
    this.llCount = 0;
    this.llB = Math.log(1.05);
    this.llAlpha = LOG_LINEAR_PRIOR_ALPHA;
    this.llBeta = LOG_LINEAR_PRIOR_BETA;
    this.refImpactG = undefined;
    this.impactCount = 0;
    this.x1Mean = 0;
    this.x1M2 = 0;
    this.x1Count = 0;
    this.x2Mean = 0;
    this.x2M2 = 0;
    this.x2Count = 0;
    this.rlsP = null;
  }
}

/**
 * Flagship Sports-Watch GNSS + IMU Sensor Fusion Engine:
 * - 2D Local-Tangent-Plane (ENU) Constant-Velocity Kalman tracker with Huber/Mahalanobis outlier gating
 *   (suppresses GPS lateral zig-zag distance inflation & yields silky-smooth GPX routes)
 * - Hardware GNSS Doppler velocity fusion dynamically weighted by Android API 26+ `speedAccuracyMps`
 * - Self-calibrating IMU cadence + stride-length model (5 cadence bands) for:
 *   1) Cross-validating & rejecting GPS multipath pace lies (e.g. fake 1:55/km while cadence is 168 spm)
 *   2) Instant stationary lock when IMU detects zero footsteps (zero red-light GPS drift)
 *   3) Seamless tunnel / overpass dead-reckoning bridge (`addImuDeadReckoningTick`)
 *   4) Adaptive Kalman Q boost when real stride bursts occur (snappy 100m strides)
 * - 3 configurable smoothing profiles (`steady` / `balanced` / `responsive`) + optional 5s sports-watch
 *   quantization with hysteresis to eliminate 1-second display flicker
 */
export class GpsPaceSmoother {
  private readonly maxAccuracyM: number;
  private readonly softAccuracyM: number;
  private readonly maxSpeedMps: number;
  private readonly maxAccelMps2: number;
  private readonly minDeltaSec: number;
  private autoPauseEnabled: boolean;
  private readonly autoPauseSpeedMps: number;
  private readonly autoPauseSustainedSec: number;
  private readonly elevationDeadbandM: number;
  private readonly gradeWindowMeters: number;

  // Profile-controlled tuning (mutable live via setters)
  private smoothingProfile: PaceSmoothingProfile;
  private rollingWindowSec: number;
  private kalmanQ: number;
  private kalmanR: number;
  private medianWindowSize: number;
  private displayHysteresisSec: number;
  private displayRoundingSec: 1 | 5;

  private startTimestampMs: number | null = null;
  private lastAccepted: GpsSample | null = null;
  private lastTimelineMs: number | null = null;
  private seq = 0;
  private rejectedCount = 0;

  private elapsedSec = 0;
  private movingSec = 0;
  private cumDistanceM = 0;

  // 2D Local Tangent Plane (ENU) Position+Velocity Kalman Filter
  private originLat: number | null = null;
  private originLon: number | null = null;
  private metersPerDegLon = METERS_PER_DEG_LAT;
  private posKalmanInitialized = false;
  private kfEast = 0;
  private kfNorth = 0;
  private kfVEast = 0;
  private kfVNorth = 0;
  private kfPosVar = 16;
  private kfVelVar = 2;

  // Auto-pause & manual-pause bridge state
  private isPaused = false;
  private lowSpeedAccumSec = 0;
  private reanchorOnNextFix = false;
  private imuBridgeActiveSec = 0;
  private coastedDistM = 0;
  private coastActiveSec = 0;
  private distanceDebtM = 0;
  private stationaryAnchorLat: number | null = null;
  private stationaryAnchorLon: number | null = null;
  private stationaryZuptLocked = false;
  private stationaryNearZeroStreak = 0;
  private stationaryReleasedByMotion = false;
  private stationaryPathPoints: Array<{ lat: number; lon: number; tMs: number }> = [];

  // GNSS Doppler & IMU cadence fusion state
  private hasSeenPositiveDoppler = false;
  private coherentHighSpeedStreak = 0;
  private strideCalibrator = new StrideCalibrator();
  private lastCadenceSpm: number | undefined = undefined;
  private paceConfidence: PaceConfidence = 'warming';
  private velocitySource: PaceVelocitySource = 'none';

  // Running median pre-filter for spike immunity
  private recentMeasuredSpeeds: number[] = [];

  // 1D Kalman speed filter state
  private kalmanInitialized = false;
  private kalmanSpeed = 0;
  private kalmanVariance = 1;

  // Exponentially weighted rolling window
  private rollingWindow: RollingSpeedEntry[] = [];
  private smoothedSpeedMps = 0;
  private lastDisplayPaceSecPerKm: number | undefined = undefined;

  // Elevation & grade tracking
  private elevationAnchorM: number | null = null;
  private smoothedElevationM: number | null = null;
  private lastElevTimestampMs: number | null = null;
  private elevationGainM = 0;
  private elevationLossM = 0;
  private elevationHistory: ElevationPoint[] = [];
  private gradeInitialized = false;
  private gradePercent = 0;

  private trackpoints: TrackPoint[] = [];

  // Gen-2 fusion state (inactive unless Gen-2 GpsSample hints are provided)
  private turnStreakSign = 0;
  private turnStreakCount = 0;
  private headingHistory: Array<{ t: number; d: number }> = [];
  private uTurnLatched = false;
  private uTurnDampUntilMs: number | null = null;
  private uTurnLowInnovStreak = 0;
  private cadenceBaselineSpm: number | undefined = undefined;
  private oscBaselineG: number | undefined = undefined;
  private surgeBaselineCount = 0;
  private surgeLatchUntilMs: number | null = null;
  private preSurgeCadenceSpm: number | undefined = undefined;
  private preSurgeOscG: number | undefined = undefined;
  private lastImpactG: number | undefined = undefined;
  private elevationSource: 'gps' | 'baro' = 'gps';
  private lastGpsAltSource: 'native_gnss' | 'expo_fused' | undefined = undefined;
  private baroOffsetM = 0;

  constructor(config: PaceSmootherConfig = {}) {
    this.smoothingProfile = config.smoothingProfile ?? 'balanced';
    const preset = SMOOTHING_PROFILES[this.smoothingProfile];

    this.maxAccuracyM = config.maxAccuracyM ?? 25;
    this.softAccuracyM = config.softAccuracyM ?? Math.min(20, this.maxAccuracyM);
    this.maxSpeedMps = config.maxSpeedMps ?? 7.2;
    this.rollingWindowSec = config.rollingWindowSec ?? preset.rollingWindowSec;
    this.kalmanQ = config.kalmanProcessNoise ?? preset.kalmanQ;
    this.kalmanR = config.kalmanMeasurementNoise ?? preset.kalmanR;
    this.medianWindowSize = preset.medianWindowSize;
    this.displayHysteresisSec = preset.displayHysteresisSec;
    this.displayRoundingSec = config.paceDisplayRoundingSec ?? 1;
    this.maxAccelMps2 = config.maxAccelMps2 ?? 1.2;
    this.minDeltaSec = config.minDeltaSec ?? 0.35;
    this.autoPauseEnabled = config.autoPauseEnabled ?? true;
    this.autoPauseSpeedMps = config.autoPauseSpeedThresholdMps ?? 0.7;
    this.autoPauseSustainedSec = config.autoPauseSustainedSec ?? 3;
    this.elevationDeadbandM = config.elevationDeadbandM ?? 2;
    this.gradeWindowMeters = config.gradeWindowMeters ?? 30;
  }

  public setAutoPauseEnabled(enabled: boolean): void {
    this.autoPauseEnabled = enabled;
    if (!enabled) {
      this.isPaused = false;
      this.lowSpeedAccumSec = 0;
    }
  }

  public isAutoPauseEnabled(): boolean {
    return this.autoPauseEnabled;
  }

  public setSmoothingProfile(profile: PaceSmoothingProfile): void {
    this.smoothingProfile = profile;
    const preset = SMOOTHING_PROFILES[profile];
    this.rollingWindowSec = preset.rollingWindowSec;
    this.kalmanQ = preset.kalmanQ;
    this.kalmanR = preset.kalmanR;
    this.medianWindowSize = preset.medianWindowSize;
    this.displayHysteresisSec = preset.displayHysteresisSec;
    if (this.recentMeasuredSpeeds.length > this.medianWindowSize) {
      this.recentMeasuredSpeeds = this.recentMeasuredSpeeds.slice(-this.medianWindowSize);
    }
  }

  public setDisplayRoundingSec(stepSec: 1 | 5): void {
    this.displayRoundingSec = stepSec;
    this.lastDisplayPaceSecPerKm = undefined;
  }

  /**
   * Call when the runner manually resumes after a manual pause so the first post-resume fix
   * re-anchors position cleanly instead of bridging any movement or GPS drift while paused.
   */
  public notifyManualResume(): void {
    this.rollingWindow = [];
    this.recentMeasuredSpeeds = [];
    this.kalmanInitialized = false;
    this.smoothedSpeedMps = 0;
    this.lastDisplayPaceSecPerKm = undefined;
    this.smoothedElevationM = null;
    this.lastElevTimestampMs = null;
    this.lowSpeedAccumSec = 0;
    this.isPaused = false;
    this.imuBridgeActiveSec = 0;
    this.coastedDistM = 0;
    this.coastActiveSec = 0;
    this.distanceDebtM = 0;
    this.clearStationaryZupt();
    this.coherentHighSpeedStreak = 0;
    this.paceConfidence = 'warming';
    this.turnStreakSign = 0;
    this.turnStreakCount = 0;
    this.headingHistory = [];
    this.uTurnLatched = false;
    this.uTurnDampUntilMs = null;
    this.uTurnLowInnovStreak = 0;
    this.cadenceBaselineSpm = undefined;
    this.oscBaselineG = undefined;
    this.surgeBaselineCount = 0;
    this.surgeLatchUntilMs = null;
    this.preSurgeCadenceSpm = undefined;
    this.preSurgeOscG = undefined;
    if (this.lastAccepted !== null) {
      this.reanchorOnNextFix = true;
    }
  }

  public addSample(sample: GpsSample): GpsSmootherUpdate {
    if (sample.accuracyM !== undefined && sample.accuracyM > this.maxAccuracyM) {
      this.rejectedCount++;
      return this.buildRejectedUpdate('poor_accuracy', 0);
    }

    // First accepted GPS fix: establish ENU local tangent plane origin
    if (this.lastAccepted === null || this.startTimestampMs === null) {
      this.startTimestampMs = sample.timestampMs;
      this.lastAccepted = sample;
      this.lastTimelineMs = sample.timestampMs;
      this.initEnuOrigin(sample.lat, sample.lon, sample.accuracyM);

      if (
        typeof sample.speedMps === 'number' &&
        Number.isFinite(sample.speedMps) &&
        sample.speedMps > 0.25 &&
        sample.speedMps <= this.maxSpeedMps
      ) {
        this.hasSeenPositiveDoppler = true;
      }
      if (sample.cadenceSpm !== undefined && sample.cadenceSpm > 0) {
        this.lastCadenceSpm = sample.cadenceSpm;
      }

      const firstElevationM = this.resolveElevationM(sample);
      if (firstElevationM !== undefined) {
        this.elevationAnchorM = firstElevationM;
        this.elevationHistory.push({
          cumDistanceM: 0,
          elevationM: firstElevationM,
        });
      }
      if (isFiniteNum(sample.verticalOscillationRmsG) && sample.verticalOscillationRmsG > 0) {
        this.lastImpactG = sample.carryModeHint !== 'arm_or_hand' ? sample.verticalOscillationRmsG : undefined;
      }

      this.paceConfidence = 'warming';
      this.velocitySource = 'none';
      const tp = this.recordTrackPoint(sample, sample.lat, sample.lon, 0, undefined);
      return {
        accepted: true,
        isPaused: false,
        elapsedSec: 0,
        movingSec: 0,
        cumDistanceM: 0,
        deltaDistanceM: 0,
        instantSpeedMps: 0,
        smoothedSpeedMps: 0,
        smoothedPaceSecPerKm: undefined,
        displayPaceSecPerKm: undefined,
        paceConfidence: this.paceConfidence,
        velocitySource: this.velocitySource,
        liveCadenceSpm: this.lastCadenceSpm,
        calibratedStrideLengthM: this.strideCalibrator.getStrideLengthM(this.lastCadenceSpm),
        gradePercent: 0,
        elevationGainM: 0,
        elevationLossM: 0,
        trackPoint: tp,
      };
    }

    // Enforce monotonic & minimum spacing against the last REAL accepted GPS fix
    // (NOT lastTimelineMs, which 1 Hz bridge/coast ticks advance)
    // (Gen-2: prefer monotonic clock spacing when both fixes carry monotonicMs, immune to wall-clock jumps)
    const wallDtSec = (sample.timestampMs - this.lastAccepted.timestampMs) / 1000;
    const monoDtSec =
      isFiniteNum(sample.monotonicMs) && isFiniteNum(this.lastAccepted.monotonicMs)
        ? (sample.monotonicMs - this.lastAccepted.monotonicMs) / 1000
        : undefined;
    const gpsDtSec = monoDtSec !== undefined && monoDtSec > 0 ? monoDtSec : wallDtSec;
    if (gpsDtSec <= 0 || gpsDtSec < this.minDeltaSec) {
      this.rejectedCount++;
      return this.buildRejectedUpdate('non_monotonic_time', 0);
    }

    const prevTimeMs = this.lastTimelineMs ?? this.lastAccepted.timestampMs;
    const timelineDtSec = Math.max(0, (sample.timestampMs - prevTimeMs) / 1000);

    // Re-anchor cleanly on first fix after a manual pause OR after exiting a long tunnel IMU bridge
    if (this.reanchorOnNextFix) {
      this.reanchorOnNextFix = false;
      this.imuBridgeActiveSec = 0;
      this.coastedDistM = 0;
      this.coastActiveSec = 0;
      this.distanceDebtM = 0;
      this.clearStationaryZupt();
      this.elapsedSec = Math.max(this.elapsedSec, (sample.timestampMs - this.startTimestampMs) / 1000);
      this.lastAccepted = sample;
      this.lastTimelineMs = Math.max(this.lastTimelineMs ?? 0, sample.timestampMs);
      this.reanchorEnuPosition(sample.lat, sample.lon, sample.accuracyM);
      const tp = this.recordTrackPoint(sample, sample.lat, sample.lon, this.cumDistanceM, undefined);
      return {
        accepted: true,
        isPaused: false,
        elapsedSec: Math.round(this.elapsedSec * 100) / 100,
        movingSec: Math.round(this.movingSec * 100) / 100,
        cumDistanceM: Math.round(this.cumDistanceM * 100) / 100,
        deltaDistanceM: 0,
        instantSpeedMps: 0,
        smoothedSpeedMps: 0,
        smoothedPaceSecPerKm: undefined,
        displayPaceSecPerKm: undefined,
        paceConfidence: 'warming',
        velocitySource: 'none',
        liveCadenceSpm: sample.cadenceSpm && sample.cadenceSpm > 0 ? sample.cadenceSpm : this.lastCadenceSpm,
        calibratedStrideLengthM: this.strideCalibrator.getStrideLengthM(this.lastCadenceSpm),
        gradePercent: Math.round(this.gradePercent * 10) / 10,
        elevationGainM: Math.round(this.elevationGainM * 10) / 10,
        elevationLossM: Math.round(this.elevationLossM * 10) / 10,
        trackPoint: tp,
      };
    }

    // If returning from an active IMU tunnel bridge, re-anchor ENU cleanly without jumping distance
    const returningFromTunnelBridge = this.imuBridgeActiveSec > 0;
    if (returningFromTunnelBridge) {
      this.imuBridgeActiveSec = 0;
      this.coastedDistM = 0;
      this.coastActiveSec = 0;
      this.distanceDebtM = 0;
      this.clearStationaryZupt();
      this.reanchorEnuPosition(sample.lat, sample.lon, sample.accuracyM);
    }

    // Gen-2 hint parsing (all optional; inert when omitted)
    const gen2 = hasGen2Signals(sample);
    const handlingTransient = sample.isHandlingTransient === true;
    const gyroConf =
      !handlingTransient && isFiniteNum(sample.gyroConfidence)
        ? clampNum(sample.gyroConfidence, 0, 1)
        : handlingTransient
          ? 0
          : 0.6;
    const deltaHeading =
      !handlingTransient && isFiniteNum(sample.deltaHeadingRad)
        ? clampNum(sample.deltaHeadingRad, -Math.PI, Math.PI)
        : undefined;
    const yawRate =
      !handlingTransient && isFiniteNum(sample.yawRateRadPerSec)
        ? sample.yawRateRadPerSec
        : deltaHeading !== undefined
          ? deltaHeading / gpsDtSec
          : undefined;
    const top4Cn0 = isFiniteNum(sample.top4AvgCn0DbHz) ? sample.top4AvgCn0DbHz : undefined;
    const impactG =
      isFiniteNum(sample.verticalOscillationRmsG) && sample.verticalOscillationRmsG > 0
        ? sample.verticalOscillationRmsG
        : undefined;
    // Impact term is unreliable when the phone swings in a hand/arm band or during handling transients
    const strideImpactG =
      !handlingTransient && impactG !== undefined && sample.carryModeHint !== 'arm_or_hand'
        ? impactG
        : undefined;
    if (impactG !== undefined && !handlingTransient) {
      this.lastImpactG = strideImpactG;
    }

    // Sustained same-sign turn streak (gates chord-to-arc compensation)
    const turnSign =
      !handlingTransient && yawRate !== undefined && Math.abs(yawRate) >= 0.05 && gyroConf >= 0.4
        ? Math.sign(yawRate)
        : 0;
    if (turnSign !== 0 && turnSign === this.turnStreakSign) {
      this.turnStreakCount++;
    } else {
      this.turnStreakSign = turnSign;
      this.turnStreakCount = turnSign !== 0 ? 1 : 0;
    }

    // Rolling 3s signed heading change -> genuine hairpin / U-turn satellite-switch damping
    if (!handlingTransient && deltaHeading !== undefined && gyroConf >= 0.35) {
      this.headingHistory.push({ t: sample.timestampMs, d: deltaHeading });
    }
    while (this.headingHistory.length > 0 && this.headingHistory[0]!.t < sample.timestampMs - 3000) {
      this.headingHistory.shift();
    }
    let sumDeltaHeading = 0;
    for (const h of this.headingHistory) {
      sumDeltaHeading += h.d;
    }
    if (!handlingTransient && !this.uTurnLatched && Math.abs(sumDeltaHeading) > 1.8) {
      this.uTurnLatched = true;
      this.uTurnDampUntilMs = sample.timestampMs + 4000;
      this.uTurnLowInnovStreak = 0;
    } else if (this.uTurnLatched && Math.abs(sumDeltaHeading) < 1.2) {
      this.uTurnLatched = false;
    }
    if (this.uTurnDampUntilMs !== null && sample.timestampMs > this.uTurnDampUntilMs) {
      this.uTurnDampUntilMs = null;
    }
    const uTurnDampActive = this.uTurnDampUntilMs !== null;

    const chordDistM = returningFromTunnelBridge
      ? 0
      : haversineMeters(this.lastAccepted.lat, this.lastAccepted.lon, sample.lat, sample.lon);
    // Controlled chord-to-arc compensation (position chord ONLY; never Doppler / IMU / Hermite distance)
    const turnSpeedRefMps = this.kalmanInitialized
      ? this.kalmanSpeed
      : isFiniteNum(sample.speedMps)
        ? sample.speedMps
        : chordDistM / gpsDtSec;
    const arcFactor =
      !returningFromTunnelBridge &&
      deltaHeading !== undefined &&
      this.turnStreakCount >= 2 &&
      Math.sign(deltaHeading) === this.turnStreakSign &&
      gyroConf >= 0.4 &&
      turnSpeedRefMps >= 1.5
        ? chordToArcFactor(deltaHeading, gpsDtSec)
        : 1;
    const rawDistM = chordDistM * arcFactor;
    const rawPosSpeedMps = returningFromTunnelBridge ? this.kalmanSpeed : rawDistM / gpsDtSec;

    // 1. Evaluate hardware GNSS Doppler velocity & speedAccuracyMps
    // Also detect coherent high-speed GNSS motion (e.g. car/bike test at 26-126 km/h) where
    // Doppler speed and position delta agree tightly and no calibrated running cadence contradicts it.
    const rawHighSpeedDoppler =
      typeof sample.speedMps === 'number' &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps > this.maxSpeedMps &&
      sample.speedMps <= 35
        ? sample.speedMps
        : undefined;

    const hasCoherentHighSpeedCandidate =
      rawHighSpeedDoppler !== undefined &&
      !returningFromTunnelBridge &&
      (sample.accuracyM ?? 10) <= 18 &&
      (sample.speedAccuracyMps === undefined ||
        sample.speedAccuracyMps === null ||
        sample.speedAccuracyMps <= 1.5) &&
      Math.abs(rawPosSpeedMps - rawHighSpeedDoppler) <=
        Math.max(2.5, rawHighSpeedDoppler * 0.25) &&
      !(
        typeof sample.cadenceSpm === 'number' &&
        sample.cadenceSpm >= 115 &&
        this.strideCalibrator.isCalibrated()
      );

    if (hasCoherentHighSpeedCandidate) {
      this.coherentHighSpeedStreak++;
    } else {
      this.coherentHighSpeedStreak = 0;
    }

    const prevRefSpeed =
      typeof this.lastAccepted.speedMps === 'number' &&
      Number.isFinite(this.lastAccepted.speedMps) &&
      this.lastAccepted.speedMps >= 0
        ? this.lastAccepted.speedMps
        : this.kalmanInitialized
          ? this.kalmanSpeed
          : undefined;
    const coherentHighSpeedActive =
      hasCoherentHighSpeedCandidate &&
      (this.coherentHighSpeedStreak >= 2 ||
        (prevRefSpeed !== undefined &&
          rawHighSpeedDoppler! - prevRefSpeed <= 4.0 * Math.max(1, gpsDtSec)));
    const activeMaxSpeedMps = coherentHighSpeedActive ? 35 : this.maxSpeedMps;

    const rawDoppler =
      typeof sample.speedMps === 'number' &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0 &&
      sample.speedMps <= activeMaxSpeedMps
        ? sample.speedMps
        : undefined;

    if (rawDoppler !== undefined && rawDoppler > 0.25) {
      this.hasSeenPositiveDoppler = true;
    }

    const rawHasTrustedDoppler =
      rawDoppler !== undefined &&
      (rawDoppler > 0.05 ||
        this.hasSeenPositiveDoppler ||
        rawPosSpeedMps < 1.2 ||
        rawPosSpeedMps > activeMaxSpeedMps);

    // Reject unassisted raw position teleport spikes before updating ENU or ZUPT state
    if (!rawHasTrustedDoppler && rawPosSpeedMps > activeMaxSpeedMps) {
      this.rejectedCount++;
      return this.buildRejectedUpdate('speed_spike', rawPosSpeedMps);
    }

    // Stationary ZUPT lock check:
    // - Radius capped at min(10, max(6, accuracyM * 2.5)) m so degraded accuracy cannot freeze walking.
    // - Requires >= 2 consecutive near-zero Doppler samples without motion cues before locking.
    // - Releases immediately on isStepping === true, credible walking cadence >= 70 spm,
    //   displacement outside the lock radius, or coherent directional displacement (> 4 m from anchor
    //   with net/path >= 0.75 across >= 3 consecutive fixes with advancing timestamps).
    const hasNearZeroDoppler =
      !returningFromTunnelBridge &&
      isFiniteNum(sample.speedMps) &&
      sample.speedMps >= 0 &&
      sample.speedMps <= 0.25;
    const hasMotionCue =
      sample.isStepping === true ||
      (sample.isStepping !== false &&
        isFiniteNum(sample.cadenceSpm) &&
        sample.cadenceSpm >= 70);
    const stationaryZuptCandidate = hasNearZeroDoppler && !hasMotionCue;
    const wasStationaryZuptLocked = this.stationaryZuptLocked;
    let stationaryZuptActive = false;
    let zuptReleasedThisTick = false;

    if (!stationaryZuptCandidate) {
      zuptReleasedThisTick = wasStationaryZuptLocked;
      this.clearStationaryZupt();
    } else if (this.stationaryReleasedByMotion) {
      // Only re-arm ZUPT after coherent motion stops (low positional speed).
      if (rawPosSpeedMps < 0.35) {
        this.stationaryReleasedByMotion = false;
        this.stationaryNearZeroStreak = 1;
        const anchor = this.enuToLatLon(this.kfEast, this.kfNorth);
        this.stationaryAnchorLat = anchor.lat;
        this.stationaryAnchorLon = anchor.lon;
        this.stationaryPathPoints = [
          { lat: this.lastAccepted.lat, lon: this.lastAccepted.lon, tMs: this.lastAccepted.timestampMs },
          { lat: sample.lat, lon: sample.lon, tMs: sample.timestampMs },
        ];
      } else {
        this.stationaryPathPoints.push({
          lat: sample.lat,
          lon: sample.lon,
          tMs: sample.timestampMs,
        });
        if (this.stationaryPathPoints.length > 6) {
          this.stationaryPathPoints.shift();
        }
      }
    } else {
      if (this.stationaryAnchorLat === null || this.stationaryAnchorLon === null) {
        const anchor = this.enuToLatLon(this.kfEast, this.kfNorth);
        this.stationaryAnchorLat = anchor.lat;
        this.stationaryAnchorLon = anchor.lon;
        this.stationaryPathPoints = [
          { lat: this.lastAccepted.lat, lon: this.lastAccepted.lon, tMs: this.lastAccepted.timestampMs },
        ];
      }
      this.stationaryPathPoints.push({
        lat: sample.lat,
        lon: sample.lon,
        tMs: sample.timestampMs,
      });
      if (this.stationaryPathPoints.length > 6) {
        this.stationaryPathPoints.shift();
      }
      const anchorDistM = haversineMeters(
        this.stationaryAnchorLat,
        this.stationaryAnchorLon,
        sample.lat,
        sample.lon,
      );
      const zuptRadiusM = Math.min(10, Math.max(6, (sample.accuracyM ?? 6) * 2.5));
      const coherentDisplacement =
        anchorDistM > 4 && this.hasCoherentStationaryDisplacement(this.stationaryPathPoints);

      if (anchorDistM > zuptRadiusM || coherentDisplacement) {
        zuptReleasedThisTick = wasStationaryZuptLocked;
        this.stationaryZuptLocked = false;
        this.stationaryNearZeroStreak = 0;
        this.stationaryAnchorLat = null;
        this.stationaryAnchorLon = null;
        this.stationaryReleasedByMotion = coherentDisplacement;
      } else {
        this.stationaryNearZeroStreak++;
        if (this.stationaryZuptLocked || this.stationaryNearZeroStreak >= 2) {
          this.stationaryZuptLocked = true;
          stationaryZuptActive = true;
        }
      }
    }

    // Bypass stale zero Doppler when active motion cues (isStepping / cadence >= 70) or
    // coherent directional displacement already disproved standstill.
    const staleZeroDopplerBypass =
      hasNearZeroDoppler &&
      sample.isStepping !== false &&
      rawPosSpeedMps <= activeMaxSpeedMps &&
      (hasMotionCue || this.stationaryReleasedByMotion);
    const hasTrustedDoppler = rawHasTrustedDoppler && !staleZeroDopplerBypass;

    if (zuptReleasedThisTick) {
      this.reanchorEnuPosition(sample.lat, sample.lon, sample.accuracyM);
    }

    // 2. Step 2D ENU Position+Velocity Kalman Filter (kills lateral zig-zag & multipath spikes!)
    const prevKfEast = this.kfEast;
    const prevKfNorth = this.kfNorth;
    const enuUpdate = returningFromTunnelBridge
      ? {
          east: this.kfEast,
          north: this.kfNorth,
          filteredDistM: Math.max(0, this.kalmanSpeed * timelineDtSec),
          kalmanPosSpeedMps: this.kalmanSpeed,
          zScore: 0,
        }
      : stationaryZuptActive
        ? {
            east: this.kfEast,
            north: this.kfNorth,
            filteredDistM: 0,
            kalmanPosSpeedMps: 0,
            zScore: 0,
          }
        : zuptReleasedThisTick
          ? {
              east: this.kfEast,
              north: this.kfNorth,
              filteredDistM: rawDistM,
              kalmanPosSpeedMps: rawPosSpeedMps,
              zScore: 0,
            }
          : this.stepEnuKalman(
            sample.lat,
            sample.lon,
            gpsDtSec,
            sample.accuracyM,
            rawDistM,
            activeMaxSpeedMps,
            gen2 ? this.buildEnuGen2Options(deltaHeading, gyroConf, gpsDtSec, top4Cn0, sample.l5UsedCount, uTurnDampActive) : undefined,
          );
    if (stationaryZuptActive) {
      this.kfVEast = 0;
      this.kfVNorth = 0;
    }
    if (!returningFromTunnelBridge && arcFactor !== 1) {
      enuUpdate.filteredDistM *= arcFactor;
      enuUpdate.kalmanPosSpeedMps *= arcFactor;
    }
    // U-turn damping auto-recovers early once innovation settles for 2 consecutive post-turn fixes
    if (uTurnDampActive && !returningFromTunnelBridge) {
      const turnFinished = Math.abs(yawRate ?? 0) < 0.35;
      if (enuUpdate.zScore < 1.2 && turnFinished) {
        this.uTurnLowInnovStreak++;
        if (this.uTurnLowInnovStreak >= 2) {
          this.uTurnDampUntilMs = null;
        }
      } else {
        this.uTurnLowInnovStreak = 0;
      }
    }

    // 3. Fuse GNSS Doppler (weighted by speedAccuracyMps) + 2D ENU Position Velocity
    const speedAcc =
      typeof sample.speedAccuracyMps === 'number' &&
      Number.isFinite(sample.speedAccuracyMps) &&
      sample.speedAccuracyMps > 0
        ? sample.speedAccuracyMps
        : undefined;

    let gnssSpeedMps: number;
    let effectiveDistM = enuUpdate.filteredDistM;
    let multipathDetected = enuUpdate.zScore > 2.4;
    let source: PaceVelocitySource = 'gnss_pos';

    const imuConfirmedStepping =
      gen2 &&
      sample.isStepping === true &&
      typeof sample.cadenceSpm === 'number' &&
      Number.isFinite(sample.cadenceSpm) &&
      sample.cadenceSpm >= 115;
    const cleanPosSpeedMps = returningFromTunnelBridge
      ? this.kalmanSpeed
      : imuConfirmedStepping
        ? enuUpdate.kalmanPosSpeedMps
        : enuUpdate.kalmanPosSpeedMps > rawPosSpeedMps + 0.3
          ? rawPosSpeedMps
          : enuUpdate.kalmanPosSpeedMps;

    if (hasTrustedDoppler) {
      const dopplerSpeed = rawDoppler!;
      source = 'gnss_doppler';

      // Dynamic Doppler trust weight based on Android API 26+ speedAccuracyMetersPerSecond
      let dopplerWeight = 0.7;
      if (speedAcc !== undefined) {
        if (speedAcc <= 0.45) {
          dopplerWeight = 0.82;
        } else if (speedAcc <= 1.0) {
          dopplerWeight = 0.7;
        } else if (speedAcc <= 1.8) {
          dopplerWeight = 0.48;
        } else {
          dopplerWeight = 0.25;
        }
      }
      if (sample.accuracyM !== undefined && sample.accuracyM > this.softAccuracyM) {
        dopplerWeight = Math.max(dopplerWeight, 0.78);
      }

      if (rawPosSpeedMps > activeMaxSpeedMps || rawPosSpeedMps > dopplerSpeed + Math.max(1.8, dopplerSpeed * 0.25)) {
        // Multipath position bounce while hardware Doppler velocity is steady:
        // integrate Doppler directly for pace & distance so multipath bounce cannot inflate either.
        multipathDetected = true;
        gnssSpeedMps = dopplerSpeed;
        effectiveDistM = Math.min(rawDistM, Math.max(dopplerSpeed, 0) * gpsDtSec);
      } else {
        gnssSpeedMps = dopplerWeight * dopplerSpeed + (1 - dopplerWeight) * cleanPosSpeedMps;
        // Guard against post-outlier ENU catch-up inflating distance beyond hardware Doppler velocity
        const dopplerCeilDist = Math.max(dopplerSpeed, this.kalmanInitialized ? this.kalmanSpeed : dopplerSpeed, 0.3) * gpsDtSec * 1.12;
        effectiveDistM = Math.min(enuUpdate.filteredDistM, dopplerCeilDist);
      }
    } else {
      gnssSpeedMps = cleanPosSpeedMps;
    }

    // 4. Online IMU Cadence Self-Calibration & Cross-Validation
    const activeCadence =
      typeof sample.cadenceSpm === 'number' &&
      Number.isFinite(sample.cadenceSpm) &&
      sample.cadenceSpm > 0
        ? sample.cadenceSpm
        : undefined;
    const prevCadence = this.lastCadenceSpm;
    if (sample.isStepping === false) {
      this.lastCadenceSpm = 0;
    } else if (activeCadence !== undefined) {
      this.lastCadenceSpm = activeCadence;
    }

    // Calibrate personal stride curve only during clean, high-confidence GNSS motion
    // (Gen-2: strong unique-satellite CN0 tolerates moderate rear-waistband torso-shadow accuracy)
    const accuracyGateOk =
      (sample.accuracyM ?? 6) <= 12 ||
      (gen2 && top4Cn0 !== undefined && top4Cn0 >= 32 && (sample.accuracyM ?? 6) <= 16);
    const gnssHighQuality =
      accuracyGateOk &&
      !multipathDetected &&
      enuUpdate.zScore < 1.8 &&
      gnssSpeedMps >= 1.4 &&
      gnssSpeedMps <= this.maxSpeedMps &&
      (!hasTrustedDoppler || Math.abs(enuUpdate.kalmanPosSpeedMps - rawDoppler!) <= 0.75);

    // Gen-2: train ONLY on clean straight open-sky segments, never on PDR/bridge output, U-turns, or handling transients
    const gen2TrainOk =
      !gen2 ||
      (!handlingTransient &&
        ((top4Cn0 ?? 35) >= 32 || (sample.accuracyM ?? 6) <= 8) &&
        Math.abs(yawRate ?? 0) < 0.08 &&
        !returningFromTunnelBridge &&
        !uTurnDampActive);

    if (gnssHighQuality && gen2TrainOk && activeCadence !== undefined && activeCadence >= 120) {
      this.strideCalibrator.observe(
        gnssSpeedMps,
        activeCadence,
        gen2 ? { gen2: true, impactG: strideImpactG } : undefined,
      );
    }

    // Gen-2 non-binary IMU confirmation of GNSS acceleration (cadence AND vertical oscillation)
    let surgeConfirmed = false;
    let surgeLatchActive = false;
    let flatSpikeCandidate = false;
    if (impactG !== undefined && activeCadence !== undefined && activeCadence >= 115 && sample.isStepping !== false) {
      if (this.surgeLatchUntilMs !== null) {
        const stillElevated =
          this.preSurgeCadenceSpm !== undefined &&
          this.preSurgeOscG !== undefined &&
          activeCadence >= this.preSurgeCadenceSpm + 5 &&
          impactG >= this.preSurgeOscG * 1.12;
        if (sample.timestampMs > this.surgeLatchUntilMs || !stillElevated) {
          this.surgeLatchUntilMs = null;
          this.preSurgeCadenceSpm = undefined;
          this.preSurgeOscG = undefined;
        } else {
          surgeLatchActive = true;
        }
      }

      if (
        this.surgeBaselineCount >= 4 &&
        this.cadenceBaselineSpm !== undefined &&
        this.oscBaselineG !== undefined &&
        !returningFromTunnelBridge
      ) {
        const refCad =
          surgeLatchActive && this.preSurgeCadenceSpm !== undefined
            ? this.preSurgeCadenceSpm
            : this.cadenceBaselineSpm;
        const refOsc =
          surgeLatchActive && this.preSurgeOscG !== undefined ? this.preSurgeOscG : this.oscBaselineG;
        const cadenceRise = activeCadence - refCad;
        const oscRatio = impactG / Math.max(1e-3, refOsc);
        const refSpeed = this.kalmanInitialized ? this.kalmanSpeed : gnssSpeedMps;
        const gnssAccel = gnssSpeedMps - refSpeed;
        if (cadenceRise >= 6 && oscRatio >= 1.15 && gnssAccel > 0.25) {
          surgeConfirmed = true;
          if (!surgeLatchActive) {
            this.preSurgeCadenceSpm = this.cadenceBaselineSpm;
            this.preSurgeOscG = this.oscBaselineG;
            this.surgeLatchUntilMs = sample.timestampMs + 25000;
            surgeLatchActive = true;
          }
        } else if (
          !surgeLatchActive &&
          gnssAccel > 0.8 &&
          Math.abs(cadenceRise) < 3 &&
          Math.abs(oscRatio - 1) < 0.08
        ) {
          flatSpikeCandidate = true;
        }
      }

      const bAlpha =
        this.surgeBaselineCount < 4
          ? 1 / (this.surgeBaselineCount + 1)
          : surgeConfirmed || surgeLatchActive
            ? 0.01
            : 0.04;
      this.cadenceBaselineSpm =
        this.cadenceBaselineSpm === undefined
          ? activeCadence
          : this.cadenceBaselineSpm + bAlpha * (activeCadence - this.cadenceBaselineSpm);
      this.oscBaselineG =
        this.oscBaselineG === undefined ? impactG : this.oscBaselineG + bAlpha * (impactG - this.oscBaselineG);
      this.surgeBaselineCount++;
    }

    let measuredSpeedMps = gnssSpeedMps;
    let adaptiveQBoost = 1.0;
    let imuDisagreement = false;

    // Rule A: Hardware IMU stationary lock defeats indoor/red-light GPS drift completely
    if (sample.isStepping === false) {
      measuredSpeedMps = Math.min(measuredSpeedMps, 0.2);
      effectiveDistM = 0;
      source = 'imu_cadence';
      // Revert ENU position step so standing drift doesn't creep the track
      this.kfEast = prevKfEast;
      this.kfNorth = prevKfNorth;
    } else if (stationaryZuptActive) {
      measuredSpeedMps = 0;
      effectiveDistM = 0;
      this.kfEast = prevKfEast;
      this.kfNorth = prevKfNorth;
      this.kfVEast = 0;
      this.kfVNorth = 0;
    } else if (activeCadence !== undefined && activeCadence >= 115) {
      const imuSpeed = this.strideCalibrator.predictSpeedMps(activeCadence, strideImpactG);
      if (imuSpeed !== undefined) {
        source = 'gnss_imu_fusion';
        // Only classify a flat-cadence/oscillation GNSS jump as a multipath spike when GNSS also
        // strongly contradicts the dynamic stride model (prevents false clamping after a real ramp).
        const flatSpike =
          flatSpikeCandidate &&
          !surgeConfirmed &&
          !surgeLatchActive &&
          gnssSpeedMps > imuSpeed * 1.28 &&
          gnssSpeedMps - imuSpeed > 0.7;

        if ((surgeConfirmed || surgeLatchActive) && gnssSpeedMps <= imuSpeed * 2.0) {
          // Gen-2: real interval surge confirmed by BOTH cadence and vertical oscillation -> follow GNSS quickly
          measuredSpeedMps = 0.78 * gnssSpeedMps + 0.22 * Math.max(imuSpeed, Math.min(gnssSpeedMps, imuSpeed * 1.35));
        } else if (gnssSpeedMps > imuSpeed * 1.42 && gnssSpeedMps - imuSpeed > 0.85) {
          // Rule B: GPS Lie Detector — reject impossible GPS pace spike contradicted by steady IMU cadence!
          imuDisagreement = true;
          measuredSpeedMps = 0.8 * imuSpeed + 0.2 * Math.min(gnssSpeedMps, imuSpeed * 1.35);
          effectiveDistM = Math.min(effectiveDistM, imuSpeed * gpsDtSec * 1.18);
        } else if (gnssSpeedMps < imuSpeed * 0.52 && imuSpeed - gnssSpeedMps > 0.9 && (sample.accuracyM ?? 8) > 12) {
          // Poor GPS canopy drag while runner is still striding cleanly
          imuDisagreement = true;
          measuredSpeedMps = 0.7 * imuSpeed + 0.3 * gnssSpeedMps;
        } else {
          // Normal tight GNSS + IMU synergy (ultra-calm + instant micro-response)
          const imuWeight =
            top4Cn0 !== undefined
              ? top4Cn0 < 24 || (sample.accuracyM ?? 6) > 16
                ? 0.45
                : 0.28
              : (sample.accuracyM ?? 6) > 12
                ? 0.45
                : 0.28;
          measuredSpeedMps = (1 - imuWeight) * gnssSpeedMps + imuWeight * imuSpeed;
        }

        if (flatSpike) {
          // Gen-2: GNSS acceleration spike while cadence AND oscillation stay flat -> damp with IMU prediction
          imuDisagreement = true;
          measuredSpeedMps = Math.min(measuredSpeedMps, 0.85 * imuSpeed + 0.15 * gnssSpeedMps);
          effectiveDistM = Math.min(effectiveDistM, imuSpeed * gpsDtSec * 1.12);
        }

        // Rule C: Adaptive Kalman Q boost for real physical stride accelerations (e.g. 100m strides!)
        const cadenceJump = prevCadence !== undefined && prevCadence > 100
          ? Math.abs(activeCadence - prevCadence)
          : 0;
        const alignedShift =
          this.kalmanInitialized &&
          Math.abs(imuSpeed - this.kalmanSpeed) >= 0.42 &&
          Math.sign(imuSpeed - this.kalmanSpeed) === Math.sign(gnssSpeedMps - this.kalmanSpeed);
        if (cadenceJump >= 8 || alignedShift) {
          adaptiveQBoost = 3.5;
        }
        if (surgeConfirmed) {
          adaptiveQBoost = 4.5;
        } else if (flatSpike) {
          adaptiveQBoost = 1.0;
        }
      } else if (surgeConfirmed) {
        adaptiveQBoost = 4.5;
      } else if (flatSpikeCandidate && this.kalmanInitialized) {
        imuDisagreement = true;
        measuredSpeedMps = this.kalmanSpeed + 0.3 * (gnssSpeedMps - this.kalmanSpeed);
        effectiveDistM = Math.min(effectiveDistM, Math.max(measuredSpeedMps, 0) * gpsDtSec * 1.15);
      }
    }

    // Zero micro-wander when essentially stationary
    if (measuredSpeedMps < 0.45 && effectiveDistM < 0.35) {
      effectiveDistM = 0;
    }

    // 5. Advance Timeline & Auto-Pause State Machine
    // Use lag-free instantaneous indicator for auto-pause so 2D Kalman momentum never delays red-light pause
    const autoPauseSpeedCheck =
      sample.isStepping === false || stationaryZuptActive
        ? 0
        : hasTrustedDoppler
          ? Math.min(rawDoppler!, measuredSpeedMps)
          : Math.min(rawPosSpeedMps, measuredSpeedMps);

    this.elapsedSec = Math.max(this.elapsedSec, (sample.timestampMs - this.startTimestampMs) / 1000);
    const wasPaused = this.isPaused;

    if (this.autoPauseEnabled) {
      if (autoPauseSpeedCheck < this.autoPauseSpeedMps) {
        this.lowSpeedAccumSec += timelineDtSec;
        if (!this.isPaused && this.lowSpeedAccumSec >= this.autoPauseSustainedSec - 1e-9) {
          this.isPaused = true;
          this.kfVEast = 0;
          this.kfVNorth = 0;
          this.coastedDistM = 0;
          this.coastActiveSec = 0;
        }
      } else {
        this.lowSpeedAccumSec = 0;
        this.isPaused = false;
      }
    } else {
      this.lowSpeedAccumSec = 0;
      this.isPaused = false;
    }

    // 6. Median + Slew-Rate Clamped Kalman + Exponential Rolling Window
    let deltaDistanceM = 0;
    if (!this.isPaused) {
      this.movingSec += timelineDtSec;

      if (wasPaused) {
        this.rollingWindow = [];
        this.recentMeasuredSpeeds = [];
        this.kalmanInitialized = false;
        this.lastDisplayPaceSecPerKm = undefined;
        // Re-seed ENU velocity on clean resume so standstill inertia doesn't drag first stride
        this.posKalmanInitialized = false;
        this.kfEast = rawPosSpeedMps > 0 ? this.kfEast : prevKfEast;
        this.kfNorth = rawPosSpeedMps > 0 ? this.kfNorth : prevKfNorth;
        this.coastedDistM = 0;
        this.coastActiveSec = 0;
        this.distanceDebtM = 0;
        const freshResumedSpeed = hasTrustedDoppler ? rawDoppler! : rawPosSpeedMps;
        measuredSpeedMps = freshResumedSpeed;
        deltaDistanceM = rawDistM;
        this.cumDistanceM += deltaDistanceM;
      } else {
        // Reconcile against any 1 Hz short-gap coasting distance so distance never double-counts or jumps backwards
        let reconciledDistM = effectiveDistM;
        if (this.coastedDistM > 0) {
          const netDist = reconciledDistM - this.coastedDistM - this.distanceDebtM;
          if (netDist >= 0) {
            reconciledDistM = netDist;
            this.distanceDebtM = 0;
          } else {
            reconciledDistM = 0;
            this.distanceDebtM = Math.min(25, -netDist);
          }
          this.coastedDistM = 0;
          this.coastActiveSec = 0;
        } else if (this.distanceDebtM > 0 && reconciledDistM > 0) {
          // Absorb at most 50% of this tick's movement so live distance continues rising monotonically
          const absorb = Math.min(this.distanceDebtM, reconciledDistM * 0.5);
          reconciledDistM -= absorb;
          this.distanceDebtM -= absorb;
        }
        deltaDistanceM = reconciledDistM;
        this.cumDistanceM += deltaDistanceM;
      }

      const speedDtSec = timelineDtSec > 0 ? timelineDtSec : Math.min(0.25, gpsDtSec);
      const medianSpeedMps = this.updateMedianSpeed(measuredSpeedMps);
      const kalmanSpeedMps = this.updateKalmanSpeed(
        medianSpeedMps,
        speedDtSec,
        sample.accuracyM,
        speedAcc,
        adaptiveQBoost,
        activeMaxSpeedMps,
        coherentHighSpeedActive
          ? Math.max(this.maxAccelMps2, 3.0)
          : surgeConfirmed
            ? Math.max(this.maxAccelMps2, 2.6)
            : undefined,
      );
      this.smoothedSpeedMps = Math.min(
        activeMaxSpeedMps,
        Math.max(
          0,
          this.updateRollingWindow(sample.timestampMs, speedDtSec, deltaDistanceM, kalmanSpeedMps),
        ),
      );
    } else {
      this.smoothedSpeedMps = 0;
      this.lastDisplayPaceSecPerKm = undefined;
    }

    // 7. Elevation & Grade
    const resolvedElevationM = this.resolveElevationM(sample);
    if (resolvedElevationM !== undefined) {
      this.updateElevation(
        resolvedElevationM,
        !this.isPaused,
        sample.timestampMs,
        sample.altitudeSource,
      );
    }

    this.lastAccepted = sample;
    this.lastTimelineMs = Math.max(this.lastTimelineMs ?? 0, sample.timestampMs);
    this.velocitySource = this.isPaused ? 'none' : source;
    this.paceConfidence = this.computeConfidence(sample.accuracyM, multipathDetected || imuDisagreement);

    const smoothedPaceSecPerKm =
      !this.isPaused && this.smoothedSpeedMps > 0.25
        ? Math.round(1000 / this.smoothedSpeedMps)
        : undefined;
    const alertPaceSecPerKm = this.computeAlertPaceSecPerKm(
      sample.timestampMs,
      smoothedPaceSecPerKm,
    );
    const displayPaceSecPerKm = this.computeDisplayPace(smoothedPaceSecPerKm);

    const { lat: smoothLat, lon: smoothLon } = this.enuToLatLon(this.kfEast, this.kfNorth);
    const tp = this.recordTrackPoint(
      sample,
      smoothLat,
      smoothLon,
      this.cumDistanceM,
      smoothedPaceSecPerKm,
    );

    return {
      accepted: true,
      isPaused: this.isPaused,
      elapsedSec: Math.round(this.elapsedSec * 100) / 100,
      movingSec: Math.round(this.movingSec * 100) / 100,
      cumDistanceM: Math.round(this.cumDistanceM * 100) / 100,
      deltaDistanceM: Math.round(deltaDistanceM * 100) / 100,
      instantSpeedMps: measuredSpeedMps,
      smoothedSpeedMps: this.smoothedSpeedMps,
      smoothedPaceSecPerKm,
      alertPaceSecPerKm,
      displayPaceSecPerKm,
      paceConfidence: this.paceConfidence,
      velocitySource: this.velocitySource,
      liveCadenceSpm: this.lastCadenceSpm && this.lastCadenceSpm > 0 ? Math.round(this.lastCadenceSpm) : undefined,
      calibratedStrideLengthM: this.getRoundedStrideM(),
      gradePercent: Math.round(this.gradePercent * 10) / 10,
      elevationGainM: Math.round(this.elevationGainM * 10) / 10,
      elevationLossM: Math.round(this.elevationLossM * 10) / 10,
      trackPoint: tp,
    };
  }

  /**
   * Seamless Tunnel / Overpass / Urban Canyon IMU Dead-Reckoning Bridge.
   * Call when GPS fixes pause for >2s while hardware IMU detects active running.
   * Bridges live pace & distance smoothly for up to 25 seconds using the runner's
   * self-calibrated cadence-to-stride model without freezing or jumping.
   */
  public addImuDeadReckoningTick(
    timestampMs: number,
    cadenceSpm: number,
    isStepping: boolean,
    verticalOscillationRmsG?: number,
  ): GpsSmootherUpdate | null {
    if (this.startTimestampMs === null || this.lastTimelineMs === null) {
      return null;
    }
    const dtSec = (timestampMs - this.lastTimelineMs) / 1000;
    if (dtSec < 0.5 || dtSec > 5) {
      return null;
    }
    if (!isStepping || cadenceSpm < 110 || !this.strideCalibrator.isCalibrated()) {
      return null;
    }
    if (this.imuBridgeActiveSec >= 25) {
      return null;
    }

    const bridgeImpactG =
      isFiniteNum(verticalOscillationRmsG) && verticalOscillationRmsG > 0
        ? verticalOscillationRmsG
        : this.lastImpactG;
    const imuSpeed = this.strideCalibrator.predictSpeedMps(cadenceSpm, bridgeImpactG);
    if (imuSpeed === undefined || imuSpeed <= 0.5) {
      return null;
    }

    this.imuBridgeActiveSec += dtSec;
    this.lastTimelineMs = timestampMs;
    this.lastCadenceSpm = cadenceSpm;
    this.elapsedSec = (timestampMs - this.startTimestampMs) / 1000;
    this.isPaused = false;
    this.lowSpeedAccumSec = 0;

    const deltaDistanceM = Math.min(imuSpeed * dtSec, this.maxSpeedMps * dtSec);
    this.movingSec += dtSec;
    this.cumDistanceM += deltaDistanceM;

    const medianSpeed = this.updateMedianSpeed(imuSpeed);
    const kalmanSpeed = this.updateKalmanSpeed(medianSpeed, dtSec, 15, undefined, 1.0);
    this.smoothedSpeedMps = Math.min(
      this.maxSpeedMps,
      Math.max(0, this.updateRollingWindow(timestampMs, dtSec, deltaDistanceM, kalmanSpeed)),
    );
    this.paceConfidence = 'imu_bridge';
    this.velocitySource = 'imu_cadence';

    const smoothedPaceSecPerKm =
      this.smoothedSpeedMps > 0.25 ? Math.round(1000 / this.smoothedSpeedMps) : undefined;
    const alertPaceSecPerKm = this.computeAlertPaceSecPerKm(timestampMs, smoothedPaceSecPerKm);
    const displayPaceSecPerKm = this.computeDisplayPace(smoothedPaceSecPerKm);

    return {
      accepted: true,
      isPaused: false,
      elapsedSec: Math.round(this.elapsedSec * 100) / 100,
      movingSec: Math.round(this.movingSec * 100) / 100,
      cumDistanceM: Math.round(this.cumDistanceM * 100) / 100,
      deltaDistanceM: Math.round(deltaDistanceM * 100) / 100,
      instantSpeedMps: imuSpeed,
      smoothedSpeedMps: this.smoothedSpeedMps,
      smoothedPaceSecPerKm,
      alertPaceSecPerKm,
      displayPaceSecPerKm,
      paceConfidence: 'imu_bridge',
      velocitySource: 'imu_cadence',
      liveCadenceSpm: Math.round(cadenceSpm),
      calibratedStrideLengthM: this.getRoundedStrideM(),
      gradePercent: Math.round(this.gradePercent * 10) / 10,
      elevationGainM: Math.round(this.elevationGainM * 10) / 10,
      elevationLossM: Math.round(this.elevationLossM * 10) / 10,
    };
  }

  /**
   * Unified 1 Hz live bridge tick called by the HUD clock heartbeat when no fresh GPS fix
   * arrived during the last second (e.g. HyperOS/MIUI GPS batching, canopy, short tunnel).
   * - Uses calibrated IMU dead-reckoning when stepping with a calibrated stride model.
   * - Otherwise coasts smoothly from the current smoothed running speed and reconciles
   *   seamlessly on the next real GPS fix without double-counting or dropping backwards.
   */
  public advanceLiveBridgeTick(options: {
    timestampMs: number;
    cadenceSpm?: number;
    isStepping?: boolean;
    maxCoastSec?: number;
    /** Optional Gen-2 IMU vertical oscillation RMS (g) for the log-linear step-length model */
    verticalOscillationRmsG?: number;
  }): GpsSmootherUpdate | null {
    if (this.startTimestampMs === null || this.lastTimelineMs === null || this.isPaused) {
      return null;
    }
    const dtSec = (options.timestampMs - this.lastTimelineMs) / 1000;
    if (dtSec < 0.45 || dtSec > 5) {
      return null;
    }

    const cadence = options.cadenceSpm;
    // Branch A: Calibrated IMU stepping -> delegate to full tunnel dead-reckoning model
    if (
      options.isStepping === true &&
      cadence !== undefined &&
      cadence >= 110 &&
      this.strideCalibrator.isCalibrated()
    ) {
      this.coastedDistM = 0;
      this.coastActiveSec = 0;
      return this.addImuDeadReckoningTick(options.timestampMs, cadence, true, options.verticalOscillationRmsG);
    }

    // Branch B: Reconciled short-gap coasting (or uncalibrated active stepping)
    if (options.isStepping === false) {
      return null;
    }
    if (this.smoothedSpeedMps < 0.85 || this.movingSec < 2 || this.cumDistanceM < 5) {
      return null;
    }

    const activeImuStep = options.isStepping === true && cadence !== undefined && cadence >= 110;
    const limitSec = options.maxCoastSec ?? (activeImuStep ? 15 : 8);
    if (this.coastActiveSec >= limitSec) {
      return null;
    }

    const decay = activeImuStep
      ? this.coastActiveSec <= 10
        ? 1.0
        : Math.max(0.6, 1.0 - (this.coastActiveSec - 10) * 0.08)
      : this.coastActiveSec <= 3
        ? 1.0
        : Math.max(0.45, 1.0 - (this.coastActiveSec - 3) * 0.11);

    const bridgeMaxSpeed = this.coherentHighSpeedStreak > 0 ? 35 : this.maxSpeedMps;
    const coastedSpeed = Math.min(bridgeMaxSpeed, this.smoothedSpeedMps * decay);
    const deltaDistanceM = Math.max(0, coastedSpeed * dtSec);

    this.coastActiveSec += dtSec;
    this.coastedDistM += deltaDistanceM;
    this.lastTimelineMs = options.timestampMs;
    this.elapsedSec = Math.max(this.elapsedSec, (options.timestampMs - this.startTimestampMs) / 1000);
    this.movingSec += dtSec;
    this.cumDistanceM += deltaDistanceM;
    if (cadence !== undefined && cadence > 0) {
      this.lastCadenceSpm = cadence;
    }

    const smoothedPaceSecPerKm =
      coastedSpeed > 0.25 ? Math.round(1000 / coastedSpeed) : undefined;
    const alertPaceSecPerKm = this.computeAlertPaceSecPerKm(options.timestampMs, smoothedPaceSecPerKm);
    const displayPaceSecPerKm = this.computeDisplayPace(smoothedPaceSecPerKm);
    const paceConfidence: PaceConfidence = activeImuStep ? 'imu_bridge' : this.paceConfidence;
    const velocitySource: PaceVelocitySource = activeImuStep ? 'imu_cadence' : this.velocitySource;

    return {
      accepted: true,
      isPaused: false,
      elapsedSec: Math.round(this.elapsedSec * 100) / 100,
      movingSec: Math.round(this.movingSec * 100) / 100,
      cumDistanceM: Math.round(this.cumDistanceM * 100) / 100,
      deltaDistanceM: Math.round(deltaDistanceM * 100) / 100,
      instantSpeedMps: coastedSpeed,
      smoothedSpeedMps: coastedSpeed,
      smoothedPaceSecPerKm,
      alertPaceSecPerKm,
      displayPaceSecPerKm,
      paceConfidence,
      velocitySource,
      liveCadenceSpm:
        this.lastCadenceSpm && this.lastCadenceSpm > 0 ? Math.round(this.lastCadenceSpm) : undefined,
      calibratedStrideLengthM: this.getRoundedStrideM(),
      gradePercent: Math.round(this.gradePercent * 10) / 10,
      elevationGainM: Math.round(this.elevationGainM * 10) / 10,
      elevationLossM: Math.round(this.elevationLossM * 10) / 10,
    };
  }

  public getState(): GpsSmootherSnapshot {
    const smoothedPaceSecPerKm =
      !this.isPaused && this.smoothedSpeedMps > 0.25
        ? Math.round(1000 / this.smoothedSpeedMps)
        : undefined;

    return {
      sampleCount: this.trackpoints.length,
      rejectedCount: this.rejectedCount,
      isPaused: this.isPaused,
      elapsedSec: Math.round(this.elapsedSec * 100) / 100,
      movingSec: Math.round(this.movingSec * 100) / 100,
      cumDistanceM: Math.round(this.cumDistanceM * 100) / 100,
      smoothedSpeedMps: this.smoothedSpeedMps,
      smoothedPaceSecPerKm,
      displayPaceSecPerKm: this.lastDisplayPaceSecPerKm ?? smoothedPaceSecPerKm,
      paceConfidence: this.paceConfidence,
      velocitySource: this.velocitySource,
      liveCadenceSpm:
        this.lastCadenceSpm && this.lastCadenceSpm > 0 ? Math.round(this.lastCadenceSpm) : undefined,
      calibratedStrideLengthM: this.getRoundedStrideM(),
      gradePercent: Math.round(this.gradePercent * 10) / 10,
      elevationGainM: Math.round(this.elevationGainM * 10) / 10,
      elevationLossM: Math.round(this.elevationLossM * 10) / 10,
    };
  }

  public getTrackPoints(): TrackPoint[] {
    return this.trackpoints.slice();
  }

  public getLastTrackpoint(): TrackPoint | undefined {
    return this.trackpoints.length > 0
      ? this.trackpoints[this.trackpoints.length - 1]
      : undefined;
  }

  public getTrackpointCount(): number {
    return this.trackpoints.length;
  }

  public reset(): void {
    this.startTimestampMs = null;
    this.lastAccepted = null;
    this.lastTimelineMs = null;
    this.seq = 0;
    this.rejectedCount = 0;
    this.elapsedSec = 0;
    this.movingSec = 0;
    this.cumDistanceM = 0;
    this.originLat = null;
    this.originLon = null;
    this.metersPerDegLon = METERS_PER_DEG_LAT;
    this.posKalmanInitialized = false;
    this.kfEast = 0;
    this.kfNorth = 0;
    this.kfVEast = 0;
    this.kfVNorth = 0;
    this.kfPosVar = 16;
    this.kfVelVar = 2;
    this.isPaused = false;
    this.lowSpeedAccumSec = 0;
    this.reanchorOnNextFix = false;
    this.imuBridgeActiveSec = 0;
    this.coastedDistM = 0;
    this.coastActiveSec = 0;
    this.distanceDebtM = 0;
    this.clearStationaryZupt();
    this.hasSeenPositiveDoppler = false;
    this.coherentHighSpeedStreak = 0;
    this.strideCalibrator.reset();
    this.lastCadenceSpm = undefined;
    this.paceConfidence = 'warming';
    this.velocitySource = 'none';
    this.recentMeasuredSpeeds = [];
    this.kalmanInitialized = false;
    this.kalmanSpeed = 0;
    this.kalmanVariance = 1;
    this.rollingWindow = [];
    this.smoothedSpeedMps = 0;
    this.lastDisplayPaceSecPerKm = undefined;
    this.elevationAnchorM = null;
    this.smoothedElevationM = null;
    this.lastElevTimestampMs = null;
    this.elevationGainM = 0;
    this.elevationLossM = 0;
    this.elevationHistory = [];
    this.gradeInitialized = false;
    this.gradePercent = 0;
    this.trackpoints = [];
    this.turnStreakSign = 0;
    this.turnStreakCount = 0;
    this.headingHistory = [];
    this.uTurnLatched = false;
    this.uTurnDampUntilMs = null;
    this.uTurnLowInnovStreak = 0;
    this.cadenceBaselineSpm = undefined;
    this.oscBaselineG = undefined;
    this.surgeBaselineCount = 0;
    this.surgeLatchUntilMs = null;
    this.preSurgeCadenceSpm = undefined;
    this.preSurgeOscG = undefined;
    this.lastImpactG = undefined;
    this.elevationSource = 'gps';
    this.lastGpsAltSource = undefined;
    this.baroOffsetM = 0;
  }

  private clearStationaryZupt(): void {
    this.stationaryAnchorLat = null;
    this.stationaryAnchorLon = null;
    this.stationaryZuptLocked = false;
    this.stationaryNearZeroStreak = 0;
    this.stationaryReleasedByMotion = false;
    this.stationaryPathPoints = [];
  }

  private hasCoherentStationaryDisplacement(
    points: ReadonlyArray<{ lat: number; lon: number; tMs: number }>,
  ): boolean {
    if (points.length < 3) return false;
    const checkSlice = (start: number): boolean => {
      if (points.length - start < 3) return false;
      let pathLen = 0;
      for (let i = start + 1; i < points.length; i++) {
        const prev = points[i - 1]!;
        const curr = points[i]!;
        if (curr.tMs <= prev.tMs) return false;
        const segDist = haversineMeters(prev.lat, prev.lon, curr.lat, curr.lon);
        // Require actual movement on each step so a single teleport jump [0, 0, 12]
        // is not misclassified as coherent directional travel.
        if (segDist < 0.2) return false;
        pathLen += segDist;
      }
      if (pathLen < 1.2) return false;
      const first = points[start]!;
      const last = points[points.length - 1]!;
      const netDist = haversineMeters(first.lat, first.lon, last.lat, last.lon);
      return netDist / pathLen >= 0.75;
    };
    return checkSlice(points.length - 3) || (points.length >= 4 && checkSlice(0));
  }

  /**
   * Gen-2 elevation source: once barometric relative altitude is provided, gain/loss/grade track the
   * barometer exclusively (re-anchored without a fake jump); otherwise GNSS elevation (legacy).
   */
  private resolveElevationM(sample: GpsSample): number | undefined {
    if (isFiniteNum(sample.baroRelativeAltM)) {
      if (this.elevationSource !== 'baro') {
        this.elevationSource = 'baro';
        this.baroOffsetM = isFiniteNum(sample.elevationM)
          ? sample.elevationM - sample.baroRelativeAltM
          : (this.elevationAnchorM ?? 0) - sample.baroRelativeAltM;
        this.elevationAnchorM = null;
        this.smoothedElevationM = null;
        this.lastElevTimestampMs = null;
        this.elevationHistory = [];
        this.gradeInitialized = false;
      }
      return sample.baroRelativeAltM + this.baroOffsetM;
    }
    if (this.elevationSource === 'baro') {
      return undefined;
    }
    return sample.elevationM !== undefined && Number.isFinite(sample.elevationM) ? sample.elevationM : undefined;
  }

  private buildEnuGen2Options(
    deltaHeading: number | undefined,
    gyroConf: number,
    gpsDtSec: number,
    top4Cn0: number | undefined,
    l5UsedCount: number | undefined,
    uTurnDampActive: boolean,
  ): EnuGen2Options {
    const turnTheta =
      deltaHeading !== undefined && gyroConf >= 0.35 && Math.abs(deltaHeading) > 1e-4 ? deltaHeading : undefined;
    const sigmaTheta = (0.035 * Math.sqrt(Math.max(1, gpsDtSec))) / Math.max(0.35, gyroConf);
    let rFactor = 1;
    if (top4Cn0 !== undefined && top4Cn0 < 24) {
      // Proactive canopy/tunnel-entry covariance (2.5x at 24 dB-Hz .. 5x at <= 16 dB-Hz)
      rFactor *= clampNum(2.5 + (24 - top4Cn0) * (2.5 / 8), 2.5, 5);
    }
    if (uTurnDampActive) {
      rFactor *= 5;
    }
    return {
      turnTheta,
      headingVar: sigmaTheta * sigmaTheta,
      rFactor,
      uTurnDamp: uTurnDampActive,
      strongSky: top4Cn0 !== undefined && top4Cn0 >= 32,
      l5Boost: isFiniteNum(l5UsedCount) && l5UsedCount >= 2 && (top4Cn0 ?? 0) >= 28,
    };
  }

  private initEnuOrigin(lat: number, lon: number, accuracyM?: number): void {
    this.originLat = lat;
    this.originLon = lon;
    this.metersPerDegLon = Math.max(1000, METERS_PER_DEG_LAT * Math.cos(lat * DEG_TO_RAD));
    this.kfEast = 0;
    this.kfNorth = 0;
    this.kfVEast = 0;
    this.kfVNorth = 0;
    const sigma = Math.max(2, (accuracyM ?? 6) * 0.5);
    this.kfPosVar = sigma * sigma;
    this.kfVelVar = 2.0;
    this.posKalmanInitialized = false;
  }

  private reanchorEnuPosition(lat: number, lon: number, accuracyM?: number): void {
    if (this.originLat === null || this.originLon === null) {
      this.initEnuOrigin(lat, lon, accuracyM);
      return;
    }
    const { east, north } = this.latLonToEnu(lat, lon);
    this.kfEast = east;
    this.kfNorth = north;
    this.kfVEast = 0;
    this.kfVNorth = 0;
    const sigma = Math.max(2, (accuracyM ?? 6) * 0.5);
    this.kfPosVar = sigma * sigma;
    this.kfVelVar = 2.0;
    this.posKalmanInitialized = false;
  }

  private latLonToEnu(lat: number, lon: number): { east: number; north: number } {
    const oLat = this.originLat ?? lat;
    const oLon = this.originLon ?? lon;
    let dLon = lon - oLon;
    while (dLon > 180) dLon -= 360;
    while (dLon < -180) dLon += 360;
    return {
      east: dLon * this.metersPerDegLon,
      north: (lat - oLat) * METERS_PER_DEG_LAT,
    };
  }

  private enuToLatLon(east: number, north: number): { lat: number; lon: number } {
    if (this.originLat === null || this.originLon === null) {
      return { lat: 0, lon: 0 };
    }
    let lon = this.originLon + east / this.metersPerDegLon;
    while (lon > 180) lon -= 360;
    while (lon < -180) lon += 360;
    return {
      lat: Number((this.originLat + north / METERS_PER_DEG_LAT).toFixed(7)),
      lon: Number(lon.toFixed(7)),
    };
  }

  /**
   * 2D ENU Kalman position update with Huber/Mahalanobis outlier gating.
   * Constant-velocity prediction (legacy) or, when a Gen-2 gyro heading change is supplied,
   * exact coordinated-turn prediction with heading-variance-consistent covariance propagation.
   */
  private stepEnuKalman(
    lat: number,
    lon: number,
    dtSec: number,
    accuracyM: number | undefined,
    rawDistM: number,
    speedCapMps = this.maxSpeedMps,
    gen2?: EnuGen2Options,
  ): {
    east: number;
    north: number;
    filteredDistM: number;
    kalmanPosSpeedMps: number;
    zScore: number;
  } {
    const { east: rawEast, north: rawNorth } = this.latLonToEnu(lat, lon);

    // First displacement initializes velocity cleanly with zero start lag
    if (!this.posKalmanInitialized) {
      const dE = rawEast - this.kfEast;
      const dN = rawNorth - this.kfNorth;
      this.kfEast = rawEast;
      this.kfNorth = rawNorth;
      this.kfVEast = dE / dtSec;
      this.kfVNorth = dN / dtSec;
      const sigma = Math.max(2, (accuracyM ?? 6) * 0.5);
      this.kfPosVar = sigma * sigma;
      this.kfVelVar = 1.0;
      this.posKalmanInitialized = true;
      return {
        east: rawEast,
        north: rawNorth,
        filteredDistM: rawDistM,
        kalmanPosSpeedMps: rawDistM / dtSec,
        zScore: 0,
      };
    }

    const prevEast = this.kfEast;
    const prevNorth = this.kfNorth;

    // Predict 2D state: constant-velocity (legacy) or exact coordinated turn (Gen-2 gyro heading)
    let predEast = prevEast + this.kfVEast * dtSec;
    let predNorth = prevNorth + this.kfVNorth * dtSec;
    let predVEast = this.kfVEast;
    let predVNorth = this.kfVNorth;
    let turnPosVar = 0;
    let turnVelVar = 0;
    if (gen2?.turnTheta !== undefined) {
      const turn = propagateCoordinatedTurn(prevEast, prevNorth, this.kfVEast, this.kfVNorth, dtSec, gen2.turnTheta);
      predEast = turn.east;
      predNorth = turn.north;
      predVEast = turn.vEast;
      predVNorth = turn.vNorth;
      // Heading uncertainty maps into lateral position / velocity spread
      const speed = Math.hypot(this.kfVEast, this.kfVNorth);
      turnPosVar = 0.25 * gen2.headingVar * (speed * dtSec) * (speed * dtSec);
      turnVelVar = gen2.headingVar * speed * speed;
    }
    const qAccelVar = 2.2; // m^2/s^4 lateral/longitudinal maneuver noise (supports corners & tracks)
    const predPosVar =
      this.kfPosVar + this.kfVelVar * dtSec * dtSec + 0.25 * qAccelVar * dtSec * dtSec * dtSec * dtSec + turnPosVar;
    const predVelVar = this.kfVelVar + qAccelVar * dtSec * dtSec + turnVelVar;

    // Innovation & Mahalanobis outlier score
    const innovE = rawEast - predEast;
    const innovN = rawNorth - predNorth;
    const innovDist = Math.hypot(innovE, innovN);

    let sigmaPos =
      accuracyM !== undefined && accuracyM > this.softAccuracyM
        ? Math.max(2.0, accuracyM * 0.65)
        : Math.max(2.0, (accuracyM ?? 6) * 0.55);
    if (gen2?.strongSky && accuracyM !== undefined && accuracyM > 8) {
      // Strong unique-satellite CN0: moderate accuracyM is rear-waistband torso shadowing, not multipath
      sigmaPos = Math.min(sigmaPos, Math.max(2.0, (8 + (accuracyM - 8) * 0.5) * 0.55));
    }
    if (gen2?.l5Boost) {
      sigmaPos = Math.max(2.0, sigmaPos * 0.9);
    }
    const baseR = sigmaPos * sigmaPos;
    const expectedSpread = Math.max(1.5, Math.sqrt(predPosVar + baseR));
    const zScore = innovDist / expectedSpread;

    // Huber-style adaptive measurement noise inflation on multipath outliers
    let effectiveR = baseR;
    let velOutlierDamp = 1.0;
    if (zScore > 2.0) {
      const inflation = (zScore / 1.35) * (zScore / 1.35);
      effectiveR = baseR * inflation;
      // Prevent a single multipath outlier from exciting 2D velocity momentum across subsequent fixes
      velOutlierDamp = 0.12;
    }
    let covR = effectiveR;
    if (gen2 !== undefined && gen2.rFactor > 1) {
      // Gen-2 proactive CN0 canopy covariance and/or U-turn satellite-switch damping
      effectiveR *= gen2.rFactor;
      // U-turn damping is deliberate distrust of a transient satellite-geometry switch, not genuine
      // information loss: keep covariance bookkeeping on the undamped R so P does not balloon and
      // self-cancel the damping (and so the recovery zScore stays meaningful).
      covR = gen2.uTurnDamp ? effectiveR / 5 : effectiveR;
    }

    const kPos = predPosVar / (predPosVar + effectiveR);
    const kVelBase = Math.min(0.6, (kPos / Math.max(0.5, dtSec)) * 0.9) * velOutlierDamp;
    const kVel = kVelBase * (gen2?.uTurnDamp ? 0.25 : 1);
    const kPosCov = covR === effectiveR ? kPos : predPosVar / (predPosVar + covR);
    const kVelCov =
      covR === effectiveR ? kVel : Math.min(0.6, (kPosCov / Math.max(0.5, dtSec)) * 0.9) * velOutlierDamp;

    this.kfEast = predEast + kPos * innovE;
    this.kfNorth = predNorth + kPos * innovN;
    this.kfVEast = predVEast + kVel * innovE;
    this.kfVNorth = predVNorth + kVel * innovN;

    // Clamp 2D velocity magnitude to active physical speed cap
    const vMag = Math.hypot(this.kfVEast, this.kfVNorth);
    if (vMag > speedCapMps) {
      const scale = speedCapMps / vMag;
      this.kfVEast *= scale;
      this.kfVNorth *= scale;
    }

    this.kfPosVar = Math.max(1.0, (1 - kPosCov) * predPosVar);
    this.kfVelVar = Math.max(0.65, (1 - kVelCov * 0.4) * predVelVar);

    const filteredDistM = Math.hypot(this.kfEast - prevEast, this.kfNorth - prevNorth);
    const kalmanPosSpeedMps = filteredDistM / dtSec;

    return {
      east: this.kfEast,
      north: this.kfNorth,
      filteredDistM,
      kalmanPosSpeedMps,
      zScore,
    };
  }

  private updateMedianSpeed(measuredSpeedMps: number): number {
    this.recentMeasuredSpeeds.push(measuredSpeedMps);
    while (this.recentMeasuredSpeeds.length > this.medianWindowSize) {
      this.recentMeasuredSpeeds.shift();
    }
    const len = this.recentMeasuredSpeeds.length;
    if (len === 1) {
      return this.recentMeasuredSpeeds[0]!;
    }
    const sorted = this.recentMeasuredSpeeds.slice().sort((a, b) => a - b);
    const mid = Math.floor(len / 2);
    if (len % 2 === 1) {
      return sorted[mid]!;
    }
    return (sorted[mid - 1]! + sorted[mid]!) / 2;
  }

  private updateKalmanSpeed(
    measuredSpeedMps: number,
    dtSec: number,
    accuracyM?: number,
    speedAccuracyMps?: number,
    adaptiveQBoost = 1.0,
    speedCapMps = this.maxSpeedMps,
    accelOverrideMps2?: number,
  ): number {
    const boundedInitial = Math.max(0, Math.min(speedCapMps, measuredSpeedMps));
    if (!this.kalmanInitialized) {
      this.kalmanSpeed = boundedInitial;
      this.kalmanVariance = this.kalmanR * 2;
      this.kalmanInitialized = true;
      return this.kalmanSpeed;
    }

    // Physical acceleration slew-rate limiter (relaxed when IMU confirms stride burst or coherent vehicle GNSS)
    const effectiveMaxAccel =
      accelOverrideMps2 !== undefined
        ? accelOverrideMps2
        : adaptiveQBoost > 1.5
          ? Math.max(this.maxAccelMps2, 1.85)
          : this.maxAccelMps2;
    const maxDelta = effectiveMaxAccel * Math.max(0.5, dtSec);
    const clampedMeasurement = Math.max(
      0,
      Math.min(
        speedCapMps,
        Math.max(
          this.kalmanSpeed - maxDelta,
          Math.min(this.kalmanSpeed + maxDelta, measuredSpeedMps),
        ),
      ),
    );

    // Predict
    const predictedVariance = this.kalmanVariance + this.kalmanQ * adaptiveQBoost * dtSec;

    // Measurement noise scales dynamically with GPS accuracy & hardware Doppler speedAccuracy
    let noiseScale = 1.0;
    if (speedAccuracyMps !== undefined && speedAccuracyMps > 0) {
      noiseScale = Math.max(0.45, Math.min(4.5, (speedAccuracyMps / 0.55) * (speedAccuracyMps / 0.55)));
    } else if (accuracyM !== undefined && accuracyM > 5) {
      noiseScale = Math.min(4.0, (accuracyM / 5) * (accuracyM / 5));
    }
    const measurementR = this.kalmanR * noiseScale;

    // Update
    const gain = predictedVariance / (predictedVariance + measurementR);
    this.kalmanSpeed = this.kalmanSpeed + gain * (clampedMeasurement - this.kalmanSpeed);
    this.kalmanVariance = (1 - gain) * predictedVariance;

    return Math.max(0, Math.min(speedCapMps, this.kalmanSpeed));
  }

  private updateRollingWindow(
    timestampMs: number,
    dtSec: number,
    distM: number,
    kalmanSpeedMps: number,
  ): number {
    this.rollingWindow.push({ timestampMs, dtSec, distM, kalmanSpeedMps });

    const retainWindowSec = Math.max(this.rollingWindowSec, 15);
    const retainCutoffMs = timestampMs - retainWindowSec * 1000;
    while (this.rollingWindow.length > 1) {
      const oldest = this.rollingWindow[0];
      if (oldest && oldest.timestampMs < retainCutoffMs) {
        this.rollingWindow.shift();
      } else {
        break;
      }
    }

    // Exponentially weighted average of Kalman-filtered speed over the active rolling window
    const smoothCutoffMs = timestampMs - this.rollingWindowSec * 1000;
    const tauMs = Math.max(1000, (this.rollingWindowSec * 1000) / 2);
    let weightedSpeedSum = 0;
    let totalWeight = 0;

    for (const entry of this.rollingWindow) {
      if (entry.timestampMs < smoothCutoffMs) continue;
      const ageMs = Math.max(0, timestampMs - entry.timestampMs);
      const weight = entry.dtSec * Math.exp(-ageMs / tauMs);
      weightedSpeedSum += entry.kalmanSpeedMps * weight;
      totalWeight += weight;
    }

    if (totalWeight <= 0) {
      return kalmanSpeedMps;
    }
    return weightedSpeedSum / totalWeight;
  }

  private computeAlertPaceSecPerKm(
    timestampMs: number,
    fallbackPaceSecPerKm?: number,
  ): number | undefined {
    if (this.isPaused || this.rollingWindow.length === 0) {
      return fallbackPaceSecPerKm;
    }
    const cutoffMs = timestampMs - 15_000;
    let speedDtSum = 0;
    let dtSum = 0;
    for (const entry of this.rollingWindow) {
      if (entry.timestampMs <= cutoffMs) continue;
      const overlapSec = Math.max(
        0,
        Math.min(entry.dtSec, (entry.timestampMs - cutoffMs) / 1000),
      );
      if (overlapSec <= 0) continue;
      speedDtSum += entry.kalmanSpeedMps * overlapSec;
      dtSum += overlapSec;
    }
    if (dtSum < 8) {
      return fallbackPaceSecPerKm;
    }
    const avgSpeed = speedDtSum / dtSum;
    if (!Number.isFinite(avgSpeed) || avgSpeed <= 0.25) {
      return fallbackPaceSecPerKm;
    }
    return Math.round(1000 / avgSpeed);
  }

  private computeDisplayPace(exactPaceSecPerKm?: number): number | undefined {
    if (exactPaceSecPerKm === undefined || !Number.isFinite(exactPaceSecPerKm) || exactPaceSecPerKm <= 0) {
      this.lastDisplayPaceSecPerKm = undefined;
      return undefined;
    }

    if (this.displayRoundingSec === 5) {
      if (this.lastDisplayPaceSecPerKm === undefined) {
        const rounded = Math.round(exactPaceSecPerKm / 5) * 5;
        this.lastDisplayPaceSecPerKm = rounded;
        return rounded;
      }
      // Hysteresis band: hold current 5s bucket until exact pace crosses +/- 3.6s away
      const diff = exactPaceSecPerKm - this.lastDisplayPaceSecPerKm;
      if (Math.abs(diff) < 3.6) {
        return this.lastDisplayPaceSecPerKm;
      }
      const nextBucket = Math.round(exactPaceSecPerKm / 5) * 5;
      this.lastDisplayPaceSecPerKm = nextBucket;
      return nextBucket;
    }

    if (this.displayHysteresisSec <= 0 || this.lastDisplayPaceSecPerKm === undefined) {
      this.lastDisplayPaceSecPerKm = exactPaceSecPerKm;
      return exactPaceSecPerKm;
    }

    if (Math.abs(exactPaceSecPerKm - this.lastDisplayPaceSecPerKm) <= this.displayHysteresisSec) {
      return this.lastDisplayPaceSecPerKm;
    }

    this.lastDisplayPaceSecPerKm = exactPaceSecPerKm;
    return exactPaceSecPerKm;
  }

  private computeConfidence(accuracyM: number | undefined, hadOutlier: boolean): PaceConfidence {
    if (this.movingSec < 4 || this.cumDistanceM < 10) {
      return 'warming';
    }
    if (hadOutlier) {
      return 'medium';
    }
    if (accuracyM !== undefined) {
      if (accuracyM <= 10) return 'high';
      if (accuracyM <= 18) return 'medium';
      return 'low';
    }
    return 'high';
  }

  private getRoundedStrideM(): number | undefined {
    const stride = this.strideCalibrator.getStrideLengthM(this.lastCadenceSpm);
    return stride !== undefined ? Math.round(stride * 100) / 100 : undefined;
  }

  private fitOlsSlope(startIdx: number, endIdxExclusive: number): { slope: number; spanM: number } | null {
    const count = endIdxExclusive - startIdx;
    if (count < 6) return null;
    const spanM = this.cumDistanceM - this.elevationHistory[startIdx]!.cumDistanceM;
    if (spanM <= 1e-6) return null;
    let sumD = 0;
    let sumE = 0;
    for (let i = startIdx; i < endIdxExclusive; i++) {
      const pt = this.elevationHistory[i]!;
      sumD += pt.cumDistanceM;
      sumE += pt.elevationM;
    }
    const meanD = sumD / count;
    const meanE = sumE / count;
    let sDD = 0;
    let sDE = 0;
    for (let i = startIdx; i < endIdxExclusive; i++) {
      const pt = this.elevationHistory[i]!;
      const dd = pt.cumDistanceM - meanD;
      sDD += dd * dd;
      sDE += dd * (pt.elevationM - meanE);
    }
    if (sDD <= 1e-6) return null;
    return { slope: sDE / sDD, spanM };
  }

  private updateElevation(
    rawElevationM: number,
    isMoving: boolean,
    timestampMs?: number,
    altitudeSource?: 'native_gnss' | 'expo_fused',
  ): void {
    const isGpsElev = this.elevationSource === 'gps';
    if (
      isGpsElev &&
      altitudeSource !== undefined &&
      this.lastGpsAltSource !== undefined &&
      altitudeSource !== this.lastGpsAltSource
    ) {
      // Switching WGS84 ellipsoid <-> geoid altitude datum: re-anchor cleanly so datum offset adds 0 m climb
      this.smoothedElevationM = rawElevationM;
      this.elevationAnchorM = rawElevationM;
      this.elevationHistory = [];
      if (timestampMs !== undefined) {
        this.lastElevTimestampMs = timestampMs;
      }
      this.lastGpsAltSource = altitudeSource;
      return;
    }
    if (isGpsElev && altitudeSource !== undefined) {
      this.lastGpsAltSource = altitudeSource;
    }

    let elevationM = rawElevationM;
    if (isGpsElev) {
      if (this.smoothedElevationM === null) {
        this.smoothedElevationM = rawElevationM;
      } else if (isMoving) {
        const dtSec =
          timestampMs !== undefined && this.lastElevTimestampMs !== null
            ? clampNum((timestampMs - this.lastElevTimestampMs) / 1000, 0.25, 5)
            : 1;
        const alpha = 1 - Math.exp(-dtSec / 3.5);
        this.smoothedElevationM += alpha * (rawElevationM - this.smoothedElevationM);
      }
      if (timestampMs !== undefined) {
        this.lastElevTimestampMs = timestampMs;
      }
      elevationM = this.smoothedElevationM;
    }

    if (this.elevationAnchorM === null) {
      this.elevationAnchorM = elevationM;
    } else if (isMoving) {
      const delta = elevationM - this.elevationAnchorM;
      if (delta >= this.elevationDeadbandM) {
        this.elevationGainM += delta;
        this.elevationAnchorM = elevationM;
      } else if (delta <= -this.elevationDeadbandM) {
        this.elevationLossM += -delta;
        this.elevationAnchorM = elevationM;
      }
    }

    if (!isMoving) {
      return;
    }

    this.elevationHistory.push({
      cumDistanceM: this.cumDistanceM,
      elevationM,
    });

    // Keep roughly 2x effective grade window (and >= 180 m in GPS mode for dual-window 120 m gentle-slope detection)
    const effectiveGradeWindowM = isGpsElev
      ? Math.max(this.gradeWindowMeters, 50)
      : this.gradeWindowMeters;
    const verticalNoiseDeadbandM = isGpsElev ? 1.8 : 0.5;
    const minDistSpanM = isGpsElev ? 15 : 10;
    const maxSpanM = isGpsElev
      ? Math.max(effectiveGradeWindowM * 1.5, 180)
      : Math.max(effectiveGradeWindowM * 1.5, 40);
    while (this.elevationHistory.length > 2) {
      const first = this.elevationHistory[0];
      const second = this.elevationHistory[1];
      if (
        first &&
        second &&
        this.cumDistanceM - second.cumDistanceM >= (isGpsElev ? 120 : effectiveGradeWindowM) &&
        this.cumDistanceM - first.cumDistanceM > maxSpanM
      ) {
        this.elevationHistory.shift();
      } else {
        break;
      }
    }

    // Find short-window reference index (>= effectiveGradeWindowM behind, or oldest)
    let refIdx = 0;
    for (let i = this.elevationHistory.length - 2; i >= 0; i--) {
      const candidate = this.elevationHistory[i];
      if (candidate && this.cumDistanceM - candidate.cumDistanceM >= effectiveGradeWindowM) {
        refIdx = i;
        break;
      }
    }

    const refPoint = this.elevationHistory[refIdx];
    if (refPoint) {
      const winCount = this.elevationHistory.length - refIdx;
      const fullSpanM = this.cumDistanceM - refPoint.cumDistanceM;
      let slope: number | null = null;
      let fittedRiseM = elevationM - refPoint.elevationM;

      // In GPS-only mode, fit an OLS linear slope over the short 50 m window (steep climbs)
      // and fall back to a longer 120 m window (2.6 m deadband) to catch sustained 3% gentle climbs.
      if (isGpsElev && winCount >= 6) {
        const shortFit = this.fitOlsSlope(refIdx, this.elevationHistory.length);
        if (shortFit !== null) {
          slope = shortFit.slope;
          fittedRiseM = shortFit.slope * shortFit.spanM;
        }
      } else if (fullSpanM > 1e-6) {
        slope = (elevationM - refPoint.elevationM) / fullSpanM;
      }

      if (slope !== null && fullSpanM >= minDistSpanM) {
        let rawGradePct =
          Math.abs(fittedRiseM) <= verticalNoiseDeadbandM
            ? 0
            : clampNum(slope * 100, -45, 45);

        if (isGpsElev && rawGradePct === 0) {
          const totalHistSpanM = this.cumDistanceM - this.elevationHistory[0]!.cumDistanceM;
          if (totalHistSpanM >= 110) {
            let longRefIdx = 0;
            for (let i = this.elevationHistory.length - 2; i >= 0; i--) {
              const candidate = this.elevationHistory[i];
              if (candidate && this.cumDistanceM - candidate.cumDistanceM >= 120) {
                longRefIdx = i;
                break;
              }
            }
            const longFit = this.fitOlsSlope(longRefIdx, this.elevationHistory.length);
            if (longFit !== null && Math.abs(longFit.slope * longFit.spanM) > 2.6) {
              rawGradePct = clampNum(longFit.slope * 100, -45, 45);
            }
          }
        }

        if (!this.gradeInitialized) {
          this.gradePercent = rawGradePct;
          this.gradeInitialized = true;
        } else {
          const alpha = rawGradePct === 0 ? 0.5 : 0.35;
          this.gradePercent = this.gradePercent * (1 - alpha) + rawGradePct * alpha;
          if (rawGradePct === 0 && Math.abs(this.gradePercent) < 0.25) {
            this.gradePercent = 0;
          }
        }
      }
    }
  }

  private recordTrackPoint(
    sample: GpsSample,
    lat: number,
    lon: number,
    cumDistanceM: number,
    smoothedPaceSecPerKm?: number,
  ): TrackPoint {
    const tp: TrackPoint = {
      seq: this.seq++,
      timestampMs: sample.timestampMs,
      lat,
      lon,
      elevationM: sample.elevationM,
      accuracyM: sample.accuracyM,
      cumDistanceM: Math.round(cumDistanceM * 100) / 100,
      isPaused: this.isPaused,
      smoothedPaceSecPerKm,
      hrBpm: sample.hrBpm,
      cadenceSpm: sample.cadenceSpm && sample.cadenceSpm > 0 ? Math.round(sample.cadenceSpm) : undefined,
      stepIndex: sample.stepIndex,
    };
    this.trackpoints.push(tp);
    return tp;
  }

  private buildRejectedUpdate(
    reason: GpsRejectReason,
    instantSpeedMps: number,
  ): GpsSmootherUpdate {
    const smoothedPaceSecPerKm =
      !this.isPaused && this.smoothedSpeedMps > 0.25
        ? Math.round(1000 / this.smoothedSpeedMps)
        : undefined;

    return {
      accepted: false,
      rejectReason: reason,
      isPaused: this.isPaused,
      elapsedSec: Math.round(this.elapsedSec * 100) / 100,
      movingSec: Math.round(this.movingSec * 100) / 100,
      cumDistanceM: Math.round(this.cumDistanceM * 100) / 100,
      deltaDistanceM: 0,
      instantSpeedMps,
      smoothedSpeedMps: this.smoothedSpeedMps,
      smoothedPaceSecPerKm,
      displayPaceSecPerKm: this.lastDisplayPaceSecPerKm ?? smoothedPaceSecPerKm,
      paceConfidence: this.paceConfidence,
      velocitySource: this.velocitySource,
      liveCadenceSpm:
        this.lastCadenceSpm && this.lastCadenceSpm > 0 ? Math.round(this.lastCadenceSpm) : undefined,
      calibratedStrideLengthM: this.getRoundedStrideM(),
      gradePercent: Math.round(this.gradePercent * 10) / 10,
      elevationGainM: Math.round(this.elevationGainM * 10) / 10,
      elevationLossM: Math.round(this.elevationLossM * 10) / 10,
    };
  }
}
