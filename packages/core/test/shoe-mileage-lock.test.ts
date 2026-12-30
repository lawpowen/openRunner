import { describe, expect, it } from 'vitest';
import {
  buildCoachChatSystemPrompt,
  buildFullAthleteDigest,
  computeShoeMileageStats,
  formatFullDigestForPrompt,
  lockShoeMileageCheckpoint,
  mergeIntoExistingActivity,
  mergeSyncSnapshots,
  OPENRUNNER_AGENT_TOOLS,
  reconcileShoesWithActivities,
  resolveImportedActivityShoeId,
  resolveShoeIdByName,
  type ActivityRecord,
  type AthleteContextSnapshot,
  type AthleteProfile,
  type PlannedWorkout,
  type ShoeRecord,
  type SyncableAppState,
} from '../src';

function makeActivity(overrides: Partial<ActivityRecord> & { id: string; startedAt: string; distanceMeters: number }): ActivityRecord {
  const { id, startedAt, distanceMeters, ...rest } = overrides;
  return {
    id,
    source: 'phone_gps',
    title: 'Run',
    startedAt,
    endedAt: startedAt,
    elapsedSec: Math.round((distanceMeters / 1000) * 330),
    movingSec: Math.round((distanceMeters / 1000) * 330),
    distanceMeters,
    avgPaceSecPerKm: 330,
    elevationGainMeters: 10,
    elevationLossMeters: 10,
    laps: [],
    trackpoints: [],
    ...rest,
  };
}

function makeProfile(overrides: Partial<AthleteProfile> = {}): AthleteProfile {
  return {
    id: 'ath-1',
    displayName: 'Runner',
    unitSystem: 'metric',
    locale: 'zh-CN',
    fitnessVdot: 46,
    thresholdPaceSecPerKm: 274,
    allowOsAiDirectWrite: false,
    updatedAt: '2026-12-30T00:00:00.000Z',
    ...overrides,
  };
}

function makeSyncState(overrides: Partial<SyncableAppState> = {}): SyncableAppState {
  return {
    profile: makeProfile(),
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

function makeGroundTruthShoes(): ShoeRecord[] {
  return [
    {
      id: 'shoe-xtep-2000',
      name: '特步 2000km 6.0 Pro',
      brand: 'Xtep',
      initialDistanceMeters: 33350,
      loggedDistanceMeters: 99999, // intentionally stale to prove reconciliation
      maxDistanceMeters: 800000,
      defaultForTypes: ['easy', 'recovery', 'long'],
      isRetired: false,
      createdAt: '2026-12-01T00:00:00.000Z',
      mileageBaselineDate: '2026-12-29',
      mileageBaselineRuns: 4,
      mileageLocked: true,
      updatedAt: '2026-12-29T23:00:00.000Z',
    },
    {
      id: 'shoe-361-feiran',
      name: '361° 飞燃 5 Mix',
      brand: '361°',
      initialDistanceMeters: 17640,
      loggedDistanceMeters: 17640,
      maxDistanceMeters: 600000,
      defaultForTypes: ['tempo', 'threshold', 'interval', 'race'],
      isRetired: false,
      createdAt: '2026-12-01T00:00:00.000Z',
      mileageBaselineDate: '2026-12-29',
      mileageBaselineRuns: 2,
      mileageLocked: true,
      updatedAt: '2026-12-29T23:00:00.000Z',
    },
    {
      id: 'shoe-kayano-32',
      name: 'ASICS Gel-Kayano 32',
      brand: 'ASICS',
      initialDistanceMeters: 807000,
      loggedDistanceMeters: 0,
      maxDistanceMeters: 600000,
      defaultForTypes: [],
      isRetired: true,
      createdAt: '2025-05-01T00:00:00.000Z',
      mileageBaselineDate: '2026-12-29',
      mileageBaselineRuns: 1,
      mileageLocked: true,
      updatedAt: '2026-12-29T23:00:00.000Z',
    },
    {
      id: 'shoe-xtep-zerocloud',
      name: '特步零云（黑色）',
      brand: 'Xtep',
      initialDistanceMeters: 6000,
      loggedDistanceMeters: 0,
      maxDistanceMeters: 500000,
      defaultForTypes: ['recovery'],
      isRetired: false,
      createdAt: '2026-12-10T00:00:00.000Z',
      mileageBaselineDate: '2026-12-29',
      mileageBaselineRuns: 1,
      mileageLocked: true,
      updatedAt: '2026-12-29T23:00:00.000Z',
    },
  ];
}

describe('Locked Shoe Mileage Ledger', () => {
  const historicalRuns: ActivityRecord[] = [
    makeActivity({ id: 'h-1222', startedAt: '2026-12-22T07:00:00.000Z', distanceMeters: 8100, shoeId: 'shoe-xtep-2000' }),
    makeActivity({ id: 'h-1224', startedAt: '2026-12-24T07:00:00.000Z', distanceMeters: 8820, shoeId: 'shoe-361-feiran' }),
    makeActivity({ id: 'h-1226', startedAt: '2026-12-26T07:00:00.000Z', distanceMeters: 10250, shoeId: 'shoe-xtep-2000' }),
    makeActivity({ id: 'h-1227', startedAt: '2026-12-27T07:00:00.000Z', distanceMeters: 6000, shoeId: 'shoe-xtep-zerocloud' }),
    makeActivity({ id: 'h-1229a', startedAt: '2026-12-29T07:30:00.000Z', distanceMeters: 8820, shoeId: 'shoe-361-feiran' }),
    makeActivity({ id: 'h-1229b', startedAt: '2026-12-29T18:00:00.000Z', distanceMeters: 15000, shoeId: 'shoe-xtep-2000' }),
    makeActivity({ id: 'h-1229c', startedAt: '2026-12-29T06:00:00.000Z', distanceMeters: 7000, shoeId: 'shoe-kayano-32' }),
  ];

  it('does not double-count historical runs on or before 2026-12-29 across all 4 locked shoes', () => {
    const shoes = makeGroundTruthShoes();
    const reconciled = reconcileShoesWithActivities(shoes, historicalRuns);

    const xtep2000 = computeShoeMileageStats(reconciled[0]!, historicalRuns);
    expect(xtep2000.baselineMeters).toBe(33350);
    expect(xtep2000.postBaselineMeters).toBe(0);
    expect(xtep2000.totalMeters).toBe(33350);
    expect(xtep2000.totalRuns).toBe(4);
    expect(xtep2000.isLocked).toBe(true);
    expect(xtep2000.baselineDate).toBe('2026-12-29');
    expect(reconciled[0]!.loggedDistanceMeters).toBe(0);

    const feiran = computeShoeMileageStats(reconciled[1]!, historicalRuns);
    expect(feiran.totalMeters).toBe(17640);
    expect(feiran.totalRuns).toBe(2);
    expect(reconciled[1]!.loggedDistanceMeters).toBe(0);

    const kayano = computeShoeMileageStats(reconciled[2]!, historicalRuns);
    expect(kayano.totalMeters).toBe(807000);
    expect(kayano.totalRuns).toBe(1);
    expect(kayano.remainingMeters).toBe(0);
    expect(kayano.wearPct).toBeCloseTo(134.5, 1);

    const zeroCloud = computeShoeMileageStats(reconciled[3]!, historicalRuns);
    expect(zeroCloud.totalMeters).toBe(6000);
    expect(zeroCloud.totalRuns).toBe(1);
  });

  it('increments 特步 2000km 6.0 Pro immediately for a new 8.50 km run on 2026-12-30', () => {
    const shoes = makeGroundTruthShoes();
    const newRun = makeActivity({
      id: 'n-1230',
      startedAt: '2026-12-30T06:45:00.000Z',
      distanceMeters: 8500,
      shoeId: 'shoe-xtep-2000',
    });
    const allRuns = [...historicalRuns, newRun];

    const reconciled = reconcileShoesWithActivities(shoes, allRuns);
    const xtep2000 = computeShoeMileageStats(reconciled[0]!, allRuns);

    expect(xtep2000.postBaselineMeters).toBe(8500);
    expect(xtep2000.postBaselineRuns).toBe(1);
    expect(xtep2000.totalMeters).toBe(41850);
    expect(xtep2000.totalRuns).toBe(5);
    expect(reconciled[0]!.loggedDistanceMeters).toBe(8500);

    // Other shoes stay locked at exact baseline
    expect(computeShoeMileageStats(reconciled[1]!, allRuns).totalMeters).toBe(17640);
    expect(computeShoeMileageStats(reconciled[2]!, allRuns).totalMeters).toBe(807000);
    expect(computeShoeMileageStats(reconciled[3]!, allRuns).totalMeters).toBe(6000);
  });

  it('sums all linked activities when a shoe has no mileageBaselineDate', () => {
    const legacyShoe: ShoeRecord = {
      id: 'shoe-legacy',
      name: 'Pegasus 41',
      initialDistanceMeters: 100000,
      loggedDistanceMeters: 0,
      maxDistanceMeters: 600000,
      defaultForTypes: ['easy'],
      isRetired: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const runs = [
      makeActivity({ id: 'r1', startedAt: '2026-12-01T07:00:00.000Z', distanceMeters: 5000, shoeId: 'shoe-legacy' }),
      makeActivity({ id: 'r2', startedAt: '2026-12-10T07:00:00.000Z', distanceMeters: 7500, shoeId: 'shoe-legacy' }),
    ];
    const stats = computeShoeMileageStats(legacyShoe, runs);
    expect(stats.postBaselineMeters).toBe(12500);
    expect(stats.postBaselineRuns).toBe(2);
    expect(stats.totalMeters).toBe(112500);
    expect(stats.totalRuns).toBe(2);
    expect(stats.isLocked).toBe(false);
    expect(stats.baselineDate).toBeUndefined();
  });

  it('lockShoeMileageCheckpoint freezes authoritative mileage and zeroes loggedDistanceMeters', () => {
    const shoe = makeGroundTruthShoes()[0]!;
    const locked = lockShoeMileageCheckpoint(shoe, {
      totalDistanceMeters: 41850.4,
      baselineDate: '2026-12-30T12:00:00.000Z',
      baselineRuns: 5,
      nowIso: '2026-12-30T12:05:00.000Z',
    });

    expect(locked.initialDistanceMeters).toBe(41850);
    expect(locked.loggedDistanceMeters).toBe(0);
    expect(locked.mileageBaselineDate).toBe('2026-12-30');
    expect(locked.mileageBaselineRuns).toBe(5);
    expect(locked.mileageLocked).toBe(true);
    expect(locked.updatedAt).toBe('2026-12-30T12:05:00.000Z');
  });

  it('mergeSyncSnapshots respects newer updatedAt lowering initialDistanceMeters and prefers locked over unlocked', () => {
    const localState = makeSyncState({
      activities: [
        ...historicalRuns,
        makeActivity({ id: 'n-1230', startedAt: '2026-12-30T07:00:00.000Z', distanceMeters: 8500, shoeId: 'shoe-xtep-2000' }),
      ],
      shoes: [
        {
          // Newer corrected lower baseline (33.35 km vs remote 58.35 km)
          ...makeGroundTruthShoes()[0]!,
          initialDistanceMeters: 33350,
          loggedDistanceMeters: 99999, // stale value should be reconciled to 8500
          updatedAt: '2026-12-30T09:00:00.000Z',
        },
        {
          // Locked shoe with NO updatedAt vs remote unlocked with higher mileage
          ...makeGroundTruthShoes()[1]!,
          updatedAt: undefined,
        },
      ],
    });

    const remoteState = makeSyncState({
      shoes: [
        {
          ...makeGroundTruthShoes()[0]!,
          initialDistanceMeters: 58350, // OLD inflated value! Must NOT revert via Math.max
          loggedDistanceMeters: 25000,
          updatedAt: '2026-12-29T10:00:00.000Z',
        },
        {
          id: 'shoe-361-feiran',
          name: '361° 飞燃 5 Mix',
          initialDistanceMeters: 42000, // legacy unlocked inflated value
          loggedDistanceMeters: 17640,
          maxDistanceMeters: 600000,
          defaultForTypes: ['tempo'],
          isRetired: false,
          createdAt: '2026-12-01T00:00:00.000Z',
          mileageLocked: false,
          updatedAt: undefined,
        },
      ],
    });

    const { merged } = mergeSyncSnapshots(localState, remoteState);
    const mergedXtep = merged.shoes.find((s) => s.id === 'shoe-xtep-2000')!;
    const mergedFeiran = merged.shoes.find((s) => s.id === 'shoe-361-feiran')!;

    // Newer local timestamp wins even though 33350 < 58350
    expect(mergedXtep.initialDistanceMeters).toBe(33350);
    expect(mergedXtep.loggedDistanceMeters).toBe(8500);
    expect(mergedXtep.mileageLocked).toBe(true);
    expect(mergedXtep.updatedAt).toBe('2026-12-30T09:00:00.000Z');

    // Locked shoe beats legacy unlocked shoe when updatedAt is missing on both
    expect(mergedFeiran.initialDistanceMeters).toBe(17640);
    expect(mergedFeiran.mileageLocked).toBe(true);
    expect(mergedFeiran.mileageBaselineDate).toBe('2026-12-29');
    expect(mergedFeiran.loggedDistanceMeters).toBe(0);
  });

  it('mergeSyncSnapshots allows a newer updatedAt to unlock a previously locked shoe cleanly', () => {
    const localLocked = makeSyncState({
      shoes: [makeGroundTruthShoes()[0]!],
    });
    const remoteUnlocked = makeSyncState({
      shoes: [
        {
          ...makeGroundTruthShoes()[0]!,
          mileageLocked: false,
          mileageBaselineDate: undefined,
          mileageBaselineRuns: undefined,
          initialDistanceMeters: 20000,
          updatedAt: '2026-12-30T10:00:00.000Z',
        },
      ],
    });
    const { merged } = mergeSyncSnapshots(localLocked, remoteUnlocked);
    expect(merged.shoes[0]!.mileageLocked).toBe(false);
    expect(merged.shoes[0]!.mileageBaselineDate).toBeUndefined();
    expect(merged.shoes[0]!.initialDistanceMeters).toBe(20000);
  });

  it('resolveShoeIdByName handles Chinese/English exact, normalized, substring, and retired preferences', () => {
    const shoes = makeGroundTruthShoes();
    expect(resolveShoeIdByName(shoes, '特步 2000km 6.0 Pro')).toBe('shoe-xtep-2000');
    expect(resolveShoeIdByName(shoes, '特步2000km6.0pro')).toBe('shoe-xtep-2000');
    expect(resolveShoeIdByName(shoes, '361 飞燃 5 Mix')).toBe('shoe-361-feiran');
    expect(resolveShoeIdByName(shoes, '飞燃5')).toBe('shoe-361-feiran');
    expect(resolveShoeIdByName(shoes, 'ASICS Gel-Kayano 32')).toBe('shoe-kayano-32'); // exact matches retired
    expect(resolveShoeIdByName(shoes, 'asics gel kayano 32')).toBe('shoe-kayano-32');
    expect(resolveShoeIdByName(shoes, '特步零云(黑色)')).toBe('shoe-xtep-zerocloud');
    expect(resolveShoeIdByName(shoes, '零云')).toBe('shoe-xtep-zerocloud');

    // Ambiguous substring prefers active (non-retired) shoe
    const ambiguousShoes: ShoeRecord[] = [
      { ...shoes[2]!, id: 'old', name: 'Vaporfly 3 Old', isRetired: true },
      { ...shoes[1]!, id: 'new', name: 'Vaporfly 3 New', isRetired: false },
    ];
    expect(resolveShoeIdByName(ambiguousShoes, 'Vaporfly 3')).toBe('new');
  });

  it('batchImport preserves existing shoeId and assigns matched workout shoe when missing', () => {
    const shoes = makeGroundTruthShoes();
    const workout: Pick<PlannedWorkout, 'type' | 'recommendedShoe' | 'activeVariant' | 'primary' | 'alternative'> = {
      type: 'tempo',
      recommendedShoe: '361 飞燃 5 Mix',
      primary: { title: 'Tempo', steps: [] },
    };

    expect(
      resolveImportedActivityShoeId(
        { shoeId: 'shoe-xtep-zerocloud' },
        { matchedWorkout: workout, shoes },
      ),
    ).toBe('shoe-xtep-zerocloud');

    expect(
      resolveImportedActivityShoeId(
        { shoeId: undefined },
        { existingShoeId: 'shoe-xtep-2000', matchedWorkout: workout, shoes },
      ),
    ).toBe('shoe-xtep-2000');

    expect(
      resolveImportedActivityShoeId(
        { shoeId: undefined },
        { matchedWorkout: workout, shoes },
      ),
    ).toBe('shoe-361-feiran');

    const existing = makeActivity({
      id: 'act-1',
      startedAt: '2026-12-30T07:00:00.000Z',
      distanceMeters: 6000,
    });
    const incoming = makeActivity({
      id: 'act-2',
      startedAt: '2026-12-30T07:00:00.000Z',
      distanceMeters: 6000,
    });
    const mergedResult = mergeIntoExistingActivity(existing, incoming, { shoes, matchedWorkout: workout });
    expect(mergedResult.merged.shoeId).toBe('shoe-361-feiran');
    expect(mergedResult.changed).toBe(true);

    const existingWithShoe = { ...existing, shoeId: 'shoe-xtep-2000' };
    const preservedResult = mergeIntoExistingActivity(existingWithShoe, incoming, { shoes, matchedWorkout: workout });
    expect(preservedResult.merged.shoeId).toBe('shoe-xtep-2000');
  });

  it('exposes exact locked shoe numbers in athlete digest, prompt builder, and manage_shoe tool schema', () => {
    const shoes = makeGroundTruthShoes();
    const digest = buildFullAthleteDigest({
      profile: makeProfile(),
      prs: [],
      activities: historicalRuns,
      dailyFitness: [],
      shoes,
      referenceDateIso: '2026-12-30',
    });

    // No false near-retire alert on retired Kayano or low-mileage active shoes
    expect(digest.dataQualityAlerts.filter((a) => a.code === 'shoe_near_retire')).toHaveLength(0);

    const digestText = formatFullDigestForPrompt(digest, 'metric');
    expect(digestText).toContain('特步 2000km 6.0 Pro: 33.35/800km (4r) [LOCKED thru 2026-12-29]');
    expect(digestText).toContain('361° 飞燃 5 Mix: 17.64/600km (2r) [LOCKED thru 2026-12-29]');
    expect(digestText).toContain('ASICS Gel-Kayano 32: 807.00/600km (1r) [LOCKED thru 2026-12-29] [RETIRED]');
    expect(digestText).toContain('特步零云（黑色）: 6.00/500km (1r) [LOCKED thru 2026-12-29]');

    const manageShoeTool = OPENRUNNER_AGENT_TOOLS.find((t) => t.name === 'manage_shoe')!;
    expect(manageShoeTool.parameters.properties.action?.enum).toEqual([
      'create',
      'update',
      'retire',
      'unretire',
      'lock_mileage',
      'unlock_mileage',
    ]);
    expect(manageShoeTool.parameters.properties.mileageBaselineDate).toBeDefined();
    expect(manageShoeTool.parameters.properties.mileageBaselineRuns).toBeDefined();
    expect(manageShoeTool.parameters.properties.totalDistanceKm).toBeDefined();

    const ctx: AthleteContextSnapshot = {
      profile: makeProfile(),
      paceZones: {
        vdot: 46,
        thresholdPaceSecPerKm: 274,
        zones: {
          RECOVERY: [365, 395],
          E: [320, 355],
          M: [290, 300],
          T: [270, 278],
          I: [248, 255],
          R: [230, 238],
        },
      },
      allTimePrs: {},
      shoesSummary: shoes.map((s) => {
        const st = computeShoeMileageStats(s, historicalRuns);
        return {
          name: s.name,
          brand: s.brand,
          usedKm: st.totalMeters / 1000,
          maxKm: s.maxDistanceMeters / 1000,
          defaultForTypes: s.defaultForTypes,
          totalRuns: st.totalRuns,
          isRetired: s.isRetired,
          mileageLocked: st.isLocked,
          mileageBaselineDate: st.baselineDate,
        };
      }),
      recentActivitiesSummary: [],
    };
    const prompt = buildCoachChatSystemPrompt(ctx, null, 'zh-CN', { fullDigestText: digestText });
    expect(prompt).toContain('[LOCKED thru 2026-12-29]');
    expect(prompt).toContain('deterministic locked ledger');
  });
});
