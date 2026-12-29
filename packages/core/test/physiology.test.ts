import { describe, expect, it } from 'vitest';
import type {
  ActivityRecord,
  OpenRunnerPlanV1,
  PersonalRecord,
  PlanWeek,
  PlannedWorkout,
  TrackPoint,
} from '../src/types';
import {
  KM_PER_MILE,
  formatDistance,
  formatDuration,
  formatPace,
  formatPaceRange,
  kmToMiles,
  milesToKm,
  paceToSpeedMps,
  parsePaceString,
  secPerKmToSecPerMile,
  secPerMileToSecPerKm,
  speedMpsToPace,
} from '../src/pace/units';
import {
  calculatePaceZonesFromThreshold,
  calculatePaceZonesFromVdot,
  calculateVdotFromRace,
  estimateThresholdPaceFromVdot,
  estimateVdotFromThresholdPace,
  predictRaceTimeFromVdot,
} from '../src/pace/vdot';
import {
  calculateGapSecPerKm,
  computeActivityAverageGap,
  gradeCostRatio,
  minettiEnergyCost,
} from '../src/pace/gap';
import {
  expandPlanWorkouts,
  expandWorkout,
  resolvePlanPaceZones,
} from '../src/pace/expander';
import {
  STANDARD_DISTANCES,
  detectBestEfforts,
  evaluateNewPrs,
} from '../src/pr/bestEfforts';
import {
  computePrProgression,
  formatPrDeltaSec,
} from '../src/pr/progression';
import {
  computeRtss,
  computeTrimp,
  computeWeeklySummary,
} from '../src/load/trainingLoad';
import { computeFitnessCurve } from '../src/load/fitnessCurve';
import {
  computeDetrainingDecayFraction,
  estimateRealisticFitnessAndRaces,
} from '../src/pace/racePredictor';

/** Helper to generate synthetic constant-pace GPS trackpoints. */
function makeTrackSegment(params: {
  startSeq: number;
  startTimeMs: number;
  startDistM: number;
  startElevM?: number;
  distanceM: number;
  paceSecPerKm: number;
  stepDistM: number;
  gradeDecimal?: number;
  accuracyM?: number;
}): TrackPoint[] {
  const {
    startSeq,
    startTimeMs,
    startDistM,
    startElevM = 100,
    distanceM,
    paceSecPerKm,
    stepDistM,
    gradeDecimal = 0,
    accuracyM = 5,
  } = params;

  const steps = Math.round(distanceM / stepDistM);
  const points: TrackPoint[] = [];
  for (let i = 1; i <= steps; i++) {
    const d = Math.min(distanceM, i * stepDistM);
    const dtMs = (d / 1000) * paceSecPerKm * 1000;
    points.push({
      seq: startSeq + i,
      timestampMs: Math.round(startTimeMs + dtMs),
      cumDistanceM: startDistM + d,
      elevationM: startElevM + d * gradeDecimal,
      accuracyM,
    });
  }
  return points;
}

describe('pace/units', () => {
  it('converts distances and paces accurately between metric and imperial', () => {
    expect(milesToKm(1)).toBeCloseTo(KM_PER_MILE, 6);
    expect(kmToMiles(KM_PER_MILE)).toBeCloseTo(1, 6);
    expect(kmToMiles(42.195)).toBeCloseTo(26.21875, 4);

    const pacePerMile = secPerKmToSecPerMile(300); // 5:00 /km -> ~8:02.8 /mi
    expect(pacePerMile).toBeCloseTo(482.8032, 3);
    expect(secPerMileToSecPerKm(pacePerMile)).toBeCloseTo(300, 6);

    expect(paceToSpeedMps(250)).toBeCloseTo(4.0, 6);
    expect(speedMpsToPace(4.0)).toBeCloseTo(250, 6);
  });

  it('formats paces, pace ranges, durations, and distances cleanly', () => {
    expect(formatPace(300, 'metric')).toBe('5:00 /km');
    expect(formatPace(300, 'metric', false)).toBe('5:00');
    expect(formatPace(300, 'imperial')).toBe('8:03 /mi');
    expect(formatPace(299.7, 'metric')).toBe('5:00 /km'); // never emits 4:60
    expect(formatPace(0, 'metric')).toBe('--:-- /km');

    expect(formatPaceRange([240, 250], 'metric')).toBe('4:00-4:10 /km');
    expect(formatPaceRange([250, 240], 'metric')).toBe('4:00-4:10 /km');
    expect(formatPaceRange([240, 240], 'metric')).toBe('4:00 /km');
    expect(formatPaceRange([240, 250], 'imperial')).toBe('6:26-6:42 /mi');

    expect(formatDuration(45)).toBe('0:45');
    expect(formatDuration(1200)).toBe('20:00');
    expect(formatDuration(3599.6)).toBe('1:00:00');
    expect(formatDuration(3665)).toBe('1:01:05');
    expect(formatDuration(10800)).toBe('3:00:00');
    expect(formatDuration(-5)).toBe('--:--');

    expect(formatDistance(5000, 'metric')).toBe('5.00 km');
    expect(formatDistance(5000, 'imperial')).toBe('3.11 mi');
    expect(formatDistance(42195, 'metric', 1)).toBe('42.2 km');
  });

  it('parses diverse pace strings and rejects invalid inputs', () => {
    expect(parsePaceString('4:30')).toBe(270);
    expect(parsePaceString('04:05 /km')).toBe(245);
    expect(parsePaceString('4:15 min/km')).toBe(255);
    expect(parsePaceString("4'30\"")).toBe(270);
    expect(parsePaceString('4:15.5')).toBeCloseTo(255.5, 4);

    const parsedMile = parsePaceString('7:15/mi');
    expect(parsedMile).not.toBeNull();
    expect(secPerKmToSecPerMile(parsedMile!)).toBeCloseTo(435, 5);
    expect(formatPace(parsedMile!, 'imperial')).toBe('7:15 /mi');

    expect(parsePaceString('7:15', 'imperial')).toBeCloseTo(435 / KM_PER_MILE, 5);

    expect(parsePaceString('4:60')).toBeNull();
    expect(parsePaceString('0:00')).toBeNull();
    expect(parsePaceString('not-a-pace')).toBeNull();
    expect(parsePaceString('')).toBeNull();
  });
});

describe('pace/vdot', () => {
  it('computes accurate Jack Daniels VDOT values for benchmark race performances', () => {
    // 20:00 5K -> ~49.8 VDOT
    const vdot5k = calculateVdotFromRace(5000, 20 * 60);
    expect(vdot5k).toBeCloseTo(49.81, 1);

    // 3:00:00 Full Marathon -> ~53.5 VDOT
    const vdotFm = calculateVdotFromRace(42195, 3 * 3600);
    expect(vdotFm).toBeCloseTo(53.53, 1);

    // 40:00 10K -> ~51.9 VDOT
    const vdot10k = calculateVdotFromRace(10000, 40 * 60);
    expect(vdot10k).toBeCloseTo(51.94, 1);

    // 1:30:00 Half Marathon -> ~51.0-51.1 VDOT
    const vdotHm = calculateVdotFromRace(21097.5, 90 * 60);
    expect(vdotHm).toBeGreaterThan(50.8);
    expect(vdotHm).toBeLessThan(51.3);
  });

  it('inverts VDOT to race time with < 1 second accuracy across distances and fitness levels', () => {
    const testCases = [
      { vdot: 35, dist: 5000 },
      { vdot: 49.8, dist: 5000 },
      { vdot: 52, dist: 10000 },
      { vdot: 55, dist: 21097.5 },
      { vdot: 53.53, dist: 42195 },
      { vdot: 75, dist: 42195 },
    ];

    for (const { vdot, dist } of testCases) {
      const predictedSec = predictRaceTimeFromVdot(vdot, dist);
      const roundTripVdot = calculateVdotFromRace(dist, predictedSec);
      expect(roundTripVdot).toBeCloseTo(vdot, 4);
    }

    // Specific benchmark inversions within < 1s
    expect(Math.abs(predictRaceTimeFromVdot(calculateVdotFromRace(5000, 1200), 5000) - 1200)).toBeLessThan(0.01);
    expect(Math.abs(predictRaceTimeFromVdot(calculateVdotFromRace(42195, 10800), 42195) - 10800)).toBeLessThan(0.01);
  });

  it('maintains strict physiological pace zone ordering R < I < T < M < E < RECOVERY', () => {
    for (const vdot of [30, 40, 50, 60, 72, 85]) {
      const table = calculatePaceZonesFromVdot(vdot);
      const { R, I, T, M, E, RECOVERY } = table.zones;

      // Each range is [fast, slow] with fast <= slow
      for (const range of [R, I, T, M, E, RECOVERY]) {
        expect(range[0]).toBeLessThanOrEqual(range[1]);
      }

      // Strict non-overlapping ordering from fastest (R) to slowest (RECOVERY)
      expect(R[1]).toBeLessThan(I[0]);
      expect(I[1]).toBeLessThan(T[0]);
      expect(T[1]).toBeLessThan(M[0]);
      expect(M[1]).toBeLessThan(E[0]);
      expect(E[1]).toBeLessThan(RECOVERY[0]);
    }

    // Verify realistic VDOT 50 paces (Daniels table: T ~4:15/km, M ~4:31/km, E ~4:54-5:26/km)
    const v50 = calculatePaceZonesFromVdot(50);
    expect(v50.thresholdPaceSecPerKm).toBeGreaterThanOrEqual(253);
    expect(v50.thresholdPaceSecPerKm).toBeLessThanOrEqual(257);
    expect(v50.zones.M[0]).toBeLessThanOrEqual(271);
    expect(v50.zones.M[1]).toBeGreaterThanOrEqual(271);
    expect(v50.zones.E[0]).toBeGreaterThanOrEqual(290);
    expect(v50.zones.E[1]).toBeLessThanOrEqual(332);
  });

  it('computes ordered threshold-% pace zones and round-trips threshold <-> VDOT', () => {
    const thresholdPace = estimateThresholdPaceFromVdot(50);
    expect(thresholdPace).toBeCloseTo(255, 0);
    expect(estimateVdotFromThresholdPace(thresholdPace)).toBeCloseTo(50, 0);

    const table = calculatePaceZonesFromThreshold(255);
    const { R, I, T, M, E, RECOVERY } = table.zones;

    expect(table.thresholdPaceSecPerKm).toBe(255);
    expect(T[0]).toBeLessThanOrEqual(255);
    expect(T[1]).toBeGreaterThanOrEqual(255);
    expect(R[1]).toBeLessThan(I[0]);
    expect(I[1]).toBeLessThan(T[0]);
    expect(T[1]).toBeLessThan(M[0]);
    expect(M[1]).toBeLessThan(E[0]);
    expect(E[1]).toBeLessThan(RECOVERY[0]);
  });

  it('rejects non-positive physiological inputs', () => {
    expect(() => calculateVdotFromRace(0, 1200)).toThrow(RangeError);
    expect(() => calculateVdotFromRace(5000, -10)).toThrow(RangeError);
    expect(() => predictRaceTimeFromVdot(0, 5000)).toThrow(RangeError);
    expect(() => calculatePaceZonesFromVdot(-5)).toThrow(RangeError);
    expect(() => calculatePaceZonesFromThreshold(0)).toThrow(RangeError);
  });
});

describe('pace/gap (Minetti metabolic model)', () => {
  it('computes exact Minetti energy cost ratios and adjusts uphill faster / downhill slower', () => {
    // Flat ground: ratio = 1.0, GAP === raw pace
    expect(minettiEnergyCost(0)).toBeCloseTo(3.6, 6);
    expect(gradeCostRatio(0)).toBeCloseTo(1.0, 6);
    expect(calculateGapSecPerKm(300, 0)).toBeCloseTo(300, 6);

    // Uphill +5%: ~30.1% higher cost -> faster equivalent flat pace
    const ratioUp5 = gradeCostRatio(0.05);
    expect(ratioUp5).toBeCloseTo(1.3014, 3);
    const gapUp5 = calculateGapSecPerKm(300, 0.05);
    expect(gapUp5).toBeLessThan(300);
    expect(gapUp5).toBeCloseTo(300 / ratioUp5, 3);

    // Steep uphill +10%: ~65.8% higher cost
    expect(gradeCostRatio(0.1)).toBeCloseTo(1.6578, 3);
    expect(calculateGapSecPerKm(300, 0.1)).toBeLessThan(gapUp5);

    // Moderate downhill -5%: ~23.7% lower cost -> slower equivalent flat pace
    const ratioDown5 = gradeCostRatio(-0.05);
    expect(ratioDown5).toBeCloseTo(0.7628, 3);
    const gapDown5 = calculateGapSecPerKm(270, -0.05);
    expect(gapDown5).toBeGreaterThan(270);

    // Very steep downhill -45%: eccentric braking makes cost exceed flat running
    expect(gradeCostRatio(-0.45)).toBeGreaterThan(1.0);

    // Clamping outside [-0.45, +0.45]
    expect(gradeCostRatio(0.9)).toBeCloseTo(gradeCostRatio(0.45), 6);
    expect(gradeCostRatio(-0.9)).toBeCloseTo(gradeCostRatio(-0.45), 6);
  });

  it('computes distance-weighted average GAP across activity trackpoints', () => {
    const startTs = Date.UTC(2026, 3, 1, 7, 0, 0);

    // Flat 1km at 300 s/km
    const flatPts: TrackPoint[] = [
      { seq: 0, timestampMs: startTs, cumDistanceM: 0, elevationM: 100 },
      ...makeTrackSegment({
        startSeq: 0,
        startTimeMs: startTs,
        startDistM: 0,
        startElevM: 100,
        distanceM: 1000,
        paceSecPerKm: 300,
        stepDistM: 25,
        gradeDecimal: 0,
      }),
    ];
    expect(computeActivityAverageGap(flatPts)).toBeCloseTo(300, 2);

    // Steady +5% uphill 1km at 300 s/km
    const uphillPts: TrackPoint[] = [
      { seq: 0, timestampMs: startTs, cumDistanceM: 0, elevationM: 100 },
      ...makeTrackSegment({
        startSeq: 0,
        startTimeMs: startTs,
        startDistM: 0,
        startElevM: 100,
        distanceM: 1000,
        paceSecPerKm: 300,
        stepDistM: 25,
        gradeDecimal: 0.05,
      }),
    ];
    expect(computeActivityAverageGap(uphillPts)).toBeCloseTo(calculateGapSecPerKm(300, 0.05), 1);

    // Steady -5% downhill 1km at 270 s/km
    const downhillPts: TrackPoint[] = [
      { seq: 0, timestampMs: startTs, cumDistanceM: 0, elevationM: 200 },
      ...makeTrackSegment({
        startSeq: 0,
        startTimeMs: startTs,
        startDistM: 0,
        startElevM: 200,
        distanceM: 1000,
        paceSecPerKm: 270,
        stepDistM: 25,
        gradeDecimal: -0.05,
      }),
    ];
    expect(computeActivityAverageGap(downhillPts)).toBeCloseTo(calculateGapSecPerKm(270, -0.05), 1);

    expect(computeActivityAverageGap([])).toBeNull();
  });
});

describe('pace/expander', () => {
  const sampleWorkout: PlannedWorkout = {
    id: 'w-intervals',
    dayOfWeek: 2,
    type: 'interval',
    primary: {
      title: '2 x (3 x 400m @ I) + Override Tempo',
      steps: [
        {
          kind: 'step',
          role: 'warmup',
          label: 'Warmup',
          duration: { kind: 'distance', meters: 2000 },
          target: { paceZone: 'E' },
        },
        {
          kind: 'repeat',
          label: 'Set',
          repeats: 2,
          steps: [
            {
              kind: 'repeat',
              label: '400m Reps',
              repeats: 3,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: '400m Hard',
                  duration: { kind: 'distance', meters: 400 },
                  target: { paceZone: 'I' },
                },
                {
                  kind: 'step',
                  role: 'rest',
                  label: 'Standing Rest',
                  duration: { kind: 'time', seconds: 60 },
                },
              ],
            },
          ],
        },
        {
          kind: 'step',
          role: 'work',
          label: 'Pinned Pace Finish',
          duration: { kind: 'distance', meters: 1000 },
          target: {
            paceZone: 'E', // Must be overridden by explicit paceRangeSecPerKm
            paceRangeSecPerKm: [240, 250],
          },
        },
        {
          kind: 'step',
          role: 'cooldown',
          duration: { kind: 'distance', meters: 1000 },
          target: { paceZone: 'RECOVERY' },
        },
      ],
    },
    alternative: {
      title: 'Plan B Easy 30m',
      steps: [
        {
          kind: 'step',
          role: 'work',
          label: 'Easy Run',
          duration: { kind: 'time', seconds: 1800 },
          target: { paceZone: 'E' },
        },
      ],
    },
  };

  it('flattens nested repeat blocks, enforces override precedence, and supports A/B variants', () => {
    const zones = calculatePaceZonesFromVdot(50);
    const expanded = expandWorkout(sampleWorkout, zones);

    expect(expanded.variant).toBe('A');
    // 1 warmup + 2 sets * 3 reps * 2 steps (12) + 1 override + 1 cooldown = 15 steps
    expect(expanded.steps).toHaveLength(15);
    expect(expanded.steps.map((s) => s.index)).toEqual(
      Array.from({ length: 15 }, (_, i) => i),
    );

    // Check nested repeat context on first and last inner work steps
    const firstRep = expanded.steps[1]!;
    expect(firstRep.label).toBe('400m Hard');
    expect(firstRep.paceSource).toBe('zone');
    expect(firstRep.resolvedPaceRangeSecPerKm).toEqual(zones.zones.I);
    expect(firstRep.repeatContext).toEqual({
      iteration: 1,
      totalRepeats: 3,
      blockLabel: 'Set (1/2) · 400m Reps',
    });

    const lastRepWork = expanded.steps[11]!;
    expect(lastRepWork.repeatContext).toEqual({
      iteration: 3,
      totalRepeats: 3,
      blockLabel: 'Set (2/2) · 400m Reps',
    });

    // Standing rest contributes 0 running distance
    const firstRest = expanded.steps[2]!;
    expect(firstRest.role).toBe('rest');
    expect(firstRest.estimatedDistanceMeters).toBe(0);
    expect(firstRest.estimatedDurationSec).toBe(60);

    // Absolute pace override takes precedence over paceZone: 'E'
    const overrideStep = expanded.steps[13]!;
    expect(overrideStep.paceSource).toBe('override');
    expect(overrideStep.resolvedPaceRangeSecPerKm).toEqual([240, 250]);
    expect(overrideStep.estimatedDurationSec).toBeCloseTo(245, 2);

    // Total distance: 2000 + 6*400 (2400) + 1000 + 1000 = 6400m
    expect(expanded.totalEstimatedDistanceMeters).toBe(6400);
    expect(expanded.estimatedTss).toBeGreaterThan(20);

    // Variant B selection
    const altExpanded = expandWorkout(sampleWorkout, zones, 'B');
    expect(altExpanded.variant).toBe('B');
    expect(altExpanded.title).toBe('Plan B Easy 30m');
    expect(altExpanded.steps).toHaveLength(1);
    expect(altExpanded.totalEstimatedDurationSec).toBe(1800);

    // Open lap_button and FREE zone steps produce paceSource 'none'
    const openWorkout: PlannedWorkout = {
      id: 'w-open',
      dayOfWeek: 6,
      type: 'fartlek',
      primary: {
        title: 'Open Fartlek',
        steps: [
          {
            kind: 'step',
            role: 'warmup',
            duration: { kind: 'lap_button' },
            target: { paceZone: 'FREE' },
          },
        ],
      },
    };
    const openExpanded = expandWorkout(openWorkout, zones, 'B'); // falls back to A when no alternative
    expect(openExpanded.variant).toBe('A');
    expect(openExpanded.steps[0]!.paceSource).toBe('none');
    expect(openExpanded.steps[0]!.resolvedPaceRangeSecPerKm).toBeUndefined();
    expect(openExpanded.steps[0]!.estimatedDistanceMeters).toBe(0);
    expect(openExpanded.steps[0]!.estimatedDurationSec).toBe(0);
  });

  it('respects dynamic vs locked plan pacePolicy in expandPlanWorkouts', () => {
    const makePlan = (pacePolicy: 'dynamic' | 'locked'): OpenRunnerPlanV1 => ({
      schemaVersion: '1.0.0',
      meta: {
        title: 'Test Plan',
        startDate: '2026-04-06',
        pacePolicy,
        referenceVdot: 45,
      },
      phases: [{ id: 'p1', name: 'Base', type: 'base', startWeek: 1, endWeek: 1 }],
      weeks: [
        {
          weekNumber: 1,
          phaseId: 'p1',
          workouts: [
            {
              id: 'w-tempo',
              dayOfWeek: 3,
              type: 'threshold',
              primary: {
                title: '20m Threshold',
                steps: [
                  {
                    kind: 'step',
                    role: 'work',
                    duration: { kind: 'distance', meters: 5000 },
                    target: { paceZone: 'T' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const dynamicPlan = makePlan('dynamic');
    const lockedPlan = makePlan('locked');

    // Dynamic uses athlete's current VDOT (55), faster than referenceVdot (45)
    const dynZones = resolvePlanPaceZones(dynamicPlan, 55);
    expect(dynZones.vdot).toBeCloseTo(55, 1);

    const [dynWorkout] = expandPlanWorkouts(dynamicPlan, 55);
    const [lockedWorkout] = expandPlanWorkouts(lockedPlan, 55);

    const refZones45 = calculatePaceZonesFromVdot(45);
    const athleteZones55 = calculatePaceZonesFromVdot(55);

    expect(dynWorkout!.steps[0]!.resolvedPaceRangeSecPerKm).toEqual(athleteZones55.zones.T);
    expect(lockedWorkout!.steps[0]!.resolvedPaceRangeSecPerKm).toEqual(refZones45.zones.T);
    expect(dynWorkout!.totalEstimatedDurationSec).toBeLessThan(
      lockedWorkout!.totalEstimatedDurationSec,
    );

    // Dynamic policy also supports customThresholdPace override
    const [customThreshWorkout] = expandPlanWorkouts(dynamicPlan, 45, 240);
    expect(customThreshWorkout!.steps[0]!.resolvedPaceRangeSecPerKm).toEqual(
      calculatePaceZonesFromThreshold(240).zones.T,
    );
  });
});

describe('pr/bestEfforts', () => {
  it('defines exact official standard distances', () => {
    expect(STANDARD_DISTANCES['5K']).toBe(5000);
    expect(STANDARD_DISTANCES['10K']).toBe(10000);
    expect(STANDARD_DISTANCES.HM).toBe(21097.5);
    expect(STANDARD_DISTANCES.FM).toBe(42195);
  });

  it('finds the fastest embedded 5K inside a longer run with exact boundary interpolation', () => {
    const t0 = Date.UTC(2026, 3, 1, 6, 0, 0);
    // 1.5km warmup @ 5:30/km (330s) + 5.0km fast @ 3:54/km (234s -> 19:30) + 1.5km cooldown @ 5:30/km
    // Use 120m spacing so 5000m boundaries fall strictly inside track segments, testing interpolation!
    const seg1 = makeTrackSegment({
      startSeq: 0,
      startTimeMs: t0,
      startDistM: 0,
      distanceM: 1500,
      paceSecPerKm: 330,
      stepDistM: 125,
    });
    const last1 = seg1[seg1.length - 1]!;
    const seg2 = makeTrackSegment({
      startSeq: last1.seq,
      startTimeMs: last1.timestampMs,
      startDistM: last1.cumDistanceM,
      distanceM: 5000,
      paceSecPerKm: 234, // 5 * 234 = 1170s (19:30)
      stepDistM: 125,
    });
    const last2 = seg2[seg2.length - 1]!;
    const seg3 = makeTrackSegment({
      startSeq: last2.seq,
      startTimeMs: last2.timestampMs,
      startDistM: last2.cumDistanceM,
      distanceM: 1500,
      paceSecPerKm: 330,
      stepDistM: 125,
    });

    const track: TrackPoint[] = [
      { seq: 0, timestampMs: t0, cumDistanceM: 0, accuracyM: 4 },
      ...seg1,
      ...seg2,
      ...seg3,
    ];

    const efforts = detectBestEfforts(track);
    expect(efforts).toHaveLength(1);
    const fiveK = efforts[0]!;
    expect(fiveK.distanceCategory).toBe('5K');
    expect(fiveK.durationSec).toBeCloseTo(1170, 1);
    expect(fiveK.avgPaceSecPerKm).toBeCloseTo(234, 1);
    expect(fiveK.estimatedVdot).toBeCloseTo(calculateVdotFromRace(5000, 1170), 2);
  });

  it('strictly uses elapsed wall-clock time so paused stops NEVER create fake PRs', () => {
    const t0 = Date.UTC(2026, 3, 2, 6, 0, 0);
    // Run 2.5K fast @ 3:36/km (216 s/km -> 540s = 9:00)
    const firstHalf = makeTrackSegment({
      startSeq: 0,
      startTimeMs: t0,
      startDistM: 0,
      distanceM: 2500,
      paceSecPerKm: 216,
      stepDistM: 50,
    });
    const mid = firstHalf[firstHalf.length - 1]!;

    // Stop and pause for 5:00 (300s) with isPaused: true! Moving time pauses, elapsed time ticks.
    const pausePts: TrackPoint[] = [];
    for (let s = 1; s <= 10; s++) {
      pausePts.push({
        seq: mid.seq + s,
        timestampMs: mid.timestampMs + s * 30_000,
        cumDistanceM: mid.cumDistanceM,
        isPaused: true,
        accuracyM: 5,
      });
    }
    const afterPause = pausePts[pausePts.length - 1]!;

    // Run second 2.5K fast @ 3:36/km (540s = 9:00)
    const secondHalf = makeTrackSegment({
      startSeq: afterPause.seq,
      startTimeMs: afterPause.timestampMs,
      startDistM: afterPause.cumDistanceM,
      distanceM: 2500,
      paceSecPerKm: 216,
      stepDistM: 50,
    });

    const track: TrackPoint[] = [
      { seq: 0, timestampMs: t0, cumDistanceM: 0, accuracyM: 5 },
      ...firstHalf,
      ...pausePts,
      ...secondHalf,
    ];

    const efforts = detectBestEfforts(track);
    expect(efforts).toHaveLength(1);
    const fiveK = efforts[0]!;
    // Moving time would be 1080s (18:00), but strict elapsed time MUST be 1380s (23:00)!
    expect(fiveK.durationSec).toBeCloseTo(1380, 1);
    expect(fiveK.durationSec).toBeGreaterThan(1300);
  });

  it('guards against GPS teleport spikes and poor-accuracy points', () => {
    const t0 = Date.UTC(2026, 3, 3, 6, 0, 0);
    // Runner runs 4200m at 5:00/km (300 s/km), with a bogus +1000m teleport in 1 second at 2000m
    // Raw cumulative distance reaches 5200m, but true distance is only 4200m (< 5000m)!
    const pts: TrackPoint[] = [{ seq: 0, timestampMs: t0, cumDistanceM: 0, accuracyM: 5 }];
    let t = t0;
    let d = 0;
    for (let i = 1; i <= 420; i++) {
      t += 3000; // 3s per 10m -> 3.33 m/s (5:00/km)
      d += 10;
      if (i === 200) {
        // Inject a 1-second 1000m GPS teleport spike!
        pts.push({
          seq: pts.length,
          timestampMs: t + 1000,
          cumDistanceM: d + 1000,
          accuracyM: 5,
        });
        t += 1000;
        d += 1000;
        continue;
      }
      pts.push({
        seq: pts.length,
        timestampMs: t,
        cumDistanceM: d,
        accuracyM: 5,
      });
    }

    // Because the 1000m spike is rejected, true sanitized distance is ~4190m < 5000m -> NO fake 5K PR!
    expect(detectBestEfforts(pts)).toHaveLength(0);
  });

  it('catches right-anchored fastest segments and recovers from isolated reverting GPS outliers', () => {
    const t0 = Date.UTC(2026, 3, 5, 6, 0, 0);
    // 1. Sparse trackpoints where fast 5000m finishes EXACTLY at the final point,
    //    but starts strictly inside the first 600m segment (tests right-anchored pass).
    const rightAnchoredPts: TrackPoint[] = [
      { seq: 0, timestampMs: t0, cumDistanceM: 0, accuracyM: 5 },
      // Slow 600m segment @ 400 s/km (240s) -> 0..600m
      { seq: 1, timestampMs: t0 + 240_000, cumDistanceM: 600, accuracyM: 5 },
      // Fast 4800m segment @ 240 s/km (1152s) -> 600..5400m
      { seq: 2, timestampMs: t0 + 240_000 + 1_152_000, cumDistanceM: 5400, accuracyM: 5 },
    ];
    // Fastest 5000m ends at 5400m and starts at 400m:
    //   200m @ 400 s/km (80s) + 4800m @ 240 s/km (1152s) = 1232s!
    const efforts = detectBestEfforts(rightAnchoredPts);
    expect(efforts).toHaveLength(1);
    expect(efforts[0]!.durationSec).toBeCloseTo(1232, 1);

    // 2. Isolated reverting GPS outlier mid-run (jumps +800m then reverts to normal trajectory)
    const revertingPts: TrackPoint[] = [{ seq: 0, timestampMs: t0, cumDistanceM: 0, accuracyM: 5 }];
    for (let i = 1; i <= 500; i++) {
      if (i === 100) {
        revertingPts.push({
          seq: i,
          timestampMs: t0 + i * 2400,
          cumDistanceM: i * 10 + 800, // isolated spike that reverts on i=101
          accuracyM: 5,
        });
      } else {
        revertingPts.push({
          seq: i,
          timestampMs: t0 + i * 2400, // 2.4s per 10m -> 240 s/km (20:00 5K)
          cumDistanceM: i * 10,
          accuracyM: 5,
        });
      }
    }
    const revEfforts = detectBestEfforts(revertingPts);
    expect(revEfforts).toHaveLength(1);
    expect(revEfforts[0]!.durationSec).toBeCloseTo(1200, 1);
  });

  it('detects multiple distances (5K, 10K, HM) on a long run', () => {
    const t0 = Date.UTC(2026, 3, 4, 6, 0, 0);
    const pts: TrackPoint[] = [
      { seq: 0, timestampMs: t0, cumDistanceM: 0, accuracyM: 4 },
      ...makeTrackSegment({
        startSeq: 0,
        startTimeMs: t0,
        startDistM: 0,
        distanceM: 22000,
        paceSecPerKm: 270, // 4:30/km steady
        stepDistM: 200,
      }),
    ];

    const efforts = detectBestEfforts(pts);
    expect(efforts.map((e) => e.distanceCategory)).toEqual(['5K', '10K', 'HM']);
    expect(efforts[0]!.durationSec).toBeCloseTo(5 * 270, 1);
    expect(efforts[1]!.durationSec).toBeCloseTo(10 * 270, 1);
    expect(efforts[2]!.durationSec).toBeCloseTo(21.0975 * 270, 1);
  });

  it('evaluates new PRs and prompts Fitness Anchor updates only when VDOT improves', () => {
    const existingPrs: Partial<Record<'5K' | '10K', PersonalRecord>> = {
      '5K': {
        id: 'pr-5k',
        distanceCategory: '5K',
        distanceMeters: 5000,
        durationSec: 1260, // 21:00 (VDOT ~47.1)
        avgPaceSecPerKm: 252,
        estimatedVdot: calculateVdotFromRace(5000, 1260),
        achievedAt: '2026-01-10T07:00:00Z',
        source: 'gps_auto',
        isAllTimeBest: true,
      },
      '10K': {
        id: 'pr-10k',
        distanceCategory: '10K',
        distanceMeters: 10000,
        durationSec: 2550, // 42:30 (VDOT ~48.4)
        avgPaceSecPerKm: 255,
        estimatedVdot: calculateVdotFromRace(10000, 2550),
        achievedAt: '2026-01-15T07:00:00Z',
        source: 'manual_race',
        isAllTimeBest: true,
      },
    };

    // Case 1: New 10K PR (41:15 -> VDOT ~50.1) beats current fitness VDOT 48.8
    const fast10kVdot = calculateVdotFromRace(10000, 2475);
    const eval1 = evaluateNewPrs(
      [
        {
          distanceCategory: '10K',
          distanceMeters: 10000,
          durationSec: 2475,
          avgPaceSecPerKm: 247.5,
          estimatedVdot: fast10kVdot,
          startSeq: 0,
          endSeq: 100,
          startTimestampMs: 0,
          endTimestampMs: 2475000,
        },
      ],
      existingPrs,
      48.8,
    );
    expect(eval1.newPrs).toHaveLength(1);
    expect(eval1.shouldPromptAnchorUpdate).toBe(true);
    expect(eval1.suggestedVdot).toBeCloseTo(fast10kVdot, 1);

    // Case 2: New 5K PR (20:30 -> VDOT ~48.4), but athlete's current Fitness Anchor is already 52.0
    const eval2 = evaluateNewPrs(
      [
        {
          distanceCategory: '5K',
          distanceMeters: 5000,
          durationSec: 1230,
          avgPaceSecPerKm: 246,
          estimatedVdot: calculateVdotFromRace(5000, 1230),
          startSeq: 0,
          endSeq: 50,
          startTimestampMs: 0,
          endTimestampMs: 1230000,
        },
      ],
      existingPrs,
      52.0,
    );
    expect(eval2.newPrs).toHaveLength(1);
    expect(eval2.shouldPromptAnchorUpdate).toBe(false);
    expect(eval2.suggestedVdot).toBeNull();

    // Case 3: Slower than existing PR
    const eval3 = evaluateNewPrs(
      [
        {
          distanceCategory: '5K',
          distanceMeters: 5000,
          durationSec: 1320,
          avgPaceSecPerKm: 264,
          estimatedVdot: calculateVdotFromRace(5000, 1320),
          startSeq: 0,
          endSeq: 50,
          startTimestampMs: 0,
          endTimestampMs: 1320000,
        },
      ],
      existingPrs,
      48.8,
    );
    expect(eval3.newPrs).toHaveLength(0);
    expect(eval3.shouldPromptAnchorUpdate).toBe(false);
    expect(eval3.suggestedVdot).toBeNull();
  });
});

describe('load/trainingLoad', () => {
  it('computes exact rTSS and Banister TRIMP values', () => {
    // Defining property of rTSS: 1 hour at threshold pace === 100
    expect(computeRtss(3600, 255, 255)).toBeCloseTo(100, 6);
    expect(computeRtss(1800, 255, 255)).toBeCloseTo(50, 6);
    // Easier pace (< 100/hr) vs faster pace (> 100/hr)
    expect(computeRtss(3600, 310, 255)).toBeLessThan(100);
    expect(computeRtss(3600, 235, 255)).toBeGreaterThan(100);
    expect(computeRtss(0, 255, 255)).toBe(0);

    // Banister TRIMP: 60 min male @ avgHr 160, rest 50, max 190 -> ~136.4
    const trimpMale = computeTrimp(3600, 160, 50, 190, 'male');
    const trimpFemale = computeTrimp(3600, 160, 50, 190, 'female');
    expect(trimpMale).toBeCloseTo(136.4, 0);
    expect(trimpFemale).toBeGreaterThan(100);
    expect(computeTrimp(3600, 175, 50, 190, 'male')).toBeGreaterThan(trimpMale);
    expect(computeTrimp(3600, 50, 50, 190, 'male')).toBe(0);
  });

  it('aggregates weekly compliance, volume caps, and training loads', () => {
    const week: PlanWeek = {
      weekNumber: 3,
      phaseId: 'build',
      targetDistanceMeters: 50000,
      maxDistanceMeters: 55000,
      targetTss: 320,
      workouts: [
        {
          id: 'w1',
          dayOfWeek: 1,
          type: 'easy',
          estimatedTss: 60,
          primary: { title: 'Easy 10K', estimatedDistanceMeters: 10000, steps: [] },
        },
        {
          id: 'w2',
          dayOfWeek: 3,
          type: 'threshold',
          estimatedTss: 90,
          status: 'completed',
          primary: { title: 'Tempo 12K', estimatedDistanceMeters: 12000, steps: [] },
        },
        {
          id: 'w3',
          dayOfWeek: 5,
          type: 'rest',
          primary: { title: 'Rest Day', steps: [] },
        },
        {
          id: 'w4',
          dayOfWeek: 7,
          type: 'long',
          estimatedTss: 150,
          status: 'skipped',
          primary: { title: 'Long 20K', estimatedDistanceMeters: 20000, steps: [] },
        },
      ],
    };

    const activities: ActivityRecord[] = [
      {
        id: 'act-1',
        plannedWorkoutId: 'w1',
        source: 'phone_gps',
        startedAt: '2026-04-06T07:00:00Z',
        endedAt: '2026-04-06T07:55:00Z',
        elapsedSec: 3300,
        movingSec: 3250,
        distanceMeters: 10500,
        avgPaceSecPerKm: 310,
        elevationGainMeters: 80,
        elevationLossMeters: 80,
        computedRtss: 62,
        computedTrimp: 74, // preferred primary load
        laps: [],
      },
      {
        id: 'act-2',
        plannedWorkoutId: 'w2',
        source: 'phone_gps',
        startedAt: '2026-04-08T07:00:00Z',
        endedAt: '2026-04-08T07:55:00Z',
        elapsedSec: 3300,
        movingSec: 3300,
        distanceMeters: 12500,
        avgPaceSecPerKm: 264,
        elevationGainMeters: 45,
        elevationLossMeters: 45,
        computedRtss: 88,
        laps: [],
      },
    ];

    const summary = computeWeeklySummary(week, activities);
    expect(summary.plannedWorkoutsCount).toBe(3); // excludes 'rest'
    expect(summary.completedWorkoutsCount).toBe(2); // w1 via activity link, w2 via status/link
    expect(summary.skippedWorkoutsCount).toBe(1);
    expect(summary.workoutCompliancePct).toBeCloseTo(66.7, 1);
    expect(summary.actualDistanceMeters).toBe(23000);
    expect(summary.volumeCompletionPct).toBeCloseTo(46.0, 1);
    expect(summary.exceedsVolumeCap).toBe(false);
    expect(summary.actualLoad).toBeCloseTo(74 + 88, 1);
    expect(summary.actualRtss).toBeCloseTo(62 + 88, 1);
    expect(summary.actualTrimp).toBeCloseTo(74, 1);
    expect(summary.totalElevationGainMeters).toBe(125);

    // Volume cap exceeded check
    const cappedWeek: PlanWeek = { ...week, maxDistanceMeters: 20000 };
    expect(computeWeeklySummary(cappedWeek, activities).exceedsVolumeCap).toBe(true);
  });
});

describe('load/fitnessCurve', () => {
  it('models Banister CTL (42d) / ATL (7d) spike, decay, and exact TSB = prevCTL - prevATL', () => {
    // Build 14 days of steady 100 TSS, then 1 big 220 TSS spike day, then 10 rest days (taper)
    const entries: Array<{ date: string; dailyLoad: number; distanceMeters: number }> = [];
    const startMs = Date.UTC(2026, 2, 1); // 2026-03-01 (crosses US DST to prove UTC safety)
    const msPerDay = 86_400_000;
    const fmt = (idx: number): string => new Date(startMs + idx * msPerDay).toISOString().slice(0, 10);

    for (let d = 0; d < 14; d++) {
      entries.push({ date: fmt(d), dailyLoad: 100, distanceMeters: 12000 });
    }
    // Day 14: Big race/long-run load spike
    entries.push({ date: fmt(14), dailyLoad: 220, distanceMeters: 30000 });
    // Days 15..27: Taper / Rest (0 load)

    const curve = computeFitnessCurve(entries, fmt(0), fmt(27));
    expect(curve).toHaveLength(28);

    // Day 0 starts from 0 -> TSB = 0
    expect(curve[0]!.tsb).toBe(0);
    expect(curve[0]!.atl).toBeGreaterThan(curve[0]!.ctl);

    // Exact algebraic invariant TSB[i] === CTL[i-1] - ATL[i-1] on every day
    for (let i = 1; i < curve.length; i++) {
      const prev = curve[i - 1]!;
      const curr = curve[i]!;
      expect(curr.tsb).toBeCloseTo(prev.ctl - prev.atl, 10);
    }

    // After the Day 14 spike (220 TSS), Day 15 TSB drops sharply negative (fatigue)
    const dayBeforeSpike = curve[14]!;
    const dayAfterSpike = curve[15]!;
    expect(dayAfterSpike.tsb).toBeLessThan(dayBeforeSpike.tsb);
    expect(dayAfterSpike.tsb).toBeLessThan(-30);

    // During the rest/taper (days 15..27), ATL decays far faster than CTL
    const after7RestDays = curve[21]!;
    const spikeEnd = curve[14]!;
    expect(after7RestDays.atl / spikeEnd.atl).toBeCloseTo(Math.exp(-7 / 7), 4);
    expect(after7RestDays.ctl / spikeEnd.ctl).toBeCloseTo(Math.exp(-7 / 42), 4);

    // After sufficient taper (day 27), athlete rebounds into positive Form (TSB > 0)
    expect(curve[27]!.tsb).toBeGreaterThan(0);
  });

  it('converges toward steady-state daily load with TSB approaching zero', () => {
    const startMs = Date.UTC(2026, 0, 1);
    const msPerDay = 86_400_000;
    const fmt = (idx: number): string => new Date(startMs + idx * msPerDay).toISOString().slice(0, 10);

    const entries = Array.from({ length: 300 }, (_, d) => ({
      date: fmt(d),
      dailyLoad: 80,
      distanceMeters: 10000,
    }));

    const curve = computeFitnessCurve(entries, fmt(0), fmt(299));
    const last = curve[curve.length - 1]!;
    expect(last.ctl).toBeCloseTo(80 * (1 - Math.exp(-300 / 42)), 6);
    expect(last.ctl).toBeCloseTo(80, 0);
    expect(last.atl).toBeCloseTo(80, 2);
    expect(Math.abs(last.tsb)).toBeLessThan(0.1);
  });

  it('aggregates multiple same-day activities and warms up from pre-startDate history', () => {
    const activities = [
      { startedAt: '2026-01-01T07:00:00Z', computedRtss: 60, distanceMeters: 8000 },
      { startedAt: '2026-01-01T18:00:00Z', computedRtss: 40, distanceMeters: 6000 },
      { startedAt: '2026-01-02T07:00:00Z', computedTrimp: 90, distanceMeters: 10000 },
    ];

    const full = computeFitnessCurve(activities, '2026-01-01', '2026-01-03');
    expect(full[0]!.dailyLoad).toBe(100);
    expect(full[0]!.totalDistanceMeters).toBe(14000);

    // Requesting only 2026-01-02..2026-01-03 still warms up from 2026-01-01 identically
    const sliced = computeFitnessCurve(activities, '2026-01-02', '2026-01-03');
    expect(sliced).toHaveLength(2);
    expect(sliced[0]!.ctl).toBeCloseTo(full[1]!.ctl, 10);
    expect(sliced[0]!.atl).toBeCloseTo(full[1]!.atl, 10);
    expect(sliced[0]!.tsb).toBeCloseTo(full[1]!.tsb, 10);
  });
});

describe('pace/racePredictor (Coyle 1984, Mujika 2000, Vickers 2016, Emig 2020)', () => {
  it('reproduces Coyle (1984) & Zheng (2022) two-compartment VO2max detraining curve', () => {
    expect(computeDetrainingDecayFraction(0)).toBe(0);
    // ~3.5-4.5% at 7 idle days (2 weeks total incl. 7d grace)
    expect(computeDetrainingDecayFraction(7)).toBeGreaterThan(0.03);
    expect(computeDetrainingDecayFraction(7)).toBeLessThan(0.05);
    // ~6-8% at 14-21 idle days (3-4 weeks total)
    expect(computeDetrainingDecayFraction(14)).toBeGreaterThan(0.055);
    expect(computeDetrainingDecayFraction(14)).toBeLessThan(0.08);
    // ~12-15% at 56-84 idle days, plateauing <= 20% even after a year
    expect(computeDetrainingDecayFraction(77)).toBeGreaterThan(0.125);
    expect(computeDetrainingDecayFraction(77)).toBeLessThan(0.16);
    expect(computeDetrainingDecayFraction(365)).toBeLessThanOrEqual(0.2);
  });

  it('decays old PR VDOT when unmaintained, but preserves VDOT when actively training', () => {
    const oldPr: PersonalRecord = {
      id: 'pr-5k-old',
      distanceCategory: '5K',
      distanceMeters: 5000,
      durationSec: 1200, // 20:00 -> VDOT ~49.8
      avgPaceSecPerKm: 240,
      estimatedVdot: calculateVdotFromRace(5000, 1200),
      achievedAt: '2026-09-01T08:00:00.000Z', // 90 days before ref date
      source: 'manual_race',
      isAllTimeBest: true,
    };

    // Case A: Zero runs in last 90 days -> significant detraining (~13-15%)
    const detrained = estimateRealisticFitnessAndRaces({
      prs: [oldPr],
      activities: [],
      anchorVdot: 49.8,
      referenceDateIso: '2026-11-30',
    });
    expect(detrained.detrainingPct).toBeGreaterThan(11);
    expect(detrained.detrainingPct).toBeLessThan(17);
    expect(detrained.effectiveVdot).toBeLessThan(44.5);
    expect(detrained.predictions['5K'].predictedSec).toBeGreaterThan(1310);

    // Case B: Consistent 4x/week training (~48 km/wk) with tempo work -> preserves VDOT!
    const refMs = Date.parse('2026-11-30T12:00:00.000Z');
    const steadyRuns: ActivityRecord[] = [];
    for (let d = 1; d <= 42; d += 2) {
      const dtIso = new Date(refMs - d * 86_400_000).toISOString();
      const isTempo = d % 6 === 1;
      steadyRuns.push({
        id: `run-${d}`,
        source: 'phone_gps',
        title: isTempo ? 'Tempo' : 'Easy',
        startedAt: dtIso,
        endedAt: dtIso,
        elapsedSec: isTempo ? 2700 : 3000,
        movingSec: isTempo ? 2700 : 3000,
        distanceMeters: isTempo ? 10000 : 9500,
        avgPaceSecPerKm: isTempo ? 270 : 315,
        rpe: isTempo ? 7 : 4,
        elevationGainMeters: 40,
        elevationLossMeters: 40,
        laps: [],
      });
    }

    const maintained = estimateRealisticFitnessAndRaces({
      prs: [oldPr],
      activities: steadyRuns,
      anchorVdot: 49.8,
      referenceDateIso: '2026-11-30',
    });
    expect(maintained.maintenanceScorePct).toBeGreaterThanOrEqual(85);
    expect(maintained.detrainingPct).toBeLessThan(2.5);
    expect(maintained.effectiveVdot).toBeGreaterThan(48.5);
  });

  it('adjusts HM/FM realistically using Vickers-Vertosick mileage & Emig-Peltonen personal exponent', () => {
    const pr5k: PersonalRecord = {
      id: 'pr-5k',
      distanceCategory: '5K',
      distanceMeters: 5000,
      durationSec: 1457, // 24:17 -> VDOT 39.8
      avgPaceSecPerKm: 291,
      estimatedVdot: calculateVdotFromRace(5000, 1457),
      achievedAt: '2026-12-15T08:00:00.000Z',
      source: 'manual_training',
      isAllTimeBest: true,
    };
    const pr10k: PersonalRecord = {
      id: 'pr-10k',
      distanceCategory: '10K',
      distanceMeters: 10000,
      durationSec: 3191, // 53:11 -> empirical k = 1.131
      avgPaceSecPerKm: 319,
      estimatedVdot: calculateVdotFromRace(10000, 3191),
      achievedAt: '2026-12-20T08:00:00.000Z',
      source: 'manual_training',
      isAllTimeBest: true,
    };

    const refMs = Date.parse('2026-12-29T12:00:00.000Z');
    const makeRuns = (count: number, distM: number): ActivityRecord[] =>
      Array.from({ length: count }, (_, idx) => {
        const dtIso = new Date(refMs - (idx * 2 + 1) * 86_400_000).toISOString();
        return {
          id: `r-${distM}-${idx}`,
          source: 'phone_gps',
          title: 'Run',
          startedAt: dtIso,
          endedAt: dtIso,
          elapsedSec: Math.round((distM / 1000) * 365),
          movingSec: Math.round((distM / 1000) * 365),
          distanceMeters: distM,
          avgPaceSecPerKm: 365,
          elevationGainMeters: 30,
          elevationLossMeters: 30,
          laps: [],
        };
      });

    // Low-volume recreational runner (~25 km/wk, longest 8 km)
    const lowVol = estimateRealisticFitnessAndRaces({
      prs: [pr5k, pr10k],
      activities: makeRuns(18, 8000),
      anchorVdot: 39.8,
      referenceDateIso: '2026-12-29',
    });

    // High-volume marathon-trained runner with same PRs (~75 km/wk, longest 30 km)
    const highVolRuns = makeRuns(18, 22000);
    highVolRuns[0]!.distanceMeters = 30000;
    const highVol = estimateRealisticFitnessAndRaces({
      prs: [pr5k, pr10k],
      activities: highVolRuns,
      anchorVdot: 39.8,
      referenceDateIso: '2026-12-29',
    });

    // Pure Daniels FM for VDOT 39.8 is ~3:49 (~13740s), far too optimistic for a 25 km/wk runner!
    expect(lowVol.predictions.FM.predictedSec).toBeGreaterThan(lowVol.predictions.FM.danielsTheoreticalSec + 900);
    // Higher weekly volume & 30km long runs meaningfully improve marathon readiness & finish time
    expect(highVol.predictions.FM.predictedSec).toBeLessThan(lowVol.predictions.FM.predictedSec - 600);
    expect(lowVol.predictions.FM.readiness).toBe('undertrained');
    expect(highVol.predictions.FM.readiness).toBe('ready');

    // Strictly slower pace across 5K < 10K < HM < FM
    expect(lowVol.predictions['5K'].predictedPaceSecPerKm).toBeLessThan(
      lowVol.predictions['10K'].predictedPaceSecPerKm,
    );
    expect(lowVol.predictions['10K'].predictedPaceSecPerKm).toBeLessThan(
      lowVol.predictions.HM.predictedPaceSecPerKm,
    );
    expect(lowVol.predictions.HM.predictedPaceSecPerKm).toBeLessThan(
      lowVol.predictions.FM.predictedPaceSecPerKm,
    );
  });
});

describe('pr/progression', () => {
  const makePr = (
    id: string,
    distanceCategory: PersonalRecord['distanceCategory'],
    durationSec: number,
    achievedAt: string,
    estimatedVdot: number,
  ): PersonalRecord => {
    const distanceMeters = STANDARD_DISTANCES[distanceCategory];
    return {
      id,
      distanceCategory,
      distanceMeters,
      durationSec,
      avgPaceSecPerKm: Math.round(durationSec / (distanceMeters / 1000)),
      estimatedVdot,
      achievedAt,
      source: 'manual_race',
      isAllTimeBest: false,
    };
  };

  it('computes multi-record progression deltas, totals, and newest-first ordering', () => {
    const prs: PersonalRecord[] = [
      makePr('p3', '5K', 1245, '2026-12-20T08:00:00.000Z', 47.4),
      makePr('p1', '5K', 1350, '2026-09-01T08:00:00.000Z', 43.0),
      makePr('p2', '5K', 1290, '2026-10-15T08:00:00.000Z', 45.4),
      makePr('other', '10K', 2700, '2026-11-01T08:00:00.000Z', 45.1),
    ];

    const prog = computePrProgression(prs, '5K');
    expect(prog.recordCount).toBe(3);
    expect(prog.best?.id).toBe('p3');
    expect(prog.earliest?.id).toBe('p1');
    expect(prog.latest?.id).toBe('p3');
    expect(prog.totalImprovementSec).toBe(105);
    expect(prog.totalSpanDays).toBe(110); // Sep 1 -> Dec 20 (30 + 31 + 30 + 19)
    expect(prog.totalPaceImprovementSecPerKm).toBe(270 - 249);
    expect(prog.totalVdotGain).toBe(4.4);

    // Chronological order (oldest -> newest)
    expect(prog.chronological.map((e) => e.pr.id)).toEqual(['p1', 'p2', 'p3']);
    expect(prog.chronological[0]?.daysSincePrevious).toBeNull();
    expect(prog.chronological[0]?.improvementSec).toBeNull();
    expect(prog.chronological[0]?.wasNewBestAtTime).toBe(true);

    expect(prog.chronological[1]?.chronologicalRank).toBe(2);
    expect(prog.chronological[1]?.daysSincePrevious).toBe(44); // Sep 1 -> Oct 15
    expect(prog.chronological[1]?.improvementSec).toBe(60);
    expect(prog.chronological[1]?.paceImprovementSecPerKm).toBe(12);
    expect(prog.chronological[1]?.vdotDelta).toBe(2.4);
    expect(prog.chronological[1]?.wasNewBestAtTime).toBe(true);

    expect(prog.chronological[2]?.chronologicalRank).toBe(3);
    expect(prog.chronological[2]?.daysSincePrevious).toBe(66); // Oct 15 -> Dec 20
    expect(prog.chronological[2]?.improvementSec).toBe(45);
    expect(prog.chronological[2]?.wasNewBestAtTime).toBe(true);

    // Entries order (newest -> oldest)
    expect(prog.entries.map((e) => e.pr.id)).toEqual(['p3', 'p2', 'p1']);
  });

  it('handles single record, empty category, non-monotonic slower entry, and same-day tie-breaking', () => {
    const empty = computePrProgression([], 'FM');
    expect(empty.recordCount).toBe(0);
    expect(empty.best).toBeNull();
    expect(empty.entries).toEqual([]);
    expect(empty.chronological).toEqual([]);

    const single = computePrProgression(
      [makePr('s1', '10K', 2700, '2026-10-01T08:00:00.000Z', 45.0)],
      '10K',
    );
    expect(single.recordCount).toBe(1);
    expect(single.totalImprovementSec).toBe(0);
    expect(single.totalSpanDays).toBe(0);
    expect(single.entries[0]?.daysSincePrevious).toBeNull();
    expect(single.entries[0]?.wasNewBestAtTime).toBe(true);

    const nonMono = computePrProgression(
      [
        makePr('m1', '5K', 1300, '2026-10-01T08:00:00.000Z', 45.0),
        makePr('m2', '5K', 1340, '2026-11-01T08:00:00.000Z', 43.4),
      ],
      '5K',
    );
    expect(nonMono.best?.id).toBe('m1');
    expect(nonMono.totalImprovementSec).toBe(0);
    expect(nonMono.totalSpanDays).toBe(31);
    expect(nonMono.chronological[1]?.improvementSec).toBe(-40);
    expect(nonMono.chronological[1]?.wasNewBestAtTime).toBe(false);

    // Same-day tie-break: slower first, faster second
    const sameDay = computePrProgression(
      [
        makePr('d-fast', '5K', 1200, '2026-12-01T08:00:00.000Z', 49.5),
        makePr('d-slow', '5K', 1260, '2026-12-01T08:00:00.000Z', 46.7),
      ],
      '5K',
    );
    expect(sameDay.chronological.map((e) => e.pr.id)).toEqual(['d-slow', 'd-fast']);
    expect(sameDay.chronological[1]?.daysSincePrevious).toBe(0);
    expect(sameDay.chronological[1]?.improvementSec).toBe(60);

    expect(formatPrDeltaSec(18)).toBe('18s');
    expect(formatPrDeltaSec(84)).toBe('1:24');
    expect(formatPrDeltaSec(3725)).toBe('1:02:05');
  });
});
