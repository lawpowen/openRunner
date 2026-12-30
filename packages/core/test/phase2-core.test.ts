import { describe, expect, it } from 'vitest';
import {
  backfillActivityFromHealthConnect,
  buildRecapSummary,
  convertHealthConnectSessionToActivity,
  detectReadyRecaps,
  formatHealthConnectSourceLabel,
  planHealthConnectSyncBatch,
  projectSuperimposedRoutes,
  type ActivityRecord,
  type AthleteProfile,
  type HealthConnectSessionInput,
  type OpenRunnerPlanV1,
  type PersonalRecord,
  type ShoeRecord,
  type TrackPoint,
} from '../src';

const BASE_PROFILE: AthleteProfile = {
  id: 'athlete-1',
  displayName: 'Lin',
  unitSystem: 'metric',
  locale: 'en',
  fitnessVdot: 50,
  thresholdPaceSecPerKm: 255,
  restingHr: 52,
  maxHr: 192,
  gender: 'male',
  allowOsAiDirectWrite: false,
  updatedAt: '2026-12-29T08:00:00.000Z',
};

function makeLinearTrack(params: {
  startMs: number;
  startLat: number;
  startLon: number;
  dLatPerPt: number;
  dLonPerPt: number;
  count: number;
  stepSec: number;
  baseEle?: number;
  eleSlope?: number;
  hrAt?: (i: number) => number | undefined;
  cadAt?: (i: number) => number | undefined;
}): TrackPoint[] {
  const pts: TrackPoint[] = [];
  let cumDist = 0;
  for (let i = 0; i < params.count; i++) {
    const lat = params.startLat + i * params.dLatPerPt;
    const lon = params.startLon + i * params.dLonPerPt;
    if (i > 0) {
      const dy = (lat - pts[i - 1]!.lat!) * 111_320;
      const dx = (lon - pts[i - 1]!.lon!) * 111_320 * Math.cos((lat * Math.PI) / 180);
      cumDist += Math.hypot(dx, dy);
    }
    pts.push({
      seq: i,
      timestampMs: params.startMs + i * params.stepSec * 1000,
      lat,
      lon,
      elevationM: (params.baseEle ?? 10) + i * (params.eleSlope ?? 0),
      cumDistanceM: cumDist,
      hrBpm: params.hrAt ? params.hrAt(i) : undefined,
      cadenceSpm: params.cadAt ? params.cadAt(i) : undefined,
    });
  }
  return pts;
}

function makeActivity(overrides: Partial<ActivityRecord> = {}): ActivityRecord {
  return {
    id: 'act-1',
    source: 'phone_gps',
    title: 'Morning Easy Run',
    startedAt: '2026-12-20T07:00:00.000Z',
    endedAt: '2026-12-20T07:30:00.000Z',
    elapsedSec: 1800,
    movingSec: 1800,
    distanceMeters: 6000,
    avgPaceSecPerKm: 300,
    elevationGainMeters: 20,
    elevationLossMeters: 18,
    laps: [],
    trackpoints: [],
    ...overrides,
  };
}

describe('healthConnectSync', () => {
  it('maps Android Health Connect source package names to localized labels', () => {
    expect(formatHealthConnectSourceLabel('com.mi.health', 'en')).toBe('Xiaomi Mi Fitness');
    expect(formatHealthConnectSourceLabel('com.mi.health', 'zh-CN')).toBe('小米运动健康');
    expect(formatHealthConnectSourceLabel('com.xiaomi.wearable', 'en')).toBe('Xiaomi Fitness');
    expect(formatHealthConnectSourceLabel('com.garmin.android.apps.connectmobile', 'en')).toBe(
      'Garmin Connect',
    );
    expect(formatHealthConnectSourceLabel('com.sec.android.app.shealth', 'en')).toBe(
      'Samsung Health',
    );
    expect(formatHealthConnectSourceLabel('com.example.runtracker', 'en')).toBe('Runtracker');
    expect(formatHealthConnectSourceLabel('', 'en')).toBe('Health Connect');
  });

  it('backfills Xiaomi Mi Fitness HR & cadence onto a phone GPS run and computes TRIMP', () => {
    const startMs = Date.parse('2026-12-20T07:00:00.000Z');
    const trackpoints = makeLinearTrack({
      startMs,
      startLat: 31.23,
      startLon: 121.47,
      dLatPerPt: 0.0002,
      dLonPerPt: 0.0001,
      count: 61,
      stepSec: 30,
    });
    const phoneRun = makeActivity({
      id: 'phone-1',
      distanceMeters: 5000,
      movingSec: 1800,
      elapsedSec: 1800,
      trackpoints,
    });

    const hrSamples = Array.from({ length: 61 }, (_, i) => ({
      timestampMs: startMs + i * 30_000,
      hrBpm: 140 + Math.round((i / 60) * 20), // 140 -> 160 bpm
    }));
    const cadenceSamples = Array.from({ length: 31 }, (_, i) => ({
      timestampMs: startMs + i * 60_000,
      cadenceSpm: 174 + (i % 3),
    }));

    const res = backfillActivityFromHealthConnect(phoneRun, hrSamples, cadenceSamples, BASE_PROFILE);
    expect(res.changed).toBe(true);
    expect(res.matchedHrPoints).toBe(61);
    expect(res.merged.hrSource).toBe('health_connect_merge');
    expect(res.merged.avgHr).toBeGreaterThanOrEqual(149);
    expect(res.merged.avgHr).toBeLessThanOrEqual(151);
    expect(res.merged.maxHr).toBe(160);
    expect(res.merged.avgCadenceSpm).toBeGreaterThanOrEqual(174);
    expect(res.merged.computedTrimp).toBeDefined();
    expect(res.merged.computedTrimp!).toBeGreaterThan(20);
  });

  it('falls back to summary HR when watch polling is sparse (outside trackpoint drift)', () => {
    const startMs = Date.parse('2026-12-20T07:00:00.000Z');
    const trackpoints = makeLinearTrack({
      startMs,
      startLat: 31.23,
      startLon: 121.47,
      dLatPerPt: 0.0002,
      dLonPerPt: 0.0001,
      count: 6,
      stepSec: 360, // 6 min spacing
    });
    const phoneRun = makeActivity({
      id: 'phone-sparse',
      startedAt: '2026-12-20T07:00:00.000Z',
      endedAt: '2026-12-20T07:30:00.000Z',
      movingSec: 1800,
      elapsedSec: 1800,
      trackpoints,
    });
    const sparseHr = [
      { timestampMs: startMs + 120_000, hrBpm: 145 },
      { timestampMs: startMs + 600_000, hrBpm: 155 },
      { timestampMs: startMs + 1_200_000, hrBpm: 150 },
    ];
    const res = backfillActivityFromHealthConnect(phoneRun, sparseHr, [], BASE_PROFILE);
    expect(res.changed).toBe(true);
    expect(res.matchedHrPoints).toBe(3);
    expect(res.merged.avgHr).toBe(150);
    expect(res.merged.maxHr).toBe(155);
    expect(res.merged.hrSource).toBe('health_connect_merge');
    expect(res.merged.computedTrimp).toBeGreaterThan(0);
  });

  it('returns changed: false when no samples are provided and preserves existing BLE HR', () => {
    const startMs = Date.parse('2026-12-20T07:00:00.000Z');
    const existing = makeActivity({
      hrSource: 'ble_hr',
      avgHr: 158,
      maxHr: 172,
      trackpoints: makeLinearTrack({
        startMs,
        startLat: 31.23,
        startLon: 121.47,
        dLatPerPt: 0.0002,
        dLonPerPt: 0.0001,
        count: 5,
        stepSec: 60,
        hrAt: () => 158,
      }),
    });

    const emptyRes = backfillActivityFromHealthConnect(existing, [], [], BASE_PROFILE);
    expect(emptyRes.changed).toBe(false);
    expect(emptyRes.matchedHrPoints).toBe(0);

    const noOverwrite = backfillActivityFromHealthConnect(
      existing,
      [{ timestampMs: startMs, hrBpm: 120 }],
      [],
      BASE_PROFILE,
    );
    expect(noOverwrite.merged.avgHr).toBe(158);
    expect(noOverwrite.merged.hrSource).toBe('ble_hr');
  });

  it('converts watch-only GPS and route-less indoor Health Connect sessions cleanly', () => {
    const startMs = Date.parse('2026-12-21T06:00:00.000Z');
    const gpsSession: HealthConnectSessionInput = {
      id: 'mi-session-gps-1',
      startIso: '2026-12-21T06:00:00.000Z',
      endIso: '2026-12-21T06:30:00.000Z',
      title: 'Outdoor Run',
      exerciseType: 56,
      sourcePackage: 'com.mi.health',
      distanceMeters: 5200,
      movingSec: 1800,
      elapsedSec: 1800,
      hrSamples: Array.from({ length: 31 }, (_, i) => ({
        timestampMs: startMs + i * 60_000,
        hrBpm: 152,
      })),
      cadenceSamples: Array.from({ length: 31 }, (_, i) => ({
        timestampMs: startMs + i * 60_000,
        cadenceSpm: 178,
      })),
      routePoints: Array.from({ length: 61 }, (_, i) => ({
        timestampMs: startMs + i * 30_000,
        lat: 31.23 + i * 0.00075,
        lon: 121.47 + i * 0.0002,
        elevationM: 10 + i * 0.5,
      })),
    };

    const gpsAct = convertHealthConnectSessionToActivity(gpsSession, BASE_PROFILE);
    expect(gpsAct.source).toBe('health_connect');
    expect(gpsAct.hrSource).toBe('health_connect_merge');
    expect(gpsAct.externalId).toBe('hc:mi-session-gps-1');
    expect(gpsAct.avgPaceSecPerKm).toBe(346);
    expect(gpsAct.avgGapSecPerKm).toBeDefined();
    expect(gpsAct.elevationGainMeters).toBeGreaterThan(20);
    expect(gpsAct.avgHr).toBe(152);
    expect(gpsAct.avgCadenceSpm).toBe(178);
    expect(gpsAct.computedRtss).toBeGreaterThan(0);
    expect(gpsAct.computedTrimp).toBeGreaterThan(0);
    expect(gpsAct.laps.length).toBeGreaterThanOrEqual(4);

    const indoorSession: HealthConnectSessionInput = {
      id: 'mi-treadmill-2',
      startIso: '2026-12-22T12:00:00.000Z',
      endIso: '2026-12-22T12:25:00.000Z',
      title: '',
      exerciseType: 57,
      sourcePackage: 'com.mi.health',
      distanceMeters: 4000,
      movingSec: 1500,
      elapsedSec: 1500,
      avgHr: 146,
      maxHr: 162,
      hrSamples: [],
      cadenceSamples: [],
      routePoints: [],
    };
    const indoorAct = convertHealthConnectSessionToActivity(indoorSession, {
      ...BASE_PROFILE,
      locale: 'zh-CN',
    });
    expect(indoorAct.title).toBe('小米运动健康 跑步');
    expect(indoorAct.trackpoints).toBeUndefined();
    expect(indoorAct.avgGapSecPerKm).toBeUndefined();
    expect(indoorAct.avgHr).toBe(146);
    expect(indoorAct.computedRtss).toBeGreaterThan(0);
    expect(indoorAct.computedTrimp).toBeGreaterThan(0);
    expect(indoorAct.laps).toHaveLength(1);
  });

  it('plans batch sync: backfills phone run, merges overlapping HC session, imports watch-only, dedups repeats', () => {
    const day1Start = Date.parse('2026-12-20T07:00:00.000Z');
    const phoneNeedHr = makeActivity({
      id: 'phone-need-hr',
      startedAt: '2026-12-20T07:00:00.000Z',
      endedAt: '2026-12-20T07:30:00.000Z',
      distanceMeters: 5000,
      movingSec: 1800,
      elapsedSec: 1800,
      trackpoints: makeLinearTrack({
        startMs: day1Start,
        startLat: 31.23,
        startLon: 121.47,
        dLatPerPt: 0.0003,
        dLonPerPt: 0.0001,
        count: 10,
        stepSec: 180,
      }),
    });

    const phoneOverlapNoHr = makeActivity({
      id: 'phone-overlap',
      startedAt: '2026-12-21T07:00:00.000Z',
      endedAt: '2026-12-21T07:40:00.000Z',
      distanceMeters: 8000,
      movingSec: 2400,
      elapsedSec: 2400,
    });

    const alreadyImported = makeActivity({
      id: 'hc-old',
      source: 'health_connect',
      externalId: 'hc:old-sess',
      startedAt: '2026-12-18T07:00:00.000Z',
      endedAt: '2026-12-18T07:30:00.000Z',
      distanceMeters: 5000,
      avgHr: 145,
      maxHr: 160,
    });

    const hcSessions: HealthConnectSessionInput[] = [
      // Duplicate of alreadyImported
      {
        id: 'old-sess',
        startIso: '2026-12-18T07:00:00.000Z',
        endIso: '2026-12-18T07:30:00.000Z',
        title: 'Old Run',
        exerciseType: 56,
        sourcePackage: 'com.mi.health',
        distanceMeters: 5000,
        movingSec: 1800,
        elapsedSec: 1800,
        avgHr: 145,
        hrSamples: [],
        cadenceSamples: [],
        routePoints: [],
      },
      // Overlaps phoneOverlapNoHr -> should merge HR instead of importing duplicate
      {
        id: 'overlap-sess',
        startIso: '2026-12-21T07:01:00.000Z',
        endIso: '2026-12-21T07:41:00.000Z',
        title: 'Watch Overlap',
        exerciseType: 56,
        sourcePackage: 'com.mi.health',
        distanceMeters: 8100,
        movingSec: 2400,
        elapsedSec: 2400,
        avgHr: 156,
        maxHr: 171,
        hrSamples: [
          { timestampMs: Date.parse('2026-12-21T07:10:00.000Z'), hrBpm: 152 },
          { timestampMs: Date.parse('2026-12-21T07:25:00.000Z'), hrBpm: 160 },
        ],
        cadenceSamples: [],
        routePoints: [],
      },
      // Brand new watch-only session -> import
      {
        id: 'watch-only-new',
        startIso: '2026-12-23T06:30:00.000Z',
        endIso: '2026-12-23T07:10:00.000Z',
        title: 'Morning Watch Run',
        exerciseType: 56,
        sourcePackage: 'com.mi.health',
        distanceMeters: 7500,
        movingSec: 2400,
        elapsedSec: 2400,
        avgHr: 149,
        maxHr: 165,
        hrSamples: [],
        cadenceSamples: [],
        routePoints: [],
      },
      // Duplicate of watch-only-new inside same batch -> skip
      {
        id: 'watch-only-dup',
        startIso: '2026-12-23T06:30:30.000Z',
        endIso: '2026-12-23T07:10:30.000Z',
        title: 'Dup Watch Run',
        exerciseType: 56,
        sourcePackage: 'com.garmin.android.apps.connectmobile',
        distanceMeters: 7520,
        movingSec: 2400,
        elapsedSec: 2400,
        avgHr: 149,
        hrSamples: [],
        cadenceSamples: [],
        routePoints: [],
      },
    ];

    const hrByActivityId = {
      'phone-need-hr': {
        hrSamples: Array.from({ length: 10 }, (_, i) => ({
          timestampMs: day1Start + i * 180_000,
          hrBpm: 148,
        })),
        sourcePackages: ['com.mi.health'],
      },
    };

    const plan = planHealthConnectSyncBatch(
      [phoneNeedHr, phoneOverlapNoHr, alreadyImported],
      hcSessions,
      hrByActivityId,
      BASE_PROFILE,
    );

    expect(plan.backfills).toHaveLength(1);
    expect(plan.backfills[0]!.activityId).toBe('phone-need-hr');
    expect(plan.backfills[0]!.merged.avgHr).toBe(148);
    expect(plan.backfills[0]!.sourcePackage).toBe('com.mi.health');

    expect(plan.sessionMerges).toHaveLength(1);
    expect(plan.sessionMerges[0]!.targetActivityId).toBe('phone-overlap');
    expect(plan.sessionMerges[0]!.merged.avgHr).toBe(156);

    expect(plan.imports).toHaveLength(1);
    expect(plan.imports[0]!.sessionId).toBe('watch-only-new');
    expect(plan.imports[0]!.activity.externalId).toBe('hc:watch-only-new');

    expect(plan.skipped).toHaveLength(2);
    expect(plan.skipped.map((s) => s.reason)).toContain('already_imported');
    expect(plan.skipped.map((s) => s.reason)).toContain('duplicate_with_hr');
  });
});

describe('recapEngine', () => {
  it('projects superimposed routes with outlier city rejection, <=90 pts simplification, and density weight', () => {
    const startMs = Date.parse('2026-08-01T07:00:00.000Z');
    const cityRuns: ActivityRecord[] = Array.from({ length: 12 }, (_, idx) =>
      makeActivity({
        id: `sh-${idx}`,
        startedAt: `2026-08-${String(idx + 1).padStart(2, '0')}T07:00:00.000Z`,
        trackpoints: makeLinearTrack({
          startMs: startMs + idx * 86_400_000,
          startLat: 31.22 + (idx % 4) * 0.006,
          startLon: 121.46 + Math.floor(idx / 4) * 0.008,
          dLatPerPt: 0.00012 * Math.sin(idx + 1),
          dLonPerPt: 0.00015,
          count: 220, // should be simplified to <= 90
          stepSec: 10,
        }),
      }),
    );

    // Vacation outlier run in Tokyo (~1,760 km away)
    const tokyoRun = makeActivity({
      id: 'tokyo-outlier',
      startedAt: '2026-09-10T07:00:00.000Z',
      trackpoints: makeLinearTrack({
        startMs: Date.parse('2026-09-10T07:00:00.000Z'),
        startLat: 35.6762,
        startLon: 139.6503,
        dLatPerPt: 0.0002,
        dLonPerPt: 0.0002,
        count: 50,
        stepSec: 10,
      }),
    });

    // Activity without GPS
    const treadmill = makeActivity({ id: 'treadmill', trackpoints: undefined });

    const projected = projectSuperimposedRoutes([...cityRuns, tokyoRun, treadmill], 300, 300, 16);
    expect(projected).toHaveLength(12);
    expect(projected.some((p) => p.activityId === 'tokyo-outlier')).toBe(false);
    expect(projected.some((p) => p.activityId === 'treadmill')).toBe(false);

    for (const poly of projected) {
      expect(poly.points.length).toBeGreaterThanOrEqual(2);
      expect(poly.points.length).toBeLessThanOrEqual(90);
      for (const pt of poly.points) {
        expect(pt.x).toBeGreaterThanOrEqual(16);
        expect(pt.x).toBeLessThanOrEqual(284);
        expect(pt.y).toBeGreaterThanOrEqual(16);
        expect(pt.y).toBeLessThanOrEqual(284);
      }
    }

    // Check density-aware weight shrinks as route count grows
    const fewProjected = projectSuperimposedRoutes(cityRuns.slice(0, 2), 300, 300, 16);
    expect(projected[0]!.weight).toBeLessThan(fewProjected[0]!.weight);
    expect(projected[0]!.weight).toBeGreaterThanOrEqual(0.35);
    expect(fewProjected[0]!.weight).toBeLessThanOrEqual(1.0);
  });

  it('builds complete year, month, week, block, and milestone recap summaries', () => {
    const shoeA: ShoeRecord = {
      id: 'shoe-a',
      name: 'Superblast 2',
      brand: 'ASICS',
      initialDistanceMeters: 0,
      loggedDistanceMeters: 280_000,
      maxDistanceMeters: 600_000,
      defaultForTypes: ['easy', 'long'],
      isRetired: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const activities: ActivityRecord[] = [
      makeActivity({
        id: 'apr-1',
        shoeId: 'shoe-a',
        startedAt: '2026-04-06T07:00:00.000Z',
        endedAt: '2026-04-06T07:50:00.000Z',
        distanceMeters: 10_000,
        movingSec: 3000,
        elevationGainMeters: 45,
        computedRtss: 60,
        trackpoints: makeLinearTrack({
          startMs: Date.parse('2026-04-06T07:00:00.000Z'),
          startLat: 31.23,
          startLon: 121.47,
          dLatPerPt: 0.0005,
          dLonPerPt: 0.0004,
          count: 20,
          stepSec: 60,
        }),
      }),
      makeActivity({
        id: 'apr-2',
        shoeId: 'shoe-a',
        startedAt: '2026-04-13T07:00:00.000Z',
        endedAt: '2026-04-13T08:00:00.000Z',
        distanceMeters: 12_000,
        movingSec: 3600,
        elevationGainMeters: 55,
        computedRtss: 72,
      }),
      makeActivity({
        id: 'dec-1',
        shoeId: 'shoe-a',
        startedAt: '2026-12-22T07:00:00.000Z',
        endedAt: '2026-12-22T07:45:00.000Z',
        distanceMeters: 9_000,
        movingSec: 2700,
        elevationGainMeters: 30,
        computedRtss: 55,
        trackpoints: makeLinearTrack({
          startMs: Date.parse('2026-12-22T07:00:00.000Z'),
          startLat: 31.232,
          startLon: 121.472,
          dLatPerPt: 0.0004,
          dLonPerPt: 0.0005,
          count: 20,
          stepSec: 60,
        }),
      }),
    ];

    const prs: PersonalRecord[] = [
      {
        id: 'pr-10k',
        distanceCategory: '10K',
        distanceMeters: 10_000,
        durationSec: 2520,
        avgPaceSecPerKm: 252,
        estimatedVdot: 48.2,
        achievedAt: '2026-12-22T07:45:00.000Z',
        source: 'gps_auto',
        isAllTimeBest: true,
      },
    ];

    const plan: OpenRunnerPlanV1 = {
      schemaVersion: '1.0.0',
      meta: { title: 'Winter Base Block', startDate: '2026-12-01' },
      phases: [{ id: 'p1', name: 'Base', type: 'base', startWeek: 1, endWeek: 4 }],
      weeks: [
        { weekNumber: 1, phaseId: 'p1', workouts: [] },
        { weekNumber: 2, phaseId: 'p1', workouts: [] },
        { weekNumber: 3, phaseId: 'p1', workouts: [] },
        { weekNumber: 4, phaseId: 'p1', workouts: [] },
      ],
    };

    const yearSummary = buildRecapSummary({
      period: 'year',
      year: 2026,
      activities,
      prs,
      shoes: [shoeA],
      profile: BASE_PROFILE,
      activePlan: plan,
    });
    expect(yearSummary.title).toBe('2026');
    expect(yearSummary.periodRangeLabel).toBe('APR — DEC');
    expect(yearSummary.totalActivities).toBe(3);
    expect(yearSummary.totalDistanceMeters).toBe(31_000);
    expect(yearSummary.totalMovingSec).toBe(9300);
    expect(yearSummary.totalElevationGainMeters).toBe(130);
    expect(yearSummary.avgPaceSecPerKm).toBe(300);
    expect(yearSummary.longestRunMeters).toBe(12_000);
    expect(yearSummary.activeDays).toBe(3);
    expect(yearSummary.streakWeeks).toBe(2);
    expect(yearSummary.topShoeName).toBe('Superblast 2');
    expect(yearSummary.newPrCount).toBe(1);
    expect(yearSummary.heatmapRoutes).toHaveLength(2);
    expect(yearSummary.ctlStart).toBeDefined();
    expect(yearSummary.ctlEnd).toBeDefined();
    expect(yearSummary.suggestedCaption.length).toBeGreaterThan(10);

    const monthSummary = buildRecapSummary({
      period: 'month',
      year: 2026,
      month: 12,
      activities,
      prs,
      shoes: [shoeA],
      profile: { ...BASE_PROFILE, locale: 'zh-CN' },
    });
    expect(monthSummary.periodRangeLabel).toBe('2026-12');
    expect(monthSummary.totalActivities).toBe(1);
    expect(monthSummary.title).toBe('2026年12月');

    const weekSummary = buildRecapSummary({
      period: 'week',
      referenceDateIso: '2026-12-23T08:00:00.000Z',
      activities,
      prs,
      shoes: [shoeA],
      profile: BASE_PROFILE,
    });
    expect(weekSummary.startDate).toBe('2026-12-21');
    expect(weekSummary.endDate).toBe('2026-12-27');
    expect(weekSummary.totalActivities).toBe(1);

    const blockSummary = buildRecapSummary({
      period: 'block',
      activities,
      prs,
      shoes: [shoeA],
      profile: BASE_PROFILE,
      activePlan: plan,
    });
    expect(blockSummary.title).toBe('Winter Base Block');
    expect(blockSummary.totalActivities).toBe(1);

    const milestoneSummary = buildRecapSummary({
      period: 'milestone',
      activities: [],
      prs: [],
      shoes: [],
      profile: BASE_PROFILE,
    });
    expect(milestoneSummary.totalActivities).toBe(0);
    expect(milestoneSummary.heatmapRoutes).toHaveLength(0);
  });

  it('detects prioritized smart recap triggers and respects dismissedIds', () => {
    const activities: ActivityRecord[] = [
      makeActivity({
        id: 'nov-1',
        startedAt: '2026-11-28T07:00:00.000Z',
        distanceMeters: 260_000, // crosses 250 km milestone
      }),
      makeActivity({
        id: 'dec-w1',
        startedAt: '2026-12-01T07:00:00.000Z',
        distanceMeters: 10_000,
      }),
      makeActivity({
        id: 'last-wk',
        startedAt: '2026-12-06T07:00:00.000Z',
        distanceMeters: 10_000,
      }),
    ];
    const prs: PersonalRecord[] = [
      {
        id: 'pr-recent',
        distanceCategory: '5K',
        distanceMeters: 5000,
        durationSec: 1200,
        avgPaceSecPerKm: 240,
        estimatedVdot: 49.5,
        achievedAt: '2026-12-05T07:00:00.000Z',
        source: 'gps_auto',
        isAllTimeBest: true,
      },
    ];
    const retiringShoe: ShoeRecord = {
      id: 'shoe-old',
      name: 'Pegasus 40',
      initialDistanceMeters: 550_000,
      loggedDistanceMeters: 10_000,
      maxDistanceMeters: 600_000, // 93.3%
      defaultForTypes: ['easy'],
      isRetired: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    // Monday 2026-12-07 triggers: Year (Dec), Milestone (250km), New PR, Month (days 1-7), Shoe (>=90%), Weekly (Mon)
    const triggers = detectReadyRecaps({
      activities,
      prs,
      shoes: [retiringShoe],
      profile: BASE_PROFILE,
      referenceDateIso: '2026-12-07T08:00:00.000Z',
    });
    const reasons = triggers.map((t) => t.reason);
    expect(reasons).toContain('year_in_sport');
    expect(reasons).toContain('distance_milestone');
    expect(reasons).toContain('new_pr');
    expect(reasons).toContain('month_in_sport');
    expect(reasons).toContain('shoe_retirement');
    expect(reasons).toContain('weekly_digest');
    expect(triggers[0]!.reason).toBe('year_in_sport');

    const filtered = detectReadyRecaps({
      activities,
      prs,
      shoes: [retiringShoe],
      profile: BASE_PROFILE,
      referenceDateIso: '2026-12-07T08:00:00.000Z',
      dismissedIds: ['year-2026', 'milestone-km-250'],
    });
    expect(filtered.some((t) => t.id === 'year-2026')).toBe(false);
    expect(filtered.some((t) => t.id === 'milestone-km-250')).toBe(false);
    expect(filtered[0]!.reason).toBe('new_pr');
  });
});
