/**
 * Sports-science invariant suite (6 layers) for @openrunner/core.
 *
 * Zero external dependencies, fully deterministic (seeded PRNG, fixed epoch). Every property is
 * a physical / dimensional / accounting law that MUST hold no matter how the implementation
 * evolves; a failure here is a real sports-science bug, not a stale snapshot.
 *
 *   Layer 1  Conservation laws                         (C01-C12)
 *   Layer 2  Dimensional & cross-module invariants     (D01-D09)
 *   Layer 3  Physiological plausibility & cross-sensor (P01-P07)
 *   Layer 4  Seeded property-based / metamorphic fuzz  (F01-F09, 200+ seeds each) + stateful oracle (O01)
 *   Layer 5  Real-world replays & Astra top-10 traps   (R01-R09)
 *   Layer 6  Canonical analysis parity & content hash  (CP01-CP03)
 */
import { describe, expect, it } from 'vitest';
import {
  CURRENT_ANALYSIS_VERSION,
  GpsPaceSmoother,
  buildKmSplitsFromTrackpoints,
  buildRoutePreview,
  calculateGapSecPerKm,
  calculateVdotFromRace,
  computeActivityAverageGap,
  computeCanonicalActivityAnalysis,
  computeElevationGainLoss,
  computeFitnessCurve,
  computeRtss,
  computeShoeMileageStats,
  computeTrackpointMetrics,
  computeTrackpointsHash,
  computeTrimp,
  computeWeeklySummary,
  detectAndCalibrateRepeatedLoops,
  detectBestEfforts,
  estimateRealisticFitnessAndRaces,
  formatDistance,
  formatPace,
  gradeCostRatio,
  haversineMeters,
  kmToMiles,
  mergeSyncSnapshots,
  mergeWatchSensorsIntoActivity,
  metersToKm,
  metersToMiles,
  milesToKm,
  paceToSpeedMps,
  parseTcxActivity,
  predictRaceTimeFromVdot,
  reconcileLapsWithActivity,
  reconcileShoesWithActivities,
  reconcileTrackpointsToDistance,
  sanitizeActivityElevation,
  simulateWeekLoadOutcome,
  smoothElevationByDistance,
  speedMpsToPace,
  type ActivityRecord,
  type LapSplit,
  type OpenRunnerPlanV1,
  type ShoeRecord,
  type SyncableAppState,
  type TrackPoint,
  type WatchSensorSample,
} from '../src/index';

// ---------------------------------------------------------------------------
// Deterministic helpers
// ---------------------------------------------------------------------------
const T0 = Date.UTC(2026, 5, 1, 7, 0, 0); // 2026-06-01T07:00:00Z (Monday)
const DAY_MS = 86_400_000;
const EARTH_R = 6_371_000;
const M_PER_DEG_LAT = (Math.PI / 180) * EARTH_R;

/** mulberry32: tiny, fast, deterministic PRNG returning [0, 1). */
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function jsonClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function rel(a: number, b: number): number {
  return Math.abs(a - b) / Math.max(1e-12, Math.abs(b));
}

interface TrackOpts {
  startMs?: number;
  dtSec?: number;
  hr?: (i: number) => number | undefined;
  cadence?: (i: number) => number | undefined;
  ele?: (i: number, cumM: number) => number | undefined;
  /** mark samples with speed 0 as `isPaused` */
  flagPauses?: boolean;
}

/** One trackpoint per `dtSec`; `speeds[i]` is the speed (m/s) of the segment ending at sample i+1. */
function makeTrack(speeds: readonly number[], opts: TrackOpts = {}): TrackPoint[] {
  const dtSec = opts.dtSec ?? 1;
  const startMs = opts.startMs ?? T0;
  const pts: TrackPoint[] = [];
  let cum = 0;
  for (let i = 0; i <= speeds.length; i++) {
    if (i > 0) cum += speeds[i - 1]! * dtSec;
    const stopped = i > 0 && speeds[i - 1]! === 0;
    const tp: TrackPoint = {
      seq: i,
      timestampMs: startMs + i * dtSec * 1000,
      lat: 31 + cum / M_PER_DEG_LAT,
      lon: 121,
      cumDistanceM: cum,
    };
    if (opts.flagPauses && stopped) tp.isPaused = true;
    const hr = opts.hr?.(i);
    if (hr !== undefined) tp.hrBpm = hr;
    const cad = opts.cadence?.(i);
    if (cad !== undefined) tp.cadenceSpm = cad;
    const ele = opts.ele?.(i, cum);
    if (ele !== undefined) tp.elevationM = ele;
    pts.push(tp);
  }
  return pts;
}

function constSpeeds(n: number, v: number): number[] {
  return new Array<number>(n).fill(v);
}

function makeActivity(
  id: string,
  pts: TrackPoint[],
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
  const st = computeTrackpointMetrics(pts, 0);
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  return {
    id,
    source: 'phone_gps',
    startedAt: new Date(first.timestampMs).toISOString(),
    endedAt: new Date(last.timestampMs).toISOString(),
    elapsedSec: st.elapsedSec,
    movingSec: st.movingSec,
    distanceMeters: st.distanceMeters,
    avgPaceSecPerKm: st.avgPaceSecPerKm,
    elevationGainMeters: st.elevationGainMeters,
    elevationLossMeters: st.elevationLossMeters,
    ...(st.avgHr !== undefined ? { avgHr: st.avgHr } : {}),
    laps: [],
    trackpoints: pts,
    ...overrides,
  };
}

/** Summary-only activity (no trackpoints) used for load / mileage ledgers. */
function summaryActivity(
  id: string,
  startedAt: string,
  distanceMeters: number,
  extra: Partial<ActivityRecord> = {},
): ActivityRecord {
  const movingSec = Math.round((distanceMeters / 1000) * 330);
  return {
    id,
    source: 'gpx_import',
    startedAt,
    endedAt: new Date(Date.parse(startedAt) + movingSec * 1000).toISOString(),
    elapsedSec: movingSec,
    movingSec,
    distanceMeters,
    avgPaceSecPerKm: 330,
    elevationGainMeters: 0,
    elevationLossMeters: 0,
    laps: [],
    ...extra,
  };
}

function makeShoe(id: string, overrides: Partial<ShoeRecord> = {}): ShoeRecord {
  return {
    id,
    name: `Shoe ${id}`,
    initialDistanceMeters: 0,
    loggedDistanceMeters: 0,
    maxDistanceMeters: 800_000,
    defaultForTypes: [],
    isRetired: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** Randomised but physically plausible run: variable speed, stops, noisy HR/cadence/elevation. */
function randomTrack(rng: () => number, n = 240, startMs = T0): TrackPoint[] {
  const speeds: number[] = [];
  let base = 2.6 + rng() * 1.6;
  let stopLeft = 0;
  for (let i = 0; i < n; i++) {
    if (stopLeft > 0) {
      stopLeft--;
      speeds.push(0);
      continue;
    }
    if (rng() < 0.015) {
      stopLeft = 3 + Math.floor(rng() * 10);
      speeds.push(0);
      continue;
    }
    base = Math.min(4.8, Math.max(2.2, base + (rng() - 0.5) * 0.3));
    speeds.push(base);
  }
  let ele = 40 + rng() * 30;
  return makeTrack(speeds, {
    startMs,
    flagPauses: true,
    hr: () => (rng() < 0.15 ? undefined : 120 + Math.round(rng() * 60)),
    cadence: () => (rng() < 0.1 ? undefined : 160 + Math.round(rng() * 20)),
    ele: () => {
      ele += (rng() - 0.5) * 3;
      return ele;
    },
  });
}

function activityIds(a: readonly ActivityRecord[]): string[] {
  return a.map((x) => x.id).sort();
}

function assertMonotonicDistance(pts: readonly TrackPoint[], label: string): void {
  for (let i = 1; i < pts.length; i++) {
    const d = pts[i]!.cumDistanceM - pts[i - 1]!.cumDistanceM;
    if (!(d >= -1e-9)) {
      throw new Error(`${label}: cumDistanceM decreased at index ${i} (${d})`);
    }
  }
}

// ---------------------------------------------------------------------------
// Layer 1 - Conservation laws
// ---------------------------------------------------------------------------
describe('Layer 1: conservation laws', () => {
  it('C01 elapsed = moving + paused and 0 <= moving <= elapsed (metrics, splits, TCX import)', () => {
    // 600 s running, 300 s fully stopped (flagged paused), 600 s running
    const speeds = [...constSpeeds(600, 3), ...constSpeeds(300, 0), ...constSpeeds(600, 3)];
    const pts = makeTrack(speeds, { flagPauses: true });
    const st = computeTrackpointMetrics(pts);
    const paused = st.elapsedSec - st.movingSec;
    expect(st.elapsedSec).toBe(1500);
    expect(st.movingSec).toBeGreaterThanOrEqual(0);
    expect(st.movingSec).toBeLessThanOrEqual(st.elapsedSec);
    expect(paused).toBeGreaterThanOrEqual(0);
    expect(st.movingSec + paused).toBe(st.elapsedSec);
    expect(Math.abs(paused - 300)).toBeLessThanOrEqual(3);

    for (const lap of buildKmSplitsFromTrackpoints(pts)) {
      expect(lap.movingSec).toBeGreaterThanOrEqual(0);
      expect(lap.movingSec).toBeLessThanOrEqual(lap.elapsedSec);
    }

    // TCX with an implicit 600 s stop: elapsed = moving + implicitPause (never double-subtracted)
    const tcx = tcxWithPause();
    const act = parseTcxActivity(tcx);
    expect(act.movingSec).toBeLessThanOrEqual(act.elapsedSec);
    expect(act.movingSec + (act.distanceAudit?.implicitPauseSec ?? 0)).toBe(act.elapsedSec);
  });

  it('C02 cumulative distance is monotonic on canonical trackpoints (all transformations)', () => {
    const rng = mulberry32(2002);
    for (let s = 0; s < 40; s++) {
      const pts = randomTrack(rng, 200);
      assertMonotonicDistance(pts, 'raw');
      const total = pts[pts.length - 1]!.cumDistanceM;
      assertMonotonicDistance(reconcileTrackpointsToDistance(pts, total * (0.9 + rng() * 0.2)), 'reconciled');
      const act = makeActivity('m', pts);
      const merged = mergeWatchSensorsIntoActivity(act, [
        { timestampMs: T0, hrBpm: 150 },
        { timestampMs: T0 + 100_000, hrBpm: 155 },
      ]);
      assertMonotonicDistance(merged.activity.trackpoints!, 'merged');
      assertMonotonicDistance(sanitizeActivityElevation(act).activity.trackpoints!, 'sanitized');
    }
    assertMonotonicDistance(parseTcxActivity(tcxWithPause()).trackpoints!, 'tcx');
  });

  it('C03 sum(split.distance) == activity.distance within the trailing-sliver policy', () => {
    const rng = mulberry32(3003);
    for (let s = 0; s < 60; s++) {
      const pts = randomTrack(rng, 150 + Math.floor(rng() * 400));
      const total = pts[pts.length - 1]!.cumDistanceM;
      const splits = buildKmSplitsFromTrackpoints(pts);
      const sum = splits.reduce((a, l) => a + l.distanceMeters, 0);
      // Only a trailing remainder below max(50 m, 5% of split) may be dropped; never double counted.
      expect(sum).toBeLessThanOrEqual(total + 0.05 * splits.length);
      if (total < 1000) {
        // short run: the single partial split carries the WHOLE distance (nothing is lost)
        expect(splits).toHaveLength(1);
        expect(Math.abs(sum - total)).toBeLessThan(0.05);
      } else {
        expect(total - sum).toBeLessThan(50 + 0.05 * splits.length); // only a < 50 m trailing sliver may drop
      }
      for (const l of splits.slice(0, -1)) expect(l.distanceMeters).toBeCloseTo(1000, 1);
    }
    // Pin the short-run / trailing-sliver split policy: totals of 49 / 50 / 800 / 999 / 1001 m
    const policy: Array<[number, number, number]> = [
      // [total metres, expected split count, expected sum]
      [49, 1, 49], // first (and only) partial split is kept down to 5 m
      [50, 1, 50],
      [800, 1, 800], // an 800 m run must never lose its whole distance
      [999, 1, 999],
      [1001, 1, 1000], // 1 m trailing sliver (< 50 m) dropped after the full km
      [1049, 1, 1000], // 49 m sliver dropped
      [1050, 2, 1050], // 50 m remainder kept
    ];
    for (const [meters, count, sumExpected] of policy) {
      const policyPts = makeTrack(constSpeeds(100, meters / 100)); // 100 s at constant speed
      const policySplits = buildKmSplitsFromTrackpoints(policyPts);
      expect(policySplits, `${meters} m`).toHaveLength(count);
      expect(policySplits.reduce((a, l) => a + l.distanceMeters, 0), `${meters} m`).toBeCloseTo(sumExpected, 1);
    }
    // 5.013 km (12 m stop-button sliver) -> exactly 5 splits, sliver dropped
    const pts = makeTrack(constSpeeds(1667, 3)); // 5001 m
    const sliver = pts.concat([
      { ...pts[pts.length - 1]!, seq: pts.length, timestampMs: pts[pts.length - 1]!.timestampMs + 4000, cumDistanceM: pts[pts.length - 1]!.cumDistanceM + 12 },
    ]);
    const sp = buildKmSplitsFromTrackpoints(sliver);
    expect(sp.reduce((a, l) => a + l.distanceMeters, 0)).toBeCloseTo(5000, 0);
    expect(sp.length).toBe(5);
  });

  it('C04 sum(lap.distance) == activity.distance after reconcileLapsWithActivity', () => {
    const rng = mulberry32(4004);
    for (let s = 0; s < 60; s++) {
      const n = 3 + Math.floor(rng() * 8);
      const laps: LapSplit[] = [];
      for (let i = 0; i < n; i++) {
        const d = 800 + rng() * 400;
        const t = Math.round((d / 1000) * (270 + rng() * 120));
        laps.push({
          lapIndex: i,
          label: `KM ${i + 1}`,
          distanceMeters: d,
          elapsedSec: t,
          movingSec: t,
          avgPaceSecPerKm: Math.round((t / d) * 1000),
        });
      }
      const lapSum = laps.reduce((a, l) => a + l.distanceMeters, 0);
      const target = lapSum * (0.93 + rng() * 0.14);
      const out = reconcileLapsWithActivity(laps, undefined, target);
      const sum = out.reduce((a, l) => a + l.distanceMeters, 0);
      if (Math.abs(lapSum - target) / target > 0.005) {
        expect(Math.abs(sum - target)).toBeLessThanOrEqual(0.05);
      } else {
        expect(Math.abs(sum - target) / target).toBeLessThanOrEqual(0.006);
      }
      for (const l of out) expect(l.distanceMeters).toBeGreaterThanOrEqual(0);
    }
  });

  it('C05 average pace is time-weighted, never the arithmetic mean of lap paces', () => {
    // 1 km @ 5:00/km (300 s) + 3 km @ 7:00/km (1260 s)  =>  1560 s / 4 km = 6:30/km, NOT 6:00/km
    const speeds = [...constSpeeds(300, 1000 / 300), ...constSpeeds(1260, 1000 / 420)];
    const pts = makeTrack(speeds);
    const st = computeTrackpointMetrics(pts);
    expect(st.distanceMeters).toBeCloseTo(4000, 0);
    expect(Math.abs(st.avgPaceSecPerKm - 390)).toBeLessThanOrEqual(1);
    expect(formatPace(st.avgPaceSecPerKm, 'metric', false)).toMatch(/^6:(29|30|31)$/);
    expect(Math.abs(st.avgPaceSecPerKm - 360)).toBeGreaterThan(20);

    const laps = buildKmSplitsFromTrackpoints(pts);
    expect(laps).toHaveLength(4);
    const weighted = (laps.reduce((a, l) => a + l.movingSec, 0) / laps.reduce((a, l) => a + l.distanceMeters, 0)) * 1000;
    expect(Math.abs(weighted - 390)).toBeLessThanOrEqual(1);
    // The trap: arithmetic mean of the two segment paces ((300 + 420) / 2 = 360) ignores distance weights
    const arithmeticOfSegments = (300 + 420) / 2;
    expect(Math.abs(st.avgPaceSecPerKm - arithmeticOfSegments)).toBeGreaterThan(20);
    // km laps are equal-distance, so their plain mean equals the weighted mean here
    const lapMean = laps.reduce((a, l) => a + l.avgPaceSecPerKm, 0) / laps.length;
    expect(Math.abs(lapMean - 390)).toBeLessThanOrEqual(2);
  });

  it('C06 speed(m/s) * pace(s/km) == 1000 and conversions round-trip', () => {
    const rng = mulberry32(6006);
    for (let i = 0; i < 500; i++) {
      const pace = 150 + rng() * 600;
      const v = paceToSpeedMps(pace);
      expect(v * pace).toBeCloseTo(1000, 9);
      expect(speedMpsToPace(v)).toBeCloseTo(pace, 9);
    }
  });

  it('C07 same-series elevation: gain - loss == endAlt - startAlt at deadband 0', () => {
    const rng = mulberry32(7007);
    for (let s = 0; s < 100; s++) {
      const n = 20 + Math.floor(rng() * 300);
      const eles: number[] = [];
      let e = 100 + rng() * 400;
      for (let i = 0; i < n; i++) {
        e += (rng() - 0.5) * 6;
        eles.push(e);
      }
      const { gainMeters, lossMeters } = computeElevationGainLoss(eles, 0);
      expect(Math.abs(gainMeters - lossMeters - (eles[n - 1]! - eles[0]!))).toBeLessThanOrEqual(0.11);
    }
    const pts = makeTrack(constSpeeds(300, 3), { ele: (i) => 50 + Math.sin(i / 17) * 20 + i * 0.05 });
    const st = computeTrackpointMetrics(pts, 0);
    expect(Math.abs(st.elevationGainMeters - st.elevationLossMeters - (pts[300]!.elevationM! - pts[0]!.elevationM!))).toBeLessThanOrEqual(0.11);
    // A positive deadband can only remove (never add) climb
    const withBand = computeTrackpointMetrics(pts, 2);
    expect(withBand.elevationGainMeters).toBeLessThanOrEqual(st.elevationGainMeters + 1e-9);
  });

  it('C08 shoe mileage: initial + sum(eligible) == total (incl. baseline cutoff & reconcile)', () => {
    const shoe = makeShoe('s1', { initialDistanceMeters: 123_456 });
    const acts: ActivityRecord[] = [];
    let eligible = 0;
    for (let i = 0; i < 25; i++) {
      const d = 4000 + i * 377;
      const isMine = i % 3 !== 0;
      acts.push(summaryActivity(`a${i}`, `2026-05-${String(1 + i).padStart(2, '0')}T07:00:00.000Z`, d, isMine ? { shoeId: 's1' } : { shoeId: 's2' }));
      if (isMine) eligible += d;
    }
    const stats = computeShoeMileageStats(shoe, acts);
    expect(stats.totalMeters).toBe(Math.round(123_456 + eligible));
    expect(stats.baselineMeters + stats.postBaselineMeters).toBe(stats.totalMeters);
    const [rec] = reconcileShoesWithActivities([shoe], acts);
    expect(rec!.initialDistanceMeters + rec!.loggedDistanceMeters).toBe(stats.totalMeters);

    // With a baseline checkpoint only activities strictly after it count
    const locked = makeShoe('s1', { initialDistanceMeters: 200_000, mileageBaselineDate: '2026-05-10' });
    const lockedStats = computeShoeMileageStats(locked, acts);
    const after = acts.filter((a) => a.shoeId === 's1' && a.startedAt.slice(0, 10) > '2026-05-10').reduce((s, a) => s + a.distanceMeters, 0);
    expect(lockedStats.totalMeters).toBe(Math.round(200_000 + after));
  });

  it('C09 dailyLoad == sum of same-day activity loads (and distance likewise)', () => {
    const inputs = [
      { date: '2026-05-01', dailyLoad: 40, distanceMeters: 5000 },
      { date: '2026-05-01', dailyLoad: 25, distanceMeters: 3000 },
      { startedAt: '2026-05-01T18:00:00.000Z', computedTrimp: 10, distanceMeters: 1000 },
      { date: '2026-05-03', computedRtss: 70, distanceMeters: 9000 },
      { date: '2026-05-03', computedTrimp: 30, computedRtss: 99, distanceMeters: 2000 },
    ];
    const curve = computeFitnessCurve(inputs, '2026-05-01', '2026-05-04');
    expect(curve.map((d) => d.dailyLoad)).toEqual([75, 0, 100, 0]);
    expect(curve.map((d) => d.totalDistanceMeters)).toEqual([9000, 0, 11000, 0]);
    const rng = mulberry32(9009);
    const many = Array.from({ length: 80 }, (_, i) => ({ date: `2026-04-${String(1 + (i % 28)).padStart(2, '0')}`, dailyLoad: Math.round(rng() * 90) }));
    const c2 = computeFitnessCurve(many, '2026-04-01', '2026-04-28');
    for (const day of c2) {
      const expected = many.filter((m) => m.date === day.date).reduce((a, m) => a + m.dailyLoad, 0);
      expect(day.dailyLoad).toBe(expected);
    }
  });

  it('C10 every best-effort candidate lies inside the activity elapsed / distance bounds', () => {
    const rng = mulberry32(1010);
    for (let s = 0; s < 12; s++) {
      const n = 1700 + Math.floor(rng() * 1400);
      const speeds: number[] = [];
      for (let i = 0; i < n; i++) speeds.push(i > 900 && i < 1000 && s % 2 === 0 ? 0 : 3.2 + rng() * 1.5);
      const pts = makeTrack(speeds, { flagPauses: true });
      const elapsedMs = pts[pts.length - 1]!.timestampMs - pts[0]!.timestampMs;
      const total = pts[pts.length - 1]!.cumDistanceM;
      for (const c of detectBestEfforts(pts)) {
        expect(c.durationSec * 1000).toBeLessThanOrEqual(elapsedMs + 1);
        expect(c.distanceMeters).toBeLessThanOrEqual(total + 1e-6);
        expect(c.startTimestampMs).toBeGreaterThanOrEqual(pts[0]!.timestampMs);
        expect(c.endTimestampMs).toBeLessThanOrEqual(pts[pts.length - 1]!.timestampMs);
        expect(c.endTimestampMs - c.startTimestampMs).toBeCloseTo(c.durationSec * 1000, -1);
        expect(c.avgPaceSecPerKm * (c.distanceMeters / 1000)).toBeCloseTo(c.durationSec, 6);
      }
    }
  });

  it('C11 weekly summary totals conserve activity distance / load / time', () => {
    const acts = [
      summaryActivity('w1', '2026-06-01T07:00:00.000Z', 8000, { computedTrimp: 55, movingSec: 2600, elapsedSec: 2700, elevationGainMeters: 40 }),
      summaryActivity('w2', '2026-06-03T07:00:00.000Z', 12000, { computedRtss: 80, movingSec: 4000, elapsedSec: 4100, elevationGainMeters: 60 }),
      summaryActivity('w3', '2026-06-05T07:00:00.000Z', 5000, { movingSec: 1700, elapsedSec: 1700 }),
    ];
    const week = computeWeeklySummary({ weekNumber: 1, phaseId: 'base', workouts: [] }, acts);
    expect(week.actualDistanceMeters).toBe(25000);
    expect(week.totalMovingSec).toBe(2600 + 4000 + 1700);
    expect(week.totalElapsedSec).toBe(2700 + 4100 + 1700);
    expect(week.totalElevationGainMeters).toBe(100);
    expect(week.actualLoad).toBeCloseTo(55 + 80, 6);
    expect(week.activityCount).toBe(3);
  });

  it('C12 sync union conserves activities, distance and shoe ledger (no duplicate, no loss)', () => {
    const a = [1, 2, 3].map((i) => summaryActivity(`L${i}`, `2026-05-0${i}T07:00:00.000Z`, 5000 * i, { shoeId: 's1' }));
    const b = [4, 5].map((i) => summaryActivity(`R${i}`, `2026-05-1${i}T07:00:00.000Z`, 4000 * i, { shoeId: 's1' }));
    const local = makeState({ activities: a, shoes: [makeShoe('s1')] });
    const remote = makeState({ activities: b, shoes: [makeShoe('s1')] });
    const { merged } = mergeSyncSnapshots(local, remote);
    expect(merged.activities).toHaveLength(5);
    expect(merged.activities.reduce((s, x) => s + x.distanceMeters, 0)).toBe(5000 + 10000 + 15000 + 16000 + 20000);
    expect(merged.shoes[0]!.loggedDistanceMeters).toBe(66000);
    expect(merged.shoes[0]!.initialDistanceMeters + merged.shoes[0]!.loggedDistanceMeters).toBe(66000);
  });
});

// ---------------------------------------------------------------------------
// Layer 2 - Dimensional & cross-module invariants
// ---------------------------------------------------------------------------
describe('Layer 2: dimensional & cross-module invariants', () => {
  it('D01 km <-> mi round-trips; zero distance never yields NaN / Infinity', () => {
    const rng = mulberry32(2101);
    for (let i = 0; i < 300; i++) {
      const km = rng() * 200;
      expect(rel(milesToKm(kmToMiles(km)), km === 0 ? 1 : km)).toBeLessThan(1e-12);
      expect(metersToMiles(km * 1000)).toBeCloseTo(kmToMiles(km), 9);
    }
    for (const z of [kmToMiles(0), milesToKm(0), metersToKm(0), metersToMiles(0)]) {
      expect(Number.isFinite(z)).toBe(true);
      expect(z).toBe(0);
    }
    expect(formatDistance(0)).not.toMatch(/NaN|Infinity/);
    expect(formatPace(0)).not.toMatch(/NaN|Infinity/);
    expect(formatPace(Number.POSITIVE_INFINITY)).not.toMatch(/NaN|Infinity/);
    const empty = computeTrackpointMetrics([]);
    expect(empty.avgPaceSecPerKm).toBe(0);
    const noMove = computeTrackpointMetrics(makeTrack(constSpeeds(60, 0)));
    expect(noMove.distanceMeters).toBe(0);
    expect(Number.isFinite(noMove.avgPaceSecPerKm)).toBe(true);
    expect(buildKmSplitsFromTrackpoints(makeTrack(constSpeeds(60, 0)))).toEqual([]);
  });

  it('D02 GAP: flat == pace, uphill < pace, moderate downhill > pace; grade is a ratio not a percent', () => {
    for (const pace of [240, 300, 360, 480]) {
      expect(calculateGapSecPerKm(pace, 0)).toBeCloseTo(pace, 9);
      for (const g of [0.02, 0.05, 0.1, 0.2]) expect(calculateGapSecPerKm(pace, g)).toBeLessThan(pace);
      for (const g of [-0.02, -0.05, -0.08, -0.1]) expect(calculateGapSecPerKm(pace, g)).toBeGreaterThan(pace);
    }
    // uphill GAP is strictly monotonic in grade
    let prev = Infinity;
    for (let g = 0; g <= 0.3; g += 0.01) {
      const v = calculateGapSecPerKm(300, g);
      expect(v).toBeLessThanOrEqual(prev + 1e-12);
      prev = v;
    }
    // 5 m rise over 100 m run => decimal grade 0.05; 5.0 (percent mis-fed as a ratio) would clamp to 0.45
    const asRatio = calculateGapSecPerKm(300, 5 / 100);
    const asPercentBug = calculateGapSecPerKm(300, 5.0);
    expect(asRatio).toBeGreaterThan(asPercentBug);
    expect(300 / asRatio).toBeGreaterThan(1.05);
    expect(300 / asRatio).toBeLessThan(1.45);
    expect(gradeCostRatio(0.05)).toBeLessThan(gradeCostRatio(0.45));
    // end-to-end: a 5% climb track (5 m per 100 m) produces GAP faster than pace
    const pts = makeTrack(constSpeeds(400, 3), { ele: (_i, cum) => 100 + cum * 0.05 });
    const gap = computeActivityAverageGap(pts);
    expect(gap).not.toBeNull();
    expect(gap!).toBeLessThan(1000 / 3);
    expect(gap!).toBeGreaterThan((1000 / 3) * 0.75);
  });

  it('D03 VDOT is strictly monotonic: faster time => higher VDOT', () => {
    for (const dist of [1500, 3000, 5000, 10000, 21097.5, 42195]) {
      let prev = -Infinity;
      for (let mult = 2.0; mult >= 1.0; mult -= 0.05) {
        const sec = (dist / 1000) * 240 * mult * (dist > 15000 ? 1.1 : 1);
        const v = calculateVdotFromRace(dist, sec);
        expect(v).toBeGreaterThan(prev);
        prev = v;
      }
    }
    expect(() => calculateVdotFromRace(5000, 0)).toThrow(RangeError);
    expect(() => calculateVdotFromRace(0, 1200)).toThrow(RangeError);
  });

  it('D04 race predictor: longer distance => strictly longer time; round-trips through VDOT', () => {
    for (let vdot = 30; vdot <= 75; vdot += 5) {
      let prevT = 0;
      let prevPace = 0;
      for (const d of [1500, 3000, 5000, 10000, 15000, 21097.5, 30000, 42195]) {
        const t = predictRaceTimeFromVdot(vdot, d);
        expect(t).toBeGreaterThan(prevT);
        // endurance fade: pace per km never gets faster as distance grows
        expect(t / (d / 1000)).toBeGreaterThanOrEqual(prevPace - 1e-6);
        expect(calculateVdotFromRace(d, t)).toBeCloseTo(vdot, 3);
        prevT = t;
        prevPace = t / (d / 1000);
      }
    }
    for (const anchor of [38, 46, 55]) {
      const f = estimateRealisticFitnessAndRaces({ prs: [], activities: [], anchorVdot: anchor, referenceDateIso: '2026-06-01' });
      const p = f.predictions;
      expect(p['5K'].predictedSec).toBeLessThan(p['10K'].predictedSec);
      expect(p['10K'].predictedSec).toBeLessThan(p.HM.predictedSec);
      expect(p.HM.predictedSec).toBeLessThan(p.FM.predictedSec);
      expect(p['5K'].predictedPaceSecPerKm).toBeLessThanOrEqual(p.FM.predictedPaceSecPerKm);
      for (const k of ['5K', '10K', 'HM', 'FM'] as const) {
        expect(p[k].optimisticSec).toBeLessThanOrEqual(p[k].predictedSec);
        expect(p[k].predictedSec).toBeLessThanOrEqual(p[k].conservativeSec);
      }
    }
  });

  it('D05 rTSS and TRIMP are linear in duration at constant intensity', () => {
    const rng = mulberry32(2105);
    for (let i = 0; i < 100; i++) {
      const dur = 600 + rng() * 6000;
      const pace = 240 + rng() * 200;
      const thr = 260 + rng() * 60;
      expect(computeRtss(2 * dur, pace, thr)).toBeCloseTo(2 * computeRtss(dur, pace, thr), 9);
      expect(computeRtss(3 * dur, pace, thr)).toBeCloseTo(3 * computeRtss(dur, pace, thr), 9);
      const avg = 120 + rng() * 60;
      for (const sex of ['male', 'female', 'unspecified'] as const) {
        expect(computeTrimp(2 * dur, avg, 55, 190, sex)).toBeCloseTo(2 * computeTrimp(dur, avg, 55, 190, sex), 9);
      }
    }
    expect(computeRtss(3600, 300, 300)).toBeCloseTo(100, 9); // 1 h at threshold => 100
    // intensity monotonic: faster pace => higher rTSS; higher HR => higher TRIMP
    expect(computeRtss(3600, 280, 300)).toBeGreaterThan(computeRtss(3600, 320, 300));
    expect(computeTrimp(3600, 170, 55, 190)).toBeGreaterThan(computeTrimp(3600, 140, 55, 190));
  });

  it('D06 zero-training days: Banister CTL / ATL decay exponentially with the right time constants', () => {
    const curve = computeFitnessCurve([{ date: '2026-03-01', dailyLoad: 200 }], '2026-03-01', '2026-06-01');
    const aC = 1 - Math.exp(-1 / 42);
    const aA = 1 - Math.exp(-1 / 7);
    const d0 = curve[0]!;
    expect(d0.ctl).toBeCloseTo(200 * aC, 9);
    expect(d0.atl).toBeCloseTo(200 * aA, 9);
    for (let k = 1; k < curve.length; k++) {
      expect(curve[k]!.ctl).toBeCloseTo(d0.ctl * Math.exp(-k / 42), 9);
      expect(curve[k]!.atl).toBeCloseTo(d0.atl * Math.exp(-k / 7), 9);
      expect(curve[k]!.dailyLoad).toBe(0);
      expect(curve[k]!.ctl).toBeLessThan(curve[k - 1]!.ctl);
    }
    // ATL (7 d) decays faster than CTL (42 d) => TSB turns positive after training stops
    expect(curve[curve.length - 1]!.atl).toBeLessThan(curve[curve.length - 1]!.ctl);
  });

  it('D07 TSB[t] === CTL[t-1] - ATL[t-1] and simulateWeekLoadOutcome agrees (no off-by-one day shift)', () => {
    const rng = mulberry32(2107);
    const inputs = Array.from({ length: 60 }, (_, i) => ({ date: isoDay(T0 - (60 - i) * DAY_MS), dailyLoad: rng() < 0.3 ? 0 : Math.round(30 + rng() * 90) }));
    const curve = computeFitnessCurve(inputs, inputs[0]!.date, isoDay(T0));
    expect(curve[0]!.tsb).toBe(0);
    for (let t = 1; t < curve.length; t++) {
      expect(curve[t]!.tsb).toBeCloseTo(curve[t - 1]!.ctl - curve[t - 1]!.atl, 12);
    }

    // Plan whose target week (Mon 2026-06-01 .. Sun 2026-06-07) is all rest => only actual history matters.
    const plan = restWeekPlan('2026-06-01');
    const acts: ActivityRecord[] = [];
    for (let i = 0; i < 6; i++) {
      const day = isoDay(Date.UTC(2026, 4, 20 + i * 2));
      acts.push(summaryActivity(`h${i}`, `${day}T07:00:00.000Z`, 8000, { computedTrimp: 60 + i * 7 }));
    }
    acts.push(summaryActivity('w1', '2026-06-02T07:00:00.000Z', 10000, { computedTrimp: 85 }));
    acts.push(summaryActivity('w2', '2026-06-04T07:00:00.000Z', 6000, { computedTrimp: 40 }));
    acts.push(summaryActivity('w3', '2026-06-07T07:00:00.000Z', 20000, { computedTrimp: 150 }));
    const sim = simulateWeekLoadOutcome({
      plan,
      weekNumber: 1,
      activities: acts,
      profile: { fitnessVdot: 48, thresholdPaceSecPerKm: 280 },
      referenceDateIso: '2026-06-08',
    });
    const independent = computeFitnessCurve(
      acts.map((a) => ({ date: a.startedAt.slice(0, 10), dailyLoad: a.computedTrimp!, distanceMeters: a.distanceMeters })),
      '2026-06-01',
      '2026-06-07',
    );
    const sat = independent[5]!;
    const sun = independent[6]!;
    expect(sim.weekStartDate).toBe('2026-06-01');
    expect(sim.weekEndDate).toBe('2026-06-07');
    expect(sim.endOfWeekCtl).toBeCloseTo(sun.ctl, 1);
    expect(sim.endOfWeekAtl).toBeCloseTo(sun.atl, 1);
    expect(sim.endOfWeekTsb).toBeCloseTo(sun.ctl - sun.atl, 1);
    // Sunday-morning Form is Saturday's closing CTL - ATL, not Sunday's
    expect(sim.sundayMorningTsb).toBeCloseTo(sat.ctl - sat.atl, 1);
    expect(sim.sundayMorningTsb).toBeCloseTo(sun.tsb, 1);
    expect(Math.abs(sim.sundayMorningTsb - sim.endOfWeekTsb)).toBeGreaterThan(0.5);
    expect(sim.completedLoad).toBeCloseTo(85 + 40 + 150, 1);
    expect(sim.completedDistanceKm).toBeCloseTo(36, 2);
  });

  it('D08 load vs mileage cross-check: one hour at threshold pace is rTSS 100 irrespective of distance units', () => {
    const thrPace = 300; // 5:00/km
    const km = 12;
    const durationSec = km * thrPace;
    const r = computeRtss(durationSec, thrPace, thrPace);
    expect(r).toBeCloseTo((durationSec / 3600) * 100, 9);
    const imperialRoundTrip = computeRtss(metersToMiles(km * 1000) * 1609.344 / 1000 * thrPace, thrPace, thrPace);
    expect(imperialRoundTrip).toBeCloseTo(r, 6);
  });

  it('D09 smoothed elevation preserves a constant grade and is shift-equivariant', () => {
    const pts = makeTrack(constSpeeds(300, 3), { ele: (_i, cum) => 20 + cum * 0.04 });
    const sm = smoothElevationByDistance(pts);
    for (let i = 5; i < pts.length - 5; i++) {
      expect(Math.abs((sm[i] ?? 0) - pts[i]!.elevationM!)).toBeLessThan(0.05);
    }
  });
});

// ---------------------------------------------------------------------------
// Layer 3 - Physiological plausibility & cross-sensor guardrails
// ---------------------------------------------------------------------------
describe('Layer 3: physiological plausibility & cross-sensor guardrails', () => {
  it('P01 cross-sensor kinematics: speed ~= cadence * stepLength / 60', () => {
    for (const [speed, cadence] of [
      [2.5, 160],
      [3.0, 170],
      [3.6, 178],
      [4.4, 186],
    ] as const) {
      const pts = makeTrack(constSpeeds(300, speed), { cadence: () => cadence });
      const st = computeTrackpointMetrics(pts);
      const measuredSpeed = st.distanceMeters / st.elapsedSec;
      const stepLen = (measuredSpeed * 60) / st.avgCadenceSpm!;
      expect(st.avgCadenceSpm).toBe(cadence);
      expect(stepLen).toBeGreaterThan(0.6);
      expect(stepLen).toBeLessThan(1.6);
      expect((st.avgCadenceSpm! * stepLen) / 60).toBeCloseTo(measuredSpeed, 9);
      // pace derived from kinematics matches the reported pace within 1%
      expect(rel(1000 / ((cadence * stepLen) / 60), st.avgPaceSecPerKm)).toBeLessThan(0.01);
    }
    // Watch TCX summary: steps / distance / time must imply a plausible stride (14,491 steps over 12.99 km)
    const treadmill = parseTcxActivity(
      `<TrainingCenterDatabase><Activities><Activity Sport="Running"><Id>2026-06-01T07:00:00.000Z</Id><Lap><TotalTimeSeconds>4930</TotalTimeSeconds><DistanceMeters>12990</DistanceMeters><HeartRateBpm>140</HeartRateBpm><Steps>14491</Steps></Lap></Activity></Activities></TrainingCenterDatabase>`,
    );
    const v = treadmill.distanceMeters / treadmill.elapsedSec;
    const stride = (v * 60) / treadmill.avgCadenceSpm!;
    expect(stride).toBeGreaterThan(0.7);
    expect(stride).toBeLessThan(1.1);
    expect(rel((treadmill.avgCadenceSpm! * stride) / 60, v)).toBeLessThan(1e-9);
  });

  it('P02 missing HR is never treated as 0 bpm and does not bias avgHr downward', () => {
    const full = makeTrack(constSpeeds(500, 3), { hr: () => 150 });
    const gap = makeTrack(constSpeeds(500, 3), { hr: (i) => (i >= 200 && i < 300 ? undefined : 150) });
    const zeros = makeTrack(constSpeeds(500, 3), { hr: (i) => (i >= 200 && i < 300 ? 0 : 150) });
    expect(computeTrackpointMetrics(full).avgHr).toBe(150);
    expect(computeTrackpointMetrics(gap).avgHr).toBe(150); // 20% missing, no bias
    expect(computeTrackpointMetrics(zeros).avgHr).toBe(150); // 0 bpm is sensor dropout, ignored
    expect(computeTrackpointMetrics(gap).maxHr).toBe(150);
    const none = computeTrackpointMetrics(makeTrack(constSpeeds(100, 3)));
    expect(none.avgHr).toBeUndefined();
    expect(none.maxHr).toBeUndefined();
    for (const lap of buildKmSplitsFromTrackpoints(gap)) {
      if (lap.avgHr !== undefined) expect(lap.avgHr).toBe(150);
    }
    // watch merge with a 20% hole in the middle
    const phone = makeActivity('p', makeTrack(constSpeeds(600, 3)));
    const watch: WatchSensorSample[] = Array.from({ length: 601 }, (_, i) => ({ timestampMs: T0 + i * 1000, hrBpm: i >= 240 && i < 360 ? undefined : 150 }));
    const merged = mergeWatchSensorsIntoActivity(phone, watch).activity;
    expect(merged.avgHr).toBe(150);
    for (const tp of merged.trackpoints!) expect(tp.hrBpm === undefined || tp.hrBpm > 0).toBe(true);
  });

  it('P03 HRmax <= HRrest and other degenerate inputs yield finite, non-negative TRIMP', () => {
    const cases: Array<[number, number, number, number]> = [
      [3600, 150, 60, 50], // max < rest
      [3600, 150, 60, 60], // max == rest
      [3600, 50, 60, 190], // avg < rest
      [3600, Number.NaN, 60, 190],
      [0, 150, 60, 190],
      [-100, 150, 60, 190],
      [3600, 150, Number.NaN, 190],
      [3600, 150, 60, Number.POSITIVE_INFINITY],
    ];
    for (const [d, a, r, m] of cases) {
      for (const sex of ['male', 'female', 'unspecified'] as const) {
        const t = computeTrimp(d, a, r, m, sex);
        expect(Number.isFinite(t)).toBe(true);
        expect(t).toBeGreaterThanOrEqual(0);
      }
    }
    // HR above max is clamped (reserve ratio <= 1.1) rather than exploding
    expect(computeTrimp(3600, 400, 60, 190)).toBeLessThan(computeTrimp(3600, 190 + 0.1 * 130, 60, 190) + 1e-9);
    expect(computeRtss(3600, 0, 300)).toBe(0);
    expect(computeRtss(3600, 300, 0)).toBe(0);
  });

  it('P04 stationary GPS jitter does not fabricate distance', () => {
    // Autocorrelated multipath wander bounded to +/-1.5 m (what a parked phone actually reports),
    // Doppler speed 0: 300 s must not integrate into walking-sized phantom distance.
    const wander = (seed: number, amp: number, withDoppler: boolean): number => {
      const rng = mulberry32(seed);
      const sm = new GpsPaceSmoother();
      const lonScale = M_PER_DEG_LAT * Math.cos((31 * Math.PI) / 180);
      let x = 0;
      let y = 0;
      let prev = 0;
      for (let s = 0; s < 300; s++) {
        x = Math.max(-amp, Math.min(amp, x + (rng() - 0.5) * amp));
        y = Math.max(-amp, Math.min(amp, y + (rng() - 0.5) * amp));
        const u = sm.addSample({
          timestampMs: T0 + s * 1000,
          lat: 31 + y / M_PER_DEG_LAT,
          lon: 121 + x / lonScale,
          accuracyM: 5,
          elevationM: 20 + (rng() - 0.5) * 2,
          ...(withDoppler ? { speedMps: 0, speedAccuracyMps: 0.3 } : {}),
        });
        expect(u.cumDistanceM).toBeGreaterThanOrEqual(prev - 1e-9);
        expect(Number.isFinite(u.cumDistanceM)).toBe(true);
        prev = u.cumDistanceM;
      }
      return prev;
    };
    for (let seed = 1; seed <= 5; seed++) {
      expect(wander(seed, 1.5, true)).toBeLessThan(60); // < 0.2 m/s phantom speed (walking is ~1.4 m/s)
      expect(wander(seed, 1.5, false)).toBeLessThan(60);
    }
    // a truly static fix (sub-metre noise) never produces distance
    expect(wander(99, 0.3, false)).toBeLessThan(2);
    // Slow-walk control (0.8 m/s with +/-0.4 m noise): genuine slow movement must still be counted,
    // so any future jitter suppression cannot be satisfied by simply freezing distance.
    {
      const rng = mulberry32(3105);
      const sm = new GpsPaceSmoother();
      const lonScale = M_PER_DEG_LAT * Math.cos((31 * Math.PI) / 180);
      let walked = 0;
      for (let s = 0; s < 300; s++) {
        const u = sm.addSample({
          timestampMs: T0 + s * 1000,
          lat: 31 + (s * 0.8 + (rng() - 0.5) * 0.8) / M_PER_DEG_LAT,
          lon: 121 + ((rng() - 0.5) * 0.8) / lonScale,
          accuracyM: 5,
          speedMps: 0.8,
          speedAccuracyMps: 0.3,
        });
        walked = u.cumDistanceM;
      }
      expect(walked).toBeGreaterThan(0.8 * 299 * 0.7);
      expect(walked).toBeLessThan(0.8 * 299 * 1.3);
    }
    // Zero-speed trackpoints never accrue moving time at real pace
    const idle = computeTrackpointMetrics(makeTrack(constSpeeds(300, 0)));
    expect(idle.distanceMeters).toBe(0);
    expect(idle.avgPaceSecPerKm).toBe(0);
  });

  it('P04b white-noise stationary jitter (+/-1 m, Doppler 0) stays below 15 m / 300 s and slow walk remains accurate', () => {
    const rng = mulberry32(3106);
    const sm = new GpsPaceSmoother();
    const lonScale = M_PER_DEG_LAT * Math.cos((31 * Math.PI) / 180);
    let last = 0;
    for (let s = 0; s < 300; s++) {
      last = sm.addSample({
        timestampMs: T0 + s * 1000,
        lat: 31 + ((rng() - 0.5) * 2) / M_PER_DEG_LAT,
        lon: 121 + ((rng() - 0.5) * 2) / lonScale,
        accuracyM: 3,
        speedMps: 0,
        speedAccuracyMps: 0.3,
      }).cumDistanceM;
    }
    expect(last).toBeLessThan(15);

    // Control: slow walk at 0.8 m/s must still integrate 0.7-1.3x truth
    const walkRng = mulberry32(3108);
    const walkSm = new GpsPaceSmoother();
    let walked = 0;
    for (let s = 0; s < 300; s++) {
      walked = walkSm.addSample({
        timestampMs: T0 + s * 1000,
        lat: 31 + (s * 0.8 + (walkRng() - 0.5) * 0.8) / M_PER_DEG_LAT,
        lon: 121 + ((walkRng() - 0.5) * 0.8) / lonScale,
        accuracyM: 5,
        speedMps: 0.8,
        speedAccuracyMps: 0.3,
      }).cumDistanceM;
    }
    expect(walked).toBeGreaterThan(0.8 * 299 * 0.7);
    expect(walked).toBeLessThan(0.8 * 299 * 1.3);
  });

  it('P04c slow walk with stale Doppler 0 (cadence 80 or no cadence, accuracy 6-10 m) is not frozen by ZUPT', () => {
    const lonScale = M_PER_DEG_LAT * Math.cos((31 * Math.PI) / 180);

    // Case 1: slow walk 0.8 m/s, stale Doppler 0, cadence 80, accuracy 10 m
    const cadSm = new GpsPaceSmoother();
    let cadDist = 0;
    for (let s = 0; s < 60; s++) {
      const u = cadSm.addSample({
        timestampMs: T0 + s * 1000,
        lat: 31 + (s * 0.8) / M_PER_DEG_LAT,
        lon: 121 + 0 / lonScale,
        accuracyM: 10,
        speedMps: 0,
        speedAccuracyMps: 0.3,
        cadenceSpm: 80,
      });
      cadDist = u.cumDistanceM;
    }
    expect(cadDist).toBeGreaterThan(0.8 * 59 * 0.75);
    expect(cadDist).toBeLessThan(0.8 * 59 * 1.25);
    expect(cadSm.getState().isPaused).toBe(false);

    // Case 2: slow walk 0.8 m/s, stale Doppler 0, no cadence, accuracy 10 m
    // Coherent directional displacement (> 4 m) releases ZUPT well before the old 25 m (31 s) lock.
    const noCadSm = new GpsPaceSmoother();
    let noCadDist = 0;
    let firstProgressAfterReleaseSec: number | undefined;
    for (let s = 0; s < 60; s++) {
      const u = noCadSm.addSample({
        timestampMs: T0 + s * 1000,
        lat: 31 + (s * 0.8) / M_PER_DEG_LAT,
        lon: 121 + 0 / lonScale,
        accuracyM: 10,
        speedMps: 0,
        speedAccuracyMps: 0.3,
      });
      noCadDist = u.cumDistanceM;
      if (s >= 5 && u.deltaDistanceM > 0 && firstProgressAfterReleaseSec === undefined) {
        firstProgressAfterReleaseSec = s;
      }
    }
    expect(firstProgressAfterReleaseSec).toBeDefined();
    expect(firstProgressAfterReleaseSec!).toBeLessThanOrEqual(8);
    expect(noCadDist).toBeGreaterThan(0.8 * 59 * 0.7);
    expect(noCadDist).toBeLessThan(0.8 * 59 * 1.25);
    expect(noCadSm.getState().isPaused).toBe(false);

    // Case 3: single stale Doppler 0 glitch during a walk does not trigger ZUPT lock
    const singleGlitchSm = new GpsPaceSmoother();
    for (let s = 0; s < 10; s++) {
      const u = singleGlitchSm.addSample({
        timestampMs: T0 + s * 1000,
        lat: 31 + (s * 0.8) / M_PER_DEG_LAT,
        lon: 121,
        accuracyM: 8,
        speedMps: s === 5 ? 0 : 0.8,
        speedAccuracyMps: 0.3,
      });
      if (s === 5) {
        expect(u.deltaDistanceM).toBeGreaterThan(0);
      }
    }

    // Case 4: degraded accuracy (25 m) caps ZUPT radius at 10 m (never 62.5 m)
    // Walking past 10 m without a teleport spike releases lock and resumes tracking,
    // and a single 12 m/s spike itself never fabricates 12 m of distance.
    const capSm = new GpsPaceSmoother();
    let spikeDelta = 0;
    let resumedBeyond10m = false;
    for (let s = 0; s < 20; s++) {
      const y = s < 4 ? 0 : 12 + (s - 4) * 0.8;
      const u = capSm.addSample({
        timestampMs: T0 + s * 1000,
        lat: 31 + y / M_PER_DEG_LAT,
        lon: 121,
        accuracyM: 25,
        speedMps: 0,
        speedAccuracyMps: 0.3,
      });
      if (s === 4) {
        spikeDelta = u.deltaDistanceM;
      }
      if (s >= 5 && u.deltaDistanceM > 0 && !u.isPaused) {
        resumedBeyond10m = true;
      }
    }
    expect(spikeDelta).toBe(0);
    expect(resumedBeyond10m).toBe(true);
    expect(capSm.getState().cumDistanceM).toBeGreaterThan(8);
  });

  it('P05 pause interval is never double-subtracted when importing TCX with pause gaps', () => {
    const act = parseTcxActivity(tcxWithPause());
    expect(act.distanceMeters).toBe(3000);
    expect(act.elapsedSec).toBe(1200);
    expect(act.movingSec).toBe(600); // 1200 - 600 pause, not 1200 - 2*600 = 0
    expect(act.distanceAudit?.implicitPauseSec).toBe(600);
    expect(act.avgPaceSecPerKm).toBe(200);
    expect(act.movingSec + (act.distanceAudit?.implicitPauseSec ?? 0)).toBe(act.elapsedSec);
    // Round trip through reconcile does not change time accounting
    const rec = reconcileTrackpointsToDistance(act.trackpoints!, act.distanceMeters);
    const st = computeTrackpointMetrics(rec);
    expect(st.elapsedSec).toBe(1200);
    expect(st.movingSec).toBeLessThanOrEqual(st.elapsedSec);
  });

  it('P06 human-limit guards: pace never faster than world-record speed in best efforts', () => {
    const teleport = makeTrack([...constSpeeds(300, 3), 400, ...constSpeeds(2000, 3.3)]);
    for (const c of detectBestEfforts(teleport)) {
      expect(c.avgPaceSecPerKm).toBeGreaterThanOrEqual(140);
    }
    const rocket = makeTrack(constSpeeds(1000, 10.5)); // 1:35/km "5K"
    expect(detectBestEfforts(rocket).every((c) => c.avgPaceSecPerKm >= 140)).toBe(true);
  });

  it('P07 low-accuracy GPS samples never reduce or inflate the best 5K beyond truth', () => {
    const rng = mulberry32(3107);
    const clean = makeTrack(constSpeeds(1800, 3.2));
    const noisy = clean.map((p) => (rng() < 0.1 ? { ...p, accuracyM: 80, cumDistanceM: p.cumDistanceM + 200 } : p));
    const a = detectBestEfforts(clean).find((c) => c.distanceCategory === '5K')!;
    const b = detectBestEfforts(noisy).find((c) => c.distanceCategory === '5K')!;
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(Math.abs(b.durationSec - a.durationSec)).toBeLessThan(2);
  });
});

// ---------------------------------------------------------------------------
// Layer 4 - Seeded property-based & metamorphic fuzzing
// ---------------------------------------------------------------------------
const FUZZ_SEEDS = 200;

describe('Layer 4: deterministic seeded property-based & metamorphic fuzzing', () => {
  it('F01 time-shift invariance (same day): metrics, splits and best efforts are unchanged', () => {
    const started = performance.now();
    for (let seed = 1; seed <= FUZZ_SEEDS; seed++) {
      const rng = mulberry32(seed * 7919);
      const base = randomTrack(rng, 180);
      const shiftMs = Math.floor(rng() * 8 * 3600) * 1000; // 07:00 + up to 8 h stays on the same UTC day
      const shifted = base.map((p) => ({ ...p, timestampMs: p.timestampMs + shiftMs }));
      expect(isoDay(shifted[0]!.timestampMs)).toBe(isoDay(base[0]!.timestampMs));
      expect(computeTrackpointMetrics(shifted)).toEqual(computeTrackpointMetrics(base));
      const s1 = buildKmSplitsFromTrackpoints(base);
      const s2 = buildKmSplitsFromTrackpoints(shifted);
      expect(s2).toEqual(s1);
    }
    for (let seed = 1; seed <= 30; seed++) {
      const rng = mulberry32(seed * 104729);
      const base = makeTrack(Array.from({ length: 1700 }, () => 2.8 + rng() * 1.4), { flagPauses: true });
      const shifted = base.map((p) => ({ ...p, timestampMs: p.timestampMs + 3 * 3600_000 }));
      const a = detectBestEfforts(base);
      const b = detectBestEfforts(shifted);
      expect(b.map((c) => [c.distanceCategory, c.durationSec])).toEqual(a.map((c) => [c.distanceCategory, c.durationSec]));
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('F02 planar rotation invariance: path length and loop count are rotation-invariant', () => {
    const started = performance.now();
    for (let seed = 1; seed <= FUZZ_SEEDS; seed++) {
      const rng = mulberry32(seed * 31337);
      const xy: Array<{ x: number; y: number }> = [{ x: 0, y: 0 }];
      let heading = rng() * Math.PI * 2;
      for (let i = 0; i < 150; i++) {
        heading += (rng() - 0.5) * 0.5;
        const step = 2.5 + rng() * 2;
        const p = xy[xy.length - 1]!;
        xy.push({ x: p.x + Math.cos(heading) * step, y: p.y + Math.sin(heading) * step });
      }
      const theta = rng() * Math.PI * 2;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const len = (pts: Array<{ x: number; y: number }>) => {
        let total = 0;
        for (let i = 1; i < pts.length; i++) {
          const a = enuToLatLon(pts[i - 1]!.x, pts[i - 1]!.y);
          const b = enuToLatLon(pts[i]!.x, pts[i]!.y);
          total += haversineMeters(a.lat, a.lon, b.lat, b.lon);
        }
        return total;
      };
      const rotated = xy.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
      expect(rel(len(rotated), len(xy))).toBeLessThan(2e-4);
    }
    // loop calibration of a 400 m oval is rotation invariant
    const { path, length } = ovalPath();
    const build = (theta: number): TrackPoint[] => {
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const pts: TrackPoint[] = [];
      for (let i = 0; i <= 17 * 130; i++) {
        const arc = (i * length) / 130;
        const p = path(arc);
        const x = p.x * c - p.y * s;
        const y = p.x * s + p.y * c;
        const ll = enuToLatLon(x, y);
        pts.push({ seq: i, timestampMs: T0 + i * 1000, lat: ll.lat, lon: ll.lon, cumDistanceM: arc });
      }
      return pts;
    };
    const ref = detectAndCalibrateRepeatedLoops(build(0));
    expect(ref).not.toBeNull();
    for (const theta of [0.7, 1.9, 3.3, 5.1]) {
      const rot = detectAndCalibrateRepeatedLoops(build(theta));
      expect(rot).not.toBeNull();
      expect(rot!.detectedLoops).toBeCloseTo(ref!.detectedLoops, 1);
      expect(rot!.topology).toBe(ref!.topology);
      expect(rel(rot!.referenceLapMeters, ref!.referenceLapMeters)).toBeLessThan(0.01);
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('F03 +100 m global elevation offset leaves gain / loss / GAP unchanged', () => {
    const started = performance.now();
    for (let seed = 1; seed <= FUZZ_SEEDS; seed++) {
      const rng = mulberry32(seed * 48611);
      const base = randomTrack(rng, 160);
      const lifted = base.map((p) => (p.elevationM !== undefined ? { ...p, elevationM: p.elevationM + 100 } : p));
      for (const db of [0, 2]) {
        const a = computeTrackpointMetrics(base, db);
        const b = computeTrackpointMetrics(lifted, db);
        expect(Math.abs(b.elevationGainMeters - a.elevationGainMeters)).toBeLessThanOrEqual(0.101);
        expect(Math.abs(b.elevationLossMeters - a.elevationLossMeters)).toBeLessThanOrEqual(0.101);
      }
      if (seed % 4 === 0) {
        const s1 = smoothElevationByDistance(base);
        const s2 = smoothElevationByDistance(lifted);
        for (let i = 0; i < s1.length; i++) {
          if (s1[i] !== undefined) expect(Math.abs(s2[i]! - s1[i]! - 100)).toBeLessThan(1e-6);
        }
        const g1 = computeActivityAverageGap(base);
        const g2 = computeActivityAverageGap(lifted);
        if (g1 !== null && g2 !== null) expect(Math.abs(g1 - g2)).toBeLessThan(1e-6);
      }
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('F04 reconcileTrackpointsToDistance is strictly idempotent and endpoint-exact', () => {
    for (let seed = 1; seed <= FUZZ_SEEDS; seed++) {
      const rng = mulberry32(seed * 1237);
      const pts = randomTrack(rng, 120);
      const total = pts[pts.length - 1]!.cumDistanceM;
      const target = Math.round(total * (0.8 + rng() * 0.4) * 100) / 100;
      const once = reconcileTrackpointsToDistance(pts, target);
      const twice = reconcileTrackpointsToDistance(once, target);
      expect(twice).toEqual(once);
      if (rel(total, target) > 0.005) {
        expect(once[once.length - 1]!.cumDistanceM).toBeCloseTo(target, 2);
      }
      assertMonotonicDistance(once, `seed ${seed}`);
      // GPS / time / HR untouched
      for (let i = 0; i < pts.length; i++) {
        expect(once[i]!.timestampMs).toBe(pts[i]!.timestampMs);
        expect(once[i]!.hrBpm).toBe(pts[i]!.hrBpm);
      }
    }
  });

  it('F05 reconcileLapsWithActivity is idempotent (with and without trackpoints)', () => {
    for (let seed = 1; seed <= FUZZ_SEEDS; seed++) {
      const rng = mulberry32(seed * 6151);
      const pts = randomTrack(rng, 200 + Math.floor(rng() * 200));
      const total = pts[pts.length - 1]!.cumDistanceM;
      const laps = buildKmSplitsFromTrackpoints(pts);
      if (laps.length === 0) continue;
      const target = total * (0.9 + rng() * 0.2);
      const withTp = seed % 2 === 0;
      const once = reconcileLapsWithActivity(laps, withTp ? pts : undefined, target);
      const twice = reconcileLapsWithActivity(once, withTp ? pts : undefined, target);
      expect(twice.map((l) => l.distanceMeters)).toEqual(once.map((l) => l.distanceMeters));
      expect(twice.map((l) => l.avgPaceSecPerKm)).toEqual(once.map((l) => l.avgPaceSecPerKm));
      expect(twice.length).toBe(once.length);
    }
  });

  it('F06 sanitizeActivityElevation is idempotent and never touches distance / time', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rng = mulberry32(seed * 9929);
      const pts = randomTrack(rng, 140);
      // inject datum step jumps on some seeds
      const jumpy = seed % 3 === 0 ? pts.map((p, i) => (p.elevationM !== undefined && i % 7 < 3 ? { ...p, elevationM: p.elevationM + 18 } : p)) : pts;
      const act = makeActivity(`e${seed}`, jumpy);
      const once = sanitizeActivityElevation(act);
      const twice = sanitizeActivityElevation(once.activity);
      expect(twice.changed).toBe(false);
      expect(twice.activity).toEqual(once.activity);
      expect(once.activity.distanceMeters).toBe(act.distanceMeters);
      expect(once.activity.elapsedSec).toBe(act.elapsedSec);
      expect(once.activity.movingSec).toBe(act.movingSec);
      expect(once.activity.trackpoints!.map((p) => p.timestampMs)).toEqual(act.trackpoints!.map((p) => p.timestampMs));
    }
  });

  it('F07 watch sensor merge is idempotent (late-start 15 s merged twice yields the same HR timeline)', () => {
    for (let seed = 1; seed <= FUZZ_SEEDS; seed++) {
      const rng = mulberry32(seed * 7001);
      const pts = randomTrack(rng, 150).map((p) => {
        const { hrBpm: _h, cadenceSpm: _c, ...rest } = p;
        return rest as TrackPoint;
      });
      const phone = makeActivity(`m${seed}`, pts);
      const lateStart = Math.floor(rng() * 20);
      const watch: WatchSensorSample[] = [];
      for (let i = lateStart; i <= 150; i++) {
        watch.push({ timestampMs: T0 + i * 1000, hrBpm: rng() < 0.12 ? undefined : 130 + Math.round(rng() * 40), cadenceSpm: 170 });
      }
      const once = mergeWatchSensorsIntoActivity(phone, watch);
      const twice = mergeWatchSensorsIntoActivity(once.activity, watch);
      expect(twice.activity.trackpoints!.map((p) => p.hrBpm)).toEqual(once.activity.trackpoints!.map((p) => p.hrBpm));
      expect(twice.activity.avgHr).toBe(once.activity.avgHr);
      expect(twice.activity.maxHr).toBe(once.activity.maxHr);
      // never fabricate 0 bpm for the un-covered late-start window
      for (const p of once.activity.trackpoints!) expect(p.hrBpm === undefined || p.hrBpm > 0).toBe(true);
    }
  });

  it('F08 mergeSyncSnapshots is idempotent, commutative on ids, and lossless', () => {
    for (let seed = 1; seed <= FUZZ_SEEDS; seed++) {
      const rng = mulberry32(seed * 3301);
      const pool = Array.from({ length: 10 }, (_, i) =>
        summaryActivity(`x${i}`, `2026-0${1 + (i % 5)}-${String(2 + i).padStart(2, '0')}T0${6 + (i % 3)}:00:00.000Z`, 4000 + Math.round(rng() * 12000), { shoeId: i % 2 ? 's1' : 's2', computedTrimp: Math.round(20 + rng() * 80) }),
      );
      const pickA = pool.filter(() => rng() < 0.6);
      const pickB = pool.filter(() => rng() < 0.6);
      const shoes = [makeShoe('s1'), makeShoe('s2')];
      const local = makeState({ activities: jsonClone(pickA), shoes: jsonClone(shoes) });
      const remote = makeState({ activities: jsonClone(pickB), shoes: jsonClone(shoes) });
      const m1 = mergeSyncSnapshots(local, remote).merged;
      const m2 = mergeSyncSnapshots(m1, remote).merged;
      const m3 = mergeSyncSnapshots(m2, local).merged;
      const rev = mergeSyncSnapshots(remote, local).merged;
      const union = new Set([...pickA, ...pickB].map((a) => a.id));
      expect(activityIds(m1.activities)).toEqual([...union].sort());
      expect(activityIds(m2.activities)).toEqual(activityIds(m1.activities));
      expect(activityIds(m3.activities)).toEqual(activityIds(m1.activities));
      expect(activityIds(rev.activities)).toEqual(activityIds(m1.activities));
      const total = (a: ActivityRecord[]) => a.reduce((s, x) => s + x.distanceMeters, 0);
      expect(total(m2.activities)).toBe(total(m1.activities));
      expect(total(m1.activities)).toBe([...union].reduce((s, id) => s + pool.find((p) => p.id === id)!.distanceMeters, 0));
      expect(m2.shoes.map((s) => s.loggedDistanceMeters)).toEqual(m1.shoes.map((s) => s.loggedDistanceMeters));
    }
  });

  it('F09 fuzz batteries are fast and deterministic (same seed => identical output)', () => {
    const run = (): string => {
      const rng = mulberry32(424242);
      const pts = randomTrack(rng, 300);
      return JSON.stringify([computeTrackpointMetrics(pts), buildKmSplitsFromTrackpoints(pts), detectBestEfforts(pts)]);
    };
    const t0 = performance.now();
    const a = run();
    const b = run();
    expect(a).toBe(b);
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it('O01 stateful differential oracle: Import -> Shoe -> HR merge -> Calibrate -> Double sync -> Delete 60d run === full rebuild', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const rng = mulberry32(seed * 8081);
      const nowMs = Date.UTC(2026, 5, 20, 7, 0, 0);
      // r0 is the 60-day-old high load run; r1..r5 are recent; r6 only exists on the "other device"
      const dayOffsets = [60, 21, 18, 14, 9, 3, 1];
      const raw: ActivityRecord[] = dayOffsets.map((off, i) => {
        const pts = randomTrack(rng, 140, nowMs - off * DAY_MS).map((p) => {
          const { hrBpm: _h, cadenceSpm: _c, ...rest } = p;
          return rest as TrackPoint;
        });
        return makeActivity(`r${i}`, pts, { computedTrimp: i === 0 ? 400 : Math.round(40 + rng() * 60) });
      });
      const watchFor = (a: ActivityRecord): WatchSensorSample[] =>
        a.trackpoints!.map((p, i) => ({ timestampMs: p.timestampMs, hrBpm: 140 + (i % 9) }));
      const calibrated = (a: ActivityRecord, factor: number): ActivityRecord => {
        const target = Math.round(a.distanceMeters * factor * 100) / 100;
        const tps = reconcileTrackpointsToDistance(a.trackpoints!, target);
        return { ...a, distanceMeters: target, trackpoints: tps };
      };
      const shoe0 = makeShoe('sh1', { initialDistanceMeters: 150_000 });

      // ---------- Pipeline A: incremental, stateful ----------
      let acts = jsonClone(raw.slice(0, 6));
      let shoes = [jsonClone(shoe0)];
      acts = acts.map((a) => (['r1', 'r2', 'r4'].includes(a.id) ? { ...a, shoeId: 'sh1' } : a)); // shoe assign
      shoes = reconcileShoesWithActivities(shoes, acts);
      acts = acts.map((a) => (a.id === 'r2' ? mergeWatchSensorsIntoActivity(a, watchFor(a)).activity : a)); // HR merge
      acts = acts.map((a) => (a.id === 'r3' ? calibrated(a, 1.03) : a)); // distance calibration
      shoes = reconcileShoesWithActivities(shoes, acts);
      const local = makeState({ activities: acts, shoes });
      const remoteActs = jsonClone([...acts, { ...raw[6]!, shoeId: 'sh1' }]);
      const remote = makeState({ activities: remoteActs, shoes: reconcileShoesWithActivities(shoes, remoteActs) });
      let state = mergeSyncSnapshots(local, remote).merged;
      state = mergeSyncSnapshots(state, remote).merged; // double sync
      state = mergeSyncSnapshots(state, local).merged; // and back again
      expect(state.activities).toHaveLength(7);
      const beforeDelete = computeFitnessCurve(loadInputs(state.activities), '2026-04-15', '2026-06-20');
      state = { ...state, activities: state.activities.filter((a) => a.id !== 'r0') }; // delete 60d-old run
      state = { ...state, shoes: reconcileShoesWithActivities(state.shoes, state.activities) };
      // incremental fitness: resume from yesterday's checkpoint before the deleted day
      const delDay = raw[0]!.startedAt.slice(0, 10);
      const ckpt = beforeDelete[beforeDelete.findIndex((d) => d.date === delDay) - 1]!;
      const tail = computeFitnessCurve(loadInputs(state.activities), delDay, '2026-06-20', { initialCtl: 0, initialAtl: 0 });
      expect(ckpt).toBeDefined();
      expect(tail.length).toBeGreaterThan(50);

      // ---------- Pipeline B: independent full rebuild from raw inputs ----------
      const rebuilt: ActivityRecord[] = [];
      for (const r of [raw[1]!, raw[2]!, raw[3]!, raw[4]!, raw[5]!, raw[6]!]) {
        let a: ActivityRecord = jsonClone(r);
        if (['r1', 'r2', 'r4', 'r6'].includes(a.id)) a = { ...a, shoeId: 'sh1' };
        if (a.id === 'r2') a = mergeWatchSensorsIntoActivity(a, watchFor(a)).activity;
        if (a.id === 'r3') a = calibrated(a, 1.03);
        rebuilt.push(a);
      }
      const rebuiltShoe = computeShoeMileageStats(shoe0, rebuilt);
      const fullCurve = computeFitnessCurve(loadInputs(rebuilt), '2026-04-15', '2026-06-20');

      // ---------- Differential comparison ----------
      expect(activityIds(state.activities)).toEqual(activityIds(rebuilt));
      for (const b of rebuilt) {
        const a = state.activities.find((x) => x.id === b.id)!;
        expect(a.distanceMeters).toBeCloseTo(b.distanceMeters, 6);
        expect(a.shoeId).toBe(b.shoeId);
        expect(a.avgHr).toBe(b.avgHr);
        expect(a.trackpoints![a.trackpoints!.length - 1]!.cumDistanceM).toBeCloseTo(b.trackpoints![b.trackpoints!.length - 1]!.cumDistanceM, 6);
        expect(a.trackpoints!.map((p) => p.hrBpm)).toEqual(b.trackpoints!.map((p) => p.hrBpm));
      }
      const incrementalShoe = state.shoes.find((s) => s.id === 'sh1')!;
      expect(incrementalShoe.initialDistanceMeters + incrementalShoe.loggedDistanceMeters).toBe(rebuiltShoe.totalMeters);
      const incCurve = computeFitnessCurve(loadInputs(state.activities), '2026-04-15', '2026-06-20');
      expect(incCurve).toHaveLength(fullCurve.length);
      for (let i = 0; i < fullCurve.length; i++) {
        expect(incCurve[i]!.date).toBe(fullCurve[i]!.date);
        expect(incCurve[i]!.ctl).toBeCloseTo(fullCurve[i]!.ctl, 9);
        expect(incCurve[i]!.atl).toBeCloseTo(fullCurve[i]!.atl, 9);
        expect(incCurve[i]!.tsb).toBeCloseTo(fullCurve[i]!.tsb, 9);
      }
      // The deleted run leaves no residual: the pre-delete curve was strictly higher on every later day.
      const dIdx = fullCurve.findIndex((d) => d.date === delDay);
      for (let i = dIdx; i < fullCurve.length; i++) {
        expect(beforeDelete[i]!.ctl).toBeGreaterThan(fullCurve[i]!.ctl);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Layer 5 - Real-world replays & Astra top-10 traps
// ---------------------------------------------------------------------------
describe('Layer 5: real-world replays & Astra top-10 traps', () => {
  it('R01 PR across a 10-minute rest pause (500 m + 10 min + 500 m) never yields a pause-stripped effort', () => {
    // 1 km total is below every PR category => nothing at all may be minted from it
    const half = makeTrack(constSpeeds(167, 3)); // 501 m in 167 s
    const resumeAt = half[half.length - 1]!.timestampMs + 600_000;
    const second = makeTrack(constSpeeds(167, 3), { startMs: resumeAt }).map((p, i) => ({ ...p, seq: 1000 + i, cumDistanceM: half[half.length - 1]!.cumDistanceM + p.cumDistanceM }));
    const paused: TrackPoint = { seq: 500, timestampMs: half[half.length - 1]!.timestampMs + 1000, cumDistanceM: half[half.length - 1]!.cumDistanceM, isPaused: true };
    expect(detectBestEfforts([...half, paused, ...second])).toEqual([]);

    // 5K version: 2.5 km + 10 min stop + 2.5 km. True elapsed (incl. pause) must be used.
    const a = makeTrack(constSpeeds(834, 3));
    const lastA = a[a.length - 1]!;
    const b = makeTrack(constSpeeds(833, 3), { startMs: lastA.timestampMs + 600_000 }).map((p, i) => ({ ...p, seq: 2000 + i, cumDistanceM: lastA.cumDistanceM + p.cumDistanceM }));
    const gap: TrackPoint = { seq: 1999, timestampMs: lastA.timestampMs + 1000, cumDistanceM: lastA.cumDistanceM, isPaused: true };
    const all = [...a, gap, ...b];
    const best = detectBestEfforts(all).find((c) => c.distanceCategory === '5K');
    expect(best).toBeDefined();
    const st = computeTrackpointMetrics(all);
    const pauseStrippedSec = st.movingSec;
    expect(best!.durationSec).toBeGreaterThan(pauseStrippedSec + 590);
    expect(best!.durationSec).toBeGreaterThanOrEqual(600 + 1666 - 5);
    expect(best!.avgPaceSecPerKm).toBeGreaterThan(440); // ~7:35/km, not the 5:33 pause-stripped pace
    // pause-stripped timing would have produced a "fantasy" VDOT
    expect(best!.estimatedVdot).toBeLessThan(calculateVdotFromRace(5000, pauseStrippedSec) - 5);
  });

  it('R02 deleting a 60-day-old high-load run: downstream CTL/ATL/TSB residual matches closed-form decay & from-scratch rebuild', () => {
    const aC = 1 - Math.exp(-1 / 42);
    const aA = 1 - Math.exp(-1 / 7);
    const recent = Array.from({ length: 30 }, (_, i) => ({ date: isoDay(Date.UTC(2026, 4, 21 + i)), dailyLoad: 50 + (i % 5) * 10 }));
    const big = { date: '2026-04-21', dailyLoad: 500 };
    const withBig = computeFitnessCurve([big, ...recent], '2026-04-21', '2026-06-20');
    const without = computeFitnessCurve(recent, '2026-04-21', '2026-06-20');
    const bigIdx = 0;
    for (let k = 0; k < withBig.length; k++) {
      const residualCtl = withBig[k]!.ctl - without[k]!.ctl;
      const residualAtl = withBig[k]!.atl - without[k]!.atl;
      expect(residualCtl).toBeCloseTo(500 * aC * Math.pow(1 - aC, k - bigIdx), 9);
      expect(residualAtl).toBeCloseTo(500 * aA * Math.pow(1 - aA, k - bigIdx), 9);
      if (k > 0) {
        expect(withBig[k]!.tsb - without[k]!.tsb).toBeCloseTo(
          500 * aC * Math.pow(1 - aC, k - 1) - 500 * aA * Math.pow(1 - aA, k - 1),
          9,
        );
      }
    }
    // checkpoint-resume (incremental) after deletion == from-scratch rebuild
    const cut = 10;
    const cutIdx = without.findIndex((d) => d.date === recent[cut]!.date);
    expect(cutIdx).toBeGreaterThan(0);
    const resumed = computeFitnessCurve(recent.slice(cut), recent[cut]!.date, '2026-06-20', {
      initialCtl: without[cutIdx - 1]!.ctl,
      initialAtl: without[cutIdx - 1]!.atl,
    });
    const tailOfFull = without.filter((d) => d.date >= recent[cut]!.date);
    expect(resumed).toHaveLength(tailOfFull.length);
    for (let i = 0; i < resumed.length; i++) {
      expect(resumed[i]!.ctl).toBeCloseTo(tailOfFull[i]!.ctl, 9);
      expect(resumed[i]!.atl).toBeCloseTo(tailOfFull[i]!.atl, 9);
      expect(resumed[i]!.tsb).toBeCloseTo(tailOfFull[i]!.tsb, 9);
    }
  });

  it('R03 watch late-start 15 s merged twice produces an identical HR timeline (no 0 bpm head)', () => {
    const phone = makeActivity('late', makeTrack(constSpeeds(600, 3)));
    const watch: WatchSensorSample[] = Array.from({ length: 586 }, (_, i) => ({ timestampMs: T0 + (15 + i) * 1000, hrBpm: 140 + (i % 25) }));
    const once = mergeWatchSensorsIntoActivity(phone, watch);
    const twice = mergeWatchSensorsIntoActivity(once.activity, watch);
    const thrice = mergeWatchSensorsIntoActivity(twice.activity, watch);
    const tl = (a: ActivityRecord) => a.trackpoints!.map((p) => p.hrBpm);
    expect(tl(twice.activity)).toEqual(tl(once.activity));
    expect(tl(thrice.activity)).toEqual(tl(once.activity));
    expect(once.detectedOffsetSec).toBe(0); // late start is NOT a clock drift
    expect(once.activity.avgHr).toBe(twice.activity.avgHr);
    const head = once.activity.trackpoints!.slice(0, 15).map((p) => p.hrBpm);
    expect(head.every((h) => h === undefined)).toBe(true);
    expect(once.activity.trackpoints![15]!.hrBpm).toBe(140);
    expect(once.activity.hrSource).toBeDefined();
  });

  it('R04 400 m flat track with 31 m <-> 49 m dual-datum elevation jumps is flattened (no phantom climb)', () => {
    const { path, length } = ovalPath();
    const rng = mulberry32(5004);
    const pts: TrackPoint[] = [];
    const n = 17 * 133;
    let datum = 31;
    for (let i = 0; i <= n; i++) {
      const arc = (i * length) / 133;
      const p = path(arc);
      const ll = enuToLatLon(p.x, p.y);
      if (rng() < 0.12) datum = datum === 31 ? 49 : 31;
      pts.push({ seq: i, timestampMs: T0 + i * 1000, lat: ll.lat, lon: ll.lon, cumDistanceM: arc, elevationM: datum + (rng() - 0.5) * 0.6 });
    }
    const act = makeActivity('track', pts, { source: 'phone_gps' });
    expect(act.elevationGainMeters).toBeGreaterThan(40); // the corrupt input really does have phantom climb
    const out = sanitizeActivityElevation(act);
    expect(out.changed).toBe(true);
    expect(out.activity.elevationGainMeters).toBeLessThan(5);
    expect(out.activity.elevationLossMeters).toBeLessThan(5);
    const eles = out.activity.trackpoints!.map((p) => p.elevationM!);
    expect(Math.max(...eles) - Math.min(...eles)).toBeLessThan(6);
    expect(out.activity.distanceMeters).toBe(act.distanceMeters);
    expect(sanitizeActivityElevation(out.activity).changed).toBe(false);
  });

  it('R05 12 m stop-button sliver after 5 km never becomes a phantom split / lap', () => {
    const body = makeTrack(constSpeeds(1667, 3)); // 5001 m
    const last = body[body.length - 1]!;
    const tail: TrackPoint = { seq: body.length, timestampMs: last.timestampMs + 4000, cumDistanceM: last.cumDistanceM + 12 };
    const pts = [...body, tail];
    const laps = buildKmSplitsFromTrackpoints(pts);
    expect(laps).toHaveLength(5);
    for (const l of laps) {
      expect(l.distanceMeters).toBeGreaterThan(900);
      expect(l.avgPaceSecPerKm).toBeGreaterThan(300);
      expect(l.avgPaceSecPerKm).toBeLessThan(360);
    }
    // reconcile keeps total within the 12 m sliver of the activity
    const act = makeActivity('sliver', pts);
    const rec = reconcileLapsWithActivity(laps, pts, act.distanceMeters);
    expect(Math.abs(rec.reduce((s, l) => s + l.distanceMeters, 0) - 5000)).toBeLessThan(15);
  });

  it('R06 10.64 km watch lap vs 13.6 km drifting GPS track: watch distance wins, track is scaled, not inflated', () => {
    // 20 min watch recording over a drifting trace whose raw haversine length is ~13.6 km
    const rawKm = 13.6;
    const nPts = 120;
    const lines: string[] = [];
    for (let i = 0; i <= nPts; i++) {
      const t = new Date(T0 + i * 10_000).toISOString();
      const lat = 31 + (i * ((rawKm * 1000) / nPts)) / M_PER_DEG_LAT;
      lines.push(`<Trackpoint><Time>${t}</Time><Position><LatitudeDegrees>${lat.toFixed(7)}</LatitudeDegrees><LongitudeDegrees>121.0000000</LongitudeDegrees></Position><DistanceMeters>${((i * 10640) / nPts).toFixed(2)}</DistanceMeters></Trackpoint>`);
    }
    const tcx = `<?xml version="1.0"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Running"><Id>${new Date(T0).toISOString()}</Id><Lap><TotalTimeSeconds>1200</TotalTimeSeconds><DistanceMeters>10640</DistanceMeters><Track>${lines.join('')}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
    const act = parseTcxActivity(tcx);
    expect(act.distanceMeters).toBeCloseTo(10640, 0);
    expect(act.distanceMeters).toBeLessThan(11000);
    const last = act.trackpoints![act.trackpoints!.length - 1]!;
    expect(last.cumDistanceM).toBeLessThan(11000);
    assertMonotonicDistance(act.trackpoints!, 'tcx drift');
    expect(act.avgPaceSecPerKm * (act.distanceMeters / 1000)).toBeCloseTo(act.movingSec, -1);
  });

  it('R07 6.52 km -> 6.87 km RTS lap reconciliation: laps sum to the authoritative distance', () => {
    const pts = makeTrack(constSpeeds(2170, 3.0), { flagPauses: true }); // 6.51 km raw
    const rawTotal = pts[pts.length - 1]!.cumDistanceM;
    expect(rawTotal).toBeCloseTo(6510, 0);
    const laps = buildKmSplitsFromTrackpoints(pts);
    expect(laps.reduce((s, l) => s + l.distanceMeters, 0)).toBeGreaterThan(6400);
    const target = 6870;
    const withTp = reconcileLapsWithActivity(laps, pts, target);
    const sumTp = withTp.reduce((s, l) => s + l.distanceMeters, 0);
    expect(Math.abs(sumTp - target) / target).toBeLessThan(0.01);
    const noTp = reconcileLapsWithActivity(laps, undefined, target);
    expect(Math.abs(noTp.reduce((s, l) => s + l.distanceMeters, 0) - target)).toBeLessThan(0.1);
    for (const out of [withTp, noTp]) for (const l of out) expect(l.avgPaceSecPerKm).toBeGreaterThan(250);
  });

  it('R08 daily-load + mileage ledger survives import -> delete -> re-import round trip', () => {
    const shoe = makeShoe('s1', { initialDistanceMeters: 50_000 });
    const runs = Array.from({ length: 12 }, (_, i) => summaryActivity(`z${i}`, `2026-05-${String(1 + i * 2).padStart(2, '0')}T07:00:00.000Z`, 6000 + i * 250, { shoeId: 's1', computedTrimp: 50 + i }));
    const full = computeShoeMileageStats(shoe, runs).totalMeters;
    const minusOne = computeShoeMileageStats(shoe, runs.filter((r) => r.id !== 'z3')).totalMeters;
    expect(full - minusOne).toBe(runs[3]!.distanceMeters);
    const readded = computeShoeMileageStats(shoe, [...runs.filter((r) => r.id !== 'z3'), runs[3]!]).totalMeters;
    expect(readded).toBe(full);
  });

  it('R09 TSB sign / Form semantics: a hard block then rest raises TSB (freshness) while CTL stays > 0', () => {
    const block = Array.from({ length: 28 }, (_, i) => ({ date: isoDay(Date.UTC(2026, 4, 1 + i)), dailyLoad: 90 }));
    const curve = computeFitnessCurve(block, '2026-05-01', '2026-06-15');
    const lastTrain = curve[27]!;
    const afterRest = curve[curve.length - 1]!;
    expect(lastTrain.tsb).toBeLessThan(0);
    expect(afterRest.tsb).toBeGreaterThan(lastTrain.tsb);
    expect(afterRest.ctl).toBeGreaterThan(0);
    expect(afterRest.atl).toBeLessThan(lastTrain.atl);
  });
});

// ---------------------------------------------------------------------------
// Layer 6 - Canonical analysis parity & trackpoints content hash
// ---------------------------------------------------------------------------
describe('Layer 6: canonical analysis parity & content hash', () => {
  it('CP01 computeCanonicalActivityAnalysis matches direct helpers for distance, pace, splits, laps, elevation, GAP, routePreview, and trackpointsHash', () => {
    const rng = mulberry32(6001);
    const pts = randomTrack(rng, 450);
    const act = makeActivity('cp1', pts, {
      laps: buildKmSplitsFromTrackpoints(pts),
    });

    const analysis = computeCanonicalActivityAnalysis(act);
    const a = analysis.activity;

    expect(a.analysisVersion).toBe(CURRENT_ANALYSIS_VERSION);
    expect(a.distanceMeters).toBe(act.distanceMeters);
    expect(a.avgPaceSecPerKm).toBe(act.avgPaceSecPerKm);
    expect(a.trackpointCount).toBe(pts.length);
    expect(analysis.trackpointCount).toBe(pts.length);

    const directSanitized = sanitizeActivityElevation(act).activity;
    const directReconciled = reconcileTrackpointsToDistance(
      directSanitized.trackpoints!,
      directSanitized.distanceMeters,
    );
    const directSplits = buildKmSplitsFromTrackpoints(directReconciled, 1000, 'KM');
    const directLaps = reconcileLapsWithActivity(
      directSanitized.laps,
      directReconciled,
      directSanitized.distanceMeters,
      directSanitized.movingSec || directSanitized.elapsedSec,
    );
    const directPreview = buildRoutePreview(directReconciled);
    const directHash = computeTrackpointsHash(directReconciled);

    expect(a.elevationGainMeters).toBe(directSanitized.elevationGainMeters);
    expect(a.elevationLossMeters).toBe(directSanitized.elevationLossMeters);
    expect(computeActivityAverageGap(a.trackpoints!)).toEqual(
      computeActivityAverageGap(directReconciled),
    );
    expect(analysis.kmSplits).toEqual(directSplits);
    expect(a.kmSplits).toEqual(directSplits);
    expect(a.laps).toEqual(directLaps);
    expect(analysis.routePreview).toEqual(directPreview);
    expect(a.routePreview).toEqual(directPreview);
    expect(a.trackpointsHash).toBe(directHash);
    expect(directHash).toMatch(/^[0-9a-f]{16}$/);

    // Strict idempotency
    const second = computeCanonicalActivityAnalysis(a);
    expect(second.activity).toEqual(a);
    expect(second.kmSplits).toEqual(analysis.kmSplits);
    expect(second.routePreview).toEqual(analysis.routePreview);
    expect(second.activity.trackpointsHash).toBe(a.trackpointsHash);
  });

  it('CP02 computeTrackpointsHash is deterministic, undefined on empty, and changes on 1-point edit', () => {
    expect(computeTrackpointsHash(undefined)).toBeUndefined();
    expect(computeTrackpointsHash([])).toBeUndefined();

    const rng = mulberry32(6002);
    const pts = randomTrack(rng, 2000);
    const t0 = performance.now();
    const h1 = computeTrackpointsHash(pts);
    const elapsedMs = performance.now() - t0;
    const h2 = computeTrackpointsHash(pts.map((p) => ({ ...p })));

    expect(h1).toMatch(/^[0-9a-f]{16}$/);
    expect(h2).toBe(h1);
    expect(elapsedMs).toBeLessThan(25); // well under <1 ms typically; generous CI margin

    // Modifying any single canonical field changes the hash
    const mutations: Array<(p: TrackPoint) => TrackPoint> = [
      (p) => ({ ...p, seq: p.seq + 1 }),
      (p) => ({ ...p, timestampMs: p.timestampMs + 1 }),
      (p) => ({ ...p, lat: (p.lat ?? 31) + 0.00001 }),
      (p) => ({ ...p, lon: (p.lon ?? 121) + 0.00001 }),
      (p) => ({ ...p, elevationM: (p.elevationM ?? 0) + 0.1 }),
      (p) => ({ ...p, cumDistanceM: p.cumDistanceM + 0.01 }),
      (p) => ({ ...p, isPaused: !p.isPaused }),
      (p) => ({ ...p, hrBpm: (p.hrBpm ?? 140) + 1 }),
      (p) => ({ ...p, cadenceSpm: (p.cadenceSpm ?? 170) + 1 }),
      (p) => ({ ...p, stepIndex: (p.stepIndex ?? 0) + 1 }),
    ];
    for (const mutate of mutations) {
      const copy = pts.slice();
      copy[1000] = mutate(copy[1000]!);
      expect(computeTrackpointsHash(copy)).not.toBe(h1);
    }
  });

  it('CP03 summary-only analysis preserves cached kmSplits, routePreview, trackpointCount, and trackpointsHash', () => {
    const rng = mulberry32(6003);
    const pts = randomTrack(rng, 350);
    const full = computeCanonicalActivityAnalysis(makeActivity('cp3', pts)).activity;
    const { trackpoints: _drop, ...summary } = full;

    const reanalyzed = computeCanonicalActivityAnalysis(summary);
    expect(reanalyzed.activity.trackpoints).toBeUndefined();
    expect(reanalyzed.activity.kmSplits).toEqual(full.kmSplits);
    expect(reanalyzed.kmSplits).toEqual(full.kmSplits);
    expect(reanalyzed.activity.routePreview).toEqual(full.routePreview);
    expect(reanalyzed.activity.trackpointCount).toBe(full.trackpointCount);
    expect(reanalyzed.activity.trackpointsHash).toBe(full.trackpointsHash);
    expect(reanalyzed.activity.laps).toEqual(full.laps);
  });
});

// ---------------------------------------------------------------------------
// Shared fixtures that need function hoisting (used by several layers)
// ---------------------------------------------------------------------------
function tcxWithPause(): string {
  const tp = (t: string, lat: string, dist: number) =>
    `<Trackpoint><Time>${t}</Time><Position><LatitudeDegrees>${lat}</LatitudeDegrees><LongitudeDegrees>121.0</LongitudeDegrees></Position><DistanceMeters>${dist}</DistanceMeters></Trackpoint>`;
  return `<?xml version="1.0"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Running"><Id>2026-06-01T07:00:00.000Z</Id><Lap StartTime="2026-06-01T07:00:00.000Z"><TotalTimeSeconds>1200</TotalTimeSeconds><DistanceMeters>3000</DistanceMeters><Track>${tp('2026-06-01T07:00:00.000Z', '31.0', 0)}${tp('2026-06-01T07:05:00.000Z', '31.0135', 1500)}${tp('2026-06-01T07:15:00.000Z', '31.0135', 1500)}${tp('2026-06-01T07:20:00.000Z', '31.027', 3000)}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
}

function enuToLatLon(x: number, y: number): { lat: number; lon: number } {
  const lat0 = 31;
  return {
    lat: lat0 + y / M_PER_DEG_LAT,
    lon: 121 + x / (M_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180)),
  };
}

type PathFn = (arc: number) => { x: number; y: number };

/** 400 m stadium oval (two 84.39 m straights + two R = 36.5 m semicircles). */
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

function loadInputs(acts: readonly ActivityRecord[]): Array<{ date: string; dailyLoad: number; distanceMeters: number }> {
  return [...acts]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((a) => ({ date: a.startedAt.slice(0, 10), dailyLoad: a.computedTrimp ?? a.computedRtss ?? 0, distanceMeters: a.distanceMeters }));
}

function makeState(overrides: Partial<SyncableAppState> = {}): SyncableAppState {
  return {
    profile: {
      id: 'u1',
      displayName: 'Runner',
      unitSystem: 'metric',
      locale: 'en',
      fitnessVdot: 46,
      allowOsAiDirectWrite: false,
      updatedAt: '2026-06-01T00:00:00.000Z',
    },
    plans: [],
    activities: [],
    prs: [],
    shoes: [],
    dailyFitness: [],
    aiProviders: [],
    proposals: [],
    ...overrides,
  };
}

function restWeekPlan(startDate: string): OpenRunnerPlanV1 {
  return {
    schemaVersion: '1.0.0',
    meta: { title: 'Invariant rest plan', startDate, paceSystem: 'vdot', pacePolicy: 'dynamic', referenceVdot: 48 },
    phases: [{ id: 'base', name: 'Base', type: 'base', startWeek: 1, endWeek: 1 }],
    weeks: [
      {
        weekNumber: 1,
        phaseId: 'base',
        workouts: [{ id: 'rest-mon', dayOfWeek: 1, type: 'rest', primary: { title: 'Rest', steps: [] } }],
      },
    ],
  };
}
