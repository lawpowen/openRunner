import { describe, expect, it } from 'vitest';
import {
  detectBestEfforts,
  needsPrRescan,
  normalizePrAllTimeFlags,
  rescanActivityGpsPrs,
  type ActivityRecord,
  type PersonalRecord,
  type TrackPoint,
} from '../src';

const STEP_SEC = 5;

function makeTrack(distanceM: number, paceSecPerKm: number, startMs: number): TrackPoint[] {
  const speed = 1000 / paceSecPerKm;
  const pts: TrackPoint[] = [];
  const n = Math.ceil(distanceM / (speed * STEP_SEC));
  for (let i = 0; i <= n; i++) {
    const cum = Math.min(distanceM, i * speed * STEP_SEC);
    pts.push({
      seq: i,
      timestampMs: startMs + Math.round((cum / speed) * 1000),
      lat: 31.2 + cum / 111_320,
      lon: 121.4,
      accuracyM: 4,
      cumDistanceM: cum,
    });
  }
  return pts;
}

function makeRun(id: string, distanceM: number, paceSecPerKm: number, startedAt: string, withTracks = true): ActivityRecord {
  const startMs = Date.parse(startedAt);
  const movingSec = Math.round((distanceM / 1000) * paceSecPerKm);
  return {
    id,
    source: 'phone_gps',
    startedAt,
    endedAt: new Date(startMs + movingSec * 1000).toISOString(),
    elapsedSec: movingSec,
    movingSec,
    distanceMeters: distanceM,
    avgPaceSecPerKm: paceSecPerKm,
    elevationGainMeters: 0,
    elevationLossMeters: 0,
    laps: [],
    trackpoints: withTracks ? makeTrack(distanceM, paceSecPerKm, startMs) : [],
  };
}

function gpsPr(id: string, act: ActivityRecord, category: '5K' | '10K', meters: number, durationSec: number): PersonalRecord {
  return {
    id,
    distanceCategory: category,
    distanceMeters: meters,
    durationSec,
    avgPaceSecPerKm: Math.round(durationSec / (meters / 1000)),
    estimatedVdot: 50,
    achievedAt: act.startedAt,
    source: 'gps_auto',
    activityId: act.id,
    isAllTimeBest: true,
  };
}

describe('pr/calibrationRescan — PR invalidation on activity distance calibration', () => {
  it('fixture sanity: synthetic tracks produce 5K best efforts', () => {
    const b = makeRun('b', 5100, 250, '2026-12-20T13:00:00.000Z');
    const fiveK = detectBestEfforts(b.trackpoints!).find((c) => c.distanceCategory === '5K');
    expect(fiveK?.durationSec).toBeCloseTo(1250, 0);
  });

  it('calibrating the PR run below 5K drops its PR and promotes the shadowed effort of another run (Astra P1a)', () => {
    const a = makeRun('act-a', 5200, 240, '2026-12-20T12:00:00.000Z');
    const b = makeRun('act-b', 5100, 250, '2026-12-20T13:00:00.000Z');
    const olderWorse: PersonalRecord = { ...gpsPr('pr-old', b, '5K', 5000, 1400), activityId: 'act-old', achievedAt: '2026-06-01T07:00:00.000Z', isAllTimeBest: false };
    const prs = normalizePrAllTimeFlags([gpsPr('pr-a-5k', a, '5K', 5000, 1200), olderWorse]);

    const calibratedA: ActivityRecord = { ...a, distanceMeters: 4800 };
    expect(needsPrRescan(prs, a, calibratedA)).toBe(true);
    const res = rescanActivityGpsPrs(prs, calibratedA, [calibratedA, b], 50, 1_000);

    expect(res.removedIds).toEqual(['pr-a-5k']);
    expect(res.prs.some((p) => p.activityId === 'act-a')).toBe(false);
    const best5k = res.prs.find((p) => p.distanceCategory === '5K' && p.isAllTimeBest)!;
    expect(best5k.activityId).toBe('act-b');
    expect(best5k.durationSec).toBeCloseTo(1250, -1);
    expect(best5k.achievedAt).toBe(b.startedAt);
    expect(res.prs.filter((p) => p.isAllTimeBest && p.distanceCategory === '5K')).toHaveLength(1);
    // Older worse record stays as history, not promoted over the rebuilt best
    expect(res.prs.find((p) => p.id === 'pr-old')?.isAllTimeBest).toBe(false);
  });

  it('5002 m -> 4998 m (|delta| <= 5 m) still invalidates the impossible 5K PR (Astra P1b)', () => {
    const a = makeRun('act-a', 5002, 240, '2026-12-20T12:00:00.000Z');
    const prs = normalizePrAllTimeFlags([gpsPr('pr-a-5k', a, '5K', 5000, 1200)]);
    const calibrated: ActivityRecord = { ...a, distanceMeters: 4998 };
    expect(needsPrRescan(prs, a, calibrated)).toBe(true);
    const res = rescanActivityGpsPrs(prs, calibrated, [calibrated], 50);
    expect(res.prs.filter((p) => p.distanceCategory === '5K')).toHaveLength(0);
    // Unrelated tiny edit with no oversize PR does not trigger a rescan
    expect(needsPrRescan(prs, a, { ...a, distanceMeters: 5005 })).toBe(false);
    // Crossing a category boundary upward (4998 -> 5002, |delta| <= 5 m) also triggers rescan
    const sub5k = makeRun('act-up', 4998, 240, '2026-12-20T12:00:00.000Z');
    expect(needsPrRescan([], sub5k, { ...sub5k, distanceMeters: 5002 })).toBe(true);
    const sub10k = makeRun('act-10k-up', 9998, 240, '2026-12-20T12:00:00.000Z');
    expect(needsPrRescan([], sub10k, { ...sub10k, distanceMeters: 10001 })).toBe(true);
  });

  it('when trackpoints are not loaded, only provably impossible PRs are dropped (never blind delete)', () => {
    const a = makeRun('act-a', 10500, 240, '2026-12-20T12:00:00.000Z', false);
    const manual: PersonalRecord = { ...gpsPr('pr-a-race', a, '10K', 10000, 2390), source: 'manual_race' };
    const prs = normalizePrAllTimeFlags([
      gpsPr('pr-a-5k', a, '5K', 5000, 1190),
      gpsPr('pr-a-10k', a, '10K', 10000, 2400),
      manual,
    ]);
    const calibrated: ActivityRecord = { ...a, distanceMeters: 9800 };
    const res = rescanActivityGpsPrs(prs, calibrated, [calibrated], 50);
    expect(res.removedIds).toEqual(['pr-a-10k']);
    expect(res.prs.map((p) => p.id).sort()).toEqual(['pr-a-5k', 'pr-a-race']);
  });

  it('re-detects a valid PR for the calibrated run itself and never touches manual race PRs', () => {
    const a = makeRun('act-a', 6000, 240, '2026-12-20T12:00:00.000Z');
    const manual: PersonalRecord = { ...gpsPr('pr-race', a, '5K', 5000, 1500), source: 'manual_race', isAllTimeBest: false };
    const stale = gpsPr('pr-a-5k-stale', a, '5K', 5000, 1150);
    const calibrated: ActivityRecord = { ...a, distanceMeters: 5500 };
    const res = rescanActivityGpsPrs(normalizePrAllTimeFlags([stale, manual]), calibrated, [calibrated], 50, 42);
    expect(res.removedIds).toEqual(['pr-a-5k-stale']);
    expect(res.prs.find((p) => p.id === 'pr-race')).toBeDefined();
    const rebuilt = res.prs.find((p) => p.activityId === 'act-a' && p.source === 'gps_auto' && p.distanceCategory === '5K');
    expect(rebuilt).toBeDefined();
    // Slower than the stale (uncalibrated) duration: track scaled down 6000 -> 5500 m
    expect(rebuilt!.durationSec).toBeGreaterThan(1150);
    expect(rebuilt!.isAllTimeBest).toBe(true);
    expect(res.addedIds).toEqual([rebuilt!.id]);
  });
});
