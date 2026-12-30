import { describe, expect, it } from 'vitest';
import {
  detectLikelyDuplicateActivities,
  findMatchingExistingActivity,
  mergeDuplicatePair,
  mergeIntoExistingActivity,
} from '../src/formats/batchImport';
import type { ActivityRecord } from '../src/types';

function activity(overrides: Partial<ActivityRecord>): ActivityRecord {
  const startedAt = overrides.startedAt ?? '2026-12-22T08:00:00.000Z';
  return {
    id: 'activity',
    source: 'manual',
    startedAt,
    endedAt: new Date(Date.parse(startedAt) + 2357_000).toISOString(),
    elapsedSec: 2357,
    movingSec: 2357,
    distanceMeters: 6000,
    avgPaceSecPerKm: 393,
    elevationGainMeters: 0,
    elevationLossMeters: 0,
    laps: [],
    ...overrides,
  };
}

describe('same-day manual and watch duplicate recognition', () => {
  it('merges the Dec 22 manual check-in with its TCX watch run and preserves user metadata', () => {
    const manual = activity({
      id: 'manual_w02_d2',
      startedAt: '2026-12-22T08:00:00.000Z',
      endedAt: '2026-12-22T08:39:17.000Z',
      elapsedSec: 2357,
      movingSec: 2357,
      plannedWorkoutId: 'w02_d2',
      shoeId: 'shoe-zero',
      title: '轻松跑 6 km',
      source: 'manual',
    });
    const watch = activity({
      id: 'tcx_1797973510000',
      startedAt: '2026-12-22T21:05:10.000Z',
      endedAt: '2026-12-22T21:44:25.000Z',
      elapsedSec: 2355,
      movingSec: 2355,
      avgPaceSecPerKm: 392,
      avgHr: 150,
      maxHr: 164,
      hrSource: 'tcx_merge',
      trackpoints: [{ seq: 1, lat: 3.139, lon: 101.686, timestampMs: Date.parse('2026-12-22T21:05:10.000Z'), cumDistanceM: 0, hrBpm: 150 }],
      title: 'TCX Run 2026-12-22',
      source: 'tcx_import',
    });

    expect(findMatchingExistingActivity(watch, [manual])?.id).toBe(manual.id);
    const pairs = detectLikelyDuplicateActivities([manual, watch]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ primary: { id: watch.id }, duplicate: { id: manual.id }, reason: 'manual_vs_sensor' });

    const merged = mergeDuplicatePair(watch, manual);
    expect(merged).toMatchObject({
      id: watch.id,
      startedAt: watch.startedAt,
      avgHr: 150,
      trackpoints: watch.trackpoints,
      plannedWorkoutId: 'w02_d2',
      shoeId: 'shoe-zero',
      title: '轻松跑 6 km',
    });

    const upgraded = mergeIntoExistingActivity(manual, watch).merged;
    expect(upgraded).toMatchObject({
      id: manual.id,
      plannedWorkoutId: 'w02_d2',
      source: 'tcx_import',
      startedAt: watch.startedAt,
      endedAt: watch.endedAt,
      externalId: watch.externalId,
      trackpoints: watch.trackpoints,
      laps: watch.laps,
      avgHr: 150,
      hrSource: 'tcx_merge',
      title: '轻松跑 6 km',
    });
  });

  it('does not pair two watch runs on the same day when they are hours apart', () => {
    const morning = activity({ id: 'morning', source: 'tcx_import', startedAt: '2026-12-22T07:00:00.000Z' });
    const evening = activity({ id: 'evening', source: 'tcx_import', startedAt: '2026-12-22T19:00:00.000Z' });
    expect(detectLikelyDuplicateActivities([morning, evening])).toEqual([]);
    expect(findMatchingExistingActivity(morning, [evening])).toBeNull();
  });

  it('does not pair same-day manual and watch runs with materially different distances', () => {
    const manual = activity({ id: 'manual-short', source: 'manual', distanceMeters: 5000 });
    const watch = activity({ id: 'watch-long', source: 'tcx_import', distanceMeters: 10000 });
    expect(detectLikelyDuplicateActivities([manual, watch])).toEqual([]);
  });

  it('does not pair same-day manual and watch runs with materially different moving times', () => {
    const manual = activity({ id: 'manual-slow', source: 'manual', movingSec: 2357 });
    const watch = activity({
      id: 'watch-fast',
      source: 'tcx_import',
      startedAt: '2026-12-22T21:05:10.000Z',
      movingSec: 1800,
    });
    expect(detectLikelyDuplicateActivities([manual, watch])).toEqual([]);
  });
});
