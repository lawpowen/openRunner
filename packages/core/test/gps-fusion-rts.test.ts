import { describe, expect, it } from 'vitest';
import { calculateGapSecPerKm, computeActivityAverageGap } from '../src/pace/gap';
import {
  computeElevationGainLoss,
  type GpsSample,
  GpsPaceSmoother,
  chordToArcFactor,
} from '../src/running/paceSmoother';
import {
  type ImuKinematicsWindow,
  type ImuRawSample,
  OrientationInvariantImuProcessor,
  resolveImuSteppingDecision,
  STANDARD_GRAVITY_MPS2,
} from '../src/running/imuKinematics';
import { guardedHermiteArcLength, reconstructTrajectoryRts } from '../src/running/trajectoryReconstructor';
import { alignTrackOvalTrajectory } from '../src/running/trackOvalAligner';
import { buildCoachCueFromRunnerEvent, PaceAlertPolicy } from '../src/running/alertPolicy';
import { WorkoutRunnerEngine } from '../src/running/workoutRunner';
import { mergeWatchSensorsIntoActivity } from '../src/formats/sensorMerge';
import type { ActivityRecord, ExpandedStep, TrackPoint } from '../src/types';

// ---------------------------------------------------------------------------
// Shared deterministic helpers
// ---------------------------------------------------------------------------
const M_PER_DEG = (Math.PI / 180) * 6371000;
const LAT0 = 31.2304;
const LON0 = 121.4737;
const COS0 = Math.cos((LAT0 * Math.PI) / 180);
const T0 = Date.UTC(2026, 2, 1, 7, 0, 0);

function toLatLon(x: number, y: number): { lat: number; lon: number } {
  return { lat: LAT0 + y / M_PER_DEG, lon: LON0 + x / (M_PER_DEG * COS0) };
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(Math.max(1e-12, r()))) * Math.cos(2 * Math.PI * r());
}

type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];

function rotAxis(axis: Vec3, ang: number): Mat3 {
  const n = Math.hypot(...axis);
  const [x, y, z] = [axis[0] / n, axis[1] / n, axis[2] / n];
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const C = 1 - c;
  return [
    [c + x * x * C, x * y * C - z * s, x * z * C + y * s],
    [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
    [z * x * C - y * s, z * y * C + x * s, c + z * z * C],
  ];
}

function matMul(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) out[i]![j]! += a[i]![k]! * b[k]![j]!;
  return out;
}

function matVec(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------
// 1. Rear-waistband 3D orientation invariance
// ---------------------------------------------------------------------------
interface ImuSim {
  windows: ImuKinematicsWindow[];
  netHeadingRad: number;
  steadyHeadingRad: number;
}

function matToQuat(m: Mat3): { x: number; y: number; z: number; w: number } {
  // Transpose world->body to obtain body->world rotation quaternion (Android TYPE_GAME_ROTATION_VECTOR)
  const r00 = m[0][0], r01 = m[1][0], r02 = m[2][0];
  const r10 = m[0][1], r11 = m[1][1], r12 = m[2][1];
  const r20 = m[0][2], r21 = m[1][2], r22 = m[2][2];
  const tr = r00 + r11 + r22;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    return { w: 0.25 * s, x: (r21 - r12) / s, y: (r02 - r20) / s, z: (r10 - r01) / s };
  }
  if (r00 > r11 && r00 > r22) {
    const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
    return { w: (r21 - r12) / s, x: 0.25 * s, y: (r01 + r10) / s, z: (r02 + r20) / s };
  }
  if (r11 > r22) {
    const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
    return { w: (r02 - r20) / s, x: (r01 + r10) / s, y: 0.25 * s, z: (r12 + r21) / s };
  }
  const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
  return { w: (r10 - r01) / s, x: (r02 + r20) / s, y: (r12 + r21) / s, z: 0.25 * s };
}

function simulateImu(opts: {
  /** world -> body rotation */
  worldToBody: Mat3;
  cadenceSpm: number;
  seconds: number;
  /** world yaw rate (CCW +) in rad/s as function of time */
  yawRate: (t: number) => number;
  pelvicYawAmp?: number;
  zipperAmp?: number;
  armSwing?: boolean;
  useQuaternion?: boolean;
}): ImuSim {
  const proc = new OrientationInvariantImuProcessor();
  const fs = opts.cadenceSpm / 60;
  const windows: ImuKinematicsWindow[] = [];
  const hz = 100;
  const n = Math.round(opts.seconds * hz);
  const quat = opts.useQuaternion ? matToQuat(opts.worldToBody) : undefined;
  for (let i = 0; i < n; i++) {
    const t = i / hz;
    const vertical = 3.6 * Math.sin(2 * Math.PI * fs * t);
    const foreAft = 1.6 * Math.sin(2 * Math.PI * fs * t + 1.1);
    const lateral = 1.2 * Math.sin(2 * Math.PI * (fs / 2) * t);
    let aw: Vec3 = [lateral, foreAft, STANDARD_GRAVITY_MPS2 + vertical];
    const pelvic = (opts.pelvicYawAmp ?? 0) * Math.sin(2 * Math.PI * 1.43 * t);
    let gw: Vec3 = [0.18 * Math.sin(2 * Math.PI * 1.43 * t + 0.4), 0.15 * Math.sin(2 * Math.PI * fs * t), opts.yawRate(t) + pelvic];
    if (opts.armSwing) {
      aw = [aw[0] + 13 * Math.sin(2 * Math.PI * (fs / 2) * t), aw[1] + 9 * Math.cos(2 * Math.PI * (fs / 2) * t), aw[2]];
      gw = [gw[0] + 4.4 * Math.sin(2 * Math.PI * (fs / 2) * t), gw[1] + 3.2 * Math.cos(2 * Math.PI * (fs / 2) * t), gw[2]];
    }
    const ab = matVec(opts.worldToBody, aw);
    const gb = matVec(opts.worldToBody, gw);
    if (opts.zipperAmp) {
      const z = opts.zipperAmp * Math.sin(2 * Math.PI * 7.5 * t);
      const z2 = opts.zipperAmp * 0.7 * Math.sin(2 * Math.PI * 7.5 * t + 1.9);
      ab[0] += z;
      ab[1] += z2;
      ab[2] -= z * 0.6;
    }
    const sample: ImuRawSample = {
      timestampMs: T0 + i * 10,
      ax: ab[0],
      ay: ab[1],
      az: ab[2],
      gx: gb[0],
      gy: gb[1],
      gz: gb[2],
      ...(quat ? { qx: quat.x, qy: quat.y, qz: quat.z, qw: quat.w } : {}),
    };
    proc.addSample(sample);
    if ((i + 1) % hz === 0) windows.push(proc.flushWindow(T0 + (i + 1) * 10));
  }
  const netHeadingRad = windows.reduce((s, w) => s + w.deltaHeadingRad, 0);
  const steadyHeadingRad = windows.slice(1).reduce((s, w) => s + w.deltaHeadingRad, 0);
  return { windows, netHeadingRad, steadyHeadingRad };
}

const ORIENTATIONS: Record<string, Mat3> = {
  // phone upright in a front trouser pocket: world-up appears along body +Y
  vertical_front_pocket: rotAxis([1, 0, 0], -90 * DEG),
  // horizontal rear waistband, tilted 18 deg, screen facing back
  rear_waistband_tilt18: matMul(rotAxis([1, 0, 0], -18 * DEG), rotAxis([0, 0, 1], 180 * DEG)),
  // arbitrary oblique 43 deg orientation
  oblique_43: matMul(rotAxis([1, 2, -1], 43 * DEG), rotAxis([0, 1, 0], 27 * DEG)),
};

const TURN_YAW = (t: number): number => (t >= 5 && t < 7 ? -(Math.PI / 2) / 2 : 0); // right turn 90 deg over 2s

describe('OrientationInvariantImuProcessor: carry-position invariance', () => {
  for (const [name, m] of Object.entries(ORIENTATIONS)) {
    it(`${name}: 172 spm cadence within 1 spm, net right-turn heading within 2 deg`, () => {
      const hard = name === 'oblique_43';
      const sim = simulateImu({
        worldToBody: m,
        cadenceSpm: 172,
        seconds: 16,
        yawRate: TURN_YAW,
        pelvicYawAmp: hard ? 0.25 : 0,
        zipperAmp: hard ? 2.2 : 0,
        useQuaternion: hard,
      });
      const steady = sim.windows.slice(-8);
      for (const w of steady) {
        expect(w.isStepping).toBe(true);
        // never a half-frequency miss (86) or double count (344)
        expect(Math.abs(w.cadenceSpm - 172)).toBeLessThan(hard ? 2.5 : 1.0);
      }
      const mean = steady.reduce((s, w) => s + w.cadenceSpm, 0) / steady.length;
      expect(Math.abs(mean - 172)).toBeLessThan(1.0);
      // Sum after the initial 1 s moving-average warmup (full turn occurs at t = 5..7 s)
      expect(Math.abs(sim.steadyHeadingRad - -Math.PI / 2)).toBeLessThan(0.035);
      // body-frame up vector must be a unit vector reflecting the carry orientation
      const up = steady[steady.length - 1]!.upHatBody;
      expect(Math.hypot(...up)).toBeCloseTo(1, 2);
      const expectedUp = matVec(m, [0, 0, 1]);
      const dot = up[0] * expectedUp[0] + up[1] * expectedUp[1] + up[2] * expectedUp[2];
      expect(dot).toBeGreaterThan(0.97);
      expect(steady[steady.length - 1]!.carryModeHint).toBe('pelvis_pocket');
    });
  }

  it('classifies a swinging hand / armband carry as arm_or_hand, not pelvis_pocket', () => {
    const sim = simulateImu({
      worldToBody: ORIENTATIONS.oblique_43!,
      cadenceSpm: 172,
      seconds: 14,
      yawRate: () => 0,
      armSwing: true,
    });
    const last = sim.windows.slice(-4);
    expect(last.every((w) => w.carryModeHint === 'arm_or_hand')).toBe(true);
  });

  it('sign test: Northbound runner turning right 90 deg => deltaHeading ~ -pi/2 and Eastbound smoother velocity', () => {
    const sim = simulateImu({ worldToBody: ORIENTATIONS.rear_waistband_tilt18!, cadenceSpm: 172, seconds: 14, yawRate: TURN_YAW });
    expect(sim.netHeadingRad).toBeLessThan(0);
    expect(Math.abs(sim.netHeadingRad + Math.PI / 2)).toBeLessThan(0.035);

    // Feed that exact signed heading delta into the smoother at the corner.
    const sm = new GpsPaceSmoother({ smoothingProfile: 'responsive' });
    const r = rng(11);
    let x = 0;
    let y = 0;
    let lastE = { x: 0, y: 0 };
    const pts: Array<{ x: number; y: number }> = [];
    for (let s = 0; s <= 60; s++) {
      if (s <= 30) y += 3; // northbound
      else x += 3; // eastbound after the corner
      const { lat, lon } = toLatLon(x + gauss(r) * 0.4, y + gauss(r) * 0.4);
      const up = sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        accuracyM: 4,
        cadenceSpm: 172,
        isStepping: true,
        deltaHeadingRad: s === 31 ? sim.netHeadingRad : 0,
        gyroConfidence: 0.9,
      });
      expect(up.accepted).toBe(true);
      if (up.trackPoint?.lat !== undefined && up.trackPoint.lon !== undefined) {
        const px = (up.trackPoint.lon - LON0) * M_PER_DEG * COS0;
        const py = (up.trackPoint.lat - LAT0) * M_PER_DEG;
        if (s === 45) lastE = { x: px, y: py };
        if (s === 60) pts.push({ x: px - lastE.x, y: py - lastE.y });
      }
    }
    // Eastbound after the turn: displacement is positive East, ~0 North
    expect(pts).toHaveLength(1);
    expect(pts[0]!.x).toBeGreaterThan(35);
    expect(Math.abs(pts[0]!.y)).toBeLessThan(8);
    // Left turn gives the opposite sign
    const left = simulateImu({
      worldToBody: ORIENTATIONS.rear_waistband_tilt18!,
      cadenceSpm: 172,
      seconds: 14,
      yawRate: (t) => (t >= 5 && t < 7 ? Math.PI / 4 : 0),
    });
    expect(left.netHeadingRad).toBeGreaterThan(1.5);
  });

  it('chord-to-arc factor is exactly neutral for zero-mean small yaw noise', () => {
    expect(chordToArcFactor(0, 1)).toBeCloseTo(1, 6);
    for (const th of [-0.05, -0.01, 0.01, 0.05]) expect(Math.abs(chordToArcFactor(th, 1) - 1)).toBeLessThan(1e-3);
    expect(chordToArcFactor(0.8, 4)).toBeGreaterThan(1.0);
    expect(chordToArcFactor(0.8, 4)).toBeLessThan(1.2);
  });
});

// ---------------------------------------------------------------------------
// GPS path simulation
// ---------------------------------------------------------------------------
type PathFn = (arc: number) => { x: number; y: number };

function ovalPath(): { path: PathFn; length: number } {
  const S = 84.39;
  const R = 36.5;
  const P = 2 * S + 2 * Math.PI * R;
  const path: PathFn = (arc) => {
    const u = ((arc % P) + P) % P;
    if (u < S) return { x: u, y: 0 };
    const u1 = u - S;
    const semi = Math.PI * R;
    if (u1 < semi) {
      const a = -Math.PI / 2 + u1 / R;
      return { x: S + R * Math.cos(a), y: R + R * Math.sin(a) };
    }
    const u2 = u1 - semi;
    if (u2 < S) return { x: S - u2, y: 2 * R };
    const u3 = u2 - S;
    const a = Math.PI / 2 + u3 / R;
    return { x: R * Math.cos(a), y: R + R * Math.sin(a) };
  };
  return { path, length: P };
}

function headingAt(path: PathFn, arc: number): number {
  const a = path(arc - 0.5);
  const b = path(arc + 0.5);
  return Math.atan2(b.y - a.y, b.x - a.x);
}

function wrapPi(a: number): number {
  let v = a;
  while (v > Math.PI) v -= 2 * Math.PI;
  while (v < -Math.PI) v += 2 * Math.PI;
  return v;
}

interface SimPoint {
  tMs: number;
  x: number;
  y: number;
  truthX: number;
  truthY: number;
  dHeading: number;
}

/** Samples a constant-speed arc-length path at a fixed interval, with Gaussian noise. */
function samplePath(opts: {
  path: PathFn;
  totalArc: number;
  speed: number;
  intervalSec: number;
  noiseM: number;
  seed: number;
}): SimPoint[] {
  const r = rng(opts.seed);
  const out: SimPoint[] = [];
  const n = Math.floor(opts.totalArc / (opts.speed * opts.intervalSec));
  let prevH = headingAt(opts.path, 0);
  for (let k = 0; k <= n; k++) {
    const arc = k * opts.speed * opts.intervalSec;
    const p = opts.path(arc);
    const h = headingAt(opts.path, arc);
    out.push({
      tMs: T0 + Math.round(k * opts.intervalSec * 1000),
      x: p.x + gauss(r) * opts.noiseM,
      y: p.y + gauss(r) * opts.noiseM,
      truthX: p.x,
      truthY: p.y,
      dHeading: k === 0 ? 0 : wrapPi(h - prevH),
    });
    prevH = h;
  }
  return out;
}

function toTrackpoints(points: SimPoint[], accuracyM = 5): TrackPoint[] {
  let cum = 0;
  let prev: { lat: number; lon: number } | undefined;
  return points.map((p, i) => {
    const { lat, lon } = toLatLon(p.x, p.y);
    if (prev) cum += Math.hypot((lon - prev.lon) * M_PER_DEG * COS0, (lat - prev.lat) * M_PER_DEG);
    prev = { lat, lon };
    return { seq: i, timestampMs: p.tMs, lat, lon, accuracyM, cumDistanceM: cum };
  });
}

function runSmoother(points: SimPoint[], withGyro: boolean, extra?: (i: number) => Partial<GpsSample>): GpsPaceSmoother {
  const sm = new GpsPaceSmoother({ smoothingProfile: 'responsive' });
  points.forEach((p, i) => {
    const { lat, lon } = toLatLon(p.x, p.y);
    sm.addSample({
      timestampMs: p.tMs,
      lat,
      lon,
      accuracyM: 4,
      ...(withGyro ? { deltaHeadingRad: p.dHeading, gyroConfidence: 0.9 } : {}),
      ...(extra ? extra(i) : {}),
    });
  });
  return sm;
}

function relErr(actual: number, truth: number): number {
  return Math.abs(actual - truth) / truth;
}

// ---------------------------------------------------------------------------
// 2. 180 deg U-turn + torso-shadowing satellite-switch jump
// ---------------------------------------------------------------------------
describe('180 deg U-turn with a 12 m torso-shadowing satellite switch jump', () => {
  const RADIUS = 4;
  const SPEED = 3;
  const SEMI = Math.PI * RADIUS;
  const TRUTH = 200 + SEMI + 200;
  const path: PathFn = (arc) => {
    if (arc <= 200) return { x: arc, y: 0 };
    if (arc <= 200 + SEMI) {
      const a = -Math.PI / 2 + (arc - 200) / RADIUS;
      return { x: 200 + RADIUS * Math.cos(a), y: RADIUS + RADIUS * Math.sin(a) };
    }
    return { x: 200 - (arc - 200 - SEMI), y: 2 * RADIUS };
  };

  function build(withJump: boolean): { pts: SimPoint[]; jumpIdx: number[] } {
    const pts = samplePath({ path, totalArc: TRUTH, speed: SPEED, intervalSec: 1, noiseM: 0.25, seed: 21 });
    const apexIdx = Math.round((200 + SEMI / 2) / SPEED);
    const jumpIdx = [apexIdx, apexIdx + 1, apexIdx + 2];
    if (withJump) {
      // 12 m lateral / backward offset ramping in over 1-3 s (direction: behind + sideways)
      const offs: Array<[number, number]> = [
        [-4.8, 3.6],
        [-7.2, 9.6],
        [-4.8, 3.6],
      ];
      jumpIdx.forEach((idx, j) => {
        pts[idx]!.x += offs[j]![0];
        pts[idx]!.y += offs[j]![1];
      });
    }
    return { pts, jumpIdx };
  }

  it('keeps total distance within 1.5% and does not swallow the hairpin apex or the 12 m jump', () => {
    const { pts, jumpIdx } = build(true);
    const sm = runSmoother(pts, true, (i) =>
      jumpIdx.includes(i) ? { accuracyM: 22, top4AvgCn0DbHz: 33, cadenceSpm: 172, isStepping: true } : { top4AvgCn0DbHz: 38, cadenceSpm: 172, isStepping: true },
    );
    const dist = sm.getState().cumDistanceM;
    expect(relErr(dist, TRUTH)).toBeLessThan(0.015);

    // Post-run RTS on the same raw fixes (jump included) must also stay within tolerance.
    const tps = toTrackpoints(pts, 3);
    for (const idx of jumpIdx) tps[idx]!.accuracyM = 22;
    const rts = reconstructTrajectoryRts(tps);
    expect(relErr(rts.reconstructedDistanceMeters, TRUTH)).toBeLessThan(0.03);
    // hairpin apex preserved: reconstructed track reaches (most of) the 2R northing
    const maxNorthM = Math.max(...rts.trackpoints.map((tp) => ((tp.lat ?? LAT0) - LAT0) * M_PER_DEG));
    expect(maxNorthM).toBeGreaterThan(2 * RADIUS * 0.7);
    // raw (unfiltered) jump would add >=12m of fake path in the same window
    expect(rts.rawDistanceMeters).toBeGreaterThan(TRUTH);
  });

  it('does not lose the hairpin: gyro turn vs no jump baseline differ by < 1.5%', () => {
    const { pts } = build(false);
    const withGyro = runSmoother(pts, true).getState().cumDistanceM;
    expect(relErr(withGyro, TRUTH)).toBeLessThan(0.015);
  });
});

// ---------------------------------------------------------------------------
// 3. 400 m track x 5 laps & straight-line zero-inflation guard
// ---------------------------------------------------------------------------
describe('400 m standard athletics track x 5 laps', () => {
  const { path, length } = ovalPath();
  const TRUTH = 5 * length;

  for (const intervalSec of [1, 4]) {
    it(`${intervalSec} s sampling: gyro chord-to-arc smoother and RTS reconstruct within +/-0.8%`, () => {
      const pts = samplePath({ path, totalArc: TRUTH, speed: 4, intervalSec, noiseM: intervalSec === 1 ? 0.35 : 0.6, seed: 5 + intervalSec });
      const sm = runSmoother(pts, true);
      expect(Math.abs(sm.getState().cumDistanceM - TRUTH)).toBeLessThan(TRUTH * 0.008);

      const rts = reconstructTrajectoryRts(
        toTrackpoints(pts, 4),
        intervalSec === 4 ? { processNoiseAccelMps2: 1.2 } : undefined,
      );
      expect(Math.abs(rts.reconstructedDistanceMeters - TRUTH)).toBeLessThan(TRUTH * 0.008);
      if (intervalSec === 1) {
        expect(rts.rawDistanceMeters).toBeGreaterThan(TRUTH);
      } else {
        // 4s Smart Recording raw chords clip the track curves below truth; RTS recovers arc length
        expect(rts.reconstructedDistanceMeters).toBeGreaterThan(rts.rawDistanceMeters);
      }
    });
  }

  it('straight 1000 m with zero-mean noisy gyro yaw adds no systematic distance inflation', () => {
    const straight: PathFn = (arc) => ({ x: arc, y: 0 });
    const base = samplePath({ path: straight, totalArc: 1000, speed: 3.33, intervalSec: 1, noiseM: 0.6, seed: 77 });
    const r = rng(78);
    const noisy = base.map((p) => ({ ...p, dHeading: gauss(r) * 0.06 }));
    const plain = runSmoother(base, false).getState().cumDistanceM;
    const withGyro = runSmoother(noisy, true).getState().cumDistanceM;
    const truth = base[base.length - 1]!.truthX;
    expect(Math.abs(withGyro - plain)).toBeLessThan(truth * 0.003);
    expect(Math.abs(withGyro - truth)).toBeLessThan(truth * 0.02);
    // Mean over several seeds shows no one-sided bias
    let sumDiff = 0;
    for (let seed = 100; seed < 106; seed++) {
      const rr = rng(seed);
      const g = base.map((p) => ({ ...p, dHeading: gauss(rr) * 0.06 }));
      sumDiff += runSmoother(g, true).getState().cumDistanceM - plain;
    }
    expect(Math.abs(sumDiff / 6)).toBeLessThan(truth * 0.002);
  });
});

// ---------------------------------------------------------------------------
// 4. Variable-pace interval surge under canopy
// ---------------------------------------------------------------------------
describe('variable-pace interval surge under tree canopy', () => {
  it('fast-tracks a 6:30 -> 4:30 /km surge (cadence + impact) with < 3% distance error', () => {
    const warm = 2.564; // 6:30 /km
    const fast = 3.704; // 4:30 /km
    const speedAt = (t: number): number => (t < 300 ? warm : t < 320 ? warm + ((fast - warm) * (t - 300)) / 20 : fast);
    const total = 520;
    const r = rng(31);
    let x = 0;
    let truth = 0;
    const sm = new GpsPaceSmoother({ smoothingProfile: 'responsive' });
    let rejected = 0;
    const speedSamples = new Map<number, number>();
    for (let s = 0; s <= total; s++) {
      if (s > 0) {
        const v = (speedAt(s) + speedAt(s - 1)) / 2;
        x += v;
        truth += v;
      }
      const shaded = s >= 240;
      const surgeFrac = Math.min(1, Math.max(0, (speedAt(s) - warm) / (fast - warm)));
      // Moderate 1.2 m per-axis GNSS jitter under canopy stays physical while testing low CN0 / elevated accuracyM
      const { lat, lon } = toLatLon(x + gauss(r) * (shaded ? 1.2 : 0.6), gauss(r) * (shaded ? 1.2 : 0.6));
      const up = sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        accuracyM: shaded ? 14 : 4,
        top4AvgCn0DbHz: shaded ? 25 : 38,
        cadenceSpm: 168 + 16 * surgeFrac,
        isStepping: true,
        verticalOscillationRmsG: 0.3 * (1 + 0.35 * surgeFrac),
        deltaHeadingRad: 0,
        gyroConfidence: 0.9,
      });
      if (!up.accepted) rejected++;
      speedSamples.set(s, up.smoothedSpeedMps);
    }
    expect(rejected).toBeLessThanOrEqual(Math.ceil(total * 0.01));
    // Under shaded canopy without Doppler, surge pace catches up promptly (no false suppression)
    expect(speedSamples.get(335)!).toBeGreaterThan(warm + (fast - warm) * 0.5);
    expect(speedSamples.get(345)!).toBeGreaterThan(fast * 0.85);
    expect(speedSamples.get(360)!).toBeGreaterThan(fast * 0.9);
    expect(speedSamples.get(360)!).toBeLessThan(fast * 1.1);
    expect(relErr(sm.getState().cumDistanceM, truth)).toBeLessThan(0.03);
    const snap = sm.getState();
    expect(snap.paceConfidence).not.toBe('low');
  });
});

// ---------------------------------------------------------------------------
// 5. gap.ts flat-ground elevation jitter zero-bias
// ---------------------------------------------------------------------------
describe('gap.ts elevation jitter zero-bias', () => {
  function runWithElevation(distanceM: number, speed: number, elevAt: (d: number) => number, noiseAmp: number, seed: number): TrackPoint[] {
    const r = rng(seed);
    const tps: TrackPoint[] = [];
    const n = Math.floor(distanceM / speed);
    for (let s = 0; s <= n; s++) {
      const d = s * speed;
      const { lat, lon } = toLatLon(d, 0);
      tps.push({
        seq: s,
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        cumDistanceM: d,
        elevationM: 20 + elevAt(d) + (r() * 2 - 1) * noiseAmp,
      });
    }
    return tps;
  }

  it('5000 m flat with +/-1.2 m elevation noise stays within 1.5 s/km of the true pace', () => {
    const paceSecPerKm = 300;
    const tps = runWithElevation(5000, 1000 / paceSecPerKm, () => 0, 1.2, 9);
    const gap = computeActivityAverageGap(tps);
    expect(gap).not.toBeNull();
    expect(Math.abs(gap! - paceSecPerKm)).toBeLessThan(1.5);
  });

  it('true 6% continuous climb keeps an accurate Minetti GAP ratio', () => {
    const paceSecPerKm = 360;
    const tps = runWithElevation(3000, 1000 / paceSecPerKm, (d) => 0.06 * d, 1.2, 10);
    const gap = computeActivityAverageGap(tps)!;
    const expected = calculateGapSecPerKm(paceSecPerKm, 0.06);
    expect(gap).toBeLessThan(paceSecPerKm);
    expect(Math.abs(gap - expected) / expected).toBeLessThan(0.03);
  });
});

// ---------------------------------------------------------------------------
// 6. Hermite overshoot guard & sub-second workoutRunner splitting
// ---------------------------------------------------------------------------
describe('guarded Hermite arc length', () => {
  it('does not fabricate travel on a sharp U-turn with p0 == p1', () => {
    const len = guardedHermiteArcLength(0, 0, 4, 0, -4, 0, 1, 10);
    expect(len).toBeLessThan(0.5); // unguarded cubic Hermite would invent ~2 m
    expect(Number.isFinite(len)).toBe(true);
  });

  it('matches the chord on a straight constant-velocity interval', () => {
    expect(guardedHermiteArcLength(10, 0, 10, 0, 10, 0, 1, 35)).toBeCloseTo(10, 1);
  });
});

describe('WorkoutRunnerEngine sub-second boundary interpolation', () => {
  const mkStep = (index: number, meters: number, role: ExpandedStep['role']): ExpandedStep => ({
    index,
    role,
    label: `S${index}`,
    duration: { kind: 'distance', meters },
    paceSource: 'none',
    estimatedDistanceMeters: meters,
    estimatedDurationSec: meters / 3.2,
  });

  it('emits interpolated km_split / step boundaries from 5 s batched ticks and carries leftovers', () => {
    const engine = new WorkoutRunnerEngine({ mode: 'gps', steps: [mkStep(0, 1000, 'warmup'), mkStep(1, 500, 'work'), mkStep(2, 300, 'cooldown')] });
    const start = T0;
    const events = [...engine.start(start)];
    for (let s = 5; s <= 600; s += 5) {
      events.push(...engine.tick({ timestampMs: start + s * 1000, cumDistanceM: 3.2 * s, currentPaceSecPerKm: 312.5 }));
    }
    const km = events.filter((e) => e.type === 'km_split');
    expect(km).toHaveLength(1);
    const split = km[0]!;
    if (split.type !== 'km_split') throw new Error('unreachable');
    // 1000 m at 3.2 m/s = 312.5 s: lies strictly inside the 310..315 tick
    expect(split.timestampMs).toBe(start + 312_500);
    expect(split.splitElapsedSec).toBeCloseTo(312.5, 1);
    expect(split.splitDistanceMeters).toBeCloseTo(1000, 3);
    expect(split.totalDistanceMeters).toBeCloseTo(1000, 3);

    const done = events.filter((e) => e.type === 'step_completed');
    expect(done.length).toBeGreaterThanOrEqual(3);
    const lap0 = done[0]!;
    if (lap0.type !== 'step_completed') throw new Error('unreachable');
    expect(lap0.timestampMs).toBe(start + 312_500);
    expect(lap0.lap.distanceMeters).toBeCloseTo(1000, 3);
    expect(lap0.lap.elapsedSec).toBeCloseTo(312.5, 1);
    const lap1 = done[1]!;
    if (lap1.type !== 'step_completed') throw new Error('unreachable');
    // leftover 16 m of the 5 s tick are carried: step 1 (500 m) ends at 312.5 + 156.25 s
    expect(lap1.timestampMs).toBe(start + 468_750);
    expect(lap1.lap.distanceMeters).toBeCloseTo(500, 3);
    expect(lap1.lap.elapsedSec).toBeCloseTo(156.25, 1);
    const lap2 = done[2]!;
    if (lap2.type !== 'step_completed') throw new Error('unreachable');
    expect(lap2.lap.distanceMeters).toBeCloseTo(300, 3);
    expect(lap2.timestampMs).toBe(start + 562_500);
    expect(lap2.lap.elapsedSec).toBeCloseTo(93.75, 1);
  });

  it('crosses several tiny steps inside one tick without losing distance', () => {
    const engine = new WorkoutRunnerEngine({ mode: 'gps', steps: [mkStep(0, 20, 'work'), mkStep(1, 20, 'rest'), mkStep(2, 20, 'work'), mkStep(3, 1000, 'cooldown')] });
    const start = T0;
    engine.start(start);
    const ev = engine.tick({ timestampMs: start + 5000, cumDistanceM: 50 });
    const done = ev.filter((e) => e.type === 'step_completed');
    expect(done).toHaveLength(2);
    const sum = done.reduce((s, e) => s + (e.type === 'step_completed' ? e.lap.distanceMeters : 0), 0);
    expect(sum).toBeCloseTo(40, 3);
    expect(engine.getSnapshot().stepDistanceMeters).toBeCloseTo(10, 3);
  });
});

// ---------------------------------------------------------------------------
// 7. 3-hour marathon RTS benchmark
// ---------------------------------------------------------------------------
describe('3-hour RTS performance & stability', () => {
  it('reconstructs 10,800 1 Hz points quickly with no NaN/Infinity', () => {
    const wave: PathFn = (arc) => ({ x: arc, y: 250 * Math.sin(arc / 1800) });
    const speed = 3.9;
    const n = 10_800;
    // truth: numerical arc length of the wavy course
    let truth = 0;
    let prev = wave(0);
    for (let k = 1; k <= n; k++) {
      const p = wave(k * speed);
      truth += Math.hypot(p.x - prev.x, p.y - prev.y);
      prev = p;
    }
    const pts: SimPoint[] = [];
    const r = rng(99);
    for (let k = 0; k <= n; k++) {
      const p = wave(k * speed);
      pts.push({ tMs: T0 + k * 1000, x: p.x + gauss(r) * 2.5, y: p.y + gauss(r) * 2.5, truthX: p.x, truthY: p.y, dHeading: 0 });
    }
    const tps = toTrackpoints(pts, 5).map((tp, i) => ({ ...tp, elevationM: 10 + 5 * Math.sin(i / 900), hrBpm: 150, cadenceSpm: 170 }));
    const t1 = performance.now();
    const res = reconstructTrajectoryRts(tps);
    const ms = performance.now() - t1;
    // eslint-disable-next-line no-console
    console.log(`[bench] reconstructTrajectoryRts 10,800 points: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(500);
    expect(res.trackpoints).toHaveLength(tps.length);
    for (const tp of res.trackpoints) {
      expect(Number.isFinite(tp.lat!)).toBe(true);
      expect(Number.isFinite(tp.lon!)).toBe(true);
      expect(Number.isFinite(tp.cumDistanceM)).toBe(true);
      if (tp.smoothedPaceSecPerKm !== undefined) expect(Number.isFinite(tp.smoothedPaceSecPerKm)).toBe(true);
      if (tp.gapSecPerKm !== undefined) expect(Number.isFinite(tp.gapSecPerKm)).toBe(true);
    }
    expect(Number.isFinite(res.reconstructedDistanceMeters)).toBe(true);
    expect(res.rawDistanceMeters).toBeGreaterThan(truth);
    expect(relErr(res.reconstructedDistanceMeters, truth)).toBeLessThan(0.03);
    expect(res.qualityScore).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 8. v0.1.34 regression: walking while holding phone to view screen
// ---------------------------------------------------------------------------
describe('v0.1.34 walking while holding phone does not falsely auto-pause', () => {
  it('detects damped 100 spm handheld walking steps while rejecting stationary jitter', () => {
    const tilt40 = rotAxis([1, 0, 0], 40 * DEG);
    const quat = matToQuat(tilt40);
    const walkProc = new OrientationInvariantImuProcessor();
    const walkHz = 100;
    const fs = 100 / 60; // 1.667 Hz walking cadence
    const walkWindows: ImuKinematicsWindow[] = [];
    for (let i = 0; i < 12 * walkHz; i++) {
      const t = i / walkHz;
      const aw: Vec3 = [
        0.25 * Math.sin(2 * Math.PI * (fs / 2) * t),
        0.35 * Math.sin(2 * Math.PI * fs * t + 0.8),
        STANDARD_GRAVITY_MPS2 + 0.95 * Math.sin(2 * Math.PI * fs * t),
      ];
      const ab = matVec(tilt40, aw);
      walkProc.addSample({
        timestampMs: T0 + i * 10,
        ax: ab[0],
        ay: ab[1],
        az: ab[2],
        qx: quat.x,
        qy: quat.y,
        qz: quat.z,
        qw: quat.w,
      });
      if ((i + 1) % walkHz === 0) {
        walkWindows.push(walkProc.flushWindow(T0 + (i + 1) * 10));
      }
    }
    const steady = walkWindows.slice(-6);
    for (const w of steady) {
      expect(w.isStepping).toBe(true);
      expect(Math.abs(w.cadenceSpm - 100)).toBeLessThan(2);
    }

    const stillProc = new OrientationInvariantImuProcessor();
    const stillWindows: ImuKinematicsWindow[] = [];
    for (let i = 0; i < 6 * walkHz; i++) {
      const t = i / walkHz;
      const aw: Vec3 = [
        0.08 * Math.sin(2 * Math.PI * 1.9 * t),
        0.08 * Math.cos(2 * Math.PI * 1.4 * t),
        STANDARD_GRAVITY_MPS2 + 0.15 * Math.sin(2 * Math.PI * 1.7 * t),
      ];
      const ab = matVec(tilt40, aw);
      stillProc.addSample({
        timestampMs: T0 + i * 10,
        ax: ab[0],
        ay: ab[1],
        az: ab[2],
        qx: quat.x,
        qy: quat.y,
        qz: quat.z,
        qw: quat.w,
      });
      if ((i + 1) % walkHz === 0) {
        stillWindows.push(stillProc.flushWindow(T0 + (i + 1) * 10));
      }
    }
    for (const w of stillWindows) {
      expect(w.isStepping).toBe(false);
      expect(w.cadenceSpm).toBe(0);
    }
  });

  it('keeps walking at 1.15 m/s active without auto-pause when IMU isStepping is undefined', () => {
    const sm = new GpsPaceSmoother({
      autoPauseEnabled: true,
      autoPauseSpeedThresholdMps: 0.7,
      autoPauseSustainedSec: 3,
      maxAccuracyM: 45,
      softAccuracyM: 20,
    });
    for (let s = 0; s <= 20; s++) {
      const { lat, lon } = toLatLon(0, s * 1.15);
      const up = sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        accuracyM: 8,
        speedMps: 1.15,
        speedAccuracyMps: 0.9,
        isStepping: undefined,
      });
      expect(up.accepted).toBe(true);
      expect(up.isPaused).toBe(false);
    }
    const snap = sm.getState();
    expect(snap.isPaused).toBe(false);
    expect(snap.movingSec).toBe(20);
    expect(snap.cumDistanceM).toBeGreaterThanOrEqual(20);
    expect(snap.cumDistanceM).toBeLessThanOrEqual(26);
  });
});

// ---------------------------------------------------------------------------
// 9. v0.1.35 incremental DSP hardening & explicit CarryMode
// ---------------------------------------------------------------------------
describe('v0.1.35 ZUPT anti-leak, handling transient gate, broadband impact & single-arm cadence', () => {
  it('rear_pocket blocks red-light 0.8-1.7 m/s multipath drift from bypassing ZUPT lock', () => {
    const explicitWaist = resolveImuSteppingDecision({
      hwImuActive: true,
      imuIsStepping: false,
      imuHasProvenSteps: true,
      bleSaysStepping: false,
      carryModePreference: 'rear_pocket',
      detectedCarryMode: 'unknown',
      verticalImpactRmsG: 0.01,
      effectiveSpeedMps: 1.4,
      accuracyM: 9,
      effectiveSpeedAccMps: 0.7,
    });
    expect(explicitWaist.effectiveCarryMode).toBe('pelvis_pocket');
    expect(explicitWaist.allowWalkingExemption).toBe(false);
    expect(explicitWaist.isStepping).toBe(false);

    const autoWaist = resolveImuSteppingDecision({
      hwImuActive: true,
      imuIsStepping: false,
      imuHasProvenSteps: true,
      bleSaysStepping: false,
      carryModePreference: 'auto',
      detectedCarryMode: 'pelvis_pocket',
      verticalImpactRmsG: 0.04,
      effectiveSpeedMps: 1.25,
      accuracyM: 8,
      effectiveSpeedAccMps: 0.5,
    });
    expect(autoWaist.allowWalkingExemption).toBe(false);
    expect(autoWaist.isStepping).toBe(false);

    // Feed that locked decision into GpsPaceSmoother -> zero drift and clean auto-pause
    const sm = new GpsPaceSmoother({
      autoPauseEnabled: true,
      autoPauseSpeedThresholdMps: 0.7,
      autoPauseSustainedSec: 3,
    });
    for (let s = 0; s <= 5; s++) {
      const { lat, lon } = toLatLon(0, s * 1.4);
      const up = sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        accuracyM: 9,
        speedMps: 1.4,
        speedAccuracyMps: 0.7,
        isStepping: explicitWaist.isStepping,
      });
      if (s > 0) expect(up.deltaDistanceM).toBe(0);
    }
    expect(sm.getState().isPaused).toBe(true);
    expect(sm.getState().cumDistanceM).toBe(0);
  });

  it('handheld and post-extraction auto modes allow genuine walking while blocking handling spikes', () => {
    const handheld = resolveImuSteppingDecision({
      hwImuActive: true,
      imuIsStepping: false,
      imuHasProvenSteps: true,
      bleSaysStepping: false,
      carryModePreference: 'handheld',
      detectedCarryMode: 'pelvis_pocket',
      verticalImpactRmsG: 0.01,
      effectiveSpeedMps: 1.05,
      accuracyM: 8,
      effectiveSpeedAccMps: 0.9,
    });
    expect(handheld.effectiveCarryMode).toBe('arm_or_hand');
    expect(handheld.allowWalkingExemption).toBe(true);
    expect(handheld.isStepping).toBeUndefined();

    const autoAfterExtract = resolveImuSteppingDecision({
      hwImuActive: true,
      imuIsStepping: false,
      imuHasProvenSteps: true,
      bleSaysStepping: false,
      carryModePreference: 'auto',
      detectedCarryMode: 'unknown',
      isHandlingTransient: false,
      recentHandlingGrace: false,
      verticalImpactRmsG: 0.04,
      effectiveSpeedMps: 1.0,
      accuracyM: 8,
      effectiveSpeedAccMps: 1.0,
    });
    expect(autoAfterExtract.allowWalkingExemption).toBe(true);
    expect(autoAfterExtract.isStepping).toBeUndefined();

    const duringHandling = resolveImuSteppingDecision({
      hwImuActive: true,
      imuIsStepping: false,
      imuHasProvenSteps: true,
      bleSaysStepping: false,
      carryModePreference: 'auto',
      detectedCarryMode: 'unknown',
      isHandlingTransient: true,
      verticalImpactRmsG: 0.45,
      effectiveSpeedMps: 1.0,
      accuracyM: 10,
      effectiveSpeedAccMps: 1.1,
    });
    expect(duringHandling.allowWalkingExemption).toBe(false);
    expect(duringHandling.isStepping).toBe(false);
  });

  it('handling transient gate suppresses 60 deg pocket extraction without breaking pure-yaw 180 deg turn', () => {
    const hz = 100;
    const proc = new OrientationInvariantImuProcessor({ carryModePreference: 'auto' });
    const fs = 172 / 60;
    let sawHandling = false;
    let rawAfterExtract: string = 'pelvis_pocket';
    for (let i = 0; i < 16 * hz; i++) {
      const t = i / hz;
      // Straight rear-waistband run, then tilted 60 deg over t=8..8.8 s (extracting phone)
      const tiltRad = t < 8 ? 0 : t < 8.8 ? ((t - 8) / 0.8) * 60 * DEG : 60 * DEG;
      const m = rotAxis([1, 0, 0], tiltRad);
      const q = matToQuat(m);
      const aw: Vec3 = [0.6 * Math.sin(2 * Math.PI * (fs / 2) * t), 0.9 * Math.sin(2 * Math.PI * fs * t), STANDARD_GRAVITY_MPS2 + 3.4 * Math.sin(2 * Math.PI * fs * t)];
      const gw: Vec3 = [t >= 8 && t < 8.8 ? (60 * DEG) / 0.8 : 0, 0, 0];
      const ab = matVec(m, aw);
      const gb = matVec(m, gw);
      proc.addSample({ timestampMs: T0 + i * 10, ax: ab[0], ay: ab[1], az: ab[2], gx: gb[0], gy: gb[1], gz: gb[2], qx: q.x, qy: q.y, qz: q.z, qw: q.w });
      if ((i + 1) % hz === 0) {
        const w = proc.flushWindow(T0 + (i + 1) * 10);
        if (Math.round(t) >= 8 && Math.round(t) <= 10) {
          if (w.isHandlingTransient) {
            sawHandling = true;
            expect(w.deltaHeadingRad).toBe(0);
            expect(w.gyroConfidence).toBe(0);
            rawAfterExtract = w.rawCarryModeHint;
          }
        }
      }
    }
    expect(sawHandling).toBe(true);
    expect(rawAfterExtract).toBe('unknown');

    // Pure-yaw 180 deg turn in 0.65 s (4.83 rad/s around upHat, zero tilt) must NOT trigger handling gate
    const yawProc = new OrientationInvariantImuProcessor({ carryModePreference: 'rear_pocket' });
    let yawTriggered = false;
    for (let i = 0; i < 6 * hz; i++) {
      const t = i / hz;
      const wz = t >= 2 && t < 2.65 ? Math.PI / 0.65 : 0;
      yawProc.addSample({
        timestampMs: T0 + i * 10,
        ax: 0,
        ay: 0,
        az: STANDARD_GRAVITY_MPS2 + 3.2 * Math.sin(2 * Math.PI * fs * t),
        gx: 0,
        gy: 0,
        gz: wz,
        qx: 0,
        qy: 0,
        qz: 0,
        qw: 1,
      });
      if ((i + 1) % hz === 0) {
        const w = yawProc.flushWindow(T0 + (i + 1) * 10);
        if (w.isHandlingTransient) yawTriggered = true;
      }
    }
    expect(yawTriggered).toBe(false);

    // GpsPaceSmoother accumulates straight distance normally while skipping false U-turn damping
    const sm = new GpsPaceSmoother({ smoothingProfile: 'responsive' });
    for (let s = 0; s <= 15; s++) {
      const { lat, lon } = toLatLon(0, s * 3.0);
      sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        accuracyM: 4,
        deltaHeadingRad: s >= 8 && s <= 10 ? 1.5 : 0,
        gyroConfidence: 0.9,
        isHandlingTransient: s >= 8 && s <= 10,
      });
    }
    expect(sm.getState().cumDistanceM).toBeGreaterThan(41);
    expect(sm.getState().cumDistanceM).toBeLessThan(49);
  });

  it('initial 6500 ms pocket-insertion settling gates rear_pocket/auto but not handheld', () => {
    const hz = 50;
    const pocket = new OrientationInvariantImuProcessor({ carryModePreference: 'rear_pocket', initialSettlingMs: 6500 });
    const hand = new OrientationInvariantImuProcessor({ carryModePreference: 'handheld', initialSettlingMs: 6500 });
    for (let i = 0; i < 8 * hz; i++) {
      const s: ImuRawSample = { timestampMs: T0 + i * 20, ax: 0, ay: 0, az: STANDARD_GRAVITY_MPS2, qx: 0, qy: 0, qz: 0, qw: 1 };
      pocket.addSample(s);
      hand.addSample(s);
    }
    expect(pocket.getSnapshot(T0 + 3000).isHandlingTransient).toBe(true);
    expect(pocket.getSnapshot(T0 + 7000).isHandlingTransient).toBe(false);
    expect(hand.getSnapshot(T0 + 3000).isHandlingTransient).toBe(false);
  });

  it('204 spm sprint preserves broadband verticalImpactRmsG and detects high cadence cleanly', () => {
    const hz = 100;
    const proc = new OrientationInvariantImuProcessor({ carryModePreference: 'rear_pocket' });
    const fs = 204 / 60; // 3.4 Hz
    let lastWin: ImuKinematicsWindow | null = null;
    for (let i = 0; i < 8 * hz; i++) {
      const t = i / hz;
      const aV = 3.2 * Math.sin(2 * Math.PI * fs * t) + 3.0 * Math.sin(2 * Math.PI * (fs * 2) * t);
      proc.addSample({
        timestampMs: T0 + i * 10,
        ax: 0,
        ay: 0,
        az: STANDARD_GRAVITY_MPS2 + aV,
        qx: 0,
        qy: 0,
        qz: 0,
        qw: 1,
      });
      if ((i + 1) % hz === 0) lastWin = proc.flushWindow(T0 + (i + 1) * 10);
    }
    expect(lastWin).not.toBeNull();
    expect(lastWin!.isStepping).toBe(true);
    expect(Math.abs(lastWin!.cadenceSpm - 204)).toBeLessThan(2);
    // Theoretical broadband RMS of 3.2 m/s^2 (3.4 Hz) + 3.0 m/s^2 (6.8 Hz) is 0.316 g.
    // First-order 0.8-12 Hz filter retains ~0.285 g (~90%), vs narrowband 3.8 Hz losing the 6.8 Hz harmonic.
    expect(lastWin!.verticalImpactRmsG).toBeGreaterThan(0.27);
    expect(lastWin!.verticalImpactRmsG).toBeLessThan(0.35);
  });

  it('single-arm swing doubles 85 rpm run to ~170 spm without doubling 110 spm brisk walk', () => {
    const hz = 100;
    // Single-arm 170 spm run dominated by 1.417 Hz arm swing (85 rpm) + vertical impact harmonics
    const armRun = new OrientationInvariantImuProcessor({ carryModePreference: 'handheld' });
    let runWin: ImuKinematicsWindow | null = null;
    for (let i = 0; i < 10 * hz; i++) {
      const t = i / hz;
      const fArm = 85 / 60;
      armRun.addSample({
        timestampMs: T0 + i * 10,
        ax: 8.5 * Math.sin(2 * Math.PI * fArm * t),
        ay: 6.5 * Math.cos(2 * Math.PI * fArm * t),
        az: STANDARD_GRAVITY_MPS2 + 3.8 * Math.sin(2 * Math.PI * fArm * t) + 1.1 * Math.sin(2 * Math.PI * (fArm * 2) * t + 0.4),
        gx: 3.1 * Math.sin(2 * Math.PI * fArm * t),
        gy: 2.0 * Math.cos(2 * Math.PI * fArm * t),
        gz: 0,
        qx: 0,
        qy: 0,
        qz: 0,
        qw: 1,
      });
      if ((i + 1) % hz === 0) runWin = armRun.flushWindow(T0 + (i + 1) * 10);
    }
    expect(runWin).not.toBeNull();
    expect(runWin!.isStepping).toBe(true);
    expect(Math.abs(runWin!.cadenceSpm - 170)).toBeLessThan(3);

    // Brisk swinging walk at 110 spm with low vertical impact must NOT double to 220 spm
    const armWalk = new OrientationInvariantImuProcessor({ carryModePreference: 'handheld' });
    let walkWin: ImuKinematicsWindow | null = null;
    for (let i = 0; i < 10 * hz; i++) {
      const t = i / hz;
      const fWalk = 110 / 60;
      armWalk.addSample({
        timestampMs: T0 + i * 10,
        ax: 4.0 * Math.sin(2 * Math.PI * (fWalk / 2) * t),
        ay: 3.0 * Math.cos(2 * Math.PI * (fWalk / 2) * t),
        az: STANDARD_GRAVITY_MPS2 + 1.1 * Math.sin(2 * Math.PI * fWalk * t),
        gx: 1.8 * Math.sin(2 * Math.PI * (fWalk / 2) * t),
        gy: 0,
        gz: 0,
        qx: 0,
        qy: 0,
        qz: 0,
        qw: 1,
      });
      if ((i + 1) % hz === 0) walkWin = armWalk.flushWindow(T0 + (i + 1) * 10);
    }
    expect(walkWin).not.toBeNull();
    expect(walkWin!.isStepping).toBe(true);
    expect(Math.abs(walkWin!.cadenceSpm - 110)).toBeLessThan(2);
  });
});

// ---------------------------------------------------------------------------
// 10. v0.1.36 regression: flat 400m track GPS elevation jitter & RTS smoothing
// ---------------------------------------------------------------------------
describe('v0.1.36 flat 400m track elevation jitter suppression', () => {
  it('suppresses +/-3.5 m GPS altitude jitter on a flat 400 m track in both live smoother and RTS output', () => {
    const { path } = ovalPath();
    const sm = new GpsPaceSmoother({ elevationDeadbandM: 4 });
    const r = rng(20261231);
    const totalSec = 600;
    for (let s = 0; s <= totalSec; s++) {
      const p = path(s * 3.0);
      const { lat, lon } = toLatLon(p.x, p.y);
      sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        elevationM: 31 + (r() * 2 - 1) * 3.5,
        accuracyM: 4,
      });
    }
    expect(sm.getState().elevationGainM).toBeLessThan(15);

    const rts = reconstructTrajectoryRts(sm.getTrackPoints(), { elevationSource: 'gps' });
    const rtsElev = computeElevationGainLoss(rts.smoothedElevationMeters, 4);
    expect(rtsElev.gainMeters).toBeLessThan(10);
  });
});

// ---------------------------------------------------------------------------
// 11. v1.0.1 regression: live grade/alert stability, km_split at step boundary,
//     and 400m stadium oval manifold alignment
// ---------------------------------------------------------------------------
describe('v1.0.1 flat-track live pace/alerts, km_split boundaries, and track oval aligner', () => {
  it('keeps gradePercent at 0 and alertPaceSecPerKm stable under +/-2.5 m flat GPS altitude jitter, and suppresses low-confidence alerts', () => {
    const { path } = ovalPath();
    const sm = new GpsPaceSmoother({ smoothingProfile: 'balanced', elevationDeadbandM: 4 });
    const policy = new PaceAlertPolicy({
      graceWindowSec: 15,
      outOfZoneDurationSec: 12,
      cooldownSec: 45,
      toleranceSecPerKm: 8,
    });
    const r = rng(20261232);
    // Steady 5:33/km (3.0 m/s) for 400 s on a flat 400 m oval with +/-2.5 m GPS altitude jitter
    let lastAlertPace: number | undefined;
    let zeroGradeCount = 0;
    let checkedCount = 0;
    for (let s = 0; s <= 400; s++) {
      const p = path(s * 3.0);
      const { lat, lon } = toLatLon(p.x, p.y);
      const u = sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        elevationM: 31 + (r() * 2 - 1) * 2.5,
        accuracyM: 4,
        cadenceSpm: 173,
        isStepping: true,
      });
      if (s >= 60) {
        checkedCount++;
        if (u.gradePercent === 0) zeroGradeCount++;
        expect(Math.abs(u.gradePercent)).toBeLessThanOrEqual(3.5);
        expect(u.alertPaceSecPerKm).toBeDefined();
        expect(u.alertPaceSecPerKm!).toBeGreaterThan(290);
        expect(u.alertPaceSecPerKm!).toBeLessThan(380);
        if (lastAlertPace !== undefined) {
          expect(Math.abs(u.alertPaceSecPerKm! - lastAlertPace)).toBeLessThan(12);
        }
        lastAlertPace = u.alertPaceSecPerKm;
      }
    }
    expect(zeroGradeCount / checkedCount).toBeGreaterThanOrEqual(0.95);

    // Low-confidence GPS glitch must NOT fire a false pace alert
    for (let s = 0; s <= 40; s++) {
      const cue = policy.evaluate({
        timestampMs: T0 + s * 1000,
        stepIndex: 0,
        stepElapsedSec: s,
        targetPaceRangeSecPerKm: [330, 350],
        currentPaceSecPerKm: 220, // extreme fake spike
        isPaused: false,
        isLowConfidence: true,
      });
      expect(cue).toBeNull();
    }
  });

  it('emits both km_split #2 and step_started at 2000 m boundary with natural bilingual phrasing', () => {
    const steps: ExpandedStep[] = [
      {
        index: 0,
        role: 'warmup',
        label: '2 km 慢跑热身',
        duration: { kind: 'distance', meters: 2000 },
        paceSource: 'override',
        resolvedPaceRangeSecPerKm: [375, 395],
        estimatedDistanceMeters: 2000,
        estimatedDurationSec: 770,
      },
      {
        index: 1,
        role: 'work',
        label: '5 km 乳酸阈节奏跑',
        duration: { kind: 'distance', meters: 5000 },
        paceSource: 'override',
        resolvedPaceRangeSecPerKm: [330, 350],
        estimatedDistanceMeters: 5000,
        estimatedDurationSec: 1700,
      },
    ];
    const engine = new WorkoutRunnerEngine({ mode: 'gps', steps, splitDistanceMeters: 1000 });
    engine.start(T0);

    let boundaryEvents: ReturnType<WorkoutRunnerEngine['tick']> = [];
    for (let s = 1; s <= 670; s++) {
      const evts = engine.tick({
        timestampMs: T0 + s * 1000,
        deltaDistanceM: 3.0,
        currentPaceSecPerKm: 333,
      });
      if (evts.some((e) => e.type === 'km_split' && e.splitNumber === 2)) {
        boundaryEvents = evts;
      }
    }

    const km2 = boundaryEvents.find((e) => e.type === 'km_split' && e.splitNumber === 2);
    const stepStarted = boundaryEvents.find((e) => e.type === 'step_started');
    expect(km2).toBeDefined();
    expect(stepStarted).toBeDefined();

    if (km2 && km2.type === 'km_split') {
      const cue = buildCoachCueFromRunnerEvent(km2, 'metric');
      expect(cue.text['zh-CN']).toMatch(/^已完成第2公里，上一公里配速/);
      expect(cue.text.en).toMatch(/^Kilometer 2 complete\. Last kilometer pace /);
    }
  });

  it('alignTrackOvalTrajectory tightens noisy 17-lap 400 m tracks and skips road/figure-8 routes', () => {
    // 1. Noisy 17-lap 400 m track (+/-2.5 m radial scatter)
    const { path } = ovalPath();
    const r = rng(40017);
    const trackPts: TrackPoint[] = [];
    let cum = 0;
    const totalSec = 2265;
    for (let s = 0; s <= totalSec; s++) {
      const d = s * 3.0;
      const p = path(d);
      const radialNoise = (r() * 2 - 1) * 2.5;
      // Offset radially along approximate outward normal
      const pNext = path(d + 1);
      const tx = pNext.x - p.x;
      const ty = pNext.y - p.y;
      const tLen = Math.hypot(tx, ty) || 1;
      const nx = -ty / tLen;
      const ny = tx / tLen;
      const { lat, lon } = toLatLon(p.x + nx * radialNoise, p.y + ny * radialNoise);
      if (s > 0) cum += 3.0;
      trackPts.push({
        seq: s,
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        elevationM: 31,
        accuracyM: 3,
        cumDistanceM: cum,
        isPaused: false,
        hrBpm: 165,
        cadenceSpm: 173,
      });
    }

    const ovalRes = alignTrackOvalTrajectory(trackPts);
    expect(ovalRes.applied).toBe(true);
    expect(ovalRes.fit).toBeDefined();
    expect(ovalRes.fit!.perimeterM).toBeGreaterThanOrEqual(390);
    expect(ovalRes.fit!.perimeterM).toBeLessThanOrEqual(410);
    expect(ovalRes.fit!.alignedP90RadialErrorM).toBeLessThan(0.6);
    expect(ovalRes.trackpoints[ovalRes.trackpoints.length - 1]!.cumDistanceM).toBe(cum);
    expect(ovalRes.trackpoints[100]!.hrBpm).toBe(165);

    // 2. Point-to-point road run -> MUST NOT apply
    const roadPts: TrackPoint[] = [];
    for (let s = 0; s <= 600; s++) {
      const { lat, lon } = toLatLon(s * 3.0, Math.sin(s * 0.01) * 20);
      roadPts.push({
        seq: s,
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        cumDistanceM: s * 3.0,
        isPaused: false,
      });
    }
    expect(alignTrackOvalTrajectory(roadPts).applied).toBe(false);

    // 3. Figure-8 park loop -> MUST NOT apply
    const fig8Pts: TrackPoint[] = [];
    const totalFig8 = 800;
    for (let s = 0; s <= totalFig8; s++) {
      const theta = (s / 200) * 2 * Math.PI; // 4 full laps
      const x = 60 * Math.sin(theta);
      const y = 30 * Math.sin(2 * theta);
      const { lat, lon } = toLatLon(x, y);
      fig8Pts.push({
        seq: s,
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        cumDistanceM: s * 2.5,
        isPaused: false,
      });
    }
    expect(alignTrackOvalTrajectory(fig8Pts).applied).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 12. v1.0.2 regression: Codex Astra P1-01..P1-06 behavioral verification
// ---------------------------------------------------------------------------
describe('v1.0.2 Astra P1 behavioral regression tests', () => {
  it('P1-02: watch late-start 30s + late-stop 0/1/10/30s keeps 0s offset, never backfills pre-start HR, and preserves phone metrics', () => {
    const tps: TrackPoint[] = [];
    for (let s = 0; s <= 600; s++) {
      tps.push({
        seq: s,
        timestampMs: T0 + s * 1000,
        lat: LAT0 + (s * 3.0) / M_PER_DEG,
        lon: LON0,
        cumDistanceM: s * 3.0,
        smoothedPaceSecPerKm: 333,
      });
    }
    const phone: ActivityRecord = {
      id: 'phone_late_watch',
      source: 'phone_gps',
      startedAt: new Date(T0).toISOString(),
      endedAt: new Date(T0 + 600_000).toISOString(),
      elapsedSec: 600,
      movingSec: 600,
      distanceMeters: 1800,
      avgPaceSecPerKm: 333,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
      laps: [
        { lapIndex: 0, label: 'Warmup', distanceMeters: 900, elapsedSec: 300, movingSec: 300, avgPaceSecPerKm: 333 },
        { lapIndex: 1, label: 'Main', distanceMeters: 900, elapsedSec: 300, movingSec: 300, avgPaceSecPerKm: 333 },
      ],
      trackpoints: tps,
    };

    for (const lateStopSec of [0, 1, 10, 30]) {
      const samples = [];
      for (let s = 30; s <= 600 + lateStopSec; s++) {
        samples.push({ timestampMs: T0 + s * 1000, hrBpm: s < 300 ? 145 : 172, cadenceSpm: 174 });
      }
      const res = mergeWatchSensorsIntoActivity(phone, samples, { maxDriftSec: 10 });
      expect(res.detectedOffsetSec).toBe(0);
      expect(res.activity.distanceMeters).toBe(1800);
      expect(res.activity.avgPaceSecPerKm).toBe(333);
      expect(res.activity.trackpoints![0]!.lat).toBe(tps[0]!.lat);
      expect(res.activity.trackpoints![0]!.cumDistanceM).toBe(0);
      // Pre-start seconds 0..29 must stay undefined (no single-sided backfill from s=30!)
      expect(res.activity.trackpoints![20]!.hrBpm).toBeUndefined();
      expect(res.activity.trackpoints![29]!.hrBpm).toBeUndefined();
      // Overlapping point s=30 gets exact watch HR
      expect(res.activity.trackpoints![30]!.hrBpm).toBe(145);
      // Boundary point s=300 belongs strictly to lap 1 (half-open [0, 900))
      expect(res.activity.trackpoints![300]!.hrBpm).toBe(172);
    }
  });

  it('P1-01: switching GPS altitude datum (native_gnss <-> expo_fused) re-anchors LPF with 0 m fake climb', () => {
    const sm = new GpsPaceSmoother({ elevationDeadbandM: 4 });
    for (let s = 0; s <= 15; s++) {
      const { lat, lon } = toLatLon(0, s * 3.0);
      sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        elevationM: 45,
        accuracyM: 4,
        altitudeSource: 'native_gnss',
      });
    }
    // Simulate expo_fused takeover at 31 m geoid altitude (14 m datum step)
    for (let s = 16; s <= 30; s++) {
      const { lat, lon } = toLatLon(0, s * 3.0);
      sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        elevationM: 31,
        accuracyM: 4,
        altitudeSource: 'expo_fused',
      });
    }
    // Switch back to native_gnss at 45 m ellipsoid altitude
    for (let s = 31; s <= 45; s++) {
      const { lat, lon } = toLatLon(0, s * 3.0);
      sm.addSample({
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        elevationM: 45,
        accuracyM: 4,
        altitudeSource: 'native_gnss',
      });
    }
    expect(sm.getState().elevationGainM).toBe(0);
    expect(sm.getState().elevationLossM).toBe(0);
  });

  it('P1-05: alertPaceSecPerKm weights by exact 15s overlap and dual-window OLS detects sustained 3% gentle climb', () => {
    // 1. Variable-dt entry straddling the 15s cutoff (8s at 2 m/s, only 1s overlaps [t-15s, t])
    const sm = new GpsPaceSmoother({ smoothingProfile: 'responsive' });
    let t = T0;
    let d = 0;
    sm.addSample({ timestampMs: t, lat: LAT0, lon: LON0, accuracyM: 4 });
    t += 8000;
    d += 16; // 2.0 m/s for 8s
    sm.addSample({ timestampMs: t, lat: LAT0 + d / M_PER_DEG, lon: LON0, accuracyM: 4 });
    let lastAlertPace: number | undefined;
    for (let s = 1; s <= 14; s++) {
      t += 1000;
      d += 4.0; // 4.0 m/s (250 s/km) for 14s
      const u = sm.addSample({ timestampMs: t, lat: LAT0 + d / M_PER_DEG, lon: LON0, accuracyM: 4 });
      lastAlertPace = u.alertPaceSecPerKm;
    }
    // Exact overlap pace is ~259-275 s/km (NOT ~306 s/km from weighting the full 8s slow interval!)
    expect(lastAlertPace).toBeDefined();
    expect(lastAlertPace!).toBeLessThan(285);

    // 2. Sustained 3% gentle climb over 160 m must be detected by long 120 m OLS window
    const hillSm = new GpsPaceSmoother({ elevationDeadbandM: 4 });
    let maxGrade = 0;
    for (let s = 0; s <= 60; s++) {
      const dist = s * 3.0; // 180 m
      const u = hillSm.addSample({
        timestampMs: T0 + s * 1000,
        lat: LAT0 + dist / M_PER_DEG,
        lon: LON0,
        elevationM: 20 + dist * 0.03,
        accuracyM: 4,
      });
      if (u.gradePercent > maxGrade) maxGrade = u.gradePercent;
    }
    expect(maxGrade).toBeGreaterThanOrEqual(2.2);
    expect(maxGrade).toBeLessThanOrEqual(3.8);
  });

  it('P1-06: alignTrackOvalTrajectory leaves paused points untouched', () => {
    const { path } = ovalPath();
    const pts: TrackPoint[] = [];
    for (let s = 0; s <= 1800; s++) {
      const p = path(s * 3.0);
      const { lat, lon } = toLatLon(p.x, p.y);
      pts.push({
        seq: s,
        timestampMs: T0 + s * 1000,
        lat,
        lon,
        cumDistanceM: s * 3.0,
        isPaused: false,
      });
    }
    // Inject a paused restroom/bench point offset 5 m outside the oval
    const bench = toLatLon(pts[200]!.lat ? 0 : 0, 41.5);
    const pausedIdx = 200;
    const origPaused = {
      ...pts[pausedIdx]!,
      lat: bench.lat,
      lon: bench.lon,
      isPaused: true,
    };
    pts[pausedIdx] = origPaused;

    const aligned = alignTrackOvalTrajectory(pts);
    expect(aligned.applied).toBe(true);
    expect(aligned.trackpoints[pausedIdx]!.lat).toBe(origPaused.lat);
    expect(aligned.trackpoints[pausedIdx]!.lon).toBe(origPaused.lon);
  });

  it('P1-03 & P1-04: WorkoutRunnerEngine records lap startedAtMs/endedAtMs and emits km_split with workout_completed at exact 5 km', () => {
    const steps: ExpandedStep[] = [
      {
        index: 0,
        role: 'work',
        label: '5 km 节奏跑',
        duration: { kind: 'distance', meters: 5000 },
        paceSource: 'override',
        resolvedPaceRangeSecPerKm: [300, 320],
        estimatedDistanceMeters: 5000,
        estimatedDurationSec: 1500,
      },
    ];
    const engine = new WorkoutRunnerEngine({ mode: 'gps', steps, splitDistanceMeters: 1000 });
    engine.start(T0);

    let finalEvents: ReturnType<WorkoutRunnerEngine['tick']> = [];
    for (let s = 1; s <= 1250; s++) {
      const evts = engine.tick({
        timestampMs: T0 + s * 1000,
        deltaDistanceM: 4.0,
        currentPaceSecPerKm: 250,
      });
      if (evts.some((e) => e.type === 'workout_completed')) {
        finalEvents = evts;
      }
    }

    const km5 = finalEvents.find((e) => e.type === 'km_split' && e.splitNumber === 5);
    const done = finalEvents.find((e) => e.type === 'workout_completed');
    expect(km5).toBeDefined();
    expect(done).toBeDefined();
    const lap0 = engine.getLaps()[0]!;
    expect(lap0.startedAtMs).toBe(T0);
    expect(lap0.endedAtMs).toBe(T0 + 1250_000);
  });
});
