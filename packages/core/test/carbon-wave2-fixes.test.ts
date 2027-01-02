import { afterEach, describe, expect, it } from 'vitest';
import {
  buildFullAthleteDigest,
  buildRecapSummary,
  detectLikelyDuplicateActivities,
  detectReadyRecaps,
  diagnosePmcState,
  estimateRealisticFitnessAndRaces,
  GpsPaceSmoother,
  isValidRunActivity,
  matchActivityToPlannedWorkout,
  serializeActivityToGpx,
  setDayBucketTimeZone,
  simulateWeekLoadOutcome,
  type ActivityRecord,
  type AthleteProfile,
  type OpenRunnerPlanV1,
  type PlannedWorkout,
} from '../src';

function makeActivity(overrides: Partial<ActivityRecord>): ActivityRecord {
  const startedAt = overrides.startedAt ?? '2026-12-22T08:00:00.000Z';
  const movingSec = overrides.movingSec ?? 2400;
  return {
    id: 'act-1',
    source: 'phone_gps',
    startedAt,
    endedAt: new Date(Date.parse(startedAt) + movingSec * 1000).toISOString(),
    elapsedSec: movingSec,
    movingSec,
    distanceMeters: 8000,
    avgPaceSecPerKm: 300,
    elevationGainMeters: 0,
    elevationLossMeters: 0,
    laps: [],
    ...overrides,
  };
}

function makeProfile(overrides: Partial<AthleteProfile> = {}): AthleteProfile {
  return {
    id: 'athlete-1',
    displayName: 'Runner',
    locale: 'en',
    unitSystem: 'metric',
    restingHr: 52,
    maxHr: 190,
    fitnessVdot: 50,
    thresholdPaceSecPerKm: 255,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-12-31T00:00:00.000Z',
    ...overrides,
  } as AthleteProfile;
}

function makeWorkout(overrides: Partial<PlannedWorkout> = {}): PlannedWorkout {
  return {
    id: 'w1-d1',
    date: '2026-12-28',
    dayOfWeek: 1,
    type: 'easy',
    title: 'Easy 8km',
    status: 'planned',
    activeVariant: 'A',
    primary: {
      title: 'Easy 8km',
      estimatedDistanceMeters: 8000,
      steps: [],
    },
    ...overrides,
  } as PlannedWorkout;
}

describe('Carbon Wave 2 fixes — @openrunner/core', () => {
  afterEach(() => {
    setDayBucketTimeZone('utc');
  });

  describe('P0-2: richerActivity / detectLikelyDuplicateActivities with summary-only records', () => {
    it('prefers summary-only GPS run (routePreview >= 2, trackpointCount 2400) over HR-only watch import', () => {
      const startedAt = '2026-12-22T07:00:00.000Z';
      const hrOnlyWatch = makeActivity({
        id: 'watch-hr-only',
        source: 'tcx_import',
        startedAt,
        avgHr: 152,
        trackpoints: undefined,
        trackpointCount: 0,
        routePreview: undefined,
      });
      const summaryGpsRun = makeActivity({
        id: 'phone-gps-summary',
        source: 'phone_gps',
        startedAt,
        avgHr: undefined,
        trackpoints: undefined,
        trackpointCount: 2400,
        routePreview: [
          { lat: 3.139, lon: 101.686 },
          { lat: 3.145, lon: 101.692 },
        ],
      });

      const pairs = detectLikelyDuplicateActivities([hrOnlyWatch, summaryGpsRun]);
      expect(pairs).toHaveLength(1);
      expect(pairs[0]!.primary.id).toBe(summaryGpsRun.id);
      expect(pairs[0]!.duplicate.id).toBe(hrOnlyWatch.id);
    });

    it('uses trackpointCount as tie-breaker when trackpoints are unloaded and neither has geo preview', () => {
      const startedAt = '2026-12-22T07:00:00.000Z';
      const shorter = makeActivity({
        id: 'watch-short',
        source: 'fit_import',
        startedAt,
        avgHr: 150,
        trackpoints: undefined,
        trackpointCount: 600,
      });
      const longer = makeActivity({
        id: 'watch-long',
        source: 'fit_import',
        startedAt,
        avgHr: 150,
        trackpoints: undefined,
        trackpointCount: 2400,
      });

      const pairs = detectLikelyDuplicateActivities([shorter, longer]);
      expect(pairs).toHaveLength(1);
      expect(pairs[0]!.primary.id).toBe(longer.id);
    });
  });

  describe('P1-7 & P1-8: toActivityDayKey consistency for UTC+8 morning runs', () => {
    it('simulateWeekLoadOutcome buckets a Monday 07:30 UTC+8 run into Monday week, not prior Sunday', () => {
      setDayBucketTimeZone(480);
      const plan: OpenRunnerPlanV1 = {
        schemaVersion: 'openrunner.plan.v1',
        meta: {
          id: 'plan-1',
          name: 'Test Plan',
          goal: '10K',
          startDate: '2026-12-28', // Monday
          totalWeeks: 2,
          createdAt: '2026-12-20T00:00:00.000Z',
        },
        phases: [{ id: 'base', name: 'Base', startWeek: 1, endWeek: 2 }],
        weeks: [
          {
            weekNumber: 1,
            phase: 'base',
            workouts: [
              makeWorkout({
                id: 'w1-d1',
                date: '2026-12-28',
                dayOfWeek: 1,
                status: 'planned',
                primary: {
                  title: 'Easy 8km',
                  estimatedDistanceMeters: 8000,
                  steps: [
                    {
                      kind: 'step',
                      role: 'work',
                      duration: { kind: 'distance', meters: 8000 },
                      target: { paceZone: 'E' },
                    },
                  ],
                },
              }),
            ],
          },
          {
            weekNumber: 2,
            phase: 'base',
            workouts: [],
          },
        ],
      } as unknown as OpenRunnerPlanV1;

      // 2026-12-28 07:30 in UTC+8 == 2026-12-27T23:30:00.000Z (Sunday in UTC!)
      const monMorningRun = makeActivity({
        id: 'mon-am',
        startedAt: '2026-12-27T23:30:00.000Z',
        distanceMeters: 8000,
        computedRtss: 55,
      });

      const sim = simulateWeekLoadOutcome({
        plan,
        weekNumber: 1,
        activities: [monMorningRun],
        profile: { fitnessVdot: 50, thresholdPaceSecPerKm: 255 },
        referenceDateIso: '2026-12-28',
      });
      expect(sim.completedDistanceKm).toBeCloseTo(8, 1);
      expect(sim.completedLoad).toBeCloseTo(55, 1);
    });

    it('pmcDiagnostics treats a UTC+8 morning run as belonging to its local date', () => {
      setDayBucketTimeZone(480);
      // 2026-12-31 07:30 UTC+8 == 2026-12-30T23:30:00.000Z
      const run = makeActivity({
        id: 'nye-am',
        startedAt: '2026-12-30T23:30:00.000Z',
        distanceMeters: 10000,
        computedRtss: 70,
      });

      expect(isValidRunActivity(run, '2026-12-31')).toBe(true);
      expect(isValidRunActivity(run, '2026-12-30')).toBe(false);

      const diag = diagnosePmcState({
        activities: [run],
        dailyFitness: [],
        referenceDateIso: '2026-12-31',
      });
      expect(diag.earliestActivityDate).toBe('2026-12-31');
      expect(diag.historySpanDays).toBe(0);
    });

    it('recapEngine rhythm bars and detectReadyRecaps honor local day boundary (Feb 1 07:30 UTC+8)', () => {
      setDayBucketTimeZone(480);
      // 2027-02-01 07:30 UTC+8 == 2027-01-31T23:30:00.000Z
      const feb1MorningRun = makeActivity({
        id: 'feb1-am',
        startedAt: '2027-01-31T23:30:00.000Z',
        distanceMeters: 10000,
      });
      const profile = makeProfile();

      const febSummary = buildRecapSummary({
        period: 'month',
        year: 2027,
        month: 2,
        activities: [feb1MorningRun],
        prs: [],
        shoes: [],
        profile,
      });
      expect(febSummary.totalActivities).toBe(1);
      // Must land in W1, not W5 (day 31 from UTC slice)
      expect(febSummary.rhythmBars[0]!.runCount).toBe(1);
      expect(febSummary.rhythmBars[febSummary.rhythmBars.length - 1]!.runCount).toBe(0);

      const triggers = detectReadyRecaps({
        activities: [feb1MorningRun],
        prs: [],
        shoes: [],
        profile,
        referenceDateIso: '2027-02-02',
      });
      // Should NOT trigger a January month recap because the run is on Feb 1 local time
      expect(triggers.some((t) => t.id === 'month-2027-01')).toBe(false);
    });

    it('matchActivityToPlannedWorkout gives exact-day score for UTC+8 morning run', () => {
      setDayBucketTimeZone(480);
      const run = makeActivity({
        id: 'mon-am',
        startedAt: '2026-12-27T23:30:00.000Z', // Mon 2026-12-28 07:30 UTC+8
        distanceMeters: 8000,
      });
      const mondayWorkout = makeWorkout({ id: 'w-mon', date: '2026-12-28', dayOfWeek: 1 });
      const sundayWorkout = makeWorkout({ id: 'w-sun', date: '2026-12-27', dayOfWeek: 7 });

      const match = matchActivityToPlannedWorkout(run, [sundayWorkout, mondayWorkout]);
      expect(match?.workout.id).toBe('w-mon');
      expect(match?.dateDiffDays).toBe(0);
    });

    it('detectLikelyDuplicateActivities matches a manual check-in with same local-day UTC+8 morning watch run', () => {
      setDayBucketTimeZone(480);
      const manual = makeActivity({
        id: 'manual-dec31',
        source: 'manual',
        startedAt: '2026-12-31T08:00:00.000+08:00',
        distanceMeters: 8000,
        movingSec: 2400,
      });
      const watch = makeActivity({
        id: 'watch-dec31-am',
        source: 'tcx_import',
        startedAt: '2026-12-30T23:30:00.000Z', // 2026-12-31 07:30 UTC+8
        distanceMeters: 8000,
        movingSec: 2400,
      });

      const pairs = detectLikelyDuplicateActivities([manual, watch]);
      expect(pairs).toHaveLength(1);
      expect(pairs[0]!.primary.id).toBe(watch.id);
    });

    it('racePredictor activeDays28d and athleteAnalytics monthKey bucket by local day', () => {
      setDayBucketTimeZone(480);
      const run1 = makeActivity({
        id: 'feb-1-am',
        startedAt: '2027-01-31T23:30:00.000Z', // 2027-02-01 07:30 UTC+8
        distanceMeters: 6000,
        movingSec: 1800,
      });
      const run2 = makeActivity({
        id: 'jan-31-eve',
        startedAt: '2027-01-31T10:00:00.000Z', // 2027-01-31 18:00 UTC+8
        distanceMeters: 6000,
        movingSec: 1800,
      });

      const est = estimateRealisticFitnessAndRaces({
        prs: [],
        activities: [run1, run2],
        anchorVdot: 50,
        maxHr: 190,
        referenceDateIso: '2027-02-01T12:00:00.000Z',
      });
      // Two distinct local days (Jan 31 and Feb 1), not collapsed onto Jan 31 -> 2 / 4 = 0.5 runs/wk
      expect(est.runsPerWeek28d).toBeCloseTo(0.5, 2);

      const digest = buildFullAthleteDigest({
        activities: [run1, run2],
        prs: [],
        shoes: [],
        dailyFitness: [],
        profile: makeProfile(),
        referenceDateIso: '2027-02-01',
      });
      const febBucket = digest.monthlyVolumeTrend.find((m) => m.month === '2027-02');
      const janBucket = digest.monthlyVolumeTrend.find((m) => m.month === '2027-01');
      expect(febBucket?.runs).toBe(1);
      expect(janBucket?.runs).toBe(1);

      const gpx = serializeActivityToGpx({ ...run1, title: '' });
      expect(gpx).toContain('<name>openRunner Run 2027-02-01</name>');
    });
  });

  describe('P2-3: GpsPaceSmoother O(1) trackpoint accessors and post-ZUPT recovery', () => {
    it('getLastTrackpoint() and getTrackpointCount() stay in exact parity with getTrackPoints()', () => {
      const smoother = new GpsPaceSmoother({ autoPauseEnabled: false });
      expect(smoother.getTrackpointCount()).toBe(0);
      expect(smoother.getLastTrackpoint()).toBeUndefined();

      const baseMs = Date.parse('2026-12-31T00:00:00.000Z');
      const baseLat = 3.139;
      const baseLon = 101.686;
      const mPerDegLat = 111_132;

      // Feed 5 stationary fixes (engages ZUPT) then 8 running fixes (releases ZUPT)
      for (let i = 0; i < 5; i++) {
        smoother.addSample({
          lat: baseLat,
          lon: baseLon,
          timestampMs: baseMs + i * 1000,
          accuracyM: 5,
          speedMps: 0,
          cadenceSpm: 0,
          isStepping: false,
        });
        const all = smoother.getTrackPoints();
        expect(smoother.getTrackpointCount()).toBe(all.length);
        expect(smoother.getLastTrackpoint()).toEqual(all[all.length - 1]);
      }

      let lastSpeed = 0;
      for (let i = 5; i < 20; i++) {
        const distM = (i - 4) * 3.0;
        const snap = smoother.addSample({
          lat: baseLat + distM / mPerDegLat,
          lon: baseLon,
          timestampMs: baseMs + i * 1000,
          accuracyM: 5,
          speedMps: 3.0,
          cadenceSpm: 175,
          isStepping: true,
        });
        lastSpeed = snap.smoothedSpeedMps;
        const all = smoother.getTrackPoints();
        expect(smoother.getTrackpointCount()).toBe(all.length);
        expect(smoother.getLastTrackpoint()).toEqual(all[all.length - 1]);
      }

      expect(lastSpeed).toBeGreaterThan(2.0);

      smoother.reset();
      expect(smoother.getTrackpointCount()).toBe(0);
      expect(smoother.getLastTrackpoint()).toBeUndefined();
    });
  });
});
