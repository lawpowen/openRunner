import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import {
  countSnapshotEntities,
  mergeSyncSnapshots,
  sanitizeAiProvidersForSync,
  sha256Hex,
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
});
