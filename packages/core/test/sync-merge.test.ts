import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import {
  countSnapshotEntities,
  mergeSyncSnapshots,
  readActivityFieldClocks,
  sanitizeAiProvidersForSync,
  sha256Hex,
  stampActivityFieldClocks,
  type SyncableAppState,
} from '../src/formats/syncMerge';
import type { ActivityRecord, OpenRunnerPlanV1 } from '../src/types';

function makeBasePlan(updatedAt: string): OpenRunnerPlanV1 {
  return {
    schemaVersion: '1.0.0',
    meta: {
      title: 'HM Build',
      startDate: '2026-12-28',
      paceSystem: 'vdot',
      pacePolicy: 'dynamic',
      referenceVdot: 46,
    },
    phases: [{ id: 'base', name: 'Base', type: 'base', startWeek: 1, endWeek: 1 }],
    weeks: [
      {
        weekNumber: 1,
        phaseId: 'base',
        workouts: [
          {
            id: 'wo-mon',
            dayOfWeek: 1,
            date: '2026-12-28',
            type: 'easy',
            status: 'planned',
            primary: {
              title: 'Easy 6K',
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  duration: { kind: 'distance', meters: 6000 },
                  target: { paceZone: 'E' },
                },
              ],
            },
          },
          {
            id: 'wo-tue',
            dayOfWeek: 2,
            date: '2026-12-29',
            type: 'tempo',
            status: 'planned',
            primary: {
              title: updatedAt.includes('12:00') ? 'Tempo 8K (Edited)' : 'Tempo 6K',
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  duration: { kind: 'distance', meters: 8000 },
                  target: { paceZone: 'T' },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function makeActivity(overrides: Partial<ActivityRecord>): ActivityRecord {
  return {
    id: 'act-1',
    source: 'gpx_import',
    title: 'Morning Run',
    startedAt: '2026-12-28T07:00:00.000Z',
    endedAt: '2026-12-28T07:30:00.000Z',
    elapsedSec: 1800,
    movingSec: 1800,
    distanceMeters: 5000,
    avgPaceSecPerKm: 360,
    elevationGainMeters: 15,
    elevationLossMeters: 15,
    laps: [],
    trackpoints: [],
    ...overrides,
  };
}

function makeState(overrides: Partial<SyncableAppState> = {}): SyncableAppState {
  return {
    profile: {
      id: 'u1',
      displayName: 'Runner',
      unitSystem: 'metric',
      locale: 'zh-CN',
      fitnessVdot: 46,
      allowOsAiDirectWrite: false,
      updatedAt: '2026-12-29T08:00:00.000Z',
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

describe('syncMerge & data-safety helpers', () => {
  it('sha256Hex matches Node crypto SHA-256 on ASCII and UTF-8 Chinese input', () => {
    for (const sample of ['', 'abc', 'openRunner 跑步同步校验 #123 🚀', JSON.stringify({ a: 1, b: '测试' })]) {
      const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
      expect(sha256Hex(sample)).toBe(expected);
    }
  });

  it('sanitizeAiProvidersForSync strips apiKey and sensitive customHeaders', () => {
    const cleaned = sanitizeAiProvidersForSync([
      {
        id: 'p1',
        name: 'Custom',
        providerType: 'openai_compat',
        baseUrl: 'https://example.com/v1',
        modelId: 'gpt-4o-mini',
        apiKey: 'sk-super-secret',
        customHeaders: {
          Authorization: 'Bearer secret',
          'X-API-Key': 'key-123',
          'X-Client-Name': 'openRunner',
          Cookie: 'sid=abc',
        },
        isDefault: true,
      },
    ]);
    expect(cleaned[0]?.apiKey).toBeUndefined();
    expect(cleaned[0]?.customHeaders).toEqual({ 'X-Client-Name': 'openRunner' });
  });

  it('countSnapshotEntities counts both snapshot and backup bundle formats', () => {
    const appState = makeState({
      activities: [makeActivity({ id: 'a1' })],
      prs: [
        {
          id: 'pr1',
          distanceCategory: '5K',
          distanceMeters: 5000,
          durationSec: 1300,
          avgPaceSecPerKm: 260,
          estimatedVdot: 45,
          achievedAt: '2026-12-01T00:00:00.000Z',
          source: 'manual_race',
          isAllTimeBest: true,
        },
      ],
    });
    expect(countSnapshotEntities(appState)).toEqual({
      plans: 0,
      activities: 1,
      prs: 1,
      shoes: 0,
      total: 2,
    });
    expect(
      countSnapshotEntities({
        format: 'openrunner-backup',
        data: { plans: [makeBasePlan('2026-12-29T08:00:00.000Z')], activities: [], personalRecords: [appState.prs[0]!], shoes: [] },
      }),
    ).toEqual({
      plans: 1,
      activities: 0,
      prs: 1,
      shoes: 0,
      total: 2,
    });
  });

  it('mergeSyncSnapshots preserves concurrent edits from both Phone and Web without data loss', () => {
    const phonePlan = makeBasePlan('2026-12-29T10:00:00.000Z');
    phonePlan.weeks[0]!.workouts[0]!.status = 'completed';
    phonePlan.weeks[0]!.workouts[0]!.linkedActivityId = 'act-phone';

    const webPlan = makeBasePlan('2026-12-29T12:00:00.000Z'); // newer edit to Tuesday

    const localPhone = makeState({
      profile: {
        id: 'u1',
        displayName: 'Runner',
        unitSystem: 'metric',
        locale: 'zh-CN',
        fitnessVdot: 46,
        maxHr: 192,
        allowOsAiDirectWrite: false,
        updatedAt: '2026-12-29T10:00:00.000Z',
      },
      plans: [
        {
          id: 'plan-1',
          status: 'active',
          plan: phonePlan,
          rawSourceJson: JSON.stringify(phonePlan),
          createdAt: '2026-12-28T00:00:00.000Z',
          updatedAt: '2026-12-29T10:00:00.000Z',
        },
      ],
      activities: [makeActivity({ id: 'act-phone', distanceMeters: 6000, rpe: 4 })],
      shoes: [
        {
          id: 'shoe-1',
          name: 'Superblast 2',
          initialDistanceMeters: 100000,
          loggedDistanceMeters: 6000,
          maxDistanceMeters: 600000,
          defaultForTypes: ['easy'],
          isRetired: false,
          createdAt: '2026-10-01T00:00:00.000Z',
        },
      ],
    });

    const remoteWeb = makeState({
      profile: {
        id: 'u1',
        displayName: 'Runner',
        unitSystem: 'metric',
        locale: 'zh-CN',
        fitnessVdot: 47.2,
        weightKg: 67.5,
        allowOsAiDirectWrite: false,
        updatedAt: '2026-12-29T12:00:00.000Z',
      },
      plans: [
        {
          id: 'plan-1',
          status: 'active',
          plan: webPlan,
          rawSourceJson: JSON.stringify(webPlan),
          createdAt: '2026-12-28T00:00:00.000Z',
          updatedAt: '2026-12-29T12:00:00.000Z',
        },
      ],
      prs: [
        {
          id: 'pr-web-5k',
          distanceCategory: '5K',
          distanceMeters: 5000,
          durationSec: 1260,
          avgPaceSecPerKm: 252,
          estimatedVdot: 46.8,
          achievedAt: '2026-12-27T00:00:00.000Z',
          source: 'manual_race',
          isAllTimeBest: true,
        },
      ],
    });

    const { merged, stats } = mergeSyncSnapshots(localPhone, remoteWeb);
    // Profile preserves newer VDOT + weightKg AND keeps Phone's maxHr
    expect(merged.profile.fitnessVdot).toBe(47.2);
    expect(merged.profile.weightKg).toBe(67.5);
    expect(merged.profile.maxHr).toBe(192);
    // Plan preserves Web's edited Tuesday AND Phone's completed Monday
    const mergedWeek = merged.plans[0]!.plan.weeks[0]!;
    expect(mergedWeek.workouts[0]!.status).toBe('completed');
    expect(mergedWeek.workouts[0]!.linkedActivityId).toBe('act-phone');
    expect(mergedWeek.workouts[1]!.primary.title).toBe('Tempo 8K (Edited)');
    // Activity, PR, and shoe are all preserved
    expect(merged.activities.map((a) => a.id)).toEqual(['act-phone']);
    expect(merged.prs.map((p) => p.id)).toEqual(['pr-web-5k']);
    expect(merged.shoes.map((s) => s.id)).toEqual(['shoe-1']);
    expect(stats.addedPrs).toBe(1);
    expect(stats.resolvedConflicts).toBe(1);
  });

  it('mergeSyncSnapshots fuses companion GPX + HR activities for the same run', () => {
    const localGpx = makeState({
      activities: [
        makeActivity({
          id: 'act-gpx',
          source: 'gpx_import',
          distanceMeters: 5900,
          trackpoints: [
            { seq: 0, timestampMs: Date.parse('2026-12-28T07:00:00.000Z'), lat: 31.23, lon: 121.47, cumDistanceM: 0 },
            { seq: 1, timestampMs: Date.parse('2026-12-28T07:30:00.000Z'), lat: 31.24, lon: 121.48, cumDistanceM: 5900 },
          ],
        }),
      ],
    });
    const remoteTcx = makeState({
      activities: [
        makeActivity({
          id: 'act-tcx',
          source: 'tcx_import',
          distanceMeters: 6000,
          avgHr: 158,
          maxHr: 174,
          avgCadenceSpm: 178,
        }),
      ],
    });

    const { merged, stats } = mergeSyncSnapshots(localGpx, remoteTcx);
    expect(merged.activities).toHaveLength(1);
    expect(merged.activities[0]!.avgHr).toBe(158);
    expect(merged.activities[0]!.maxHr).toBe(174);
    expect(merged.activities[0]!.trackpoints).toHaveLength(2);
    expect(stats.mergedActivities).toBe(1);
  });

  it('mergeSyncSnapshots honors newer updatedAt for shoe edits, shoe clears, and downward distance/lap calibration', () => {
    const localStale = makeState({
      activities: [
        makeActivity({
          id: 'act-cal-1',
          shoeId: 'shoe-old',
          distanceMeters: 13689,
          avgPaceSecPerKm: 310,
          avgGapSecPerKm: 309,
          computedRtss: 130,
          laps: Array.from({ length: 14 }, (_, i) => ({
            lapIndex: i,
            label: `KM ${i + 1}`,
            distanceMeters: 1000,
            elapsedSec: 310,
            movingSec: 310,
            avgPaceSecPerKm: 310,
          })),
          avgHr: 155,
          maxHr: 171,
          updatedAt: '2026-12-29T10:00:00.000Z',
        }),
        makeActivity({
          id: 'act-clear-shoe',
          shoeId: 'shoe-wrong',
          updatedAt: '2026-12-29T10:00:00.000Z',
        }),
      ],
    });

    const remoteEdited = makeState({
      activities: [
        makeActivity({
          id: 'act-cal-1',
          shoeId: 'shoe-flamemix-5',
          distanceMeters: 10641,
          avgPaceSecPerKm: 398,
          avgGapSecPerKm: 396,
          computedRtss: 78.8,
          laps: Array.from({ length: 11 }, (_, i) => ({
            lapIndex: i,
            label: `KM ${i + 1}`,
            distanceMeters: i < 10 ? 1000 : 641,
            elapsedSec: 398,
            movingSec: 398,
            avgPaceSecPerKm: 398,
          })),
          updatedAt: '2026-12-30T12:00:00.000Z',
        }),
        makeActivity({
          id: 'act-clear-shoe',
          shoeId: undefined,
          updatedAt: '2026-12-30T12:00:00.000Z',
        }),
      ],
    });

    const { merged, stats } = mergeSyncSnapshots(localStale, remoteEdited);
    const calibrated = merged.activities.find((a) => a.id === 'act-cal-1')!;
    expect(calibrated.shoeId).toBe('shoe-flamemix-5');
    expect(calibrated.distanceMeters).toBe(10641);
    expect(calibrated.avgGapSecPerKm).toBe(396);
    expect(calibrated.laps).toHaveLength(11);
    expect(calibrated.computedRtss).toBe(78.8);
    // Preserves non-conflicting HR enrichment from older record when newer omitted HR
    expect(calibrated.avgHr).toBe(155);
    expect(calibrated.maxHr).toBe(171);

    const cleared = merged.activities.find((a) => a.id === 'act-clear-shoe')!;
    expect(cleared.shoeId).toBeUndefined();
    expect(stats.mergedActivities).toBe(2);
  });

  it('mergeSyncSnapshots prefers reconciled remote trackpoints over drifted local legacy record without updatedAt', () => {
    const localDrifted = makeState({
      activities: [
        makeActivity({
          id: 'act-legacy-drift',
          source: 'tcx_import',
          distanceMeters: 10641,
          avgPaceSecPerKm: 398,
          avgGapSecPerKm: 309,
          computedRtss: 129.5,
          laps: Array.from({ length: 14 }, (_, i) => ({
            lapIndex: i,
            label: `KM ${i + 1}`,
            distanceMeters: 1000,
            elapsedSec: 309,
            movingSec: 309,
            avgPaceSecPerKm: 309,
          })),
          trackpoints: [
            { seq: 0, timestampMs: 1000, lat: 3.03, lon: 101.62, cumDistanceM: 0 },
            { seq: 1, timestampMs: 4241000, lat: 3.12, lon: 101.62, cumDistanceM: 13689.5 },
          ],
        }),
      ],
    });

    const remoteReconciled = makeState({
      activities: [
        makeActivity({
          id: 'act-legacy-drift',
          source: 'tcx_import',
          distanceMeters: 10641,
          avgPaceSecPerKm: 398,
          avgGapSecPerKm: 396,
          computedRtss: 78.8,
          laps: Array.from({ length: 11 }, (_, i) => ({
            lapIndex: i,
            label: `KM ${i + 1}`,
            distanceMeters: i < 10 ? 1000 : 641,
            elapsedSec: 398,
            movingSec: 398,
            avgPaceSecPerKm: 398,
          })),
          trackpoints: [
            { seq: 0, timestampMs: 1000, lat: 3.03, lon: 101.62, cumDistanceM: 0 },
            { seq: 1, timestampMs: 4241000, lat: 3.12, lon: 101.62, cumDistanceM: 10641 },
          ],
        }),
      ],
    });

    const { merged, stats } = mergeSyncSnapshots(localDrifted, remoteReconciled);
    const out = merged.activities[0]!;
    expect(out.distanceMeters).toBe(10641);
    expect(out.avgGapSecPerKm).toBe(396);
    expect(out.computedRtss).toBe(78.8);
    expect(out.laps).toHaveLength(11);
    expect(out.trackpoints?.at(-1)?.cumDistanceM).toBe(10641);
    expect(stats.mergedActivities).toBe(1);
  });

  describe('field-level merge of independent offline activity edits (fieldUpdatedAt clocks)', () => {
    const baseTps = [
      { seq: 0, timestampMs: Date.parse('2026-12-28T07:00:00.000Z'), lat: 31.23, lon: 121.47, cumDistanceM: 0 },
      { seq: 1, timestampMs: Date.parse('2026-12-28T07:15:00.000Z'), lat: 31.235, lon: 121.475, cumDistanceM: 2500 },
      { seq: 2, timestampMs: Date.parse('2026-12-28T07:30:00.000Z'), lat: 31.24, lon: 121.48, cumDistanceM: 5000 },
    ];
    const base = makeActivity({
      id: 'act-orth',
      shoeId: 'shoe-old',
      notes: 'base note',
      rpe: 4,
      trackpoints: baseTps,
      updatedAt: '2026-12-29T08:00:00.000Z',
    });
    const hrMerge = (rec: ActivityRecord): ActivityRecord => ({
      ...rec,
      avgHr: 152,
      maxHr: 171,
      hrSource: 'health_connect_merge',
      computedTrimp: 61.5,
      trackpoints: baseTps.map((p, i) => ({ ...p, hrBpm: 140 + i * 10 })),
    });
    const mergeBothWays = (a: ActivityRecord, b: ActivityRecord): ActivityRecord[] =>
      [
        [a, b],
        [b, a],
      ].map(([l, r]) => {
        const { merged } = mergeSyncSnapshots(
          makeState({ activities: [l!] }),
          makeState({ activities: [r!] }),
        );
        expect(merged.activities).toHaveLength(1);
        return merged.activities[0]!;
      });

    it('stampActivityFieldClocks stamps only the touched groups and carries prior clocks', () => {
      const t1 = '2026-12-29T09:00:00.000Z';
      const shoeEdit = stampActivityFieldClocks(base, { ...base, shoeId: 'shoe-new' }, t1);
      expect(readActivityFieldClocks(shoeEdit)).toEqual({ meta: t1 });
      const t2 = '2026-12-29T10:00:00.000Z';
      const hrEdit = stampActivityFieldClocks(shoeEdit, hrMerge(shoeEdit), t2);
      expect(readActivityFieldClocks(hrEdit)).toEqual({ meta: t1, hr: t2 });
      // Derived-only trimp recompute (e.g. distance calibration) is not an HR edit
      const trimpOnly = stampActivityFieldClocks(base, { ...base, computedTrimp: 70 }, t2);
      expect(readActivityFieldClocks(trimpOnly)).toBeUndefined();
      // New records carry no clocks
      expect(readActivityFieldClocks(stampActivityFieldClocks(undefined, base, t1))).toBeUndefined();
    });

    it('Device A shoe edit + newer Device B watch-HR merge keeps both (either sync direction)', () => {
      const deviceA = {
        ...stampActivityFieldClocks(base, { ...base, shoeId: 'shoe-new' }, '2026-12-29T09:00:00.000Z'),
        updatedAt: '2026-12-29T09:00:00.000Z',
      };
      const deviceB = {
        ...stampActivityFieldClocks(base, hrMerge(base), '2026-12-29T11:00:00.000Z'),
        updatedAt: '2026-12-29T11:00:00.000Z',
      };
      for (const out of mergeBothWays(deviceA, deviceB)) {
        expect(out.shoeId).toBe('shoe-new');
        expect(out.notes).toBe('base note');
        expect(out.avgHr).toBe(152);
        expect(out.maxHr).toBe(171);
        expect(out.hrSource).toBe('health_connect_merge');
        expect(out.computedTrimp).toBe(61.5);
        expect(out.trackpoints?.map((p) => p.hrBpm)).toEqual([140, 150, 160]);
        expect(out.updatedAt).toBe('2026-12-29T11:00:00.000Z');
        expect(readActivityFieldClocks(out)).toEqual({
          meta: '2026-12-29T09:00:00.000Z',
          hr: '2026-12-29T11:00:00.000Z',
        });
      }
    });

    it('Device A shoe CLEAR (older) + Device B HR merge (newer) keeps the explicit clear', () => {
      const deviceA = {
        ...stampActivityFieldClocks(base, { ...base, shoeId: undefined }, '2026-12-29T09:00:00.000Z'),
        updatedAt: '2026-12-29T09:00:00.000Z',
      };
      const deviceB = {
        ...stampActivityFieldClocks(base, hrMerge(base), '2026-12-29T11:00:00.000Z'),
        updatedAt: '2026-12-29T11:00:00.000Z',
      };
      for (const out of mergeBothWays(deviceA, deviceB)) {
        expect(out.shoeId).toBeUndefined();
        expect(out.avgHr).toBe(152);
      }
    });

    it('untouched stale replica never overrides newer HR merge + later meta edits/clears (Astra P0)', () => {
      const staleA = { ...base }; // never edited offline, no clocks
      const bHr = stampActivityFieldClocks(base, hrMerge(base), '2026-12-29T10:00:00.000Z');
      const bEdited = {
        ...stampActivityFieldClocks(
          bHr,
          { ...bHr, shoeId: 'shoe-b', notes: undefined, rpe: 7 },
          '2026-12-29T11:00:00.000Z',
        ),
        updatedAt: '2026-12-29T11:00:00.000Z',
      };
      for (const out of mergeBothWays(staleA, bEdited)) {
        expect(out.shoeId).toBe('shoe-b');
        expect(out.notes).toBeUndefined();
        expect(out.rpe).toBe(7);
        expect(out.avgHr).toBe(152);
        expect(out.trackpoints?.map((p) => p.hrBpm)).toEqual([140, 150, 160]);
      }
    });

    it('without clocks on either side, newer-wins (legacy) still decides differing shoe', () => {
      const olderShoe = makeActivity({ id: 'act-legacy', shoeId: 'shoe-a', updatedAt: '2026-12-29T09:00:00.000Z' });
      const newerHr = makeActivity({
        id: 'act-legacy',
        shoeId: 'shoe-b',
        avgHr: 150,
        updatedAt: '2026-12-29T11:00:00.000Z',
      });
      for (const out of mergeBothWays(olderShoe, newerHr)) {
        expect(out.shoeId).toBe('shoe-b');
        expect(out.avgHr).toBe(150);
      }
    });

    it('newer shoe edit keeps older per-point watch HR (legacy carry onto newer trackpoints)', () => {
      const tps = [
        { seq: 0, timestampMs: 1000, lat: 31.23, lon: 121.47, cumDistanceM: 0 },
        { seq: 1, timestampMs: 901000, lat: 31.24, lon: 121.48, cumDistanceM: 5000 },
      ];
      const olderHr = makeActivity({
        id: 'act-orth-2',
        shoeId: 'shoe-old',
        avgHr: 148,
        maxHr: 165,
        trackpoints: tps.map((p) => ({ ...p, hrBpm: 148 })),
        updatedAt: '2026-12-29T09:00:00.000Z',
      });
      const newerShoe = makeActivity({
        id: 'act-orth-2',
        shoeId: 'shoe-new',
        trackpoints: tps,
        updatedAt: '2026-12-29T11:00:00.000Z',
      });
      for (const out of mergeBothWays(olderHr, newerShoe)) {
        expect(out.shoeId).toBe('shoe-new');
        expect(out.avgHr).toBe(148);
        expect(out.trackpoints?.map((p) => p.hrBpm)).toEqual([148, 148]);
      }
    });

    it('stampActivityFieldClocks is monotonic under backward wall-clock skew and bumps updatedAt (Astra round 2 #1)', () => {
      const aEdited = stampActivityFieldClocks(
        base,
        { ...base, shoeId: 'shoe-a' },
        '2026-12-29T11:00:00.000Z',
      );
      expect(readActivityFieldClocks(aEdited)?.meta).toBe('2026-12-29T11:00:00.000Z');
      // Device B's wall clock is 1 hour behind A's stamp when it edits shoeId -> shoe-b
      const bEdited = stampActivityFieldClocks(
        aEdited,
        { ...aEdited, shoeId: 'shoe-b' },
        '2026-12-29T10:00:00.000Z',
      );
      expect(readActivityFieldClocks(bEdited)?.meta).toBe('2026-12-29T11:00:00.001Z');
      expect(bEdited.updatedAt).toBe('2026-12-29T11:00:00.001Z');
      for (const out of mergeBothWays(aEdited, bEdited)) {
        expect(out.shoeId).toBe('shoe-b');
        expect(readActivityFieldClocks(out)?.meta).toBe('2026-12-29T11:00:00.001Z');
      }
    });

    it('reconciles field groups even when updatedAt is equal and converges across repeated merges (Astra round 2 #2)', () => {
      const sameUpdatedAt = '2026-12-29T11:00:00.000Z';
      const devA = {
        ...hrMerge(base),
        shoeId: 'shoe-a',
        fieldUpdatedAt: { meta: '2026-12-29T10:30:00.000Z', hr: '2026-12-29T10:00:00.000Z' },
        updatedAt: sameUpdatedAt,
      };
      const devB = {
        ...base,
        shoeId: 'shoe-old',
        avgHr: 160,
        maxHr: 178,
        hrSource: 'health_connect_merge' as const,
        computedTrimp: 72,
        trackpoints: baseTps.map((p, i) => ({ ...p, hrBpm: 150 + i * 10 })),
        fieldUpdatedAt: { meta: '2026-12-29T10:00:00.000Z', hr: '2026-12-29T10:45:00.000Z' },
        updatedAt: sameUpdatedAt,
      };

      const [ab, ba] = mergeBothWays(devA, devB);
      for (const out of [ab!, ba!]) {
        expect(out.shoeId).toBe('shoe-a');
        expect(out.avgHr).toBe(160);
        expect(out.maxHr).toBe(178);
        expect(out.trackpoints?.map((p) => p.hrBpm)).toEqual([150, 160, 170]);
        expect(readActivityFieldClocks(out)).toEqual({
          meta: '2026-12-29T10:30:00.000Z',
          hr: '2026-12-29T10:45:00.000Z',
        });
      }
      // Second round merge with both original snapshots converges identically
      const abThenA = mergeBothWays(ab!, devA)[0]!;
      const baThenB = mergeBothWays(ba!, devB)[0]!;
      expect(abThenA.shoeId).toBe('shoe-a');
      expect(abThenA.avgHr).toBe(160);
      expect(baThenB.shoeId).toBe('shoe-a');
      expect(baThenB.avgHr).toBe(160);
    });

    it('explicit HR clear with newer hr clock is never resurrected by older HR (Astra round 2 #3)', () => {
      const olderHr = {
        ...stampActivityFieldClocks(base, hrMerge(base), '2026-12-29T11:00:00.000Z'),
        updatedAt: '2026-12-29T11:00:00.000Z',
      };
      const clearedHr = stampActivityFieldClocks(
        olderHr,
        {
          ...olderHr,
          avgHr: undefined,
          maxHr: undefined,
          hrSource: undefined,
          computedTrimp: undefined,
          trackpoints: baseTps,
        },
        '2026-12-29T12:00:00.000Z',
      );
      for (const out of mergeBothWays(olderHr, clearedHr)) {
        expect(out.avgHr).toBeUndefined();
        expect(out.maxHr).toBeUndefined();
        expect(out.hrSource).toBeUndefined();
        expect(out.computedTrimp).toBeUndefined();
        expect(out.trackpoints?.every((p) => p.hrBpm === undefined)).toBe(true);
      }
    });

    it('stampActivityFieldClocks detects per-point hrBpm corrections/reorders with same count and avg (Astra round 2 #4)', () => {
      const hrA = stampActivityFieldClocks(base, hrMerge(base), '2026-12-29T10:00:00.000Z');
      // Same count (3), same avg/max/hrSource, only swapped per-point hrBpm between t0 and t2
      const correctedTps = baseTps.map((p, i) => ({
        ...p,
        hrBpm: i === 0 ? 160 : i === 1 ? 150 : 140,
      }));
      const hrB = stampActivityFieldClocks(
        hrA,
        { ...hrA, trackpoints: correctedTps },
        '2026-12-29T11:00:00.000Z',
      );
      expect(readActivityFieldClocks(hrB)?.hr).toBe('2026-12-29T11:00:00.000Z');
      for (const out of mergeBothWays(hrA, hrB)) {
        expect(out.trackpoints?.map((p) => p.hrBpm)).toEqual([160, 150, 140]);
      }
    });

    it('stampActivityFieldClocks never regresses untouched group clock from a stale caller snapshot (Astra round 3 #1)', () => {
      const stored = {
        ...base,
        shoeId: 'shoe-new',
        fieldUpdatedAt: { meta: '2026-12-29T11:00:00.000Z', hr: '2026-12-29T09:00:00.000Z' },
        updatedAt: '2026-12-29T11:00:00.000Z',
      };
      // Caller holds stale snapshot with older meta=09:00 and performs an HR-only save
      const staleCallerHrSave = {
        ...hrMerge(stored),
        fieldUpdatedAt: { meta: '2026-12-29T09:00:00.000Z', hr: '2026-12-29T09:00:00.000Z' },
      };
      const out = stampActivityFieldClocks(stored, staleCallerHrSave, '2026-12-29T12:00:00.000Z');
      expect(readActivityFieldClocks(out)).toEqual({
        meta: '2026-12-29T11:00:00.000Z',
        hr: '2026-12-29T12:00:00.000Z',
      });
    });

    it('equal updatedAt and equal field clocks are commutative across both merge directions (Astra round 3 #2)', () => {
      const sharedUpdated = '2026-12-29T11:00:00.001Z';
      const sharedClock = { meta: '2026-12-29T11:00:00.001Z', hr: '2026-12-29T11:00:00.001Z' };
      const devA = {
        ...base,
        shoeId: 'shoe-alpha',
        avgHr: 148,
        maxHr: 168,
        trackpoints: baseTps.map((p) => ({ ...p, hrBpm: 148 })),
        fieldUpdatedAt: sharedClock,
        updatedAt: sharedUpdated,
      };
      const devB = {
        ...base,
        shoeId: 'shoe-zeta',
        avgHr: 162,
        maxHr: 180,
        trackpoints: baseTps.map((p) => ({ ...p, hrBpm: 162 })),
        fieldUpdatedAt: sharedClock,
        updatedAt: sharedUpdated,
      };
      const [ab, ba] = mergeBothWays(devA, devB);
      expect(ab!.shoeId).toBe(ba!.shoeId);
      expect(ab!.avgHr).toBe(ba!.avgHr);
      expect(ab!.maxHr).toBe(ba!.maxHr);
      expect(ab!.trackpoints?.map((p) => p.hrBpm)).toEqual(ba!.trackpoints?.map((p) => p.hrBpm));
    });

    it('carryTrack strips stale per-point hrBpm when newer authoritatively cleared HR (Astra round 3 #3)', () => {
      const olderWithTrackHr = {
        ...hrMerge(base),
        fieldUpdatedAt: { hr: '2026-12-29T10:00:00.000Z' },
        updatedAt: '2026-12-29T10:00:00.000Z',
      };
      const newerClearedNoTrack = {
        ...base,
        avgHr: undefined,
        maxHr: undefined,
        hrSource: undefined,
        computedTrimp: undefined,
        trackpoints: [],
        fieldUpdatedAt: { hr: '2026-12-29T12:00:00.000Z' },
        updatedAt: '2026-12-29T12:00:00.000Z',
      };
      for (const out of mergeBothWays(olderWithTrackHr, newerClearedNoTrack)) {
        expect(out.avgHr).toBeUndefined();
        expect(out.maxHr).toBeUndefined();
        expect(out.trackpoints).toHaveLength(baseTps.length);
        expect(out.trackpoints?.every((p) => p.hrBpm === undefined)).toBe(true);
      }
    });

    it('equal HR clocks never discard newer recalculated computedTrimp (Astra round 4)', () => {
      const hrClock = { hr: '2026-12-29T10:00:00.000Z' };
      const olderStaleTrimp = {
        ...hrMerge(base),
        computedTrimp: 72,
        fieldUpdatedAt: hrClock,
        updatedAt: '2026-12-29T10:00:00.000Z',
      };
      const newerRecalcTrimp = {
        ...hrMerge(base),
        computedTrimp: 61.5,
        fieldUpdatedAt: hrClock,
        updatedAt: '2026-12-29T12:00:00.000Z',
      };
      for (const out of mergeBothWays(olderStaleTrimp, newerRecalcTrimp)) {
        expect(out.computedTrimp).toBe(61.5);
        expect(out.updatedAt).toBe('2026-12-29T12:00:00.000Z');
      }
      // Also covers older undefined computedTrimp vs newer 61.5
      const olderUndefinedTrimp = { ...olderStaleTrimp, computedTrimp: undefined };
      for (const out of mergeBothWays(olderUndefinedTrimp, newerRecalcTrimp)) {
        expect(out.computedTrimp).toBe(61.5);
      }
    });
  });
});
