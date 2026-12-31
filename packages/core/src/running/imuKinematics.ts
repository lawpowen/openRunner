/**
 * Orientation-invariant rear-waistband IMU kinematics processor (pure TS, zero deps).
 *
 * Mirrors the Android Kotlin 50 Hz -> 1 Hz pipeline so the exact same math can be verified in Vitest:
 * - Quaternion (ROTATION_VECTOR / GAME_ROTATION_VECTOR) -> world Up expressed in the body frame
 *   (AOSP SensorManager.getRotationMatrixFromVector R[6..8]).
 * - Accelerometer-only gravity fallback (0.25 Hz LPF on the 3D vector BEFORE normalizing) with
 *   turn-aware gravity freeze so centripetal v^2/r acceleration cannot tilt the Up estimate.
 * - Broadband vertical dynamic impact (unconditionally stable 1st-order exponential 0.8 Hz HP +
 *   min(12, 0.42/dt) Hz LP) -> 1.5 s RMS in g (`verticalImpactRmsG`), preserving 204+ spm sprint
 *   harmonics without narrowband roll-off.
 * - Cascaded rate-aware step detector filter: 2nd-order Butterworth HP (1.25 Hz, Q=0.7071) +
 *   4th-order Butterworth LP (4.3 Hz, Q1=0.5412, Q2=1.3065) -> 235 ms refractory peak detector.
 * - Handling transient gate (3.5 s): triggered by smoothed gravity-axis tilt > 35 deg or
 *   (outside arm/armband carry) sustained non-yaw perpendicular gyro > 4.5 rad/s (>= 150 ms),
 *   plus optional initial settling window (e.g. 6.5 s for pocket insertion). Suppresses gyro turn
 *   integration & stride/impact training and invalidates stale auto-detected pelvis_pocket carry.
 * - Single-arm natural swing half-cadence doubling guard ([70, 102] spm with explicit arm-carry
 *   parenthesization + broadband impact or high-band harmonic confirmation).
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
export type CarryModePreference = 'auto' | 'rear_pocket' | 'armband' | 'handheld';

export interface ImuProcessorOptions {
  /** User-selected carry mode preference. Default `'auto'`. */
  carryModePreference?: CarryModePreference;
  /** Initial pocket-insertion settling gate duration (ms). Default `0` (Android live uses `6500`). */
  initialSettlingMs?: number;
}

export interface ImuKinematicsWindow {
  windowStartMs: number;
  windowEndMs: number;
  sampleCount: number;
  cadenceSpm: number;
  isStepping: boolean;
  /** Broadband 0.8-12 Hz vertical dynamic impact RMS in g (1.5 s window). */
  verticalImpactRmsG: number;
  /** Alias populated from broadband verticalImpactRmsG for downstream compatibility. */
  verticalOscillationRmsG: number;
  /** Signed CCW-positive ENU heading change accumulated during this window (rad) */
  deltaHeadingRad: number;
  /** Stride-smoothed CCW-positive ENU yaw rate (rad/s) */
  yawRateRadPerSec: number;
  /** 0..1 confidence in the gyro heading signal */
  gyroConfidence: number;
  /** Effective carry mode (explicit preference overrides auto-detected hint). */
  carryModeHint: CarryModeHint;
  /** Auto-detected carry mode hint before applying explicit user preference. */
  rawCarryModeHint: CarryModeHint;
  /** True while phone handling transient (tilt/reposition) or initial settling gate is active. */
  isHandlingTransient: boolean;
  baroRelativeAltM?: number;
  /** Unit world-Up vector expressed in the body frame */
  upHatBody: [number, number, number];
}

export interface ImuSteppingDecisionInput {
  hwImuActive: boolean;
  imuIsStepping: boolean;
  imuHasProvenSteps: boolean;
  bleSaysStepping: boolean;
  carryModePreference: CarryModePreference;
  detectedCarryMode?: CarryModeHint;
  isHandlingTransient?: boolean;
  /** True during the ~1.5 s trailing grace window after a handling transient ends. */
  recentHandlingGrace?: boolean;
  verticalImpactRmsG?: number;
  effectiveSpeedMps: number | null;
  accuracyM: number;
  effectiveSpeedAccMps: number | null;
}

export interface ImuSteppingDecision {
  isStepping: boolean | undefined;
  effectiveCarryMode: CarryModeHint;
  hasTrustedMovingGnss: boolean;
  hasTrustedHighSpeedGnss: boolean;
  allowWalkingExemption: boolean;
}

/**
 * Resolves the effective carry mode from explicit user preference and auto-detected IMU hint.
 */
export function resolveEffectiveCarryMode(
  preference: CarryModePreference,
  detected?: CarryModeHint,
): CarryModeHint {
  if (preference === 'rear_pocket') return 'pelvis_pocket';
  if (preference === 'armband' || preference === 'handheld') return 'arm_or_hand';
  return detected ?? 'unknown';
}

/**
 * Decides whether to trust IMU stationary ZUPT lock vs GNSS walking/running motion.
 * - `pelvis_pocket` (explicit `rear_pocket` or locked `auto`): strictly blocks 0.8-1.7 m/s
 *   red-light multipath drift from bypassing ZUPT; only high-speed GNSS (>= 1.8 m/s) overrides.
 * - `arm_or_hand`: permits walking GNSS (with handheld viewing override or clean impact/speed).
 * - `unknown` (auto before lock or after handling invalidation): requires clean non-handling
 *   vertical impact >= 0.025 g OR high-confidence speed accuracy <= 0.85 m/s at >= 0.95 m/s.
 */
export function resolveImuSteppingDecision(input: ImuSteppingDecisionInput): ImuSteppingDecision {
  const effectiveCarryMode = resolveEffectiveCarryMode(
    input.carryModePreference,
    input.detectedCarryMode,
  );
  const spd = input.effectiveSpeedMps;
  const spdAcc = input.effectiveSpeedAccMps;
  const acc = input.accuracyM;

  const hasTrustedHighSpeedGnss =
    spd !== null &&
    Number.isFinite(spd) &&
    ((spd >= 1.8 && acc <= 15) || (spd >= 2.2 && acc <= 25)) &&
    (spdAcc === null || spdAcc <= 1.2);

  const rawWalkingGnss =
    spd !== null &&
    Number.isFinite(spd) &&
    ((spd >= 0.75 && acc <= 16 && (spdAcc === null || spdAcc <= 1.2)) ||
      (spd >= 1.15 && acc <= 20 && (spdAcc === null || spdAcc <= 1.5)));

  const cleanImpact =
    !input.isHandlingTransient &&
    !input.recentHandlingGrace &&
    typeof input.verticalImpactRmsG === 'number' &&
    Number.isFinite(input.verticalImpactRmsG) &&
    input.verticalImpactRmsG >= 0.025;

  const highConfSpeed = spdAcc !== null && Number.isFinite(spdAcc) && spdAcc <= 0.85;

  let allowWalkingExemption = false;
  if (rawWalkingGnss && spd !== null) {
    if (effectiveCarryMode === 'pelvis_pocket') {
      allowWalkingExemption = false;
    } else if (effectiveCarryMode === 'arm_or_hand') {
      allowWalkingExemption =
        input.carryModePreference === 'handheld' ||
        cleanImpact ||
        spd >= 1.0 ||
        highConfSpeed;
    } else {
      allowWalkingExemption = cleanImpact || (highConfSpeed && spd >= 0.95);
    }
  }

  const hasTrustedMovingGnss = hasTrustedHighSpeedGnss || allowWalkingExemption;

  let isStepping: boolean | undefined;
  if (!input.hwImuActive) {
    isStepping = input.bleSaysStepping ? true : undefined;
  } else if (input.imuIsStepping || input.bleSaysStepping) {
    isStepping = true;
  } else if (input.imuHasProvenSteps && !hasTrustedMovingGnss) {
    isStepping = false;
  } else {
    isStepping = undefined;
  }

  return {
    isStepping,
    effectiveCarryMode,
    hasTrustedMovingGnss,
    hasTrustedHighSpeedGnss,
    allowWalkingExemption,
  };
}

type Vec3 = [number, number, number];

const MIN_DT_SEC = 0.005;
const MAX_DT_SEC = 0.08;
const GAP_RESET_MS = 250;

// Step detector cascade: 2nd-order Butterworth HP (1.25 Hz) + 4th-order Butterworth LP (4.3 Hz)
const STEP_HP_HZ = 1.25;
const STEP_LP_HZ = 4.3;
const BUTTER_Q2 = 0.70710678;
const BUTTER_Q4_A = 0.5411961;
const BUTTER_Q4_B = 1.30656296;

// Broadband impact filter (unconditionally stable 1st-order exponential)
const IMPACT_HP_HZ = 0.8;
const IMPACT_LP_HZ = 12.0;

// High-band harmonic check (2.3 Hz 1st-order HP on step-band output)
const HIGH_BAND_HP_HZ = 2.3;

// Handling transient gate
const UP_SLOW_LPF_HZ = 0.8;
const UP_REF_WINDOW_MS = 1200;
const UP_REF_MIN_AGE_MS = 200;
const HANDLING_TILT_COS = 0.81915204; // cos(35 deg)
const HANDLING_PERP_GYRO_RAD_S = 4.5;
const HANDLING_PERP_GYRO_MS = 150;
const HANDLING_GATE_MS = 3500;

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
 * Rotates a body-frame vector into a gravity-levelled frame using the minimal rotation mapping
 * `upHat` onto +Z (Rodrigues).
 */
export function rotateBodyVector(v: Vec3, upHat: Vec3): Vec3 {
  const un = norm3(upHat);
  if (!(un > 1e-9)) {
    return [v[0], v[1], v[2]];
  }
  const u: Vec3 = [upHat[0] / un, upHat[1] / un, upHat[2] / un];
  const kx = u[1];
  const ky = -u[0];
  const c = u[2];
  const s = Math.sqrt(kx * kx + ky * ky);
  if (s < 1e-9) {
    return c >= 0 ? [v[0], v[1], v[2]] : [v[0], -v[1], -v[2]];
  }
  const ax = kx / s;
  const ay = ky / s;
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
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function butterHpCoeffs(fcHz: number, q: number, dtSec: number): BiquadCoeffs {
  const safeFc = Math.min(fcHz, 0.42 / dtSec);
  const w0 = 2 * Math.PI * safeFc * dtSec;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cw) / 2 / a0,
    b1: -(1 + cw) / a0,
    b2: (1 + cw) / 2 / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

function butterLpCoeffs(fcHz: number, q: number, dtSec: number): BiquadCoeffs {
  const safeFc = Math.min(fcHz, 0.42 / dtSec);
  const w0 = 2 * Math.PI * safeFc * dtSec;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cw) / 2 / a0,
    b1: (1 - cw) / a0,
    b2: (1 - cw) / 2 / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

function runBiquad(s: BiquadState, c: BiquadCoeffs, x: number): number {
  const y = c.b0 * x + c.b1 * s.x1 + c.b2 * s.x2 - c.a1 * s.y1 - c.a2 * s.y2;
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

interface TimedUp {
  t: number;
  u: Vec3;
}

interface YawEntry {
  t: number;
  omega: number;
  dt: number;
}

/**
 * Orientation-invariant rear-waistband IMU processor. Feed raw ~50-100 Hz samples with `addSample`
 * and call `flushWindow(nowMs)` once per second to emit an `ImuKinematicsWindow`.
 */
export class OrientationInvariantImuProcessor {
  private carryModePreference: CarryModePreference;
  private initialSettlingMs: number;

  private sessionStartTs: number | null = null;
  private lastTs: number | null = null;
  private upHat: Vec3 = [0, 0, 1];
  private upHatSlow: Vec3 | null = null;
  private upRefBuf: TimedUp[] = [];
  private handlingGateUntilMs = -Infinity;
  private highPerpGyroMs = 0;
  private lastCarryInvalidatedAtMs = -Infinity;
  private gravityLpf: Vec3 | null = null;
  private usingQuaternion = false;

  // Step filter cascade: 2nd HP (1.25 Hz) + 4th Butterworth LP (4.3 Hz)
  private hpStage = newBiquadState();
  private lpStage1 = newBiquadState();
  private lpStage2 = newBiquadState();
  private coeffCacheDtUs = -1;
  private hpCoeffs: BiquadCoeffs = butterHpCoeffs(STEP_HP_HZ, BUTTER_Q2, 0.02);
  private lpCoeffs1: BiquadCoeffs = butterLpCoeffs(STEP_LP_HZ, BUTTER_Q4_A, 0.02);
  private lpCoeffs2: BiquadCoeffs = butterLpCoeffs(STEP_LP_HZ, BUTTER_Q4_B, 0.02);

  // Broadband impact filter (exponential 1st-order HP 0.8 Hz + LP 12 Hz)
  private impactHpBaseline = 0;
  private impactLpState = 0;
  private impactFilterInit = false;

  // High-band harmonic HP filter (exponential 1st-order HP 2.3 Hz on step-band output)
  private highBandLpState = 0;
  private highBandInit = false;

  // Peak detector
  private prevFiltered: number | null = null;
  private prevPrevFiltered: number | null = null;
  private prevTs = 0;
  private armedSinceLastStep = true;
  private peakEnvelope = 0;
  private lastStepMs: number | null = null;
  private stepTimes: number[] = [];

  // Rolling 1.5 s RMS buffers
  private impactBuf: TimedValue[] = [];
  private impactSumSq = 0;
  private stepBandBuf: TimedValue[] = [];
  private stepBandSumSq = 0;
  private highBandBuf: TimedValue[] = [];
  private highBandSumSq = 0;
  private horizBuf: TimedValue[] = [];
  private horizSumSq = 0;
  private horizLpf: Vec3 | null = null;
  private gyroMagBuf: TimedValue[] = [];
  private gyroMagSumSq = 0;

  // Carry mode lock persistence (reset on handling transient in 'auto' mode)
  private rawCarryModeHint: CarryModeHint = 'unknown';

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

  constructor(options: ImuProcessorOptions = {}) {
    this.carryModePreference = options.carryModePreference ?? 'auto';
    this.initialSettlingMs = Math.max(0, options.initialSettlingMs ?? 0);
  }

  public setCarryModePreference(preference: CarryModePreference): void {
    this.carryModePreference = preference;
  }

  public getCarryModePreference(): CarryModePreference {
    return this.carryModePreference;
  }

  public reset(): void {
    this.sessionStartTs = null;
    this.lastTs = null;
    this.upHat = [0, 0, 1];
    this.upHatSlow = null;
    this.upRefBuf = [];
    this.handlingGateUntilMs = -Infinity;
    this.highPerpGyroMs = 0;
    this.lastCarryInvalidatedAtMs = -Infinity;
    this.gravityLpf = null;
    this.usingQuaternion = false;
    this.resetFilters();
    this.peakEnvelope = 0;
    this.lastStepMs = null;
    this.stepTimes = [];
    this.impactBuf = [];
    this.impactSumSq = 0;
    this.stepBandBuf = [];
    this.stepBandSumSq = 0;
    this.highBandBuf = [];
    this.highBandSumSq = 0;
    this.horizBuf = [];
    this.horizSumSq = 0;
    this.horizLpf = null;
    this.gyroMagBuf = [];
    this.gyroMagSumSq = 0;
    this.rawCarryModeHint = 'unknown';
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
    this.hpStage = newBiquadState();
    this.lpStage1 = newBiquadState();
    this.lpStage2 = newBiquadState();
    this.impactHpBaseline = 0;
    this.impactLpState = 0;
    this.impactFilterInit = false;
    this.highBandLpState = 0;
    this.highBandInit = false;
    this.prevFiltered = null;
    this.prevPrevFiltered = null;
    this.armedSinceLastStep = true;
  }

  private clearYawState(): void {
    this.yawBuf = [];
    this.yawBufWeighted = 0;
    this.yawBufDt = 0;
    this.smoothedYawRate = 0;
    this.windowDeltaHeading = 0;
    this.windowGyroDtSec = 0;
  }

  private isInInitialSettling(ts: number): boolean {
    if (this.initialSettlingMs <= 0 || this.sessionStartTs === null) return false;
    if (this.carryModePreference === 'handheld') return false;
    return ts - this.sessionStartTs < this.initialSettlingMs;
  }

  private isHandlingActiveAt(ts: number): boolean {
    return ts <= this.handlingGateUntilMs || this.isInInitialSettling(ts);
  }

  private triggerHandlingGate(ts: number): void {
    this.handlingGateUntilMs = Math.max(this.handlingGateUntilMs, ts + HANDLING_GATE_MS);
    this.clearYawState();
    // Invalidate stale pelvis_pocket carry lock immediately in 'auto' mode so post-extraction walking works
    if (this.carryModePreference === 'auto') {
      this.rawCarryModeHint = 'unknown';
      this.lastCarryInvalidatedAtMs = ts;
    }
  }

  public addSample(sample: ImuRawSample): void {
    const ts = sample.timestampMs;
    if (!isFiniteNumber(ts) || !isFiniteNumber(sample.ax) || !isFiniteNumber(sample.ay) || !isFiniteNumber(sample.az)) {
      return;
    }
    if (this.lastTs !== null && ts <= this.lastTs) {
      return;
    }
    if (this.sessionStartTs === null) {
      this.sessionStartTs = ts;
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
      this.gravityLpf = [
        this.upHat[0] * STANDARD_GRAVITY_MPS2,
        this.upHat[1] * STANDARD_GRAVITY_MPS2,
        this.upHat[2] * STANDARD_GRAVITY_MPS2,
      ];
    } else {
      this.usingQuaternion = false;
      if (this.gravityLpf === null || gap) {
        this.gravityLpf = [a[0], a[1], a[2]];
      } else {
        const tau = 1 / (2 * Math.PI * GRAVITY_LPF_HZ);
        let alpha = dtSec / (tau + dtSec);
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

    // 1b. Update smoothed gravity-axis history continuously (cancels periodic arm swing, prevents gate re-trigger lock)
    const upAlpha = 1 - Math.exp(-2 * Math.PI * UP_SLOW_LPF_HZ * dtSec);
    if (this.upHatSlow === null || gap) {
      this.upHatSlow = [this.upHat[0], this.upHat[1], this.upHat[2]];
      this.upRefBuf = [{ t: ts, u: [this.upHatSlow[0], this.upHatSlow[1], this.upHatSlow[2]] }];
    } else {
      const sx = this.upHatSlow[0] + upAlpha * (this.upHat[0] - this.upHatSlow[0]);
      const sy = this.upHatSlow[1] + upAlpha * (this.upHat[1] - this.upHatSlow[1]);
      const sz = this.upHatSlow[2] + upAlpha * (this.upHat[2] - this.upHatSlow[2]);
      const sn = Math.sqrt(sx * sx + sy * sy + sz * sz);
      if (sn > 1e-6) {
        this.upHatSlow = [sx / sn, sy / sn, sz / sn];
      }
      const lastRef = this.upRefBuf[this.upRefBuf.length - 1];
      if (!lastRef || ts - lastRef.t >= 50) {
        this.upRefBuf.push({ t: ts, u: [this.upHatSlow[0], this.upHatSlow[1], this.upHatSlow[2]] });
      }
      while (this.upRefBuf.length > 1 && ts - this.upRefBuf[0]!.t > UP_REF_WINDOW_MS) {
        this.upRefBuf.shift();
      }
      // Check tilt relative to reference ~0.2-1.2 s ago
      const ref = this.upRefBuf[0];
      if (ref && ts - ref.t >= UP_REF_MIN_AGE_MS && dot3(this.upHatSlow, ref.u) < HANDLING_TILT_COS) {
        this.triggerHandlingGate(ts);
        // Reset reference buffer to current orientation once triggered so gate settles cleanly
        this.upRefBuf = [{ t: ts, u: [this.upHatSlow[0], this.upHatSlow[1], this.upHatSlow[2]] }];
      }
    }

    // 1c. Check sustained non-yaw perpendicular angular velocity (only outside arm/armband carry)
    if (g) {
      const omegaYawRaw = dot3(g, this.upHat);
      const perpX = g[0] - omegaYawRaw * this.upHat[0];
      const perpY = g[1] - omegaYawRaw * this.upHat[1];
      const perpZ = g[2] - omegaYawRaw * this.upHat[2];
      const omegaPerp = Math.sqrt(perpX * perpX + perpY * perpY + perpZ * perpZ);
      const effCarryNow = resolveEffectiveCarryMode(this.carryModePreference, this.rawCarryModeHint);
      if (effCarryNow !== 'arm_or_hand' && this.carryModePreference !== 'armband' && omegaPerp > HANDLING_PERP_GYRO_RAD_S) {
        this.highPerpGyroMs += rawDtMs > 0 && !gap ? Math.min(rawDtMs, 100) : 0;
        if (this.highPerpGyroMs >= HANDLING_PERP_GYRO_MS) {
          this.triggerHandlingGate(ts);
          this.highPerpGyroMs = 0;
        }
      } else {
        this.highPerpGyroMs = Math.max(0, this.highPerpGyroMs - (rawDtMs > 0 ? rawDtMs * 0.5 : 0));
      }
    }

    // 2. Vertical net acceleration
    const aVertical = dot3(a, this.upHat);
    const aV = aVertical - STANDARD_GRAVITY_MPS2;

    // 2a. Broadband vertical dynamic impact (unconditionally stable 1st-order exponential 0.8-12 Hz)
    if (!this.impactFilterInit || gap) {
      this.impactHpBaseline = aV;
      this.impactLpState = 0;
      this.impactFilterInit = true;
    } else {
      const hpAlpha = 1 - Math.exp(-2 * Math.PI * IMPACT_HP_HZ * dtSec);
      this.impactHpBaseline += hpAlpha * (aV - this.impactHpBaseline);
      const hpOut = aV - this.impactHpBaseline;
      const safeLpHz = Math.min(IMPACT_LP_HZ, 0.42 / dtSec);
      const lpAlpha = 1 - Math.exp(-2 * Math.PI * safeLpHz * dtSec);
      this.impactLpState += lpAlpha * (hpOut - this.impactLpState);
    }
    const impactG = this.impactLpState / STANDARD_GRAVITY_MPS2;
    this.pushTimed(this.impactBuf, ts, impactG * impactG, 'impact');

    // 2b. Step-band cascade: 2nd-order Butterworth HP (1.25 Hz) + 4th-order Butterworth LP (4.3 Hz)
    const dtUs = Math.round(dtSec * 1e5);
    if (dtUs !== this.coeffCacheDtUs) {
      this.coeffCacheDtUs = dtUs;
      const cDt = dtUs / 1e5;
      this.hpCoeffs = butterHpCoeffs(STEP_HP_HZ, BUTTER_Q2, cDt);
      this.lpCoeffs1 = butterLpCoeffs(STEP_LP_HZ, BUTTER_Q4_A, cDt);
      this.lpCoeffs2 = butterLpCoeffs(STEP_LP_HZ, BUTTER_Q4_B, cDt);
    }
    const hpStep = runBiquad(this.hpStage, this.hpCoeffs, aV);
    const lp1 = runBiquad(this.lpStage1, this.lpCoeffs1, hpStep);
    const filtered = runBiquad(this.lpStage2, this.lpCoeffs2, lp1);

    const stepG = filtered / STANDARD_GRAVITY_MPS2;
    this.pushTimed(this.stepBandBuf, ts, stepG * stepG, 'stepBand');

    // 2c. High-band harmonic energy (2.3 Hz exponential HP on step-band output)
    if (!this.highBandInit || gap) {
      this.highBandLpState = filtered;
      this.highBandInit = true;
    } else {
      const hbAlpha = 1 - Math.exp(-2 * Math.PI * HIGH_BAND_HP_HZ * dtSec);
      this.highBandLpState += hbAlpha * (filtered - this.highBandLpState);
    }
    const highBandG = (filtered - this.highBandLpState) / STANDARD_GRAVITY_MPS2;
    this.pushTimed(this.highBandBuf, ts, highBandG * highBandG, 'highBand');

    // Horizontal dynamic swing (gravity-removed, slow-mean-removed)
    const horiz: Vec3 = [
      a[0] - aVertical * this.upHat[0],
      a[1] - aVertical * this.upHat[1],
      a[2] - aVertical * this.upHat[2],
    ];
    if (this.horizLpf === null || gap) {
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
    const hDyn =
      norm3([
        horiz[0] - this.horizLpf[0],
        horiz[1] - this.horizLpf[1],
        horiz[2] - this.horizLpf[2],
      ]) / STANDARD_GRAVITY_MPS2;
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

    // 4. Horizontal CCW-positive ENU yaw rate: omega_yaw = +dot(gyro, upHat) (suppressed during handling gate)
    const handlingActive = this.isHandlingActiveAt(ts);
    if (g) {
      const gMag = norm3(g);
      this.pushTimed(this.gyroMagBuf, ts, gMag * gMag, 'gyro');
      if (handlingActive) {
        this.clearYawState();
      } else {
        const omega = dot3(g, this.upHat);
        const entryDt = integrateDtSec > 0 ? integrateDtSec : dtSec;
        if (gap) {
          this.clearYawState();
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
          this.windowDeltaHeading += 0.5 * (prevSmoothed + this.smoothedYawRate) * integrateDtSec;
          this.windowGyroDtSec += integrateDtSec;
        }
      }
    }

    // 5. Barometer
    if (isFiniteNumber(sample.pressureHpa) && sample.pressureHpa > 300 && sample.pressureHpa < 1200) {
      if (this.baroLpf === null) {
        this.baroP0 = sample.pressureHpa;
        this.baroLpf = sample.pressureHpa;
      } else {
        const tauB = 1 / (2 * Math.PI * BARO_LPF_HZ);
        const dtB = integrateDtSec > 0 ? integrateDtSec : dtSec;
        const ab = dtB / (tauB + dtB);
        this.baroLpf += ab * (sample.pressureHpa - this.baroLpf);
      }
    }
  }

  private pushTimed(
    buf: TimedValue[],
    t: number,
    v: number,
    which: 'impact' | 'stepBand' | 'highBand' | 'horiz' | 'gyro',
  ): void {
    buf.push({ t, v });
    let sum =
      (which === 'impact'
        ? this.impactSumSq
        : which === 'stepBand'
          ? this.stepBandSumSq
          : which === 'highBand'
            ? this.highBandSumSq
            : which === 'horiz'
              ? this.horizSumSq
              : this.gyroMagSumSq) + v;
    while (buf.length > 1 && buf[0]!.t <= t - OSC_WINDOW_MS) {
      sum -= buf.shift()!.v;
    }
    if (sum < 0) sum = 0;
    if (which === 'impact') this.impactSumSq = sum;
    else if (which === 'stepBand') this.stepBandSumSq = sum;
    else if (which === 'highBand') this.highBandSumSq = sum;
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
      if (t0 < this.lastCarryInvalidatedAtMs) continue;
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
    if (!stepping || intervals.length < 4) return this.rawCarryModeHint;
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
    if (oddN === 0 || evenN === 0) return this.rawCarryModeHint;
    const oddMean = oddSum / oddN;
    const evenMean = evenSum / evenN;
    const symmetry = Math.min(oddMean, evenMean) / Math.max(oddMean, evenMean);
    if (horizRmsG >= 0.6 || gyroRms >= 3.0 || symmetry < 0.75) {
      this.rawCarryModeHint = 'arm_or_hand';
    } else if (symmetry >= 0.86 && horizRmsG <= 0.45 && gyroRms < 2.2) {
      this.rawCarryModeHint = 'pelvis_pocket';
    }
    return this.rawCarryModeHint;
  }

  private buildWindow(nowMs: number): ImuKinematicsWindow {
    const start = this.windowStartMs ?? nowMs;
    const intervals = this.recentIntervals(nowMs);
    const stepping = this.computeIsStepping(nowMs);
    const medianInterval = median(intervals);
    const rawCadence = stepping && medianInterval > 0 ? Math.round((60000 / medianInterval) * 10) / 10 : 0;
    const impactRms = this.rms(this.impactBuf, this.impactSumSq, nowMs);
    const stepBandRms = this.rms(this.stepBandBuf, this.stepBandSumSq, nowMs);
    const highBandRms = this.rms(this.highBandBuf, this.highBandSumSq, nowMs);
    const horizRms = this.rms(this.horizBuf, this.horizSumSq, nowMs);
    const gyroRms = this.rms(this.gyroMagBuf, this.gyroMagSumSq, nowMs);

    const detectedCarry = this.computeCarryMode(intervals, horizRms, gyroRms, stepping);
    const effectiveCarry = resolveEffectiveCarryMode(this.carryModePreference, detectedCarry);
    const handlingActive = this.isHandlingActiveAt(nowMs);

    // Single-arm natural swing half-cadence doubling guard (explicitly parenthesized)
    const isArmCarry = effectiveCarry === 'arm_or_hand';
    const isArmSwing = isArmCarry && (horizRms >= 0.45 || gyroRms >= 2.0);
    const hasHarmonicOrImpact =
      impactRms >= 0.25 || (highBandRms >= 0.22 && highBandRms / Math.max(0.1, stepBandRms) >= 0.28);
    let cadenceSpm = rawCadence;
    if (stepping && rawCadence >= 70 && rawCadence <= 102 && isArmSwing && hasHarmonicOrImpact) {
      cadenceSpm = clamp(Math.round(rawCadence * 2 * 10) / 10, 140, 216);
    }

    const windowSec = Math.max(1e-3, (nowMs - start) / 1000);
    const coverage = clamp(this.windowGyroDtSec / Math.min(windowSec, 1), 0, 1);
    const upQuality = this.usingQuaternion ? 1.0 : 0.7;
    const saturation = gyroRms > 8 ? 0.4 : gyroRms > 5 ? 0.7 : 1.0;
    const gyroConfidence =
      !handlingActive && this.windowGyroDtSec > 0
        ? Math.round(clamp(coverage * upQuality * saturation, 0, 1) * 1000) / 1000
        : 0;

    const roundedImpact = Math.round(impactRms * 10000) / 10000;
    const window: ImuKinematicsWindow = {
      windowStartMs: start,
      windowEndMs: nowMs,
      sampleCount: this.windowSampleCount,
      cadenceSpm,
      isStepping: stepping,
      verticalImpactRmsG: roundedImpact,
      verticalOscillationRmsG: roundedImpact,
      deltaHeadingRad: handlingActive ? 0 : this.windowDeltaHeading,
      yawRateRadPerSec: handlingActive ? 0 : this.smoothedYawRate,
      gyroConfidence,
      carryModeHint: effectiveCarry,
      rawCarryModeHint: detectedCarry,
      isHandlingTransient: handlingActive,
      upHatBody: [this.upHat[0], this.upHat[1], this.upHat[2]],
    };
    if (this.baroLpf !== null && this.baroP0 !== null && this.baroP0 > 0) {
      window.baroRelativeAltM = 44330 * (1 - Math.pow(this.baroLpf / this.baroP0, 0.190295));
    }
    return window;
  }

  public getSnapshot(nowMs: number): ImuKinematicsWindow {
    return this.buildWindow(nowMs);
  }

  public flushWindow(nowMs: number): ImuKinematicsWindow {
    const w = this.buildWindow(nowMs);
    this.windowStartMs = nowMs;
    this.windowSampleCount = 0;
    this.windowDeltaHeading = 0;
    this.windowGyroDtSec = 0;
    return w;
  }
}
