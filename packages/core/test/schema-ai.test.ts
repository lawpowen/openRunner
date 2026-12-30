import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type {
  AthleteContextSnapshot,
  OpenRunnerPatchV1,
  OpenRunnerPlanV1,
  PlannedWorkout,
} from '../src/types';
import {
  MacroOutlineSchema,
  OpenRunnerPlanV1Schema,
  computeWorkoutDate,
  normalizePlanDates,
  type MacroOutline,
} from '../src/schema/plan.schema';
import { OpenRunnerPatchV1Schema } from '../src/schema/patch.schema';
import {
  extractPlanShoeSpecs,
  parseAndRepairMacroOutlineJson,
  parseAndRepairPatchJson,
  parseAndRepairPlanJson,
} from '../src/schema/validator';
import { previewPlanPatch } from '../src/ai/patchApplier';
import {
  buildAutoRepairPrompt,
  buildCoachChatSystemPrompt,
  buildConversationalPatchPrompt,
  buildExternalCopyPastePrompt,
  buildExtractPlanFromTablePrompt,
  buildStage1MacroPrompt,
  buildStage2WeeksPrompt,
  summarizePlanForPatch,
} from '../src/ai/promptBuilder';
import {
  buildAlternatingLlmMessages,
  classifyCoachChatIntent,
  stripLlmThinkingTags,
} from '../src/ai/chatUtils';
import {
  OPENRUNNER_AGENT_TOOLS,
  formatToolsForGemini,
} from '../src/ai/agentTools';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '../../..');

function makeSamplePlan(): OpenRunnerPlanV1 {
  return {
    schemaVersion: '1.0.0',
    meta: {
      title: '12-Week Half Marathon Plan',
      description: 'Test training plan',
      author: 'AI Coach',
      startDate: '2027-01-04', // Monday
      goalRace: {
        name: 'Spring City Half Marathon',
        date: '2027-03-28',
        distanceMeters: 21097.5,
        targetTimeSec: 5670,
      },
      paceSystem: 'vdot',
      pacePolicy: 'dynamic',
      referenceVdot: 48.5,
      tags: ['half-marathon', 'vdot'],
    },
    phases: [
      {
        id: 'base',
        name: 'Aerobic Base',
        type: 'base',
        startWeek: 1,
        endWeek: 4,
        focus: 'Aerobic durability',
      },
      {
        id: 'build',
        name: 'Threshold Build',
        type: 'build',
        startWeek: 5,
        endWeek: 9,
        focus: 'Intervals and tempo',
      },
    ],
    weeks: [
      {
        weekNumber: 1,
        phaseId: 'base',
        targetDistanceMeters: 40000,
        maxDistanceMeters: 44000,
        targetTss: 260,
        notes: 'Ease into base volume',
        workouts: [
          {
            id: 'w01_d2',
            dayOfWeek: 2,
            type: 'easy',
            estimatedTss: 45,
            primary: {
              title: '8K Easy Run',
              surface: 'road',
              estimatedDistanceMeters: 8000,
              estimatedDurationSec: 2640,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: 'Easy Aerobic',
                  duration: { kind: 'distance', meters: 8000 },
                  target: { paceZone: 'E', hrZone: 'Z2', rpeRange: [3, 4] },
                },
              ],
            },
          },
          {
            id: 'w01_d4',
            dayOfWeek: 4,
            type: 'interval',
            estimatedTss: 75,
            primary: {
              title: '5 x 1000m Track Intervals',
              surface: 'track',
              estimatedDistanceMeters: 11000,
              estimatedDurationSec: 3400,
              steps: [
                {
                  kind: 'step',
                  role: 'warmup',
                  duration: { kind: 'distance', meters: 2000 },
                  target: { paceZone: 'E' },
                },
                {
                  kind: 'repeat',
                  label: 'VO2 Set',
                  repeats: 5,
                  steps: [
                    {
                      kind: 'step',
                      role: 'work',
                      label: '1K Interval',
                      duration: { kind: 'distance', meters: 1000 },
                      target: { paceZone: 'I', hrZone: 'Z4', rpeRange: [8, 9] },
                    },
                    {
                      kind: 'step',
                      role: 'recovery',
                      label: '90s Jog',
                      duration: { kind: 'time', seconds: 90 },
                      target: { paceZone: 'RECOVERY' },
                    },
                  ],
                },
                {
                  kind: 'step',
                  role: 'cooldown',
                  duration: { kind: 'lap_button' },
                  target: { paceZone: 'FREE' },
                },
              ],
            },
            alternative: {
              title: 'Plan B: Treadmill 5 x 4 min @ T',
              surface: 'treadmill',
              estimatedDurationSec: 3000,
              steps: [
                {
                  kind: 'step',
                  role: 'warmup',
                  duration: { kind: 'time', seconds: 600 },
                  target: { paceZone: 'E' },
                },
                {
                  kind: 'repeat',
                  repeats: 5,
                  steps: [
                    {
                      kind: 'step',
                      role: 'work',
                      duration: { kind: 'time', seconds: 240 },
                      target: { paceZone: 'T' },
                    },
                    {
                      kind: 'step',
                      role: 'recovery',
                      duration: { kind: 'time', seconds: 60 },
                      target: { paceZone: 'RECOVERY' },
                    },
                  ],
                },
                {
                  kind: 'step',
                  role: 'cooldown',
                  duration: { kind: 'time', seconds: 600 },
                  target: { paceZone: 'E' },
                },
              ],
            },
          },
          {
            id: 'w01_d7',
            dayOfWeek: 7,
            type: 'long',
            estimatedTss: 100,
            primary: {
              title: '16K Long Run w/ 4K HM Pace',
              surface: 'road',
              estimatedDistanceMeters: 16000,
              estimatedDurationSec: 5100,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  duration: { kind: 'distance', meters: 12000 },
                  target: { paceZone: 'E' },
                },
                {
                  kind: 'step',
                  role: 'work',
                  duration: { kind: 'distance', meters: 4000 },
                  target: {
                    paceZone: 'M',
                    paceRangeSecPerKm: [266, 272],
                    hrZone: 'Z3',
                  },
                },
              ],
            },
          },
        ],
      },
      {
        weekNumber: 2,
        phaseId: 'base',
        targetDistanceMeters: 44000,
        maxDistanceMeters: 48000,
        targetTss: 285,
        workouts: [
          {
            id: 'w02_d2',
            dayOfWeek: 2,
            type: 'easy',
            estimatedTss: 50,
            primary: {
              title: '9K Easy Run',
              estimatedDistanceMeters: 9000,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  duration: { kind: 'distance', meters: 9000 },
                  target: { paceZone: 'E' },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function makeAthleteContext(
  unitSystem: 'metric' | 'imperial' = 'metric',
): AthleteContextSnapshot {
  return {
    profile: {
      id: 'ath_1',
      displayName: 'Alex Runner',
      unitSystem,
      locale: 'en',
      fitnessVdot: 48.5,
      thresholdPaceSecPerKm: 264,
      maxHr: 190,
      restingHr: 50,
      allowOsAiDirectWrite: false,
      updatedAt: '2026-12-28T00:00:00Z',
    },
    paceZones: {
      vdot: 48.5,
      thresholdPaceSecPerKm: 264,
      zones: {
        RECOVERY: [350, 385],
        E: [315, 345],
        M: [275, 285],
        T: [258, 268],
        I: [236, 244],
        R: [218, 226],
      },
    },
    allTimePrs: {
      '5K': {
        id: 'pr_5k',
        distanceCategory: '5K',
        distanceMeters: 5000,
        durationSec: 1215, // 20:15
        avgPaceSecPerKm: 243,
        estimatedVdot: 49.0,
        achievedAt: '2026-10-12T08:00:00Z',
        source: 'manual_race',
        raceName: 'Autumn 5K',
        isAllTimeBest: true,
      },
      '10K': {
        id: 'pr_10k',
        distanceCategory: '10K',
        distanceMeters: 10000,
        durationSec: 2540, // 42:20
        avgPaceSecPerKm: 254,
        estimatedVdot: 48.6,
        achievedAt: '2026-11-01T08:00:00Z',
        source: 'gps_auto',
        isAllTimeBest: true,
      },
      HM: {
        id: 'pr_hm',
        distanceCategory: 'HM',
        distanceMeters: 21097.5,
        durationSec: 5820, // 1:37:00
        avgPaceSecPerKm: 276,
        estimatedVdot: 47.2,
        achievedAt: '2026-04-19T08:00:00Z',
        source: 'manual_race',
        raceName: 'Harbor Half',
        isAllTimeBest: true,
      },
    },
    latestFitness: {
      date: '2026-12-28',
      totalDistanceMeters: 12000,
      dailyLoad: 68,
      ctl: 54.2,
      atl: 66.8,
      tsb: -12.6,
    },
    recentWeeklyKm: 48.5,
    recentActivitiesSummary: [
      {
        date: '2026-12-26',
        title: 'Saturday Threshold Cruise',
        distanceMeters: 11200,
        avgPaceSecPerKm: 274,
        avgHr: 168,
        rpe: 8,
        load: 82,
      },
      {
        date: '2026-12-28',
        title: 'Easy Aerobic Flush',
        distanceMeters: 8000,
        avgPaceSecPerKm: 332,
        avgHr: 142,
        rpe: 4,
        load: 42,
      },
    ],
  };
}

describe('Plan & Patch Zod Schemas + Date Normalization', () => {
  it('validates a complete OpenRunnerPlanV1 with nested repeats and lap_button', () => {
    const plan = makeSamplePlan();
    const result = OpenRunnerPlanV1Schema.safeParse(plan);
    expect(result.success).toBe(true);
  });

  it('validates deeply nested repeat blocks (pyramid/sets of sets)', () => {
    const plan = makeSamplePlan();
    plan.weeks[0]!.workouts[1]!.primary.steps = [
      {
        kind: 'repeat',
        label: '2 Sets',
        repeats: 2,
        steps: [
          {
            kind: 'repeat',
            label: '4 x 400m',
            repeats: 4,
            steps: [
              {
                kind: 'step',
                role: 'work',
                duration: { kind: 'distance', meters: 400 },
                target: { paceZone: 'R' },
              },
              {
                kind: 'step',
                role: 'recovery',
                duration: { kind: 'time', seconds: 60 },
                target: { paceZone: 'RECOVERY' },
              },
            ],
          },
          {
            kind: 'step',
            role: 'rest',
            duration: { kind: 'time', seconds: 180 },
            target: { paceZone: 'RECOVERY' },
          },
        ],
      },
    ];
    expect(OpenRunnerPlanV1Schema.safeParse(plan).success).toBe(true);
  });

  it('fills missing workout dates via normalizePlanDates without mutating input', () => {
    const plan = makeSamplePlan();
    // Explicitly pin one date to verify explicit dates are preserved
    plan.weeks[0]!.workouts[2]!.date = '2027-01-11';

    const normalized = normalizePlanDates(plan);

    // Input remains untouched
    expect(plan.weeks[0]!.workouts[0]!.date).toBeUndefined();
    expect(plan.weeks[0]!.workouts[1]!.date).toBeUndefined();

    // Missing dates filled from Monday 2027-01-04 + weekNumber + dayOfWeek
    expect(normalized.weeks[0]!.workouts[0]!.date).toBe('2027-01-05'); // W1 Tue
    expect(normalized.weeks[0]!.workouts[1]!.date).toBe('2027-01-07'); // W1 Thu
    expect(normalized.weeks[0]!.workouts[2]!.date).toBe('2027-01-11'); // Explicit preserved
    expect(normalized.weeks[1]!.workouts[0]!.date).toBe('2027-01-12'); // W2 Tue

    // Week 12 Sunday matches Spring City Half Marathon date 2027-03-28
    expect(computeWorkoutDate('2027-01-04', 12, 7)).toBe('2027-03-28');
  });

  it('aligns non-Monday startDate cleanly to ISO week Monday', () => {
    // 2027-01-06 is Wednesday; Monday of that week is 2027-01-04
    expect(computeWorkoutDate('2027-01-06', 1, 1)).toBe('2027-01-04');
    expect(computeWorkoutDate('2027-01-06', 1, 3)).toBe('2027-01-06');
    expect(computeWorkoutDate('2027-01-06', 1, 7)).toBe('2027-01-10');
  });

  it('validates MacroOutlineSchema for Stage-1 generation and rejects unknown phaseId', () => {
    const validOutline: MacroOutline = {
      schemaVersion: '1.0.0',
      meta: {
        title: '12-Week HM Macro',
        startDate: '2027-01-04',
        paceSystem: 'vdot',
        pacePolicy: 'dynamic',
        referenceVdot: 48.5,
      },
      phases: [
        { id: 'base', name: 'Base', type: 'base', startWeek: 1, endWeek: 4 },
        { id: 'taper', name: 'Taper', type: 'taper', startWeek: 11, endWeek: 12 },
      ],
      weekOutlines: [
        {
          weekNumber: 1,
          phaseId: 'base',
          targetDistanceMeters: 42000,
          maxDistanceMeters: 46000,
          targetTss: 260,
          keySessionsSummary: '20 min tempo + 12K easy long run',
        },
      ],
    };
    expect(MacroOutlineSchema.safeParse(validOutline).success).toBe(true);

    const badOutline = {
      ...validOutline,
      weekOutlines: [{ ...validOutline.weekOutlines[0]!, phaseId: 'missing' }],
    };
    expect(MacroOutlineSchema.safeParse(badOutline).success).toBe(false);
  });

  it('validates OpenRunnerPatchV1Schema across all 5 operation types', () => {
    const replacement: PlannedWorkout = {
      id: 'w01_d4_easy',
      dayOfWeek: 4,
      type: 'recovery',
      primary: {
        title: '30 min Recovery Jog',
        steps: [
          {
            kind: 'step',
            role: 'work',
            duration: { kind: 'time', seconds: 1800 },
            target: { paceZone: 'RECOVERY' },
          },
        ],
      },
    };

    const patch: OpenRunnerPatchV1 = {
      schemaVersion: '1.0.0',
      planId: 'plan_hm_1',
      rationale: 'Adjusting for travel and mild fatigue',
      operations: [
        { op: 'reschedule', workoutId: 'w01_d2', newDate: '2027-01-06' },
        { op: 'swap_variant', workoutId: 'w01_d4', variant: 'B' },
        { op: 'scale_week_volume', weekNumber: 1, scaleFactor: 0.8 },
        { op: 'replace_workout', workoutId: 'w02_d2', replacement },
        { op: 'set_status', workoutId: 'w01_d7', status: 'skipped' },
      ],
    };

    expect(OpenRunnerPatchV1Schema.safeParse(patch).success).toBe(true);
  });
});

describe('parseAndRepairPlanJson & parseAndRepairPatchJson', () => {
  it('parses valid plan JSON cleanly with zero warnings', () => {
    const raw = JSON.stringify(makeSamplePlan(), null, 2);
    const res = parseAndRepairPlanJson(raw);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.warnings).toEqual([]);
      expect(res.data.weeks[0]!.workouts[0]!.date).toBe('2027-01-05');
    }
  });

  it('strips markdown fences, prose, comments, trailing commas, and repairs "4:30" pace strings', () => {
    const rawWithQuirks = `
Here is your personalized training plan!

\`\`\`json
{
  "schemaVersion": "1.0.0",
  "meta": {
    "title": "Fenced Plan with https://openrunner.dev/link, trailing comma",
    "startDate": "2027-01-04",
    "referenceVdot": 48.5, // inline comment
  },
  "phases": [
    /* block comment */
    { "id": "base", "name": "Base", "type": "base", "startWeek": 1, "endWeek": 4, },
  ],
  "weeks": [
    {
      "weekNumber": 1,
      "phaseId": "base",
      "workouts": [
        {
          "id": "w01_d7",
          "dayOfWeek": 7,
          "type": "long",
          "primary": {
            "title": "HM Pace Long Run",
            "steps": [
              {
                "kind": "step",
                "role": "work",
                "duration": { "kind": "distance", "meters": 4000, },
                "target": {
                  "paceZone": "M",
                  "paceRangeSecPerKm": ["4:26", "4:30 /km"],
                },
              },
            ],
          },
        },
        {
          "id": "w01_d2",
          "dayOfWeek": 2,
          "type": "easy",
          "primary": {
            "title": "Easy Shorthand",
            "simpleRun": {
              "distanceMeters": 8000,
              "paceZone": "E"
            }
          }
        },
      ],
    },
  ],
}
\`\`\`

Good luck on race day!
`;

    const res = parseAndRepairPlanJson(rawWithQuirks);
    expect(res.ok).toBe(true);
    if (res.ok) {
      const longStep = res.data.weeks[0]!.workouts[0]!.primary.steps[0]!;
      expect(longStep.kind).toBe('step');
      if (longStep.kind === 'step') {
        expect(longStep.target?.paceRangeSecPerKm).toEqual([266, 270]);
      }
      // simpleRun shorthand normalized into 1-step array
      const easySteps = res.data.weeks[0]!.workouts[1]!.primary.steps;
      expect(easySteps).toHaveLength(1);
      expect(easySteps[0]!.kind).toBe('step');
      // URL inside string literal was NOT corrupted by comment stripping
      expect(res.data.meta.title).toContain('https://openrunner.dev/link,');
      // Warnings record all deterministic repairs
      expect(res.warnings.length).toBeGreaterThanOrEqual(4);
      expect(res.warnings.some((w) => w.includes('markdown'))).toBe(true);
      expect(res.warnings.some((w) => w.includes('trailing commas'))).toBe(true);
      expect(res.warnings.some((w) => w.includes('4:30'))).toBe(true);
    }
  });

  it('repairs nested repeat "mm:ss" and "mm:ss-mm:ss" paces while still rejecting inverted fast > slow', () => {
    const nestedRaw = JSON.stringify({
      schemaVersion: '1.0.0',
      meta: { title: 'Nested Pace Repair', startDate: '2027-01-04' },
      phases: [{ id: 'base', name: 'Base', type: 'base', startWeek: 1, endWeek: 2 }],
      weeks: [
        {
          weekNumber: 1,
          phaseId: 'base',
          workouts: [
            {
              id: 'w01_d4',
              dayOfWeek: 4,
              type: 'interval',
              primary: {
                title: '4 x 1K',
                steps: [
                  {
                    kind: 'repeat',
                    repeats: 4,
                    steps: [
                      {
                        kind: 'step',
                        role: 'work',
                        duration: { kind: 'distance', meters: 1000 },
                        target: { paceRangeSecPerKm: '4:00-4:10 /km' },
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const okRes = parseAndRepairPlanJson(nestedRaw);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      const repeatBlock = okRes.data.weeks[0]!.workouts[0]!.primary.steps[0]!;
      expect(repeatBlock.kind).toBe('repeat');
      if (repeatBlock.kind === 'repeat') {
        const inner = repeatBlock.steps[0]!;
        expect(inner.kind === 'step' && inner.target?.paceRangeSecPerKm).toEqual([240, 250]);
      }
    }

    // Inverted string range ("5:00" > "4:30") gets normalized to [300, 270] and MUST fail fastSec <= slowSec
    const invertedRaw = nestedRaw.replace('"4:00-4:10 /km"', '["5:00", "4:30"]');
    const failRes = parseAndRepairPlanJson(invertedRaw);
    expect(failRes.ok).toBe(false);
    if (!failRes.ok) {
      expect(failRes.errors.some((e) => e.path.includes('paceRangeSecPerKm'))).toBe(true);
    }
  });

  it('reports cross-reference errors: unknown phaseId, fastSec > slowSec, and startWeek > endWeek', () => {
    const broken = makeSamplePlan();
    // 1. startWeek > endWeek
    broken.phases[0]!.startWeek = 5;
    broken.phases[0]!.endWeek = 2;
    // 2. unknown phaseId on week 2
    broken.weeks[1]!.phaseId = 'nonexistent_phase';
    // 3. inverted paceRangeSecPerKm (fastSec > slowSec)
    const longStep = broken.weeks[0]!.workouts[2]!.primary.steps[1]!;
    if (longStep.kind === 'step' && longStep.target) {
      longStep.target.paceRangeSecPerKm = [290, 260];
    }

    const res = parseAndRepairPlanJson(JSON.stringify(broken));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const paths = res.errors.map((e) => e.path);
      const messages = res.errors.map((e) => e.message).join(' | ');

      expect(paths.some((p) => p.includes('phases[0].endWeek'))).toBe(true);
      expect(paths.some((p) => p.includes('weeks[1].phaseId'))).toBe(true);
      expect(paths.some((p) => p.includes('paceRangeSecPerKm'))).toBe(true);
      expect(messages).toContain('startWeek');
      expect(messages).toContain('nonexistent_phase');
      expect(messages).toContain('fastSec');

      // Repair prompt includes exact error diagnostics
      expect(res.repairPrompt).toContain('phases[0].endWeek');
      expect(res.repairPrompt).toContain('weeks[1].phaseId');
      expect(res.repairPrompt).toContain('paceRangeSecPerKm');
    }
  });

  it('rejects invalid calendar dates, unknown properties, and malformed JSON syntax', () => {
    const invalidDatePlan = makeSamplePlan();
    invalidDatePlan.meta.startDate = '2027-02-30';
    const dateRes = parseAndRepairPlanJson(JSON.stringify(invalidDatePlan));
    expect(dateRes.ok).toBe(false);
    if (!dateRes.ok) {
      expect(dateRes.errors.some((e) => e.path === 'meta.startDate')).toBe(true);
    }

    const extraFieldPlan = { ...makeSamplePlan(), unknownRootField: true };
    const extraRes = parseAndRepairPlanJson(JSON.stringify(extraFieldPlan));
    expect(extraRes.ok).toBe(false);

    const syntaxRes = parseAndRepairPlanJson('{ "schemaVersion": "1.0.0", broken');
    expect(syntaxRes.ok).toBe(false);
    if (!syntaxRes.ok) {
      expect(syntaxRes.errors[0]!.path).toBe('$');
      expect(syntaxRes.errors[0]!.message).toContain('Invalid JSON syntax');
      expect(syntaxRes.repairPrompt).toContain('Validation Errors');
    }
  });

  it('emits non-fatal cross-reference warnings for out-of-range week numbers or excess target volume', () => {
    const plan = makeSamplePlan();
    plan.weeks[0]!.phaseId = 'build'; // Week 1 assigned to build (5-9)
    plan.weeks[0]!.targetDistanceMeters = 50000;
    plan.weeks[0]!.maxDistanceMeters = 44000;

    const res = parseAndRepairPlanJson(JSON.stringify(plan));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(
        res.warnings.some((w) => w.includes('falls outside phase "build"')),
      ).toBe(true);
      expect(
        res.warnings.some((w) => w.includes('exceeds maxDistanceMeters')),
      ).toBe(true);
    }
  });

  it('parses and repairs fenced OpenRunnerPatchV1 JSON and rejects invalid scaleFactor', () => {
    const fencedPatch = `\`\`\`json
    {
      "schemaVersion": "1.0.0",
      "planId": "plan_1",
      "rationale": "Sick week adjustment",
      "operations": [
        { "op": "scale_week_volume", "weekNumber": 1, "scaleFactor": 0.75, },
        {
          "op": "replace_workout",
          "workoutId": "w01_d2",
          "replacement": {
            "id": "w01_d2",
            "dayOfWeek": 2,
            "type": "easy",
            "primary": {
              "title": "Gentle Jog",
              "steps": [
                {
                  "kind": "step",
                  "role": "work",
                  "duration": { "kind": "time", "seconds": 1800 },
                  "target": { "paceRangeSecPerKm": ["5:30", "6:00"] }
                }
              ]
            }
          }
        },
      ],
    }
    \`\`\``;

    const okRes = parseAndRepairPatchJson(fencedPatch);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      const replaceOp = okRes.data.operations[1]!;
      expect(replaceOp.op).toBe('replace_workout');
      if (replaceOp.op === 'replace_workout') {
        const step = replaceOp.replacement.primary.steps[0]!;
        if (step.kind === 'step') {
          expect(step.target?.paceRangeSecPerKm).toEqual([330, 360]);
        }
      }
    }

    const badPatch = JSON.stringify({
      schemaVersion: '1.0.0',
      planId: 'plan_1',
      rationale: 'Way too high scale',
      operations: [{ op: 'scale_week_volume', weekNumber: 1, scaleFactor: 1.9 }],
    });
    const badRes = parseAndRepairPatchJson(badPatch);
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(
        badRes.errors.some((e) => e.path.includes('scaleFactor')),
      ).toBe(true);
      expect(badRes.repairPrompt).toContain('scaleFactor');
    }
  });

  it('parses and repairs Stage-1 MacroOutline JSON', () => {
    const raw = `\`\`\`json
    {
      "schemaVersion": "1.0.0",
      "meta": { "title": "Macro Test", "startDate": "2027-01-04", },
      "phases": [{ "id": "base", "name": "Base", "type": "base", "startWeek": 1, "endWeek": 4 }],
      "weekOutlines": [{ "weekNumber": 1, "phaseId": "base", "targetDistanceMeters": 40000, "keySessionsSummary": "Tempo + LR" }],
    }
    \`\`\``;
    const res = parseAndRepairMacroOutlineJson(raw);
    expect(res.ok).toBe(true);
  });

  it('repairs Stage-2 real LLM failure payload (seconds: 0, target: null, alternative: null, empty/missing steps, nested repeat)', () => {
    const raw = JSON.stringify({
      schemaVersion: '1.0.0',
      meta: {
        title: 'General Fitness Build',
        description: null,
        author: null,
        referenceVdot: null,
        tags: null,
        goalRace: {
          name: null,
          date: null,
          distanceMeters: null,
          targetTimeSec: null,
        },
        startDate: '2027-01-25',
      },
      phases: [
        {
          id: 'base',
          name: 'Base',
          type: 'base',
          startWeek: 1,
          endWeek: 4,
          focus: null,
        },
      ],
      weeks: [
        {
          weekNumber: 4,
          phaseId: 'base',
          targetDistanceMeters: -100,
          maxDistanceMeters: null,
          targetTss: null,
          notes: null,
          workouts: [
            // workouts[0]: rest day with seconds: 0 and target: null (exact user bug)
            {
              id: 'w04_d1',
              dayOfWeek: 1,
              date: null,
              type: 'rest',
              estimatedTss: -5,
              recommendedShoe: null,
              alternative: null,
              notes: null,
              primary: {
                title: 'Rest Day',
                summary: null,
                surface: null,
                estimatedDistanceMeters: -10,
                estimatedDurationSec: -20,
                recommendedShoe: null,
                steps: [
                  {
                    kind: 'step',
                    role: 'rest',
                    label: null,
                    duration: { kind: 'time', seconds: 0 },
                    target: null,
                    audioCue: null,
                  },
                ],
              },
            },
            // workouts[1]: easy run with nested repeat containing target: null & duration alias
            {
              id: 'w04_d2',
              dayOfWeek: 2,
              type: 'easy',
              primary: {
                title: 'Easy + Strides',
                steps: [
                  {
                    kind: 'step',
                    role: 'work',
                    duration: { kind: 'distance', meters: 6000 },
                    target: {
                      paceZone: 'E',
                      hrZone: null,
                      paceRangeSecPerKm: null,
                      cadenceRangeSpm: null,
                      notes: null,
                    },
                  },
                  {
                    kind: 'repeat',
                    label: null,
                    repeats: 4,
                    steps: [
                      {
                        kind: 'step',
                        role: 'strides',
                        duration: { kind: 'distance', meters: 0 },
                        target: null,
                      },
                      {
                        kind: 'step',
                        role: 'recovery',
                        duration: { kind: 'open' },
                        target: { paceZone: null, hrZone: null, rpeRange: null },
                      },
                    ],
                  },
                  // invalid repeat with repeats: 0 -> dropped
                  {
                    kind: 'repeat',
                    repeats: 0,
                    steps: [
                      {
                        kind: 'step',
                        role: 'work',
                        duration: { kind: 'time', seconds: 60 },
                      },
                    ],
                  },
                  // empty repeat -> dropped
                  {
                    kind: 'repeat',
                    repeats: 3,
                    steps: [],
                  },
                  // single repeat -> unwrapped
                  {
                    kind: 'repeat',
                    repeats: 1,
                    steps: [
                      {
                        kind: 'step',
                        role: 'cooldown',
                        duration: { kind: 'until_lap' },
                        target: { paceZone: 'FREE' },
                      },
                    ],
                  },
                ],
              },
            },
            // workouts[2]: cross_training with seconds: 0 and target: null (exact user bug)
            {
              id: 'w04_d3',
              dayOfWeek: 3,
              type: 'cross_training',
              recommendedShoe: null,
              alternative: null,
              primary: {
                title: 'Core & Mobility',
                estimatedDistanceMeters: 0,
                estimatedDurationSec: 0,
                steps: [
                  {
                    kind: 'step',
                    role: 'work',
                    duration: { kind: 'time', seconds: 0 },
                    target: null,
                  },
                ],
              },
            },
            // workouts[3]: missing steps array on rest day -> synthesized fallback step
            {
              id: 'w04_d4',
              dayOfWeek: 4,
              type: 'rest',
              primary: {
                title: 'Active Recovery Rest',
              },
            },
            // workouts[4]: cross_training with empty steps: [] -> synthesized fallback step
            {
              id: 'w04_d5',
              dayOfWeek: 5,
              type: 'cross_training',
              recommendedShoe: null,
              alternative: null,
              primary: {
                title: 'Easy Cycling',
                steps: [],
              },
            },
          ],
        },
      ],
    });

    const res = parseAndRepairPlanJson(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) {
      throw new Error(JSON.stringify(res.errors, null, 2));
    }

    // meta null optional fields and all-null goalRace stripped cleanly
    expect(res.data.meta.description).toBeUndefined();
    expect(res.data.meta.goalRace).toBeUndefined();

    const week = res.data.weeks[0]!;
    expect(week.targetDistanceMeters).toBe(0);
    expect(week.maxDistanceMeters).toBeUndefined();
    expect(week.workouts[0]!.estimatedTss).toBe(0);
    expect(week.workouts[0]!.alternative).toBeUndefined();
    expect(week.workouts[0]!.recommendedShoe).toBeUndefined();
    expect(week.workouts[0]!.primary.estimatedDistanceMeters).toBe(0);
    expect(week.workouts[0]!.primary.estimatedDurationSec).toBe(0);

    // workouts[0]: seconds: 0 -> lap_button, target: null -> FREE
    const w0Step0 = week.workouts[0]!.primary.steps[0]!;
    expect(w0Step0.kind).toBe('step');
    if (w0Step0.kind === 'step') {
      expect(w0Step0.duration).toEqual({ kind: 'lap_button' });
      expect(w0Step0.target).toEqual({ paceZone: 'FREE' });
    }

    // workouts[1]: nested repeat repaired, invalid/empty repeats dropped, single repeat unwrapped
    const w1Steps = week.workouts[1]!.primary.steps;
    expect(w1Steps).toHaveLength(3); // easy + 4x repeat + unwrapped cooldown
    const repeatBlock = w1Steps[1]!;
    expect(repeatBlock.kind).toBe('repeat');
    if (repeatBlock.kind === 'repeat') {
      const inner0 = repeatBlock.steps[0]!;
      const inner1 = repeatBlock.steps[1]!;
      expect(inner0.kind === 'step' && inner0.duration).toEqual({ kind: 'lap_button' });
      expect(inner0.kind === 'step' && inner0.target).toEqual({ paceZone: 'FREE' });
      expect(inner1.kind === 'step' && inner1.duration).toEqual({ kind: 'lap_button' });
      expect(inner1.kind === 'step' && inner1.target).toEqual({ paceZone: 'FREE' });
    }
    const unwrapped = w1Steps[2]!;
    expect(unwrapped.kind === 'step' && unwrapped.duration).toEqual({ kind: 'lap_button' });

    // workouts[2]: cross_training seconds: 0 & target: null repaired
    const w2Step0 = week.workouts[2]!.primary.steps[0]!;
    expect(w2Step0.kind === 'step' && w2Step0.duration).toEqual({ kind: 'lap_button' });
    expect(w2Step0.kind === 'step' && w2Step0.target).toEqual({ paceZone: 'FREE' });

    // workouts[3]: missing steps synthesized for rest day
    const w3Step0 = week.workouts[3]!.primary.steps[0]!;
    expect(w3Step0.kind).toBe('step');
    if (w3Step0.kind === 'step') {
      expect(w3Step0.role).toBe('recovery');
      expect(w3Step0.label).toBe('Active Recovery Rest');
      expect(w3Step0.duration).toEqual({ kind: 'lap_button' });
      expect(w3Step0.target).toEqual({ paceZone: 'FREE' });
    }

    // workouts[4]: empty steps[] synthesized for cross_training day
    const w4Step0 = week.workouts[4]!.primary.steps[0]!;
    expect(w4Step0.kind).toBe('step');
    if (w4Step0.kind === 'step') {
      expect(w4Step0.role).toBe('work');
      expect(w4Step0.label).toBe('Easy Cycling');
      expect(w4Step0.duration).toEqual({ kind: 'lap_button' });
      expect(w4Step0.target).toEqual({ paceZone: 'FREE' });
    }

    expect(res.warnings.length).toBeGreaterThanOrEqual(10);
  });

  it('strips null optional fields in MacroOutline and repairs replace_workout in patches', () => {
    const macroRaw = JSON.stringify({
      schemaVersion: '1.0.0',
      meta: {
        title: 'No-Race Aerobic Plan',
        description: null,
        goalRace: null,
        referenceVdot: null,
        startDate: '2027-01-04',
      },
      phases: [{ id: 'base', name: 'Base', type: 'base', startWeek: 1, endWeek: 4, focus: null }],
      weekOutlines: [
        {
          weekNumber: 1,
          phaseId: 'base',
          targetDistanceMeters: -50,
          maxDistanceMeters: null,
          targetTss: null,
          keySessionsSummary: 'Easy consistency',
        },
      ],
    });
    const macroRes = parseAndRepairMacroOutlineJson(macroRaw);
    expect(macroRes.ok).toBe(true);
    if (macroRes.ok) {
      expect(macroRes.data.meta.goalRace).toBeUndefined();
      expect(macroRes.data.weekOutlines[0]!.targetDistanceMeters).toBe(0);
    }

    const patchRaw = JSON.stringify({
      schemaVersion: '1.0.0',
      planId: 'plan_1',
      rationale: 'Swap Thursday to rest day',
      operations: [
        {
          op: 'replace_workout',
          workoutId: 'w01_d4',
          replacement: {
            id: 'w01_d4',
            dayOfWeek: 4,
            type: 'rest',
            alternative: null,
            recommendedShoe: null,
            primary: {
              title: 'Full Rest',
              steps: [
                {
                  kind: 'step',
                  role: 'rest',
                  duration: { kind: 'time', seconds: 0 },
                  target: null,
                },
              ],
            },
          },
        },
      ],
    });
    const patchRes = parseAndRepairPatchJson(patchRaw);
    expect(patchRes.ok).toBe(true);
    if (patchRes.ok) {
      const op = patchRes.data.operations[0]!;
      if (op.op === 'replace_workout') {
        const s0 = op.replacement.primary.steps[0]!;
        expect(s0.kind === 'step' && s0.duration).toEqual({ kind: 'lap_button' });
        expect(s0.kind === 'step' && s0.target).toEqual({ paceZone: 'FREE' });
      }
    }
  });
});

describe('previewPlanPatch (Immutable Diff Preview Engine)', () => {
  it('applies all 5 patch operations immutably and produces visual diffs', () => {
    const originalPlan = makeSamplePlan();
    const originalSnapshot = JSON.stringify(originalPlan);

    const replacementWorkout: PlannedWorkout = {
      id: 'w02_d2_alt',
      dayOfWeek: 2,
      type: 'recovery',
      estimatedTss: 25,
      primary: {
        title: '5K Ultra-Easy Shakeout',
        surface: 'road',
        estimatedDistanceMeters: 5000,
        estimatedDurationSec: 1800,
        steps: [
          {
            kind: 'step',
            role: 'work',
            duration: { kind: 'distance', meters: 5000 },
            target: { paceZone: 'RECOVERY' },
          },
        ],
      },
    };

    const patch: OpenRunnerPatchV1 = {
      schemaVersion: '1.0.0',
      planId: 'plan_hm_1',
      rationale: 'Rain on Thursday, mild fatigue — deload Week 1 by 20% and move Tuesday run.',
      operations: [
        { op: 'reschedule', workoutId: 'w01_d2', newDate: '2027-01-06' }, // Tue -> Wed
        { op: 'swap_variant', workoutId: 'w01_d4', variant: 'B' },
        { op: 'scale_week_volume', weekNumber: 1, scaleFactor: 0.8 },
        {
          op: 'replace_workout',
          workoutId: 'w02_d2',
          replacement: replacementWorkout,
        },
        { op: 'set_status', workoutId: 'w01_d7', status: 'skipped' },
      ],
    };

    const { updatedPlan, diffs, errors } = previewPlanPatch(originalPlan, patch);

    // Zero errors and 5 visual diff items
    expect(errors).toEqual([]);
    expect(diffs).toHaveLength(5);
    expect(diffs.map((d) => d.op)).toEqual([
      'reschedule',
      'swap_variant',
      'scale_week_volume',
      'replace_workout',
      'set_status',
    ]);

    // Original plan is completely untouched (strict immutability)
    expect(JSON.stringify(originalPlan)).toBe(originalSnapshot);

    const w1 = updatedPlan.weeks[0]!;
    const w2 = updatedPlan.weeks[1]!;

    // 1. Reschedule check
    const movedTue = w1.workouts.find((w) => w.id === 'w01_d2')!;
    expect(movedTue.date).toBe('2027-01-06');
    expect(movedTue.dayOfWeek).toBe(3); // Wednesday
    expect(movedTue.status).toBe('modified');
    expect(diffs[0]!.beforeSummary).toContain('2027-01-05');
    expect(diffs[0]!.afterSummary).toContain('2027-01-06');

    // 2. Swap variant check
    const intervals = w1.workouts.find((w) => w.id === 'w01_d4')!;
    expect(intervals.activeVariant).toBe('B');
    expect(diffs[1]!.beforeSummary).toContain('Plan A');
    expect(diffs[1]!.afterSummary).toContain('Plan B');

    // 3. Scale week volume check (distance & time steps scaled cleanly; repeats untouched; lap_button untouched)
    expect(w1.targetDistanceMeters).toBe(32000); // 40000 * 0.8
    expect(w1.maxDistanceMeters).toBe(35200); // 44000 * 0.8
    expect(w1.targetTss).toBe(208); // 260 * 0.8
    expect(movedTue.primary.estimatedDistanceMeters).toBe(6400); // 8000 * 0.8
    const easyStep = movedTue.primary.steps[0]!;
    expect(easyStep.kind === 'step' && easyStep.duration.kind === 'distance' && easyStep.duration.meters).toBe(6400);

    const repeatNode = intervals.primary.steps[1]!;
    expect(repeatNode.kind).toBe('repeat');
    if (repeatNode.kind === 'repeat') {
      expect(repeatNode.repeats).toBe(5); // repeats stay 5, step durations scale by 0.8
      const workRep = repeatNode.steps[0]!;
      const recRep = repeatNode.steps[1]!;
      expect(workRep.kind === 'step' && workRep.duration.kind === 'distance' && workRep.duration.meters).toBe(800);
      expect(recRep.kind === 'step' && recRep.duration.kind === 'time' && recRep.duration.seconds).toBe(72);
    }
    const lapCooldown = intervals.primary.steps[2]!;
    expect(lapCooldown.kind === 'step' && lapCooldown.duration.kind).toBe('lap_button');
    // Alternative variant time steps also scaled
    const altWarmup = intervals.alternative!.steps[0]!;
    expect(altWarmup.kind === 'step' && altWarmup.duration.kind === 'time' && altWarmup.duration.seconds).toBe(480);

    // 4. Replace workout check
    const replaced = w2.workouts[0]!;
    expect(replaced.id).toBe('w02_d2_alt');
    expect(replaced.primary.title).toBe('5K Ultra-Easy Shakeout');
    expect(replaced.date).toBe('2027-01-12'); // auto-filled
    expect(diffs[3]!.beforeSummary).toContain('9K Easy Run');
    expect(diffs[3]!.afterSummary).toContain('5K Ultra-Easy Shakeout');

    // 5. Set status check
    const longRun = w1.workouts.find((w) => w.id === 'w01_d7')!;
    expect(longRun.status).toBe('skipped');
    expect(diffs[4]!.afterSummary).toContain('skipped');

    // Resulting updated plan still conforms 100% to OpenRunnerPlanV1Schema
    expect(OpenRunnerPlanV1Schema.safeParse(updatedPlan).success).toBe(true);
  });

  it('relocates a workout to the destination week when rescheduled across week boundaries', () => {
    const plan = makeSamplePlan();
    const patch: OpenRunnerPatchV1 = {
      schemaVersion: '1.0.0',
      planId: 'plan_hm_1',
      rationale: 'Move Sunday long run to Monday of Week 2',
      operations: [
        { op: 'reschedule', workoutId: 'w01_d7', newDate: '2027-01-11' },
      ],
    };

    const { updatedPlan, errors } = previewPlanPatch(plan, patch);
    expect(errors).toEqual([]);
    expect(updatedPlan.weeks[0]!.workouts.some((w) => w.id === 'w01_d7')).toBe(false);
    const moved = updatedPlan.weeks[1]!.workouts.find((w) => w.id === 'w01_d7');
    expect(moved).toBeDefined();
    expect(moved?.dayOfWeek).toBe(1);
    expect(moved?.date).toBe('2027-01-11');
  });

  it('collects clear error messages for missing workouts, missing Plan B, and missing weeks', () => {
    const plan = makeSamplePlan();
    const patch: OpenRunnerPatchV1 = {
      schemaVersion: '1.0.0',
      planId: 'plan_hm_1',
      rationale: 'Invalid targets test',
      operations: [
        { op: 'swap_variant', workoutId: 'w01_d2', variant: 'B' }, // has no alternative
        { op: 'reschedule', workoutId: 'unknown_id', newDate: '2027-01-08' },
        { op: 'scale_week_volume', weekNumber: 99, scaleFactor: 0.8 },
      ],
    };

    const { diffs, errors } = previewPlanPatch(plan, patch);
    expect(diffs).toHaveLength(0);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('Plan B');
    expect(errors[1]).toContain('unknown_id');
    expect(errors[2]).toContain('Week 99');
  });

  it('preserves completed workouts and clamps tiny steps to schema minimums during scale_week_volume', () => {
    const plan = makeSamplePlan();
    plan.weeks[0]!.workouts[0]!.status = 'completed';
    // Add tiny distance (15m) and tiny time (8s) step to test clamping
    plan.weeks[0]!.workouts[2]!.primary.steps = [
      {
        kind: 'step',
        role: 'strides',
        duration: { kind: 'distance', meters: 15 },
      },
      {
        kind: 'step',
        role: 'recovery',
        duration: { kind: 'time', seconds: 8 },
      },
    ];

    const patch: OpenRunnerPatchV1 = {
      schemaVersion: '1.0.0',
      planId: 'plan_hm_1',
      rationale: 'Severe deload week',
      operations: [{ op: 'scale_week_volume', weekNumber: 1, scaleFactor: 0.3 }],
    };

    const { updatedPlan, errors } = previewPlanPatch(plan, patch);
    expect(errors).toEqual([]);

    // Completed Tuesday run remains untouched at 8000m
    const completedRun = updatedPlan.weeks[0]!.workouts[0]!;
    expect(completedRun.primary.estimatedDistanceMeters).toBe(8000);
    expect(
      completedRun.primary.steps[0]!.kind === 'step' &&
        completedRun.primary.steps[0]!.duration.kind === 'distance' &&
        completedRun.primary.steps[0]!.duration.meters,
    ).toBe(8000);

    // Tiny steps clamp safely to >= 10m and >= 5s so schema stays valid
    const clampedSteps = updatedPlan.weeks[0]!.workouts[2]!.primary.steps;
    expect(
      clampedSteps[0]!.kind === 'step' &&
        clampedSteps[0]!.duration.kind === 'distance' &&
        clampedSteps[0]!.duration.meters,
    ).toBe(10);
    expect(
      clampedSteps[1]!.kind === 'step' &&
        clampedSteps[1]!.duration.kind === 'time' &&
        clampedSteps[1]!.duration.seconds,
    ).toBe(5);
    expect(OpenRunnerPlanV1Schema.safeParse(updatedPlan).success).toBe(true);
  });
});

describe('English-First Prompt Builders', () => {
  it('buildExternalCopyPastePrompt injects PRs, VDOT, pace zones, CTL/ATL/TSB, and compact schema', () => {
    const context = makeAthleteContext('metric');
    const prompt = buildExternalCopyPastePrompt(context, {
      goalRaceName: 'Spring City Half Marathon',
      goalDistanceMeters: 21097.5,
      goalDate: '2027-03-28',
      goalTimeSec: 5670,
      startDate: '2027-01-04',
      totalWeeks: 12,
      daysPerWeek: 5,
      longRunDay: 'Sunday',
      currentWeeklyKm: 48,
      notes: 'Mild left calf tightness after hills',
    });

    expect(prompt).toContain('VDOT 48.5');
    expect(prompt).toContain('4:24 /km');
    expect(prompt).toContain('CTL (Fitness)=54.2');
    expect(prompt).toContain('ATL (Fatigue)=66.8');
    expect(prompt).toContain('TSB (Form)=-12.6');
    expect(prompt).toContain('5K=20:15');
    expect(prompt).toContain('10K=42:20');
    expect(prompt).toContain('HM=1:37:00');
    expect(prompt).toContain('FM=N/A');
    expect(prompt).toContain('Spring City Half Marathon');
    expect(prompt).toContain('1:34:30');
    expect(prompt).toContain('Mild left calf tightness after hills');
    expect(prompt).toContain('"schemaVersion": "1.0.0"');
    expect(prompt).toContain('OpenRunnerPlanV1');
    expect(prompt).toContain('paceRangeSecPerKm');
    expect(prompt).toContain('"kind": "lap_button"');
    expect(prompt).toContain('"paceZone": "FREE"');
    expect(prompt).toContain('NEVER emit `"seconds": 0`');
    expect(prompt).toContain('"target": null');
    expect(prompt).toContain('"alternative": null');

    // General fitness / no-race plan omits fake race framing
    const fitnessPrompt = buildExternalCopyPastePrompt(context, {
      isGeneralFitness: true,
      totalWeeks: 8,
      daysPerWeek: 4,
    });
    expect(fitnessPrompt).toContain('No specific race named');
    expect(fitnessPrompt).toContain('omit `meta.goalRace`');

    // Imperial formatting check
    const imperialPrompt = buildExternalCopyPastePrompt(
      makeAthleteContext('imperial'),
      { goalRaceName: 'Boston Half', goalDistanceLabel: '13.1 mi' },
    );
    expect(imperialPrompt).toContain('/mi');
    expect(imperialPrompt).toContain('Preferred Display Units: imperial');
  });

  it('buildStage1MacroPrompt and buildStage2WeeksPrompt coordinate two-stage generation', () => {
    const context = makeAthleteContext('metric');
    const stage1 = buildStage1MacroPrompt(context, {
      goalRaceName: 'Spring City Half Marathon',
      totalWeeks: 12,
      daysPerWeek: 5,
    });
    expect(stage1).toContain('Stage 1');
    expect(stage1).toContain('MacroOutline');
    expect(stage1).toContain('weekOutlines');
    expect(stage1).toContain('Do NOT generate individual daily workout step trees');
    expect(stage1).toContain('NEVER invent fictional event or city race names');
    expect(stage1).toContain('City Waterfront Half Marathon');

    const macroOutline: MacroOutline = {
      schemaVersion: '1.0.0',
      meta: {
        title: '12-Week Sub-1:35 HM',
        startDate: '2027-01-04',
        referenceVdot: 48.5,
      },
      phases: [
        { id: 'base', name: 'Base', type: 'base', startWeek: 1, endWeek: 4 },
        { id: 'build', name: 'Build', type: 'build', startWeek: 5, endWeek: 9 },
      ],
      weekOutlines: [
        {
          weekNumber: 4,
          phaseId: 'base',
          targetDistanceMeters: 44000,
          keySessionsSummary: 'Cutback week, 14K easy long run',
        },
        {
          weekNumber: 5,
          phaseId: 'build',
          targetDistanceMeters: 56000,
          maxDistanceMeters: 60000,
          targetTss: 365,
          keySessionsSummary: '5x1000m VO2 + 18K HM-pace long run',
        },
        {
          weekNumber: 6,
          phaseId: 'build',
          targetDistanceMeters: 58000,
          maxDistanceMeters: 62000,
          targetTss: 380,
          keySessionsSummary: '2x15m Threshold + 19K progression long run',
        },
      ],
    };

    const stage2 = buildStage2WeeksPrompt(
      context,
      macroOutline,
      5,
      6,
      'Week 4 Sunday: 14K easy long run (RPE 5).',
    );
    expect(stage2).toContain('Weeks 5-6');
    expect(stage2).toContain('5x1000m VO2 + 18K HM-pace long run');
    expect(stage2).toContain('2x15m Threshold + 19K progression long run');
    expect(stage2).not.toContain('Cutback week, 14K easy long run');
    expect(stage2).toContain('Week 4 Sunday: 14K easy long run (RPE 5).');
    expect(stage2).toContain('{ "weeks": [ ... ] }');
    expect(stage2).toContain('"kind": "lap_button"');
    expect(stage2).toContain('"paceZone": "FREE"');
    expect(stage2).toContain('NEVER emit `"seconds": 0`');
    expect(stage2).toContain('"target": null');
    expect(stage2).toContain('NEVER invent fictional event or city race names');
    expect(stage2).toContain('Match the user\'s language');

    // When goalRaceName is omitted, prompt must not inject a placeholder race name
    const neutralStage1 = buildStage1MacroPrompt(context, {
      totalWeeks: 4,
      daysPerWeek: 4,
    });
    expect(neutralStage1).toContain('No specific race named');
    expect(neutralStage1).toContain('omit `meta.goalRace`');
  });

  it('buildConversationalPatchPrompt and buildAutoRepairPrompt produce structured actionable prompts', () => {
    const context = makeAthleteContext('metric');
    const summary = summarizePlanForPatch(
      normalizePlanDates(makeSamplePlan()),
      'plan_hm_1',
      1,
    );

    const patchPrompt = buildConversationalPatchPrompt(
      context,
      summary,
      'It is pouring rain on Thursday and my legs are tired. Switch Thursday to treadmill Plan B and reduce Week 1 by 20%.',
    );
    expect(patchPrompt).toContain('OpenRunnerPatchV1');
    expect(patchPrompt).toContain('"plan_hm_1"');
    expect(patchPrompt).toContain('w01_d4');
    expect(patchPrompt).toContain('pouring rain on Thursday');
    expect(patchPrompt).toContain('TSB (Form)=-12.6');
    expect(patchPrompt).toContain('swap_variant');
    expect(patchPrompt).toContain('scale_week_volume');

    const repairPrompt = buildAutoRepairPrompt('{"bad": true}', [
      { path: 'weeks[0].phaseId', message: 'Unknown phaseId "foo"' },
      { path: 'meta.startDate', message: 'Invalid calendar date' },
    ]);
    expect(repairPrompt).toContain('weeks[0].phaseId');
    expect(repairPrompt).toContain('Unknown phaseId "foo"');
    expect(repairPrompt).toContain('meta.startDate');
    expect(repairPrompt).toContain('{"bad": true}');
  });
});

describe('Published Docs Schemas & Example Plan Validation', () => {
  it('validates docs/examples/hm_sub135_sample.json cleanly with parseAndRepairPlanJson', () => {
    const samplePath = resolve(
      REPO_ROOT,
      'docs/examples/hm_sub135_sample.json',
    );
    const raw = readFileSync(samplePath, 'utf-8');
    const result = parseAndRepairPlanJson(raw);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(JSON.stringify(result.errors, null, 2));
    }

    expect(result.warnings).toEqual([]);
    const plan = result.data;

    // 4 phases: base, build, peak, taper
    expect(plan.phases.map((p) => p.type)).toEqual([
      'base',
      'build',
      'peak',
      'taper',
    ]);

    // 4 excerpt weeks: Weeks 1, 5, 10, 12
    expect(plan.weeks.map((w) => w.weekNumber)).toEqual([1, 5, 10, 12]);

    const allWorkouts = plan.weeks.flatMap((w) => w.workouts);

    // Easy shorthand (single-step easy workout)
    expect(
      allWorkouts.some(
        (w) => w.type === 'easy' && w.primary.steps.length === 1,
      ),
    ).toBe(true);

    // Track Intervals + Treadmill Plan B
    const trackInterval = allWorkouts.find(
      (w) =>
        w.type === 'interval' &&
        w.primary.surface === 'track' &&
        w.alternative?.surface === 'treadmill',
    );
    expect(trackInterval).toBeDefined();

    // Tempo workout present
    expect(allWorkouts.some((w) => w.type === 'tempo')).toBe(true);

    // Marathon/HM-pace Long Run with explicit absolute paceRangeSecPerKm override
    const hasAbsoluteOverrideLong = allWorkouts.some(
      (w) =>
        (w.type === 'long' || w.type === 'marathon_pace') &&
        w.primary.steps.some(
          (s) => s.kind === 'step' && Array.isArray(s.target?.paceRangeSecPerKm),
        ),
    );
    expect(hasAbsoluteOverrideLong).toBe(true);

    // Race week (Week 12) has race workout on goal race date 2027-03-28
    const raceWorkout = plan.weeks
      .find((w) => w.weekNumber === 12)
      ?.workouts.find((w) => w.type === 'race');
    expect(raceWorkout).toBeDefined();
    expect(raceWorkout?.date).toBe('2027-03-28');

    // Every workout has an ISO date populated
    expect(allWorkouts.every((w) => typeof w.date === 'string')).toBe(true);
  });

  it('publishes valid JSON Schema Draft 2020-12 files in docs/schemas/', () => {
    const planSchemaRaw = readFileSync(
      resolve(REPO_ROOT, 'docs/schemas/plan.v1.json'),
      'utf-8',
    );
    const patchSchemaRaw = readFileSync(
      resolve(REPO_ROOT, 'docs/schemas/patch.v1.json'),
      'utf-8',
    );

    const planSchema = JSON.parse(planSchemaRaw) as Record<string, unknown>;
    const patchSchema = JSON.parse(patchSchemaRaw) as Record<string, unknown>;

    expect(planSchema.$schema).toBe(
      'https://json-schema.org/draft/2020-12/schema',
    );
    expect(planSchema.title).toBe('OpenRunnerPlanV1');
    expect(planSchema.$defs).toBeDefined();

    expect(patchSchema.$schema).toBe(
      'https://json-schema.org/draft/2020-12/schema',
    );
    expect(patchSchema.title).toBe('OpenRunnerPatchV1');
  });

  it('supports shoes[] + recommendedShoe, repairs km shoe fields, extracts missing shoe specs, and builds brand-neutral table extraction prompts', () => {
    const raw = JSON.stringify({
      schemaVersion: '1.0.0',
      meta: { title: 'Shoe-Aware Plan', startDate: '2027-01-04' },
      shoes: [
        {
          name: 'ASICS Novablast 4',
          brand: 'ASICS',
          initialDistanceKm: 240,
          maxDistanceKm: 650,
          defaultForTypes: ['easy', 'long'],
        },
      ],
      phases: [{ id: 'p1', name: 'Base', type: 'base', startWeek: 1, endWeek: 1 }],
      weeks: [
        {
          weekNumber: 1,
          phaseId: 'p1',
          workouts: [
            {
              id: 'w1_d2',
              dayOfWeek: 2,
              type: 'interval',
              recommendedShoe: 'Nike Vaporfly 3',
              primary: {
                title: '5x1000m',
                steps: [
                  {
                    kind: 'step',
                    role: 'work',
                    duration: { kind: 'distance', meters: 5000 },
                    target: { paceZone: 'I' },
                  },
                ],
              },
              alternative: {
                title: 'Treadmill Easy',
                recommendedShoe: 'ASICS Novablast 4',
                steps: [
                  {
                    kind: 'step',
                    role: 'work',
                    duration: { kind: 'time', seconds: 1800 },
                    target: { paceZone: 'E' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const parsed = parseAndRepairPlanJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.shoes?.[0]?.initialDistanceMeters).toBe(240000);
      expect(parsed.data.shoes?.[0]?.maxDistanceMeters).toBe(650000);
      expect(parsed.data.weeks[0]?.workouts[0]?.recommendedShoe).toBe('Nike Vaporfly 3');

      const extracted = extractPlanShoeSpecs(parsed.data);
      expect(extracted).toHaveLength(2);
      const vaporfly = extracted.find((s) => s.name === 'Nike Vaporfly 3');
      expect(vaporfly?.maxDistanceMeters).toBe(600000);
      expect(vaporfly?.defaultForTypes).toContain('interval');
    }

    const sampleCtx: AthleteContextSnapshot = {
      profile: {
        id: 'u1',
        displayName: 'Runner',
        unitSystem: 'metric',
        locale: 'en',
        fitnessVdot: 49.5,
        allowOsAiDirectWrite: false,
        updatedAt: '2027-01-01T00:00:00Z',
      },
      paceZones: {
        vdot: 49.5,
        thresholdPaceSecPerKm: 257,
        zones: {
          RECOVERY: [340, 370],
          E: [296, 328],
          M: [269, 278],
          T: [254, 261],
          I: [232, 239],
          R: [216, 223],
        },
      },
      allTimePrs: {},
      shoesSummary: [
        { name: 'ASICS Novablast 4', usedKm: 280, maxKm: 650, defaultForTypes: ['easy', 'long'] },
      ],
      recentActivitiesSummary: [],
    };

    const extractPrompt = buildExtractPlanFromTablePrompt(sampleCtx);
    expect(extractPrompt).toContain('spreadsheet, CSV, table, document');
    expect(extractPrompt).toContain('ASICS Novablast 4: 280 / 650 km');
    expect(extractPrompt).toContain('recommendedShoe');
    expect(extractPrompt).not.toMatch(/google sheet/i);
  });
});

describe('AI Coach Chat Grounding, Thinking Strip & Intent Routing', () => {
  it('buildCoachChatSystemPrompt explains TRIMP/rTSS Banister TSB formula and includes plan context', () => {
    const context = makeAthleteContext('metric');
    const summary = summarizePlanForPatch(
      normalizePlanDates(makeSamplePlan()),
      'plan_hm_1',
      1,
    );

    const zhPrompt = buildCoachChatSystemPrompt(context, summary, 'zh-CN');
    expect(zhPrompt).toContain('Simplified Chinese');
    expect(zhPrompt).toContain('TRIMP/rTSS');
    expect(zhPrompt).toContain('NOT km/week');
    expect(zhPrompt).toContain('prevDayCTL - prevDayATL');
    expect(zhPrompt).toContain('CTL (Fitness)=54.2');
    expect(zhPrompt).toContain('ATL (Fatigue)=66.8');
    expect(zhPrompt).toContain('TSB (Form)=-12.6');
    expect(zhPrompt).toContain("tomorrow's projected TSB = today's CTL - ATL = -12.6");
    expect(zhPrompt).toContain('Expanded Pace Zones');
    expect(zhPrompt).toContain('5K=20:15');
    expect(zhPrompt).toContain('Saturday Threshold Cruise');
    expect(zhPrompt).toContain('Active Plan Summary');
    expect(zhPrompt).toContain('12-Week Half Marathon Plan');
    expect(zhPrompt).toContain('5 x 1000m Track Intervals');

    const enPrompt = buildCoachChatSystemPrompt(context, null, 'en');
    expect(enPrompt).toContain('English');
    expect(enPrompt).toContain('No active training plan.');
  });

  it('stripLlmThinkingTags cleans closed, leading-whitespace, multiple, and unclosed think tags', () => {
    expect(stripLlmThinkingTags('  \n<think>internal reasoning</think>\n\nHello!')).toBe(
      'Hello!',
    );
    expect(
      stripLlmThinkingTags('<think>one</think>First\n\n\n\n<think>two</think>Second'),
    ).toBe('First\n\nSecond');
    expect(stripLlmThinkingTags('Draft prefix <think>cut off mid thought')).toBe(
      'Draft prefix',
    );
    expect(stripLlmThinkingTags('<think>only reasoning truncated')).toBe('');
  });

  it('buildAlternatingLlmMessages filters errors, summarizes card-only turns, and merges same-role turns', () => {
    const msgs = buildAlternatingLlmMessages(
      'SYSTEM',
      [
        { role: 'assistant', text: 'Welcome hint' }, // leading assistant dropped
        { role: 'user', text: 'First question' },
        { role: 'assistant', text: '', cardSummary: 'Generated plan: Sub-1:35 HM' },
        { role: 'user', text: 'Follow-up that errored' },
        { role: 'assistant', text: 'Failed', isError: true }, // error dropped -> merges two user turns
      ],
      'Current turn',
      10,
    );

    expect(msgs[0]).toEqual({ role: 'system', content: 'SYSTEM' });
    expect(msgs.slice(1)).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: '[Generated plan: Sub-1:35 HM]' },
      { role: 'user', content: 'Follow-up that errored\n\nCurrent turn' },
    ]);

    // Ensure strict alternation
    for (let i = 2; i < msgs.length; i += 1) {
      expect(msgs[i]!.role).not.toBe(msgs[i - 1]!.role);
    }
    expect(msgs[msgs.length - 1]!.role).toBe('user');
  });

  it('classifyCoachChatIntent keeps general questions conversational and detects explicit commands', () => {
    expect(classifyCoachChatIntent('我最近疲劳怎么调整', true)).toBe('general');
    expect(classifyCoachChatIntent('2', true)).toBe('general');
    expect(classifyCoachChatIntent('分析半马配速', true)).toBe('general');
    expect(classifyCoachChatIntent('把周四换成 B 方案', true)).toBe('patch');
    expect(classifyCoachChatIntent('本周减量 30%', true)).toBe('patch');
    expect(classifyCoachChatIntent('本周减量 30%', false)).toBe('general');
    expect(classifyCoachChatIntent('为我生成 12 周半马计划', true)).toBe('stage1');
    expect(classifyCoachChatIntent('Build a 12-week Half Marathon periodized plan (2-stage)', false)).toBe('stage1');
    expect(classifyCoachChatIntent('Generate a 4-week base plan', false)).toBe('stage1');
    expect(classifyCoachChatIntent('帮我制定一份 8 周有氧减脂计划', false)).toBe('stage1');

    // Confirm-first prompts stay conversational so the coach interviews the user
    expect(
      classifyCoachChatIntent(
        '帮我定制一份新的跑步训练计划：请结合我的跑力与近期数据，先和我确认目标赛事、日期和每周可跑天数，再生成结构化训练计划。',
        false,
      ),
    ).toBe('general');
    expect(
      classifyCoachChatIntent(
        'Help me build a 12-week Half Marathon plan, confirm my target race and weekly days first.',
        true,
      ),
    ).toBe('general');
    expect(classifyCoachChatIntent('Ask me about my goals before creating a plan', false)).toBe(
      'general',
    );

    // Vague plan requests without concrete goal parameters stay conversational
    expect(classifyCoachChatIntent('帮我生成一份训练计划', false)).toBe('general');
    expect(classifyCoachChatIntent('Create a running plan', false)).toBe('general');
    expect(classifyCoachChatIntent('anything', true, 'stage1')).toBe('stage1');
    expect(classifyCoachChatIntent('anything', true, 'patch')).toBe('patch');
  });

  it('repairs partial replace_workout, op/field aliases, fuzzy IDs, long rationale, stringified ops, and Gemini uppercase items.type (v0.1.31)', () => {
    const basePlan: OpenRunnerPlanV1 = {
      schemaVersion: '1.0.0',
      meta: { title: 'Test Base Plan', startDate: '2026-12-28' },
      phases: [{ id: 'base', name: 'Base', type: 'base', startWeek: 1, endWeek: 2 }],
      weeks: [
        {
          weekNumber: 1,
          phaseId: 'base',
          targetDistanceMeters: 30000,
          workouts: [
            {
              id: 'w01_d2',
              dayOfWeek: 2,
              date: '2026-12-29',
              type: 'threshold',
              status: 'planned',
              primary: {
                title: 'Threshold 6K',
                summary: 'Original threshold session',
                estimatedDistanceMeters: 6000,
                steps: [
                  {
                    kind: 'step',
                    role: 'work',
                    duration: { kind: 'distance', meters: 6000 },
                    target: { paceZone: 'T' },
                  },
                ],
              },
              alternative: {
                title: 'Treadmill Threshold 6K',
                surface: 'treadmill',
                steps: [
                  {
                    kind: 'step',
                    role: 'work',
                    duration: { kind: 'distance', meters: 6000 },
                    target: { paceZone: 'T' },
                  },
                ],
              },
            },
            {
              id: 'w01_d4',
              dayOfWeek: 4,
              date: '2026-12-31',
              type: 'easy',
              status: 'planned',
              primary: {
                title: 'Easy 5K',
                steps: [
                  {
                    kind: 'step',
                    role: 'work',
                    duration: { kind: 'distance', meters: 5000 },
                    target: { paceZone: 'E' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const messyRaw = JSON.stringify({
      patch: {
        reason: 'A'.repeat(620),
        extraRootKey: 'ignore-me',
        ops: JSON.stringify([
          {
            type: 'update_workout',
            workout_id: 'w1_d2',
            extraNote: 'strip me',
            workout: {
              title: 'Easy Recovery 4K',
              summary: 'Dialed back due to fatigue',
              estimatedDistanceMeters: 4000,
            },
          },
          {
            action: 'move_workout',
            workoutId: 'W1-D4',
            date: '20270102',
            oldDate: '2026-12-31',
          },
          {
            op: 'switch_variant',
            workoutId: 'w01_d2',
            targetVariant: 'b',
          },
          {
            op: 'scale_week',
            week: '1',
            factor: '85%',
          },
          {
            op: 'skip_workout',
            workoutId: 'w01_d4',
          },
        ]),
      },
    });

    const res = parseAndRepairPatchJson(messyRaw, {
      basePlan,
      defaultPlanId: 'plan-active-1',
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.schemaVersion).toBe('1.0.0');
      expect(res.data.planId).toBe('plan-active-1');
      expect(res.data.rationale.length).toBe(500);
      expect(res.data.operations).toHaveLength(5);

      const op0 = res.data.operations[0]!;
      expect(op0.op).toBe('replace_workout');
      if (op0.op === 'replace_workout') {
        expect(op0.workoutId).toBe('w01_d2');
        expect(op0.replacement.id).toBe('w01_d2');
        expect(op0.replacement.dayOfWeek).toBe(2);
        expect(op0.replacement.primary.title).toBe('Easy Recovery 4K');
        expect(op0.replacement.primary.estimatedDistanceMeters).toBe(4000);
        // Single distance step auto-aligned with updated estimatedDistanceMeters
        expect(op0.replacement.primary.steps[0]).toMatchObject({
          kind: 'step',
          duration: { kind: 'distance', meters: 4000 },
        });
      }

      expect(res.data.operations[1]).toEqual({
        op: 'reschedule',
        workoutId: 'w01_d4',
        newDate: '2027-01-02',
      });
      expect(res.data.operations[2]).toEqual({
        op: 'swap_variant',
        workoutId: 'w01_d2',
        variant: 'B',
      });
      expect(res.data.operations[3]).toEqual({
        op: 'scale_week_volume',
        weekNumber: 1,
        scaleFactor: 0.85,
      });
      expect(res.data.operations[4]).toEqual({
        op: 'set_status',
        workoutId: 'w01_d4',
        status: 'skipped',
      });

      const preview = previewPlanPatch(basePlan, res.data);
      expect(preview.errors).toHaveLength(0);
      expect(preview.diffs).toHaveLength(5);
    }

    // Single op object wrapped cleanly into array
    const singleOp = parseAndRepairPatchJson(
      JSON.stringify({
        rationale: 'Move Tuesday run',
        operations: { op: 'move', date: '2026-12-29', newDate: '2026-12-30' },
      }),
      { basePlan, defaultPlanId: 'p1' },
    );
    expect(singleOp.ok).toBe(true);
    if (singleOp.ok) {
      expect(singleOp.data.operations).toEqual([
        { op: 'reschedule', workoutId: 'w01_d2', newDate: '2026-12-30' },
      ]);
    }

    // Unsafe scaleFactor 1.9 MUST still fail validation
    const unsafe = parseAndRepairPatchJson(
      JSON.stringify({
        schemaVersion: '1.0.0',
        planId: 'p1',
        rationale: 'Unsafe jump',
        operations: [{ op: 'scale_week_volume', weekNumber: 1, scaleFactor: 1.9 }],
      }),
      { basePlan, defaultPlanId: 'p1' },
    );
    expect(unsafe.ok).toBe(false);

    // Gemini tool schema must uppercase nested array item type -> OBJECT
    const geminiTools = formatToolsForGemini(OPENRUNNER_AGENT_TOOLS);
    const decls = (geminiTools[0] as { functionDeclarations: Array<Record<string, unknown>> })
      .functionDeclarations;
    const patchDecl = decls.find((d) => d.name === 'apply_plan_patch')!;
    const opsProp = ((patchDecl.parameters as Record<string, unknown>).properties as Record<string, Record<string, unknown>>).operations!;
    expect((opsProp.items as Record<string, unknown>).type).toBe('OBJECT');
    expect(String(opsProp.description)).toContain('reschedule');
    expect(String(opsProp.description)).toContain('replace_workout');
  });
});
