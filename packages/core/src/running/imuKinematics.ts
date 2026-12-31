/**
 * Orientation-invariant rear-waistband IMU kinematics processor (pure TS, zero deps).
 *
 * Mirrors the Android Kotlin 50 Hz -> 1 Hz pipeline so the exact same math can be verified in Vitest:
 * - Quaternion (ROTATION_VECTOR / GAME_ROTATION_VECTOR) -> world Up expressed in the body frame
 *   (AOSP SensorManager.getRotationMatrixFromVector R[6..8]).
 * - Accelerometer-only gravity fallback (0.25 Hz LPF on the 3D vector BEFORE normalizing) with
 *   turn-aware gravity freeze so centripetal v^2/r acceleration cannot tilt the Up estimate.
 * - Vertical net acceleration a_v = dot(a_body, upHat) - g, 4th-order (2x biquad) 1.3-3.8 Hz bandpass,
 *   235 ms refractory adaptive-threshold peak detector -> cadence, stepping state, vertical oscillation.
 * - Horizontal CCW-positive ENU yaw rate omega_yaw = +dot(gyro, upHat) with stride-cycle (0.7 s)
 *   moving-average suppression of the ~1.43 Hz pelvic yaw oscillation, integrated per 1 s window.
 * - Optional barometer -> hypsometric relative altitude.
 */

export const STANDARD_GRAVITY_MPS2 = 9.80665;

export interface ImuRawSample {
  timestampMs: number;
  /** Raw accelerometer (including gravity) in body frame, m/s^2 */
  ax: number;
  ay: number;
  az: number;
  /** Optional gyroscope in body frame, rad/s */
  gx?: number;
  gy?: number;
  gz?: number;
  /** Optional body->world rotation quaternion (Android rotation vector) */
  qx?: number;
  qy?: number;
  qz?: number;
  qw?: number;
  /** Optional barometric pressure in hPa */
  pressureHpa?: number;
}

export type CarryModeHint = 'pelvis_pocket' | 'arm_or_hand' | 'unknown';

export interface ImuKinematicsWindow {
  windowStartMs: number;
  windowEndMs: number;
  sampleCount: number;
  cadenceSpm: number;
  isStepping: boolean;
  verticalOscillationRmsG: number;
  /** Signed CCW-positive ENU heading change accumulated during this window (rad) */
  deltaHeadingRad: number;
  /** Stride-smoothed CCW-positive ENU yaw rate (rad/s) */
  yawRateRadPerSec: number;
  /** 0..1 confidence in the gyro heading signal */
  gyroConfidence: number;
  carryModeHint: CarryModeHint;
  baroRelativeAltM?: number;
  /** Unit world-Up vector expressed in the body frame */
  upHatBody: [number, number, number];
}

type Vec3 = [number, number, number];

const MIN_DT_SEC = 0.005;
const MAX_DT_SEC = 0.08;
const GAP_RESET_MS = 250;
const BANDPASS_LOW_HZ = 1.3;
const BANDPASS_HIGH_HZ = 3.8;
const REFRACTORY_MS = 235;
const PEAK_FLOOR_MPS2 = 0.55;
const PEAK_RELATIVE_THRESHOLD = 0.45;
const PEAK_ENVELOPE_TAU_SEC = 3;
const OSC_WINDOW_MS = 1500;
const STEP_RECENT_MS = 4500;
const STEP_STALE_MS = 3200;
const MAX_STEP_INTERVAL_MS = 1200;
const YAW_SMOOTH_WINDOW_MS = 700;
const GRAVITY_LPF_HZ = 0.25;
const TURN_FREEZE_YAW_RATE = 0.12;
const TURN_FREEZE_ALPHA_SCALE = 0.05;
const BARO_LPF_HZ = 0.1;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function norm3(v: Vec3): number {
  return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * World Up (ENU +Z) expressed in the body frame from a body->world rotation quaternion.
 * Equals the third row of the AOSP SensorManager rotation matrix (R[6], R[7], R[8]).
 * When qw is omitted (Android rotation vector values[0..2]) it is reconstructed as
 * sqrt(max(0, 1 - qx^2 - qy^2 - qz^2)).
 */
export function quaternionToUpBody(qx: number, qy: number, qz: number, qw?: number): Vec3 {
  let w = isFiniteNumber(qw) ? qw : Math.sqrt(Math.max(0, 1 - qx * qx - qy * qy - qz * qz));
  let x = qx;
  let y = qy;
  let z = qz;
  const n = Math.sqrt(x * x + y * y + z * z + w * w);
  if (!(n > 1e-9)) {
    return [0, 0, 1];
  }
  x /= n;
  y /= n;
  z /= n;
  w /= n;
  const up: Vec3 = [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
  const un = norm3(up);
  return un > 1e-9 ? [up[0] / un, up[1] / un, up[2] / un] : [0, 0, 1];
}

/**
 * Rotates a body-frame vector into a gravity-levelled frame using the minimal rotation that maps
 * `upHat` onto +Z (Rodrigues). Result[2] is the exact vertical component dot(v, upHat); result[0..1]
 * are the horizontal components (in a levelled frame whose yaw is arbitrary but stable for a fixed
 * device orientation).
 */
export function rotateBodyVector(v: Vec3, upHat: Vec3): Vec3 {
  const un = norm3(upHat);
  if (!(un > 1e-9)) {
    return [v[0], v[1], v[2]];
  }
  const u: Vec3 = [upHat[0] / un, upHat[1] / un, upHat[2] / un];
  // Axis k = u x z, cos = u . z
  const kx = u[1];
  const ky = -u[0];
  const c = u[2];
  const s = Math.sqrt(kx * kx + ky * ky);
  if (s < 1e-9) {
    // Already aligned (c ~ 1) or exactly inverted (c ~ -1: rotate 180 deg around X)
    return c >= 0 ? [v[0], v[1], v[2]] : [v[0], -v[1], -v[2]];
  }
  const ax = kx / s;
  const ay = ky / s;
  // Rodrigues: v' = v c + (k x v) s + k (k . v)(1 - c), with k = (ax, ay, 0)
  const kDotV = ax * v[0] + ay * v[1];
  const cross: Vec3 = [ay * v[2], -ax * v[2], ax * v[1] - ay * v[0]];
  return [
    v[0] * c + cross[0] * s + ax * kDotV * (1 - c),
    v[1] * c + cross[1] * s + ay * kDotV * (1 - c),
    v[2] * c + cross[2] * s,
  ];
}

interface BiquadState {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

function newBiquadState(): BiquadState {
  return { x1: 0, x2: 0, y1: 0, y2: 0 };
}

interface BiquadCoeffs {
  b0: number;
  b2: number;
  a1: number;
  a2: number;
}

/** RBJ constant 0 dB peak-gain bandpass biquad centred on sqrt(fLow*fHigh). */
function bandpassCoeffs(dtSec: number): BiquadCoeffs {
  const f0 = Math.sqrt(BANDPASS_LOW_HZ * BANDPASS_HIGH_HZ);
  const q = f0 / (BANDPASS_HIGH_HZ - BANDPASS_LOW_HZ);
  const w0 = 2 * Math.PI * f0 * dtSec;
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: alpha / a0,
    b2: -alpha / a0,
    a1: (-2 * Math.cos(w0)) / a0,
    a2: (1 - alpha) / a0,
  };
}

function runBiquad(s: BiquadState, c: BiquadCoeffs, x: number): number {
  const y = c.b0 * x + c.b2 * s.x2 - c.a1 * s.y1 - c.a2 * s.y2;
  s.x2 = s.x1;
  s.x1 = x;
  s.y2 = s.y1;
  s.y1 = y;
  return y;
}

interface TimedValue {
  t: number;
  v: number;
}

interface YawEntry {
  t: number;
  omega: number;
  dt: number;
}

/**
 * Orientation-invariant rear-waistband IMU processor. Feed raw ~50 Hz samples with `addSample`
 * and call `flushWindow(nowMs)` once per second to emit an `ImuKinematicsWindow`.
 */
export class OrientationInvariantImuProcessor {
  private lastTs: number | null = null;
  private upHat: Vec3 = [0, 0, 1];
  private gravityLpf: Vec3 | null = null;
  private usingQuaternion = false;

  private bp1 = newBiquadState();
  private bp2 = newBiquadState();
  private coeffCacheDtUs = -1;
  private coeffCache: BiquadCoeffs = bandpassCoeffs(0.02);

  // Peak detector
  private prevFiltered: number | null = null;
  private prevPrevFiltered: number | null = null;
  private prevTs = 0;
  private armedSinceLastStep = true;
  private peakEnvelope = 0;
  private lastStepMs: number | null = null;
  private stepTimes: number[] = [];

  // Rolling vertical oscillation & horizontal swing (1.5 s)
  private oscBuf: TimedValue[] = [];
  private oscSumSq = 0;
  private horizBuf: TimedValue[] = [];
  private horizSumSq = 0;
  private horizLpf: Vec3 | null = null;
  private gyroMagBuf: TimedValue[] = [];
  private gyroMagSumSq = 0;

  // Yaw
  private yawBuf: YawEntry[] = [];
  private yawBufWeighted = 0;
  private yawBufDt = 0;
  private smoothedYawRate = 0;
  private windowDeltaHeading = 0;
  private windowGyroDtSec = 0;
  private windowStartMs: number | null = null;
  private windowSampleCount = 0;

  // Barometer
  private baroLpf: number | null = null;
  private baroP0: number | null = null;

  public reset(): void {
    this.lastTs = null;
    this.upHat = [0, 0, 1];
    this.gravityLpf = null;
    this.usingQuaternion = false;
    this.resetFilters();
    this.peakEnvelope = 0;
    this.lastStepMs = null;
    this.stepTimes = [];
    this.oscBuf = [];
    this.oscSumSq = 0;
    this.horizBuf = [];
    this.horizSumSq = 0;
    this.horizLpf = null;
    this.gyroMagBuf = [];
    this.gyroMagSumSq = 0;
    this.yawBuf = [];
    this.yawBufWeighted = 0;
    this.yawBufDt = 0;
    this.smoothedYawRate = 0;
    this.windowDeltaHeading = 0;
    this.windowGyroDtSec = 0;
    this.windowStartMs = null;
    this.windowSampleCount = 0;
    this.baroLpf = null;
    this.baroP0 = null;
  }

  private resetFilters(): void {
    this.bp1 = newBiquadState();
    this.bp2 = newBiquadState();
    this.prevFiltered = null;
    this.prevPrevFiltered = null;
    this.armedSinceLastStep = true;
  }

  public addSample(sample: ImuRawSample): void {
    const ts = sample.timestampMs;
    if (!isFiniteNumber(ts) || !isFiniteNumber(sample.ax) || !isFiniteNumber(sample.ay) || !isFiniteNumber(sample.az)) {
      return;
    }
    if (this.lastTs !== null && ts <= this.lastTs) {
      return; // non-monotonic / duplicate
    }
    if (this.windowStartMs === null) {
      this.windowStartMs = ts;
    }
    const rawDtMs = this.lastTs === null ? 0 : ts - this.lastTs;
    const gap = this.lastTs !== null && rawDtMs > GAP_RESET_MS;
    if (gap) {
      this.resetFilters();
    }
    const dtSec = clamp((rawDtMs > 0 ? rawDtMs : 20) / 1000, MIN_DT_SEC, MAX_DT_SEC);
    const integrateDtSec = this.lastTs === null || gap ? 0 : Math.min(rawDtMs / 1000, MAX_DT_SEC * 2);
    this.lastTs = ts;
    this.windowSampleCount++;

    const a: Vec3 = [sample.ax, sample.ay, sample.az];
    const hasGyro = isFiniteNumber(sample.gx) && isFiniteNumber(sample.gy) && isFiniteNumber(sample.gz);
    const g: Vec3 | null = hasGyro ? [sample.gx!, sample.gy!, sample.gz!] : null;

    // 1. World Up in body frame
    const hasQuat = isFiniteNumber(sample.qx) && isFiniteNumber(sample.qy) && isFiniteNumber(sample.qz);
    if (hasQuat) {
      this.upHat = quaternionToUpBody(sample.qx!, sample.qy!, sample.qz!, sample.qw);
      this.usingQuaternion = true;
      this.gravityLpf = [this.upHat[0] * STANDARD_GRAVITY_MPS2, this.upHat[1] * STANDARD_GRAVITY_MPS2, this.upHat[2] * STANDARD_GRAVITY_MPS2];
    } else {
      this.usingQuaternion = false;
      if (this.gravityLpf === null || gap) {
        this.gravityLpf = [a[0], a[1], a[2]];
      } else {
        const tau = 1 / (2 * Math.PI * GRAVITY_LPF_HZ);
        let alpha = dtSec / (tau + dtSec);
        // Freeze gravity adaptation while turning so centripetal v^2/r cannot tilt Up
        const prelimYaw = g ? dot3(g, this.upHat) : 0;
        if (Math.abs(this.smoothedYawRate) > TURN_FREEZE_YAW_RATE || Math.abs(prelimYaw) > TURN_FREEZE_YAW_RATE * 2.5) {
          alpha *= TURN_FREEZE_ALPHA_SCALE;
        }
        this.gravityLpf = [
          this.gravityLpf[0] + alpha * (a[0] - this.gravityLpf[0]),
          this.gravityLpf[1] + alpha * (a[1] - this.gravityLpf[1]),
          this.gravityLpf[2] + alpha * (a[2] - this.gravityLpf[2]),
        ];
      }
      const gn = norm3(this.gravityLpf);
      if (gn > 1e-6) {
        this.upHat = [this.gravityLpf[0] / gn, this.gravityLpf[1] / gn, this.gravityLpf[2] / gn];
      }
    }

    // 2. Vertical net acceleration -> 4th-order bandpass
    const aVertical = dot3(a, this.upHat);
    const aV = aVertical - STANDARD_GRAVITY_MPS2;
    const dtUs = Math.round(dtSec * 1e5);
    if (dtUs !== this.coeffCacheDtUs) {
      this.coeffCacheDtUs = dtUs;
      this.coeffCache = bandpassCoeffs(dtUs / 1e5);
    }
    const filtered = runBiquad(this.bp2, this.coeffCache, runBiquad(this.bp1, this.coeffCache, aV));

    // Rolling RMS of filtered vertical acceleration in g
    const fg = filtered / STANDARD_GRAVITY_MPS2;
    this.pushTimed(this.oscBuf, ts, fg * fg, 'osc');

    // Horizontal dynamic swing (gravity-removed, slow-mean-removed)
    const horiz: Vec3 = [a[0] - aVertical * this.upHat[0], a[1] - aVertical * this.upHat[1], a[2] - aVertical * this.upHat[2]];
    if (this.horizLpf === null) {
      this.horizLpf = [horiz[0], horiz[1], horiz[2]];
    } else {
      const tauH = 1 / (2 * Math.PI * GRAVITY_LPF_HZ);
      const ah = dtSec / (tauH + dtSec);
      this.horizLpf = [
        this.horizLpf[0] + ah * (horiz[0] - this.horizLpf[0]),
        this.horizLpf[1] + ah * (horiz[1] - this.horizLpf[1]),
        this.horizLpf[2] + ah * (horiz[2] - this.horizLpf[2]),
      ];
    }
    const hDyn = norm3([horiz[0] - this.horizLpf[0], horiz[1] - this.horizLpf[1], horiz[2] - this.horizLpf[2]]) / STANDARD_GRAVITY_MPS2;
    this.pushTimed(this.horizBuf, ts, hDyn * hDyn, 'horiz');

    // 3. Peak detection (local maximum of the previous sample)
    this.peakEnvelope *= Math.exp(-dtSec / PEAK_ENVELOPE_TAU_SEC);
    if (filtered < 0) {
      this.armedSinceLastStep = true;
    }
    if (this.prevFiltered !== null && this.prevPrevFiltered !== null) {
      const p = this.prevFiltered;
      if (p > this.prevPrevFiltered && p >= filtered && p >= PEAK_FLOOR_MPS2) {
        const threshold = Math.max(PEAK_FLOOR_MPS2, PEAK_RELATIVE_THRESHOLD * this.peakEnvelope);
        // Sub-sample parabolic peak interpolation removes 20 ms cadence quantization
        const y0 = this.prevPrevFiltered;
        const denom = y0 - 2 * p + filtered;
        const offset = denom < -1e-9 ? clamp((0.5 * (y0 - filtered)) / denom, -0.5, 0.5) : 0;
        const peakTs = this.prevTs + offset * (ts - this.prevTs);
        const refractoryOk = this.lastStepMs === null || peakTs - this.lastStepMs >= REFRACTORY_MS;
        if (p >= threshold && refractoryOk && this.armedSinceLastStep) {
          this.registerStep(peakTs);
          this.armedSinceLastStep = false;
        }
        this.peakEnvelope = Math.max(this.peakEnvelope, p);
      }
    }
    this.prevPrevFiltered = this.prevFiltered;
    this.prevFiltered = filtered;
    this.prevTs = ts;

    // 4. Horizontal CCW-positive ENU yaw rate: omega_yaw = +dot(gyro, upHat)
    if (g) {
      const omega = dot3(g, this.upHat);
      const gMag = norm3(g);
      this.pushTimed(this.gyroMagBuf, ts, gMag * gMag, 'gyro');
      const entryDt = integrateDtSec > 0 ? integrateDtSec : dtSec;
      if (gap) {
        this.yawBuf = [];
        this.yawBufWeighted = 0;
        this.yawBufDt = 0;
      }
      this.yawBuf.push({ t: ts, omega, dt: entryDt });
      this.yawBufWeighted += omega * entryDt;
      this.yawBufDt += entryDt;
      while (this.yawBuf.length > 1 && this.yawBuf[0]!.t <= ts - YAW_SMOOTH_WINDOW_MS) {
        const old = this.yawBuf.shift()!;
        this.yawBufWeighted -= old.omega * old.dt;
        this.yawBufDt -= old.dt;
      }
      const prevSmoothed = this.smoothedYawRate;
      this.smoothedYawRate = this.yawBufDt > 1e-6 ? this.yawBufWeighted / this.yawBufDt : omega;
      if (integrateDtSec > 0) {
        // Trapezoidal integration of the stride-smoothed rate
        this.windowDeltaHeading += 0.5 * (prevSmoothed + this.smoothedYawRate) * integrateDtSec;
        this.windowGyroDtSec += integrateDtSec;
      }
    }

    // 5. Barometer
    if (isFiniteNumber(sample.pressureHpa) && sample.pressureHpa > 300 && sample.pressureHpa < 1200) {
      if (this.baroLpf === null) {
        this.baroLpf = sample.pressureHpa;
        this.baroP0 = sample.pressureHpa;
      } else {
        const tauB = 1 / (2 * Math.PI * BARO_LPF_HZ);
        const dtB = integrateDtSec > 0 ? integrateDtSec : dtSec;
        const ab = dtB / (tauB + dtB);
        this.baroLpf += ab * (sample.pressureHpa - this.baroLpf);
      }
    }
  }

  private pushTimed(buf: TimedValue[], t: number, v: number, which: 'osc' | 'horiz' | 'gyro'): void {
    buf.push({ t, v });
    let sum = (which === 'osc' ? this.oscSumSq : which === 'horiz' ? this.horizSumSq : this.gyroMagSumSq) + v;
    while (buf.length > 1 && buf[0]!.t <= t - OSC_WINDOW_MS) {
      sum -= buf.shift()!.v;
    }
    if (sum < 0) sum = 0;
    if (which === 'osc') this.oscSumSq = sum;
    else if (which === 'horiz') this.horizSumSq = sum;
    else this.gyroMagSumSq = sum;
  }

  private registerStep(ts: number): void {
    this.lastStepMs = ts;
    this.stepTimes.push(ts);
    while (this.stepTimes.length > 16) {
      this.stepTimes.shift();
    }
  }

  private rms(buf: TimedValue[], sum: number, nowMs: number): number {
    if (buf.length === 0) return 0;
    const last = buf[buf.length - 1]!;
    if (nowMs - last.t > OSC_WINDOW_MS) return 0;
    return Math.sqrt(Math.max(0, sum) / buf.length);
  }

  private recentIntervals(nowMs: number): number[] {
    const intervals: number[] = [];
    for (let i = 1; i < this.stepTimes.length; i++) {
      const t0 = this.stepTimes[i - 1]!;
      const t1 = this.stepTimes[i]!;
      if (nowMs - t1 > 6000) continue;
      const d = t1 - t0;
      if (d >= REFRACTORY_MS && d <= MAX_STEP_INTERVAL_MS) {
        intervals.push(d);
      }
    }
    return intervals.slice(-8);
  }

  private computeIsStepping(nowMs: number): boolean {
    if (this.lastStepMs === null || nowMs - this.lastStepMs > STEP_STALE_MS) return false;
    let recent = 0;
    for (const t of this.stepTimes) {
      if (nowMs - t <= STEP_RECENT_MS) recent++;
    }
    return recent >= 2;
  }

  private computeCarryMode(intervals: number[], horizRmsG: number, gyroRms: number, stepping: boolean): CarryModeHint {
    if (!stepping || intervals.length < 4) return 'unknown';
    const recent = intervals.slice(-6);
    let oddSum = 0;
    let oddN = 0;
    let evenSum = 0;
    let evenN = 0;
    recent.forEach((d, i) => {
      if (i % 2 === 0) {
        evenSum += d;
        evenN++;
      } else {
        oddSum += d;
        oddN++;
      }
    });
    if (oddN === 0 || evenN === 0) return 'unknown';
    const oddMean = oddSum / oddN;
    const evenMean = evenSum / evenN;
    const symmetry = Math.min(oddMean, evenMean) / Math.max(oddMean, evenMean);
    if (horizRmsG >= 0.6 || gyroRms >= 3.0 || symmetry < 0.75) return 'arm_or_hand';
    if (symmetry >= 0.86 && horizRmsG <= 0.45 && gyroRms < 2.2) return 'pelvis_pocket';
    return 'unknown';
  }

  private buildWindow(nowMs: number): ImuKinematicsWindow {
    const start = this.windowStartMs ?? nowMs;
    const intervals = this.recentIntervals(nowMs);
    const stepping = this.computeIsStepping(nowMs);
    const medianInterval = median(intervals);
    const cadenceSpm = stepping && medianInterval > 0 ? Math.round((60000 / medianInterval) * 10) / 10 : 0;
    const oscRms = this.rms(this.oscBuf, this.oscSumSq, nowMs);
    const horizRms = this.rms(this.horizBuf, this.horizSumSq, nowMs);
    const gyroRms = this.rms(this.gyroMagBuf, this.gyroMagSumSq, nowMs);

    // Gyro confidence: source quality x coverage x saturation penalty
    const windowSec = Math.max(1e-3, (nowMs - start) / 1000);
    const coverage = clamp(this.windowGyroDtSec / Math.min(windowSec, 1), 0, 1);
    const upQuality = this.usingQuaternion ? 1.0 : 0.7;
    const saturation = gyroRms > 8 ? 0.4 : gyroRms > 5 ? 0.7 : 1.0;
    const gyroConfidence = this.windowGyroDtSec > 0 ? Math.round(clamp(coverage * upQuality * saturation, 0, 1) * 1000) / 1000 : 0;

    const window: ImuKinematicsWindow = {
      windowStartMs: start,
      windowEndMs: nowMs,
      sampleCount: this.windowSampleCount,
      cadenceSpm,
      isStepping: stepping,
      verticalOscillationRmsG: Math.round(oscRms * 10000) / 10000,
      deltaHeadingRad: this.windowDeltaHeading,
      yawRateRadPerSec: this.smoothedYawRate,
      gyroConfidence,
      carryModeHint: this.computeCarryMode(intervals, horizRms, gyroRms, stepping),
      upHatBody: [this.upHat[0], this.upHat[1], this.upHat[2]],
    };
    if (this.baroLpf !== null && this.baroP0 !== null && this.baroP0 > 0) {
      window.baroRelativeAltM = 44330 * (1 - Math.pow(this.baroLpf / this.baroP0, 0.190295));
    }
    return window;
  }

  /** Read the current window state without resetting the per-window heading accumulator. */
  public getSnapshot(nowMs: number): ImuKinematicsWindow {
    return this.buildWindow(nowMs);
  }

  /** Emit the 1 s window and reset the per-window heading accumulator & sample counter. */
  public flushWindow(nowMs: number): ImuKinematicsWindow {
    const w = this.buildWindow(nowMs);
    this.windowStartMs = nowMs;
    this.windowSampleCount = 0;
    this.windowDeltaHeading = 0;
    this.windowGyroDtSec = 0;
    return w;
  }
}
