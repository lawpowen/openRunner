import type { TrackPoint } from '../types';

const EARTH_RADIUS_METERS = 6371000;
const DEG_TO_RAD = Math.PI / 180;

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
  hrBpm?: number;
  cadenceSpm?: number;
  stepIndex?: number;
}

export interface PaceSmootherConfig {
  /** Reject GPS samples with horizontal accuracy worse than this (meters). Default: 25 */
  maxAccuracyM?: number;
  /** Reject/clamp instantaneous speed spikes above this threshold (m/s). Default: 7.2 (~2:19/km) */
  maxSpeedMps?: number;
  /** Rolling velocity window duration in seconds. Default: 10 */
  rollingWindowSec?: number;
  /** 1D Kalman process noise (m^2/s^2 per second). Default: 0.12 */
  kalmanProcessNoise?: number;
  /** 1D Kalman measurement noise (m^2/s^2). Default: 1.0 */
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
  smoothedPaceSecPerKm?: number;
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

/**
 * Pure-TS live GPS signal filter (sports-watch sensor fusion pipeline):
 * - Rejects inaccurate fixes (accuracyM > maxAccuracyM), OS micro-bursts (< 0.35s), and spikes (> 7.2 m/s)
 * - Fuses GNSS hardware Doppler velocity (speedMps) with Haversine position speed and clamps multipath jumps
 * - Applies a 5-sample Hampel/median pre-filter + acceleration slew-rate cap (1.2 m/s^2) + 1D Kalman filter
 *   + 10-second exponentially weighted rolling window
 * - Tracks configurable Auto-Pause (speed < 0.7 m/s sustained for 3s) separating elapsedSec vs movingSec
 * - Tracks smoothed elevation grade (%) and hysteresis-deadband elevation gain/loss (2m)
 */
export class GpsPaceSmoother {
  private readonly maxAccuracyM: number;
  private readonly maxSpeedMps: number;
  private readonly rollingWindowSec: number;
  private readonly kalmanQ: number;
  private readonly kalmanR: number;
  private readonly maxAccelMps2: number;
  private readonly minDeltaSec: number;
  private autoPauseEnabled: boolean;
  private readonly autoPauseSpeedMps: number;
  private readonly autoPauseSustainedSec: number;
  private readonly elevationDeadbandM: number;
  private readonly gradeWindowMeters: number;

  private startTimestampMs: number | null = null;
  private lastAccepted: GpsSample | null = null;
  private seq = 0;
  private rejectedCount = 0;

  private elapsedSec = 0;
  private movingSec = 0;
  private cumDistanceM = 0;

  // Auto-pause & manual-pause bridge state
  private isPaused = false;
  private lowSpeedAccumSec = 0;
  private reanchorOnNextFix = false;

  // GNSS Doppler trust tracker (prevents chips that always output speed=0 from stalling pace)
  private hasSeenPositiveDoppler = false;

  // 5-sample running median pre-filter for spike immunity
  private recentMeasuredSpeeds: number[] = [];

  // 1D Kalman velocity filter state
  private kalmanInitialized = false;
  private kalmanSpeed = 0;
  private kalmanVariance = 1;

  // 15-second active rolling window
  private rollingWindow: RollingSpeedEntry[] = [];
  private smoothedSpeedMps = 0;

  // Elevation & grade tracking
  private elevationAnchorM: number | null = null;
  private elevationGainM = 0;
  private elevationLossM = 0;
  private elevationHistory: ElevationPoint[] = [];
  private gradeInitialized = false;
  private gradePercent = 0;

  private trackpoints: TrackPoint[] = [];

  constructor(config: PaceSmootherConfig = {}) {
    this.maxAccuracyM = config.maxAccuracyM ?? 25;
    this.maxSpeedMps = config.maxSpeedMps ?? 7.2;
    this.rollingWindowSec = config.rollingWindowSec ?? 10;
    this.kalmanQ = config.kalmanProcessNoise ?? 0.12;
    this.kalmanR = config.kalmanMeasurementNoise ?? 1.0;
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

  /**
   * Call when the runner manually resumes after a manual pause so the first post-resume fix
   * re-anchors position cleanly instead of bridging any movement or GPS drift while paused.
   */
  public notifyManualResume(): void {
    this.rollingWindow = [];
    this.recentMeasuredSpeeds = [];
    this.kalmanInitialized = false;
    this.smoothedSpeedMps = 0;
    this.lowSpeedAccumSec = 0;
    this.isPaused = false;
    if (this.lastAccepted !== null) {
      this.reanchorOnNextFix = true;
    }
  }

  public addSample(sample: GpsSample): GpsSmootherUpdate {
    if (sample.accuracyM !== undefined && sample.accuracyM > this.maxAccuracyM) {
      this.rejectedCount++;
      return this.buildRejectedUpdate('poor_accuracy', 0);
    }

    // First accepted GPS fix
    if (this.lastAccepted === null || this.startTimestampMs === null) {
      this.startTimestampMs = sample.timestampMs;
      this.lastAccepted = sample;
      if (
        typeof sample.speedMps === 'number' &&
        Number.isFinite(sample.speedMps) &&
        sample.speedMps > 0.25 &&
        sample.speedMps <= this.maxSpeedMps
      ) {
        this.hasSeenPositiveDoppler = true;
      }

      if (sample.elevationM !== undefined && Number.isFinite(sample.elevationM)) {
        this.elevationAnchorM = sample.elevationM;
        this.elevationHistory.push({
          cumDistanceM: 0,
          elevationM: sample.elevationM,
        });
      }

      const tp = this.recordTrackPoint(sample, 0, undefined);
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
        gradePercent: 0,
        elevationGainM: 0,
        elevationLossM: 0,
        trackPoint: tp,
      };
    }

    const dtSec = (sample.timestampMs - this.lastAccepted.timestampMs) / 1000;
    if (dtSec <= 0 || dtSec < this.minDeltaSec) {
      this.rejectedCount++;
      return this.buildRejectedUpdate('non_monotonic_time', 0);
    }

    // Re-anchor cleanly on first fix after a manual pause so paused drift/walking isn't added
    if (this.reanchorOnNextFix) {
      this.reanchorOnNextFix = false;
      this.elapsedSec = (sample.timestampMs - this.startTimestampMs) / 1000;
      this.lastAccepted = sample;
      const tp = this.recordTrackPoint(sample, this.cumDistanceM, undefined);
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
        gradePercent: Math.round(this.gradePercent * 10) / 10,
        elevationGainM: Math.round(this.elevationGainM * 10) / 10,
        elevationLossM: Math.round(this.elevationLossM * 10) / 10,
        trackPoint: tp,
      };
    }

    const rawDistM = haversineMeters(
      this.lastAccepted.lat,
      this.lastAccepted.lon,
      sample.lat,
      sample.lon,
    );
    const posSpeedMps = rawDistM / dtSec;

    // Sensor fusion: blend hardware GNSS Doppler speed with Haversine position speed when available
    const rawDoppler =
      typeof sample.speedMps === 'number' &&
      Number.isFinite(sample.speedMps) &&
      sample.speedMps >= 0 &&
      sample.speedMps <= this.maxSpeedMps
        ? sample.speedMps
        : undefined;

    if (rawDoppler !== undefined && rawDoppler > 0.25) {
      this.hasSeenPositiveDoppler = true;
    }

    const hasTrustedDoppler =
      rawDoppler !== undefined &&
      (rawDoppler > 0.05 ||
        this.hasSeenPositiveDoppler ||
        posSpeedMps < 1.2 ||
        posSpeedMps > this.maxSpeedMps);

    let measuredSpeedMps: number;
    let effectiveDistM = rawDistM;

    if (hasTrustedDoppler) {
      const dopplerSpeed = rawDoppler!;
      if (posSpeedMps > this.maxSpeedMps || posSpeedMps > dopplerSpeed + 1.8) {
        // Multipath coordinate bounce while Doppler velocity is steady:
        // trust Doppler for pace AND cap distance delta to physically plausible travel.
        measuredSpeedMps = dopplerSpeed;
        const plausibleSpeed = Math.max(
          dopplerSpeed,
          this.kalmanInitialized ? this.kalmanSpeed : dopplerSpeed,
          0.4,
        );
        effectiveDistM = Math.min(rawDistM, plausibleSpeed * dtSec * 1.35);
      } else {
        measuredSpeedMps = 0.7 * dopplerSpeed + 0.3 * posSpeedMps;
      }
    } else {
      if (posSpeedMps > this.maxSpeedMps) {
        this.rejectedCount++;
        return this.buildRejectedUpdate('speed_spike', posSpeedMps);
      }
      measuredSpeedMps = posSpeedMps;
    }

    // Sample is accepted
    this.elapsedSec = (sample.timestampMs - this.startTimestampMs) / 1000;
    const wasPaused = this.isPaused;

    // Auto-pause state machine (uses fused speed so stationary GPS wander cannot break auto-pause)
    if (this.autoPauseEnabled) {
      if (measuredSpeedMps < this.autoPauseSpeedMps) {
        this.lowSpeedAccumSec += dtSec;
        if (!this.isPaused && this.lowSpeedAccumSec >= this.autoPauseSustainedSec - 1e-9) {
          this.isPaused = true;
        }
      } else {
        this.lowSpeedAccumSec = 0;
        this.isPaused = false;
      }
    } else {
      this.lowSpeedAccumSec = 0;
      this.isPaused = false;
    }

    let deltaDistanceM = 0;
    if (!this.isPaused) {
      this.movingSec += dtSec;
      deltaDistanceM = effectiveDistM;
      this.cumDistanceM += deltaDistanceM;

      // Reset filter cleanly when resuming from auto-pause so paused stillness does not drag pace
      if (wasPaused) {
        this.rollingWindow = [];
        this.recentMeasuredSpeeds = [];
        this.kalmanInitialized = false;
      }

      const medianSpeedMps = this.updateMedianSpeed(measuredSpeedMps);
      const kalmanSpeedMps = this.updateKalmanSpeed(medianSpeedMps, dtSec, sample.accuracyM);
      this.smoothedSpeedMps = Math.min(
        this.maxSpeedMps,
        Math.max(
          0,
          this.updateRollingWindow(sample.timestampMs, dtSec, deltaDistanceM, kalmanSpeedMps),
        ),
      );
    } else {
      this.smoothedSpeedMps = 0;
    }

    // Elevation gain/loss + grade update (only when not paused to avoid drift while stopped)
    if (sample.elevationM !== undefined && Number.isFinite(sample.elevationM)) {
      this.updateElevation(sample.elevationM, !this.isPaused);
    }

    this.lastAccepted = sample;

    const smoothedPaceSecPerKm =
      !this.isPaused && this.smoothedSpeedMps > 0.25
        ? Math.round(1000 / this.smoothedSpeedMps)
        : undefined;

    const tp = this.recordTrackPoint(sample, this.cumDistanceM, smoothedPaceSecPerKm);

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
      gradePercent: Math.round(this.gradePercent * 10) / 10,
      elevationGainM: Math.round(this.elevationGainM * 10) / 10,
      elevationLossM: Math.round(this.elevationLossM * 10) / 10,
      trackPoint: tp,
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
    this.seq = 0;
    this.rejectedCount = 0;
    this.elapsedSec = 0;
    this.movingSec = 0;
    this.cumDistanceM = 0;
    this.isPaused = false;
    this.lowSpeedAccumSec = 0;
    this.reanchorOnNextFix = false;
    this.hasSeenPositiveDoppler = false;
    this.recentMeasuredSpeeds = [];
    this.kalmanInitialized = false;
    this.kalmanSpeed = 0;
    this.kalmanVariance = 1;
    this.rollingWindow = [];
    this.smoothedSpeedMps = 0;
    this.elevationAnchorM = null;
    this.elevationGainM = 0;
    this.elevationLossM = 0;
    this.elevationHistory = [];
    this.gradeInitialized = false;
    this.gradePercent = 0;
    this.trackpoints = [];
  }

  private updateMedianSpeed(measuredSpeedMps: number): number {
    this.recentMeasuredSpeeds.push(measuredSpeedMps);
    if (this.recentMeasuredSpeeds.length > 5) {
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
  ): number {
    const boundedInitial = Math.max(0, Math.min(this.maxSpeedMps, measuredSpeedMps));
    if (!this.kalmanInitialized) {
      this.kalmanSpeed = boundedInitial;
      this.kalmanVariance = this.kalmanR * 2;
      this.kalmanInitialized = true;
      return this.kalmanSpeed;
    }

    // Physical acceleration slew-rate limiter (prevents impossible 1-second pace jumps)
    const maxDelta = this.maxAccelMps2 * Math.max(0.5, dtSec);
    const clampedMeasurement = Math.max(
      0,
      Math.min(
        this.maxSpeedMps,
        Math.max(
          this.kalmanSpeed - maxDelta,
          Math.min(this.kalmanSpeed + maxDelta, measuredSpeedMps),
        ),
      ),
    );

    // Predict
    const predictedVariance = this.kalmanVariance + this.kalmanQ * dtSec;

    // Measurement noise scales gently with horizontal GPS accuracy
    const accuracyScale =
      accuracyM !== undefined && accuracyM > 5 ? Math.min(4, (accuracyM / 5) * (accuracyM / 5)) : 1;
    const measurementR = this.kalmanR * accuracyScale;

    // Update
    const gain = predictedVariance / (predictedVariance + measurementR);
    this.kalmanSpeed = this.kalmanSpeed + gain * (clampedMeasurement - this.kalmanSpeed);
    this.kalmanVariance = (1 - gain) * predictedVariance;

    return Math.max(0, Math.min(this.maxSpeedMps, this.kalmanSpeed));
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
    cumDistanceM: number,
    smoothedPaceSecPerKm?: number,
  ): TrackPoint {
    const tp: TrackPoint = {
      seq: this.seq++,
      timestampMs: sample.timestampMs,
      lat: sample.lat,
      lon: sample.lon,
      elevationM: sample.elevationM,
      accuracyM: sample.accuracyM,
      cumDistanceM: Math.round(cumDistanceM * 100) / 100,
      isPaused: this.isPaused,
      smoothedPaceSecPerKm,
      hrBpm: sample.hrBpm,
      cadenceSpm: sample.cadenceSpm,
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
      gradePercent: Math.round(this.gradePercent * 10) / 10,
      elevationGainM: Math.round(this.elevationGainM * 10) / 10,
      elevationLossM: Math.round(this.elevationLossM * 10) / 10,
    };
  }
}
