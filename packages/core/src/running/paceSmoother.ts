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
    rollingWindowSec: 14,
    kalmanQ: 0.06,
    kalmanR: 1.4,
    medianWindowSize: 5,
    displayHysteresisSec: 2,
  },
  balanced: {
    rollingWindowSec: 10,
    kalmanQ: 0.12,
    kalmanR: 1.0,
    medianWindowSize: 5,
    displayHysteresisSec: 1,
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

/**
 * Online self-calibrating cadence -> stride-length model (5 cadence bands).
 * Learns the individual runner's biomechanics while GNSS confidence is high,
 * then cross-validates GPS spikes and bridges tunnels/underpasses cleanly.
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

  private getBinIndex(cadenceSpm: number): number {
    if (cadenceSpm < 155) return 0;
    if (cadenceSpm < 165) return 1;
    if (cadenceSpm < 175) return 2;
    if (cadenceSpm < 185) return 3;
    return 4;
  }

  public observe(gnssSpeedMps: number, cadenceSpm: number): void {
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
  }

  public isCalibrated(): boolean {
    return this.totalSamples >= 6;
  }

  public getStrideLengthM(cadenceSpm?: number): number | undefined {
    if (!this.isCalibrated()) return undefined;
    if (cadenceSpm === undefined || cadenceSpm < 100) {
      return this.globalStrideM;
    }
    const idx = this.getBinIndex(cadenceSpm);
    const bin = this.bins[idx]!;
    if (bin.count >= 2) {
      return bin.strideM;
    }
    // Smooth linear interpolation from nearest calibrated bin or global stride
    return this.globalStrideM;
  }

  public predictSpeedMps(cadenceSpm: number): number | undefined {
    if (!this.isCalibrated() || cadenceSpm < 100 || cadenceSpm > 235) {
      return undefined;
    }
    const stride = this.getStrideLengthM(cadenceSpm);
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
  private elevationGainM = 0;
  private elevationLossM = 0;
  private elevationHistory: ElevationPoint[] = [];
  private gradeInitialized = false;
  private gradePercent = 0;

  private trackpoints: TrackPoint[] = [];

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
    this.lowSpeedAccumSec = 0;
    this.isPaused = false;
    this.imuBridgeActiveSec = 0;
    this.coastedDistM = 0;
    this.coastActiveSec = 0;
    this.distanceDebtM = 0;
    this.coherentHighSpeedStreak = 0;
    this.paceConfidence = 'warming';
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

      if (sample.elevationM !== undefined && Number.isFinite(sample.elevationM)) {
        this.elevationAnchorM = sample.elevationM;
        this.elevationHistory.push({
          cumDistanceM: 0,
          elevationM: sample.elevationM,
        });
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
    const gpsDtSec = (sample.timestampMs - this.lastAccepted.timestampMs) / 1000;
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
      this.reanchorEnuPosition(sample.lat, sample.lon, sample.accuracyM);
    }

    const rawDistM = returningFromTunnelBridge
      ? 0
      : haversineMeters(this.lastAccepted.lat, this.lastAccepted.lon, sample.lat, sample.lon);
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

    const hasTrustedDoppler =
      rawDoppler !== undefined &&
      (rawDoppler > 0.05 ||
        this.hasSeenPositiveDoppler ||
        rawPosSpeedMps < 1.2 ||
        rawPosSpeedMps > activeMaxSpeedMps);

    // Reject unassisted raw position teleport spikes before updating ENU state
    if (!hasTrustedDoppler && rawPosSpeedMps > activeMaxSpeedMps) {
      this.rejectedCount++;
      return this.buildRejectedUpdate('speed_spike', rawPosSpeedMps);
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
      : this.stepEnuKalman(
          sample.lat,
          sample.lon,
          gpsDtSec,
          sample.accuracyM,
          rawDistM,
          activeMaxSpeedMps,
        );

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

    const cleanPosSpeedMps = returningFromTunnelBridge
      ? this.kalmanSpeed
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
    const gnssHighQuality =
      (sample.accuracyM ?? 6) <= 12 &&
      !multipathDetected &&
      enuUpdate.zScore < 1.8 &&
      gnssSpeedMps >= 1.4 &&
      gnssSpeedMps <= this.maxSpeedMps &&
      (!hasTrustedDoppler || Math.abs(enuUpdate.kalmanPosSpeedMps - rawDoppler!) <= 0.75);

    if (gnssHighQuality && activeCadence !== undefined && activeCadence >= 120) {
      this.strideCalibrator.observe(gnssSpeedMps, activeCadence);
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
    } else if (activeCadence !== undefined && activeCadence >= 115) {
      const imuSpeed = this.strideCalibrator.predictSpeedMps(activeCadence);
      if (imuSpeed !== undefined) {
        source = 'gnss_imu_fusion';

        // Rule B: GPS Lie Detector — reject impossible GPS pace spike contradicted by steady IMU cadence!
        if (gnssSpeedMps > imuSpeed * 1.42 && gnssSpeedMps - imuSpeed > 0.85) {
          imuDisagreement = true;
          measuredSpeedMps = 0.8 * imuSpeed + 0.2 * Math.min(gnssSpeedMps, imuSpeed * 1.35);
          effectiveDistM = Math.min(effectiveDistM, imuSpeed * gpsDtSec * 1.18);
        } else if (gnssSpeedMps < imuSpeed * 0.52 && imuSpeed - gnssSpeedMps > 0.9 && (sample.accuracyM ?? 8) > 12) {
          // Poor GPS canopy drag while runner is still striding cleanly
          imuDisagreement = true;
          measuredSpeedMps = 0.7 * imuSpeed + 0.3 * gnssSpeedMps;
        } else {
          // Normal tight GNSS + IMU synergy (ultra-calm + instant micro-response)
          const imuWeight = (sample.accuracyM ?? 6) > 12 ? 0.45 : 0.28;
          measuredSpeedMps = (1 - imuWeight) * gnssSpeedMps + imuWeight * imuSpeed;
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
      }
    }

    // Zero micro-wander when essentially stationary
    if (measuredSpeedMps < 0.45 && effectiveDistM < 0.35) {
      effectiveDistM = 0;
    }

    // 5. Advance Timeline & Auto-Pause State Machine
    // Use lag-free instantaneous indicator for auto-pause so 2D Kalman momentum never delays red-light pause
    const autoPauseSpeedCheck =
      sample.isStepping === false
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
        coherentHighSpeedActive ? Math.max(this.maxAccelMps2, 3.0) : undefined,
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
    if (sample.elevationM !== undefined && Number.isFinite(sample.elevationM)) {
      this.updateElevation(sample.elevationM, !this.isPaused);
    }

    this.lastAccepted = sample;
    this.lastTimelineMs = Math.max(this.lastTimelineMs ?? 0, sample.timestampMs);
    this.velocitySource = this.isPaused ? 'none' : source;
    this.paceConfidence = this.computeConfidence(sample.accuracyM, multipathDetected || imuDisagreement);

    const smoothedPaceSecPerKm =
      !this.isPaused && this.smoothedSpeedMps > 0.25
        ? Math.round(1000 / this.smoothedSpeedMps)
        : undefined;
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

    const imuSpeed = this.strideCalibrator.predictSpeedMps(cadenceSpm);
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
      return this.addImuDeadReckoningTick(options.timestampMs, cadence, true);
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
    this.elevationGainM = 0;
    this.elevationLossM = 0;
    this.elevationHistory = [];
    this.gradeInitialized = false;
    this.gradePercent = 0;
    this.trackpoints = [];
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
    return {
      east: (lon - oLon) * this.metersPerDegLon,
      north: (lat - oLat) * METERS_PER_DEG_LAT,
    };
  }

  private enuToLatLon(east: number, north: number): { lat: number; lon: number } {
    if (this.originLat === null || this.originLon === null) {
      return { lat: 0, lon: 0 };
    }
    return {
      lat: Number((this.originLat + north / METERS_PER_DEG_LAT).toFixed(7)),
      lon: Number((this.originLon + east / this.metersPerDegLon).toFixed(7)),
    };
  }

  /**
   * 2D Constant-Velocity ENU Kalman position update with Huber/Mahalanobis outlier gating.
   */
  private stepEnuKalman(
    lat: number,
    lon: number,
    dtSec: number,
    accuracyM: number | undefined,
    rawDistM: number,
    speedCapMps = this.maxSpeedMps,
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

    // Predict 2D constant-velocity state
    const predEast = prevEast + this.kfVEast * dtSec;
    const predNorth = prevNorth + this.kfVNorth * dtSec;
    const qAccelVar = 2.2; // m^2/s^4 lateral/longitudinal maneuver noise (supports corners & tracks)
    const predPosVar = this.kfPosVar + this.kfVelVar * dtSec * dtSec + 0.25 * qAccelVar * dtSec * dtSec * dtSec * dtSec;
    const predVelVar = this.kfVelVar + qAccelVar * dtSec * dtSec;

    // Innovation & Mahalanobis outlier score
    const innovE = rawEast - predEast;
    const innovN = rawNorth - predNorth;
    const innovDist = Math.hypot(innovE, innovN);

    const sigmaPos =
      accuracyM !== undefined && accuracyM > this.softAccuracyM
        ? Math.max(2.0, accuracyM * 0.65)
        : Math.max(2.0, (accuracyM ?? 6) * 0.55);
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

    const kPos = predPosVar / (predPosVar + effectiveR);
    const kVel = Math.min(0.6, (kPos / Math.max(0.5, dtSec)) * 0.9) * velOutlierDamp;

    this.kfEast = predEast + kPos * innovE;
    this.kfNorth = predNorth + kPos * innovN;
    this.kfVEast = this.kfVEast + kVel * innovE;
    this.kfVNorth = this.kfVNorth + kVel * innovN;

    // Clamp 2D velocity magnitude to active physical speed cap
    const vMag = Math.hypot(this.kfVEast, this.kfVNorth);
    if (vMag > speedCapMps) {
      const scale = speedCapMps / vMag;
      this.kfVEast *= scale;
      this.kfVNorth *= scale;
    }

    this.kfPosVar = Math.max(1.0, (1 - kPos) * predPosVar);
    this.kfVelVar = Math.max(0.65, (1 - kVel * 0.4) * predVelVar);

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

    const cutoffMs = timestampMs - this.rollingWindowSec * 1000;
    while (this.rollingWindow.length > 1) {
      const oldest = this.rollingWindow[0];
      if (oldest && oldest.timestampMs < cutoffMs) {
        this.rollingWindow.shift();
      } else {
        break;
      }
    }

    // Exponentially weighted average of Kalman-filtered speed over the rolling window
    const tauMs = Math.max(1000, (this.rollingWindowSec * 1000) / 2);
    let weightedSpeedSum = 0;
    let totalWeight = 0;

    for (const entry of this.rollingWindow) {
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

  private updateElevation(elevationM: number, isMoving: boolean): void {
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

    // Keep roughly 2x gradeWindowMeters of history, trimming older points beyond that
    const maxSpanM = Math.max(this.gradeWindowMeters * 1.5, 40);
    while (this.elevationHistory.length > 2) {
      const first = this.elevationHistory[0];
      const second = this.elevationHistory[1];
      if (
        first &&
        second &&
        this.cumDistanceM - second.cumDistanceM >= this.gradeWindowMeters &&
        this.cumDistanceM - first.cumDistanceM > maxSpanM
      ) {
        this.elevationHistory.shift();
      } else {
        break;
      }
    }

    // Find reference point at least gradeWindowMeters behind (or oldest if span >= 10m)
    let refPoint = this.elevationHistory[0];
    for (let i = this.elevationHistory.length - 2; i >= 0; i--) {
      const candidate = this.elevationHistory[i];
      if (candidate && this.cumDistanceM - candidate.cumDistanceM >= this.gradeWindowMeters) {
        refPoint = candidate;
        break;
      }
    }

    if (refPoint) {
      const distSpanM = this.cumDistanceM - refPoint.cumDistanceM;
      if (distSpanM >= 10) {
        const rawGradePct = Math.max(
          -45,
          Math.min(45, ((elevationM - refPoint.elevationM) / distSpanM) * 100),
        );
        if (!this.gradeInitialized) {
          this.gradePercent = rawGradePct;
          this.gradeInitialized = true;
        } else {
          const alpha = 0.35;
          this.gradePercent = this.gradePercent * (1 - alpha) + rawGradePct * alpha;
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
