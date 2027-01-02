import { describe, expect, it } from 'vitest';
import {
  GpsPaceSmoother,
  activityNeedsPointLevelHr,
  buildCoachChatSystemPrompt,
  buildFullAthleteDigest,
  calculatePaceZonesFromVdot,
  computeTrackpointsHash,
  computeTrimp,
  convertHealthConnectSessionToActivity,
  convertStravaStreamsToActivity,
  createOpenRunnerBackup,
  hasMeaningfulLocalUserState,
  needsPrRescan,
  parseGpxActivity,
  parseOpenRunnerBackup,
  planHealthConnectSyncBatch,
  reconstructTrajectoryRts,
  rescanActivityGpsPrs,
  setDayBucketTimeZone,
  type ActivityRecord,
  type AthleteContextSnapshot,
  type AthleteProfile,
  type PersonalRecord,
  type TrackPoint,
} from '../src';

function makeProfile(overrides: Partial<AthleteProfile> = {}): AthleteProfile {
  return {
    id: 'athlete-primary',
    displayName: 'Runner',
    unitSystem: 'metric',
    locale: 'en',
    fitnessVdot: 45,
    allowOsAiDirectWrite: false,
    updatedAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
  };
}

function makeTrack(distanceM: number, paceSecPerKm: number, startMs: number): TrackPoint[] {
  const speed = 1000 / paceSecPerKm;
  const pts: TrackPoint[] = [];
  const stepSec = 5;
  const n = Math.ceil(distanceM / (speed * stepSec));
  for (let i = 0; i <= n; i++) {
    const cum = Math.min(distanceM, i * speed * stepSec);
    pts.push({
      seq: i,
      timestampMs: startMs + Math.round((cum / speed) * 1000),
      lat: 31.2 + cum / 111_320,
      lon: 121.4,
      accuracyM: 4,
      cumDistanceM: cum,
      isPaused: false,
    });
  }
  return pts;
}

function makeRun(
  id: string,
  distanceM: number,
  paceSecPerKm: number,
  startedAt: string,
  overrides: Partial<ActivityRecord> = {},
): ActivityRecord {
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
    trackpoints: makeTrack(distanceM, paceSecPerKm, startMs),
    ...overrides,
  };
}

describe('wave4 core science regression guards', () => {
  describe('P0-4: hasMeaningfulLocalUserState', () => {
    it('returns false for empty/clean default state and true for non-default profile, memory, providers, proposals, or entities', () => {
      const clean = {
        profile: makeProfile(),
        plans: [],
        activities: [],
        prs: [],
        shoes: [],
        dailyFitness: [{ date: '2026-12-28', totalDistanceMeters: 0, dailyLoad: 0, ctl: 0, atl: 0, tsb: 0 }],
        aiProviders: [],
        proposals: [],
      };
      expect(hasMeaningfulLocalUserState(clean)).toBe(false);
      expect(hasMeaningfulLocalUserState(null)).toBe(false);

      expect(
        hasMeaningfulLocalUserState({ ...clean, profile: makeProfile({ displayName: 'Lin Wei' }) }),
      ).toBe(true);
      expect(
        hasMeaningfulLocalUserState({ ...clean, profile: makeProfile({ fitnessVdot: 52.3 }) }),
      ).toBe(true);
      expect(
        hasMeaningfulLocalUserState({ ...clean, profile: makeProfile({ maxHr: 192 }) }),
      ).toBe(true);
      expect(
        hasMeaningfulLocalUserState({
          ...clean,
          profile: makeProfile({
            coachMemory: {
              entries: [
                {
                  id: 'm1',
                  category: 'goal',
                  content: 'Sub-90 HM in spring',
                  source: 'user',
                  updatedAt: '2026-12-28T00:00:00.000Z',
                },
              ],
              updatedAt: '2026-12-28T00:00:00.000Z',
            },
          }),
        }),
      ).toBe(true);
      expect(
        hasMeaningfulLocalUserState({
          ...clean,
          aiProviders: [{ id: 'p1', name: 'OpenAI', providerType: 'openai_compat', baseUrl: 'https://x', modelId: 'm', isDefault: true }],
        }),
      ).toBe(true);
      expect(
        hasMeaningfulLocalUserState({
          ...clean,
          proposals: [
            {
              id: 'prop-1',
              origin: 'in_app_chat',
              proposalType: 'plan_patch',
              summary: 'Shift easy run',
              payloadJson: '{}',
              status: 'pending',
              createdAt: '2026-12-28T00:00:00.000Z',
            },
          ],
        }),
      ).toBe(true);
      expect(
        hasMeaningfulLocalUserState({
          ...clean,
          activities: [makeRun('a1', 5000, 300, '2026-12-28T07:00:00.000Z')],
        }),
      ).toBe(true);
    });
  });

  describe('P0-7: parseOpenRunnerBackup strictCollections & strictChecksum', () => {
    it('rejects missing required collections when strictCollections is true, while warning by default', () => {
      const fullJson = createOpenRunnerBackup({
        profile: makeProfile(),
        plans: [],
        activities: [],
        personalRecords: [],
        shoes: [],
      });
      const parsed = JSON.parse(fullJson) as { data: Record<string, unknown> };
      delete parsed.data.activities;
      delete parsed.data.shoes;
      const incompleteJson = JSON.stringify(parsed);

      const strictRes = parseOpenRunnerBackup(incompleteJson, {
        strictCollections: true,
        strictChecksum: false,
      });
      expect(strictRes.ok).toBe(false);
      if (!strictRes.ok) {
        expect(strictRes.errors.join(' ')).toContain('data.activities');
        expect(strictRes.errors.join(' ')).toContain('data.shoes');
      }

      const lenientRes = parseOpenRunnerBackup(incompleteJson);
      expect(lenientRes.ok).toBe(true);
      if (lenientRes.ok) {
        expect(lenientRes.warnings.some((w) => w.includes('data.activities'))).toBe(true);
      }

      // strictChecksum still rejects tampered checksum
      const tampered = JSON.parse(fullJson) as { checksum: string };
      tampered.checksum = '00000000';
      const badChecksum = parseOpenRunnerBackup(JSON.stringify(tampered), {
        strictChecksum: true,
        strictCollections: true,
      });
      expect(badChecksum.ok).toBe(false);
    });
  });

  describe('P1-1: canonical isPaused hashing & GPX parsing', () => {
    it('produces identical computeTrackpointsHash for undefined and false isPaused, distinct for true', () => {
      const base: TrackPoint = {
        seq: 0,
        timestampMs: 1_700_000_000_000,
        lat: 31.23,
        lon: 121.47,
        elevationM: 12,
        cumDistanceM: 0,
        hrBpm: 145,
        cadenceSpm: 174,
      };
      const hashUndefined = computeTrackpointsHash([base]);
      const hashFalse = computeTrackpointsHash([{ ...base, isPaused: false }]);
      const hashTrue = computeTrackpointsHash([{ ...base, isPaused: true }]);

      expect(hashUndefined).toBeDefined();
      expect(hashUndefined).toBe(hashFalse);
      expect(hashTrue).not.toBe(hashFalse);
    });

    it('sets boolean isPaused on parsed GPX trackpoints', () => {
      const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test">
  <trk><name>Morning</name><trkseg>
    <trkpt lat="31.2300" lon="121.4700"><ele>10</ele><time>2026-12-28T07:00:00Z</time></trkpt>
    <trkpt lat="31.2302" lon="121.4700"><ele>10</ele><time>2026-12-28T07:00:05Z</time></trkpt>
    <trkpt lat="31.2304" lon="121.4700"><ele>10</ele><time>2026-12-28T07:00:10Z</time></trkpt>
  </trkseg></trk>
</gpx>`;
      const act = parseGpxActivity(gpx);
      expect(act.trackpoints && act.trackpoints.length).toBeGreaterThan(0);
      expect(act.trackpoints!.every((tp) => typeof tp.isPaused === 'boolean')).toBe(true);
    });
  });

  describe('P1-5: activityNeedsPointLevelHr', () => {
    it('detects missing point-level HR even when scalar avgHr is present', () => {
      const noHrAtAll = makeRun('a1', 5000, 300, '2026-12-28T07:00:00.000Z');
      expect(activityNeedsPointLevelHr(noHrAtAll)).toBe(true);

      const scalarHrOnly = makeRun('a2', 5000, 300, '2026-12-28T07:00:00.000Z', {
        avgHr: 152,
        maxHr: 168,
      });
      expect(activityNeedsPointLevelHr(scalarHrOnly)).toBe(true);

      const withPointHr = makeRun('a3', 5000, 300, '2026-12-28T07:00:00.000Z', {
        avgHr: 152,
        trackpoints: [
          { seq: 0, timestampMs: 1_000, cumDistanceM: 0, hrBpm: 150 },
          { seq: 1, timestampMs: 2_000, cumDistanceM: 3, hrBpm: 154 },
        ],
      });
      expect(activityNeedsPointLevelHr(withPointHr)).toBe(false);

      const scalarSummaryNoTracks = makeRun('a4', 5000, 300, '2026-12-28T07:00:00.000Z', {
        avgHr: 150,
        trackpoints: undefined,
      });
      expect(activityNeedsPointLevelHr(scalarSummaryNoTracks)).toBe(false);

      // Planner uses the same predicate and backfills point-level HR onto scalarHrOnly
      const startMs = Date.parse(scalarHrOnly.startedAt);
      const plan = planHealthConnectSyncBatch(
        [scalarHrOnly],
        [],
        {
          [scalarHrOnly.id]: {
            hrSamples: [
              { timestampMs: startMs, hrBpm: 148 },
              { timestampMs: startMs + 5_000, hrBpm: 152 },
              { timestampMs: startMs + 10_000, hrBpm: 156 },
            ],
            sourcePackages: ['com.garmin.android.apps.connectmobile'],
          },
        },
        {},
      );
      expect(plan.backfills).toHaveLength(1);
    });
  });

  describe('P1-9 & P1-10: imported_gpx invalidation & isSimulated exclusion', () => {
    it('invalidates imported_gpx PRs on downward calibration and promotes the fastest non-simulated runner-up', () => {
      const imported = makeRun('act-imp', 5200, 240, '2026-12-20T08:00:00.000Z', {
        source: 'gpx_import',
      });
      const simRunnerUp = makeRun('act-sim', 5200, 220, '2026-12-21T08:00:00.000Z', {
        isSimulated: true,
      });
      const realRunnerUp = makeRun('act-real', 5150, 255, '2026-12-22T08:00:00.000Z');

      const importedPr: PersonalRecord = {
        id: 'pr-imp-5k',
        distanceCategory: '5K',
        distanceMeters: 5000,
        durationSec: 1200,
        avgPaceSecPerKm: 240,
        estimatedVdot: 50,
        achievedAt: imported.startedAt,
        source: 'imported_gpx',
        activityId: imported.id,
        isAllTimeBest: true,
      };
      const manualRace: PersonalRecord = {
        id: 'pr-manual',
        distanceCategory: '10K',
        distanceMeters: 10000,
        durationSec: 2500,
        avgPaceSecPerKm: 250,
        estimatedVdot: 49,
        achievedAt: imported.startedAt,
        source: 'manual_race',
        activityId: imported.id,
        isAllTimeBest: true,
      };

      const calibrated = { ...imported, distanceMeters: 4900 };
      expect(needsPrRescan([importedPr, manualRace], imported, calibrated)).toBe(true);

      const res = rescanActivityGpsPrs(
        [importedPr, manualRace],
        calibrated,
        [calibrated, simRunnerUp, realRunnerUp],
        48,
        5_000,
      );
      expect(res.removedIds).toEqual(['pr-imp-5k']);
      expect(res.prs.some((p) => p.id === 'pr-manual')).toBe(true);
      expect(res.prs.some((p) => p.activityId === 'act-sim')).toBe(false);
      const promoted = res.prs.find((p) => p.distanceCategory === '5K' && p.isAllTimeBest);
      expect(promoted?.activityId).toBe('act-real');
    });

    it('revokes auto and imported PRs when an activity is marked isSimulated', () => {
      const sim = makeRun('act-sim-only', 5200, 230, '2026-12-23T08:00:00.000Z', {
        isSimulated: true,
      });
      const simPr: PersonalRecord = {
        id: 'pr-sim-auto',
        distanceCategory: '5K',
        distanceMeters: 5000,
        durationSec: 1150,
        avgPaceSecPerKm: 230,
        estimatedVdot: 52,
        achievedAt: sim.startedAt,
        source: 'gps_auto',
        activityId: sim.id,
        isAllTimeBest: true,
      };
      expect(needsPrRescan([simPr], sim, sim)).toBe(true);
      const res = rescanActivityGpsPrs([simPr], sim, [sim], 50, 9_000);
      expect(res.removedIds).toEqual(['pr-sim-auto']);
      expect(res.prs).toHaveLength(0);
    });
  });

  describe('P1-11: unified restingHr default = 50', () => {
    it('computes identical TRIMP using restingHr=50 in Health Connect and Strava converters', () => {
      const expectedTrimp = Math.round(computeTrimp(1800, 155, 50, 190, 'unspecified') * 10) / 10;
      const hcAct = convertHealthConnectSessionToActivity(
        {
          id: 'hc-1',
          startIso: '2026-12-28T07:00:00.000Z',
          endIso: '2026-12-28T07:30:00.000Z',
          title: 'Easy',
          exerciseType: 56,
          sourcePackage: 'com.mi.health',
          distanceMeters: 5000,
          movingSec: 1800,
          elapsedSec: 1800,
          avgHr: 155,
          hrSamples: [],
          cadenceSamples: [],
          routePoints: [],
        },
        {},
      );
      const stravaAct = convertStravaStreamsToActivity(
        {
          id: 99,
          name: 'Easy',
          type: 'Run',
          start_date: '2026-12-28T07:00:00.000Z',
          elapsed_time: 1800,
          moving_time: 1800,
          distance: 5000,
          average_heartrate: 155,
        },
        null,
        {},
      );
      expect(hcAct.computedTrimp).toBe(expectedTrimp);
      expect(stravaAct.computedTrimp).toBe(expectedTrimp);
    });
  });

  describe('P1-12 & P1-13: local calendar-day rolling windows & PR display date', () => {
    it('includes Dec 1 07:30 UTC+8 in the 28-day window ending Dec 28 and excludes future runs', () => {
      try {
        setDayBucketTimeZone(480); // UTC+8
        const dec1MorningUtc8 = makeRun('r-dec1', 10000, 300, '2026-11-30T23:30:00.000Z');
        const nov30MorningUtc8 = makeRun('r-nov30', 12000, 300, '2026-11-29T23:30:00.000Z');
        const futureRun = makeRun('r-future', 30000, 300, '2026-12-29T00:30:00.000Z');

        const digest = buildFullAthleteDigest({
          profile: makeProfile(),
          prs: [],
          activities: [nov30MorningUtc8, dec1MorningUtc8, futureRun],
          dailyFitness: [],
          shoes: [],
          referenceDateIso: '2026-12-28',
        });

        // Only Dec 1 falls within [2026-12-01..2026-12-28] (28 local calendar days); Nov 30 is 29th day back; Dec 29 is future.
        expect(digest.consistency.avgRunsPerWeek4w).toBeCloseTo(0.3, 1);
        // Future 30 km run must be excluded from longestRunKm42d.
        expect(digest.consistency.longestRunKm42d).toBe(12);

        // P1-13: promptBuilder PR date uses toActivityDayKey instead of UTC slice.
        const context: AthleteContextSnapshot = {
          profile: makeProfile(),
          paceZones: calculatePaceZonesFromVdot(45),
          allTimePrs: {
            '5K': {
              id: 'pr-utc8',
              distanceCategory: '5K',
              distanceMeters: 5000,
              durationSec: 1300,
              avgPaceSecPerKm: 260,
              estimatedVdot: 45,
              achievedAt: '2026-11-30T23:30:00.000Z',
              source: 'gps_auto',
              isAllTimeBest: true,
            },
          },
          recentActivitiesSummary: [],
        };
        const sysPrompt = buildCoachChatSystemPrompt(context, null, 'en', {
          referenceDate: '2026-12-28',
          tzOffsetMinutes: 480,
        });
        expect(sysPrompt).toContain('2026-12-01');
        expect(sysPrompt).not.toContain('2026-11-30');
      } finally {
        setDayBucketTimeZone('utc');
      }
    });
  });

  describe('P2-4: antimeridian ENU longitude unwrapping', () => {
    it('tracks continuous distance across ±180° in GpsPaceSmoother and reconstructTrajectoryRts', () => {
      const startMs = Date.UTC(2026, 11, 28, 7, 0, 0);
      const lons = [179.9994, 179.9997, 180.0 - 0.00005, -179.9997, -179.9994, -179.9991];
      const smoother = new GpsPaceSmoother({ autoPauseEnabled: false });
      const rawPoints: TrackPoint[] = [];

      let lastDist = 0;
      for (let i = 0; i < lons.length; i++) {
        const ts = startMs + i * 10_000;
        const lat = 16.0;
        const lon = lons[i]!;
        const sample = smoother.addSample({
          timestampMs: ts,
          lat,
          lon,
          accuracyM: 4,
          speedMps: 3.1,
          cadenceSpm: 176,
          isStepping: true,
        });
        expect(Number.isFinite(sample.cumDistanceM)).toBe(true);
        expect(sample.cumDistanceM).toBeLessThan(300);
        lastDist = sample.cumDistanceM;
        rawPoints.push({
          seq: i,
          timestampMs: ts,
          lat,
          lon,
          accuracyM: 4,
          cumDistanceM: i === 0 ? 0 : sample.cumDistanceM,
        });
      }
      expect(lastDist).toBeGreaterThan(100);
      expect(lastDist).toBeLessThan(250);
      const lastTp = smoother.getLastTrackpoint();
      expect(lastTp?.lon).toBeDefined();
      expect(Math.abs(lastTp!.lon!)).toBeLessThanOrEqual(180);

      const rts = reconstructTrajectoryRts(rawPoints, { defaultAccuracyM: 4 });
      expect(rts.reconstructedDistanceMeters).toBeGreaterThan(100);
      expect(rts.reconstructedDistanceMeters).toBeLessThan(250);
      for (const pt of rts.trackpoints) {
        expect(pt.lon).toBeDefined();
        expect(Math.abs(pt.lon!)).toBeLessThanOrEqual(180);
      }
    });
  });
});
