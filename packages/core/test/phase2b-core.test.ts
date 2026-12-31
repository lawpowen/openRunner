import { describe, expect, it } from 'vitest';
import {
  BiometricAlertPolicy,
  buildCoachCueFromRunnerEvent,
  computeHrZoneForBpm,
  convertStravaStreamsToActivity,
  isStravaRunningActivity,
  planStravaPullBatch,
  type ActivityRecord,
  type RunnerEvent,
  type StravaApiActivitySummary,
  type StravaApiStreamsResponse,
  type TrackPoint,
} from '../src';

describe('computeHrZoneForBpm', () => {
  it('computes zones using Karvonen HRR when valid restingHr and maxHr are provided', () => {
    // restingHr=50, maxHr=190 -> HRR=140
    // Z1: 50..133 (<60%), Z2: 134..147 (60-70%), Z3: 148..161 (70-80%), Z4: 162..175 (80-90%), Z5: 176..190 (>=90%)
    const z1 = computeHrZoneForBpm(120, 190, 50);
    expect(z1.zone).toBe('Z1');
    expect(z1.zoneNumber).toBe(1);
    expect(z1.minBpm).toBe(50);
    expect(z1.maxBpm).toBe(133);
    expect(z1.labelEn).toBe('Recovery');
    expect(z1.labelZh).toBe('恢复');

    const z2 = computeHrZoneForBpm(140, 190, 50);
    expect(z2.zone).toBe('Z2');
    expect(z2.zoneNumber).toBe(2);
    expect(z2.minBpm).toBe(134);
    expect(z2.maxBpm).toBe(147);

    const z3 = computeHrZoneForBpm(148, 190, 50);
    expect(z3.zone).toBe('Z3');
    expect(z3.zoneNumber).toBe(3);

    const z4 = computeHrZoneForBpm(168, 190, 50);
    expect(z4.zone).toBe('Z4');
    expect(z4.zoneNumber).toBe(4);
    expect(z4.minBpm).toBe(162);
    expect(z4.maxBpm).toBe(175);

    const z5 = computeHrZoneForBpm(182, 190, 50);
    expect(z5.zone).toBe('Z5');
    expect(z5.zoneNumber).toBe(5);
    expect(z5.minBpm).toBe(176);
    expect(z5.maxBpm).toBe(190);
  });

  it('falls back to %maxHr (default 190) when restingHr is missing or out of range', () => {
    // default maxHr=190: 65%=124, 75%=143, 84%=160, 92%=175
    expect(computeHrZoneForBpm(115).zone).toBe('Z1');
    expect(computeHrZoneForBpm(130).zone).toBe('Z2');
    expect(computeHrZoneForBpm(150).zone).toBe('Z3');
    expect(computeHrZoneForBpm(168).zone).toBe('Z4');
    expect(computeHrZoneForBpm(180).zone).toBe('Z5');

    // Out-of-range restingHr (e.g. 20 or 110) falls back to %maxHr
    const fallback = computeHrZoneForBpm(135, 200, 20);
    // 65% of 200 = 130, 75% of 200 = 150
    expect(fallback.zone).toBe('Z2');
    expect(fallback.minBpm).toBe(130);
    expect(fallback.maxBpm).toBe(149);
  });
});

describe('BiometricAlertPolicy', () => {
  it('enforces HR grace period, dwell time, cooldown, and bilingual output', () => {
    const policy = new BiometricAlertPolicy();
    const base = {
      locale: 'zh-CN' as const,
      targetHrRange: [135, 150] as [number, number],
      hrZoneLabel: 'Z2',
      hrAlertEnabled: true,
      cadenceAlertEnabled: false,
      moving: true,
    };

    // During 60s grace period -> never fires
    expect(policy.evaluate({ ...base, elapsedSec: 10, liveHrBpm: 168 })).toBeNull();
    expect(policy.evaluate({ ...base, elapsedSec: 59, liveHrBpm: 168 })).toBeNull();

    // At 60s violation starts (dwell=0), still silent
    expect(policy.evaluate({ ...base, elapsedSec: 60, liveHrBpm: 168 })).toBeNull();
    // After 14s dwell -> still silent
    expect(policy.evaluate({ ...base, elapsedSec: 74, liveHrBpm: 168 })).toBeNull();
    // After 15s dwell -> fires hr_too_high
    const cue1 = policy.evaluate({ ...base, elapsedSec: 75, liveHrBpm: 168 });
    expect(cue1).not.toBeNull();
    expect(cue1!.type).toBe('hr_too_high');
    expect(cue1!.text['zh-CN']).toContain('168');
    expect(cue1!.text['zh-CN']).toContain('Z2');
    expect(cue1!.text.en).toContain('Heart rate 168');

    // Inside 45s cooldown -> suppressed even after dwelling again
    expect(policy.evaluate({ ...base, elapsedSec: 80, liveHrBpm: 168 })).toBeNull();
    expect(policy.evaluate({ ...base, elapsedSec: 110, liveHrBpm: 168 })).toBeNull();
    // Cooldown expires at 75 + 45 = 120s
    const cue2 = policy.evaluate({ ...base, elapsedSec: 120, liveHrBpm: 168 });
    expect(cue2).not.toBeNull();
    expect(cue2!.type).toBe('hr_too_high');
  });

  it('handles hysteresis recovery, HR margin, and hr_too_low cues', () => {
    const policy = new BiometricAlertPolicy({
      hrGraceSec: 0,
      hrDwellSec: 10,
      hrCooldownSec: 30,
      hrMarginBpm: 3,
    });
    const base = {
      locale: 'en' as const,
      targetHrRange: [135, 150] as [number, number],
      hrZoneLabel: 'Z2',
      hrAlertEnabled: true,
      cadenceAlertEnabled: false,
      moving: true,
    };

    // Within +3 bpm margin (153 <= 153) does not start a violation
    expect(policy.evaluate({ ...base, elapsedSec: 10, liveHrBpm: 153 })).toBeNull();
    expect(policy.evaluate({ ...base, elapsedSec: 25, liveHrBpm: 153 })).toBeNull();

    // Above margin (155) starts violation, holding inside [151..153] keeps dwelling
    expect(policy.evaluate({ ...base, elapsedSec: 30, liveHrBpm: 155 })).toBeNull();
    expect(policy.evaluate({ ...base, elapsedSec: 35, liveHrBpm: 152 })).toBeNull();
    // Recovering back inside [135, 150] resets dwell timer
    expect(policy.evaluate({ ...base, elapsedSec: 38, liveHrBpm: 148 })).toBeNull();
    expect(policy.evaluate({ ...base, elapsedSec: 45, liveHrBpm: 156 })).toBeNull();
    // Only 0s elapsed since restart of violation at 45s -> doesn't fire yet
    expect(policy.evaluate({ ...base, elapsedSec: 50, liveHrBpm: 156 })).toBeNull();

    // hr_too_low detection (< 135 - 3 = 132)
    expect(policy.evaluate({ ...base, elapsedSec: 60, liveHrBpm: 125 })).toBeNull();
    const lowCue = policy.evaluate({ ...base, elapsedSec: 70, liveHrBpm: 125 });
    expect(lowCue).not.toBeNull();
    expect(lowCue!.type).toBe('hr_too_low');
    expect(lowCue!.text.en).toContain('Heart rate 125');
    expect(lowCue!.text['zh-CN']).toContain('偏低');
  });

  it('fires cadence_too_low cues and resets when stopped moving', () => {
    const policy = new BiometricAlertPolicy({
      cadenceGraceSec: 45,
      cadenceDwellSec: 15,
      cadenceCooldownSec: 60,
      cadenceMarginSpm: 4,
    });
    const base = {
      locale: 'zh-CN' as const,
      hrAlertEnabled: false,
      cadenceAlertEnabled: true,
      targetMinCadenceSpm: 170,
      moving: true,
    };

    // Inside grace period
    expect(policy.evaluate({ ...base, elapsedSec: 30, liveCadenceSpm: 158 })).toBeNull();
    // Start dwell at 45s
    expect(policy.evaluate({ ...base, elapsedSec: 45, liveCadenceSpm: 158 })).toBeNull();
    // Pause resets dwell
    expect(policy.evaluate({ ...base, elapsedSec: 55, liveCadenceSpm: 158, moving: false })).toBeNull();
    // Resume at 60s
    expect(policy.evaluate({ ...base, elapsedSec: 60, liveCadenceSpm: 158 })).toBeNull();
    const cadCue = policy.evaluate({ ...base, elapsedSec: 75, liveCadenceSpm: 158 });
    expect(cadCue).not.toBeNull();
    expect(cadCue!.type).toBe('cadence_too_low');
    expect(cadCue!.text['zh-CN']).toBe('步频 158，偏低，尝试小步快频提升到 170 以上');
    expect(cadCue!.text.en).toBe('Cadence 158, low, shorten stride toward 170');

    // Cooldown suppresses immediate repeat
    expect(policy.evaluate({ ...base, elapsedSec: 100, liveCadenceSpm: 158 })).toBeNull();
    expect(policy.evaluate({ ...base, elapsedSec: 120, liveCadenceSpm: 158 })).toBeNull();
  });
});

describe('buildCoachCueFromRunnerEvent biometrics', () => {
  const splitEvent: RunnerEvent = {
    type: 'km_split',
    timestampMs: 300_000,
    splitNumber: 1,
    splitDistanceMeters: 1000,
    totalDistanceMeters: 1000,
    splitElapsedSec: 300,
    splitMovingSec: 300,
    splitPaceSecPerKm: 300,
  };

  const stepDoneEvent: RunnerEvent = {
    type: 'step_completed',
    timestampMs: 600_000,
    stepIndex: 0,
    isFreeRun: false,
    reason: 'target_reached',
    lap: {
      lapIndex: 0,
      label: 'Warmup',
      distanceMeters: 2000,
      elapsedSec: 600,
      movingSec: 600,
      avgPaceSecPerKm: 300,
    },
  };

  it('remains backwards-compatible when biometrics are omitted or disabled', () => {
    const plain = buildCoachCueFromRunnerEvent(splitEvent, 'metric');
    expect(plain.text.en).toBe('Kilometer 1 complete. Last kilometer pace 5 flat.');
    expect(plain.text['zh-CN']).toBe('已完成第1公里，上一公里配速5分整。');

    const disabled = buildCoachCueFromRunnerEvent(splitEvent, 'metric', {
      avgHr: 152,
      hrZone: 'Z2',
      avgCadenceSpm: 176,
      announceHr: false,
      announceCadence: false,
    });
    expect(disabled.text.en).toBe(plain.text.en);
    expect(disabled.text['zh-CN']).toBe(plain.text['zh-CN']);
  });

  it('appends spoken HR (+ zone) and cadence on km_split and step_completed when enabled', () => {
    const splitCue = buildCoachCueFromRunnerEvent(splitEvent, 'metric', {
      avgHr: 152,
      hrZone: 'Z2',
      avgCadenceSpm: 176,
      announceHr: true,
      announceCadence: true,
    });
    expect(splitCue.text.en).toContain('Heart rate 152, Z2.');
    expect(splitCue.text.en).toContain('Cadence 176.');
    expect(splitCue.text['zh-CN']).toContain('心率152（Z2）');
    expect(splitCue.text['zh-CN']).toContain('步频176');

    const stepCue = buildCoachCueFromRunnerEvent(stepDoneEvent, 'metric', {
      avgHr: 145,
      announceHr: true,
      announceCadence: false,
    });
    expect(stepCue.text.en).toContain('Warmup complete.');
    expect(stepCue.text.en).toContain('Heart rate 145.');
    expect(stepCue.text.en).not.toContain('Cadence');
    expect(stepCue.text['zh-CN']).toContain('心率145');
    expect(stepCue.text['zh-CN']).not.toContain('步频');
  });
});

describe('stravaApiSync', () => {
  it('filters running activity types case-insensitively', () => {
    expect(isStravaRunningActivity({ type: 'Run', sport_type: 'Run' })).toBe(true);
    expect(isStravaRunningActivity({ type: 'Run', sport_type: 'TrailRun' })).toBe(true);
    expect(isStravaRunningActivity({ type: 'VirtualRun', sport_type: 'virtualrun' })).toBe(true);
    expect(isStravaRunningActivity({ type: 'Workout', sport_type: 'Treadmill' })).toBe(true);
    expect(isStravaRunningActivity({ type: 'Ride', sport_type: 'Ride' })).toBe(false);
    expect(isStravaRunningActivity({ type: 'Swim', sport_type: 'Swim' })).toBe(false);
    expect(isStravaRunningActivity({ type: 'Walk', sport_type: 'Walk' })).toBe(false);
  });

  it('converts Strava GPS streams with single-foot cadence x2, laps, GAP, rTSS, TRIMP, and downsampling', () => {
    const summary: StravaApiActivitySummary = {
      id: 987654321,
      name: 'Bund Morning Tempo',
      type: 'Run',
      sport_type: 'Run',
      start_date: '2026-12-25T06:00:00Z',
      elapsed_time: 1200,
      moving_time: 1200,
      distance: 4000,
      total_elevation_gain: 35,
      average_heartrate: 162,
      max_heartrate: 178,
      average_cadence: 89.5, // single-foot -> 179 spm
    };

    const count = 4001; // > 3600 to verify downsampling
    const streams: StravaApiStreamsResponse = {
      time: { data: Array.from({ length: count }, (_, i) => i * 0.3) },
      latlng: {
        data: Array.from({ length: count }, (_, i) => [31.23 + i * 0.000008, 121.47 + i * 0.000002]),
      },
      altitude: { data: Array.from({ length: count }, (_, i) => 10 + i * 0.01) },
      heartrate: { data: Array.from({ length: count }, (_, i) => 148 + (i % 25)) },
      cadence: { data: Array.from({ length: count }, () => 89) }, // single-foot -> 178 spm
      distance: { data: Array.from({ length: count }, (_, i) => i) },
    };

    const act = convertStravaStreamsToActivity(summary, streams, {
      fitnessVdot: 50,
      thresholdPaceSecPerKm: 255,
      restingHr: 50,
      maxHr: 190,
      gender: 'male',
    });

    expect(act.id).toBe('strava-987654321');
    expect(act.externalId).toBe('strava:987654321');
    expect(act.source).toBe('strava_archive');
    expect(act.hrSource).toBe('fit_merge');
    expect(act.title).toBe('Bund Morning Tempo');
    expect(act.distanceMeters).toBe(4000);
    expect(act.elapsedSec).toBe(1200);
    expect(act.movingSec).toBe(1200);
    expect(act.avgPaceSecPerKm).toBe(300);
    expect(act.avgHr).toBe(162);
    expect(act.maxHr).toBe(178);
    expect(act.avgCadenceSpm).toBe(179);
    expect(act.elevationGainMeters).toBe(35);
    expect(act.trackpoints).toBeDefined();
    expect(act.trackpoints!.length).toBe(3600);
    expect(act.trackpoints![0]!.cadenceSpm).toBe(178);
    expect(act.trackpoints![3599]!.cumDistanceM).toBe(4000);
    expect(act.laps.length).toBeGreaterThanOrEqual(4);
    expect(act.avgGapSecPerKm).toBeDefined();
    expect(act.computedRtss).toBeGreaterThan(0);
    expect(act.computedTrimp).toBeGreaterThan(0);
  });

  it('converts indoor/no-GPS treadmill run without trackpoints', () => {
    const summary: StravaApiActivitySummary = {
      id: 112233,
      name: 'Indoor Treadmill 5K',
      type: 'Run',
      sport_type: 'Treadmill',
      start_date: '2026-12-26T18:00:00Z',
      elapsed_time: 1500,
      moving_time: 1500,
      distance: 5000,
      average_heartrate: 154,
      max_heartrate: 169,
      average_cadence: 87,
      trainer: true,
    };

    const act = convertStravaStreamsToActivity(summary, undefined, {
      thresholdPaceSecPerKm: 260,
      restingHr: 52,
      maxHr: 192,
      gender: 'female',
    });

    expect(act.id).toBe('strava-112233');
    expect(act.externalId).toBe('strava:112233');
    expect(act.source).toBe('strava_archive');
    expect(act.hrSource).toBe('fit_merge');
    expect(act.avgCadenceSpm).toBe(174);
    expect(act.trackpoints).toBeUndefined();
    expect(act.avgGapSecPerKm).toBeUndefined();
    expect(act.laps).toHaveLength(1);
    expect(act.computedRtss).toBeGreaterThan(0);
    expect(act.computedTrimp).toBeGreaterThan(0);
  });

  it('plans batch pull: skips exact externalId, merges HR into phone run preserving metadata, imports new run', () => {
    const startMs = Date.parse('2026-12-20T07:00:00.000Z');
    const phoneTrack: TrackPoint[] = Array.from({ length: 10 }, (_, i) => ({
      seq: i,
      timestampMs: startMs + i * 60_000,
      lat: 31.23 + i * 0.001,
      lon: 121.47 + i * 0.0005,
      cumDistanceM: i * 500,
    }));

    const existingSameExternal: ActivityRecord = {
      id: 'strava-100',
      externalId: 'strava:100',
      source: 'strava_archive',
      title: 'Existing Strava Run',
      startedAt: '2026-12-18T07:00:00.000Z',
      endedAt: '2026-12-18T07:30:00.000Z',
      elapsedSec: 1800,
      movingSec: 1800,
      distanceMeters: 6000,
      avgPaceSecPerKm: 300,
      elevationGainMeters: 20,
      elevationLossMeters: 18,
      avgHr: 150,
      avgCadenceSpm: 176,
      laps: [],
    };

    const existingPhoneRun: ActivityRecord = {
      id: 'phone-200',
      source: 'phone_gps',
      title: 'My Custom Title',
      shoeId: 'shoe-superblast',
      plannedWorkoutId: 'wk-3-easy',
      rpe: 4,
      notes: 'Felt relaxed',
      startedAt: '2026-12-20T07:00:00.000Z',
      endedAt: '2026-12-20T07:30:00.000Z',
      elapsedSec: 1800,
      movingSec: 1800,
      distanceMeters: 5000,
      avgPaceSecPerKm: 360,
      elevationGainMeters: 15,
      elevationLossMeters: 14,
      laps: [],
      trackpoints: phoneTrack,
    };

    const incomingExactDup: ActivityRecord = {
      ...existingSameExternal,
      id: 'strava-100',
    };

    const incomingForPhoneMerge: ActivityRecord = {
      id: 'strava-200',
      externalId: 'strava:200',
      source: 'strava_archive',
      hrSource: 'fit_merge',
      title: 'Strava Auto Title',
      startedAt: '2026-12-20T07:00:30.000Z',
      endedAt: '2026-12-20T07:30:30.000Z',
      elapsedSec: 1800,
      movingSec: 1800,
      distanceMeters: 5040,
      avgPaceSecPerKm: 357,
      elevationGainMeters: 18,
      elevationLossMeters: 15,
      avgHr: 149,
      maxHr: 164,
      avgCadenceSpm: 178,
      computedTrimp: 48.2,
      laps: [],
      trackpoints: phoneTrack.map((tp) => ({ ...tp, hrBpm: 149, cadenceSpm: 178 })),
    };

    const incomingBrandNew: ActivityRecord = {
      id: 'strava-300',
      externalId: 'strava:300',
      source: 'strava_archive',
      title: 'Sunday Long Run',
      startedAt: '2026-12-27T06:00:00.000Z',
      endedAt: '2026-12-27T07:30:00.000Z',
      elapsedSec: 5400,
      movingSec: 5400,
      distanceMeters: 18000,
      avgPaceSecPerKm: 300,
      elevationGainMeters: 80,
      elevationLossMeters: 78,
      avgHr: 152,
      laps: [],
    };

    const plan = planStravaPullBatch(
      [existingSameExternal, existingPhoneRun],
      [incomingExactDup, incomingForPhoneMerge, incomingBrandNew],
    );

    expect(plan.skippedCount).toBe(1);
    expect(plan.toImport).toHaveLength(1);
    expect(plan.toImport[0]!.id).toBe('strava-300');

    expect(plan.toMerge).toHaveLength(1);
    const mergeItem = plan.toMerge[0]!;
    expect(mergeItem.existingId).toBe('phone-200');
    expect(mergeItem.addedHr).toBe(true);
    expect(mergeItem.addedCadence).toBe(true);
    expect(mergeItem.merged.id).toBe('phone-200');
    expect(mergeItem.merged.shoeId).toBe('shoe-superblast');
    expect(mergeItem.merged.plannedWorkoutId).toBe('wk-3-easy');
    expect(mergeItem.merged.rpe).toBe(4);
    expect(mergeItem.merged.notes).toBe('Felt relaxed');
    expect(mergeItem.merged.title).toBe('My Custom Title');
    expect(mergeItem.merged.avgHr).toBe(149);
    expect(mergeItem.merged.maxHr).toBe(164);
    expect(mergeItem.merged.avgCadenceSpm).toBe(178);
    expect(mergeItem.merged.computedTrimp).toBe(48.2);
  });

  it('merges HR/cadence into an existing record with matching externalId when previously missing', () => {
    const existingNoSensors: ActivityRecord = {
      id: 'strava-500',
      externalId: 'strava:500',
      source: 'strava_archive',
      title: 'Morning Shakeout',
      shoeId: 'shoe-pegasus',
      startedAt: '2026-12-28T07:00:00.000Z',
      endedAt: '2026-12-28T07:25:00.000Z',
      elapsedSec: 1500,
      movingSec: 1500,
      distanceMeters: 4500,
      avgPaceSecPerKm: 333,
      elevationGainMeters: 12,
      elevationLossMeters: 10,
      laps: [],
    };

    const incomingWithSensors: ActivityRecord = {
      ...existingNoSensors,
      hrSource: 'fit_merge',
      avgHr: 146,
      maxHr: 161,
      avgCadenceSpm: 175,
      computedTrimp: 38.5,
    };

    const plan = planStravaPullBatch([existingNoSensors], [incomingWithSensors]);
    expect(plan.skippedCount).toBe(0);
    expect(plan.toImport).toHaveLength(0);
    expect(plan.toMerge).toHaveLength(1);
    expect(plan.toMerge[0]!.existingId).toBe('strava-500');
    expect(plan.toMerge[0]!.addedHr).toBe(true);
    expect(plan.toMerge[0]!.addedCadence).toBe(true);
    expect(plan.toMerge[0]!.merged.shoeId).toBe('shoe-pegasus');
    expect(plan.toMerge[0]!.merged.avgHr).toBe(146);
    expect(plan.toMerge[0]!.merged.avgCadenceSpm).toBe(175);
    expect(plan.toMerge[0]!.merged.hrSource).toBe('fit_merge');
  });
});
