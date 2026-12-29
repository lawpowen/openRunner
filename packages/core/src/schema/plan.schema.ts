import { z } from 'zod';
import type {
  OpenRunnerPlanV1,
  RepeatBlock,
  WorkoutStepNode,
} from '../types';

export const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const IDENTIFIER_REGEX = /^[a-zA-Z0-9_-]+$/;

/**
 * Validates that a YYYY-MM-DD string represents an actual calendar date
 * (rejecting e.g. 2027-02-30 or 2027-13-01).
 */
export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_REGEX.test(value)) {
    return false;
  }
  const parts = value.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Parses an ISO YYYY-MM-DD string into a UTC Date at 00:00:00Z.
 */
export function parseIsoDateUtc(isoDate: string): Date {
  const parts = isoDate.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * Formats a UTC Date as YYYY-MM-DD.
 */
export function formatIsoDateUtc(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the ISO weekday (1 = Monday .. 7 = Sunday) for a YYYY-MM-DD date.
 */
export function getIsoDayOfWeek(isoDate: string): number {
  const utcDay = parseIsoDateUtc(isoDate).getUTCDay(); // 0 = Sun .. 6 = Sat
  return utcDay === 0 ? 7 : utcDay;
}

/**
 * Returns the UTC Date corresponding to the Monday of the ISO week containing `isoDate`.
 */
export function getWeek1MondayUtc(startDate: string): Date {
  const startUtc = parseIsoDateUtc(startDate);
  const isoDay = getIsoDayOfWeek(startDate);
  const monday = new Date(startUtc.getTime());
  monday.setUTCDate(monday.getUTCDate() - (isoDay - 1));
  return monday;
}

/**
 * Computes the ISO YYYY-MM-DD date for a workout given plan startDate, weekNumber (1-based),
 * and ISO dayOfWeek (1=Monday .. 7=Sunday).
 */
export function computeWorkoutDate(
  startDate: string,
  weekNumber: number,
  dayOfWeek: number,
): string {
  const week1Monday = getWeek1MondayUtc(startDate);
  const offsetDays = (weekNumber - 1) * 7 + (dayOfWeek - 1);
  const target = new Date(week1Monday.getTime());
  target.setUTCDate(target.getUTCDate() + offsetDays);
  return formatIsoDateUtc(target);
}

export const IsoDateSchema = z
  .string()
  .regex(ISO_DATE_REGEX, 'Expected ISO date string in YYYY-MM-DD format')
  .refine(isValidIsoDate, 'Invalid calendar date');

export const IdentifierSchema = z
  .string()
  .regex(IDENTIFIER_REGEX, 'Identifier must match ^[a-zA-Z0-9_-]+$');

export const PaceZoneSchema = z.enum([
  'RECOVERY',
  'E',
  'M',
  'T',
  'I',
  'R',
  'FREE',
]);

export const HrZoneSchema = z.enum(['Z1', 'Z2', 'Z3', 'Z4', 'Z5']);

export const PhaseTypeSchema = z.enum([
  'base',
  'build',
  'peak',
  'taper',
  'recovery',
]);

export const PaceSystemSchema = z.enum(['vdot', 'threshold_pct', 'custom']);
export const PacePolicySchema = z.enum(['dynamic', 'locked']);
export const SurfaceTypeSchema = z.enum([
  'road',
  'track',
  'trail',
  'treadmill',
  'any',
]);

export const WorkoutTypeSchema = z.enum([
  'easy',
  'recovery',
  'long',
  'tempo',
  'threshold',
  'interval',
  'repetition',
  'fartlek',
  'progression',
  'marathon_pace',
  'strides',
  'race',
  'cross_training',
  'rest',
]);

export const StepRoleSchema = z.enum([
  'warmup',
  'work',
  'recovery',
  'rest',
  'cooldown',
  'strides',
]);

export const WorkoutStatusSchema = z.enum([
  'planned',
  'completed',
  'skipped',
  'modified',
]);

export const VariantChoiceSchema = z.enum(['A', 'B']);

export const StepTargetSchema = z
  .object({
    paceZone: PaceZoneSchema.optional(),
    paceRangeSecPerKm: z
      .tuple([
        z.number().int().min(120).max(900),
        z.number().int().min(120).max(900),
      ])
      .optional(),
    hrZone: HrZoneSchema.optional(),
    hrBpmRange: z
      .tuple([
        z.number().int().min(60).max(230),
        z.number().int().min(60).max(230),
      ])
      .optional(),
    rpeRange: z
      .tuple([
        z.number().int().min(1).max(10),
        z.number().int().min(1).max(10),
      ])
      .optional(),
  })
  .strict()
  .superRefine((target, ctx) => {
    if (
      target.paceRangeSecPerKm &&
      target.paceRangeSecPerKm[0] > target.paceRangeSecPerKm[1]
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['paceRangeSecPerKm'],
        message: `paceRangeSecPerKm fastSec (${target.paceRangeSecPerKm[0]}) must be <= slowSec (${target.paceRangeSecPerKm[1]})`,
      });
    }
    if (
      target.hrBpmRange &&
      target.hrBpmRange[0] > target.hrBpmRange[1]
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['hrBpmRange'],
        message: `hrBpmRange min (${target.hrBpmRange[0]}) must be <= max (${target.hrBpmRange[1]})`,
      });
    }
    if (
      target.rpeRange &&
      target.rpeRange[0] > target.rpeRange[1]
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['rpeRange'],
        message: `rpeRange min (${target.rpeRange[0]}) must be <= max (${target.rpeRange[1]})`,
      });
    }
  });

export const StepDurationSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('distance'),
      meters: z.number().min(10),
    })
    .strict(),
  z
    .object({
      kind: z.literal('time'),
      seconds: z.number().int().min(5),
    })
    .strict(),
  z
    .object({
      kind: z.literal('lap_button'),
    })
    .strict(),
]);

export const AtomicStepSchema = z
  .object({
    kind: z.literal('step'),
    role: StepRoleSchema,
    label: z.string().max(80).optional(),
    duration: StepDurationSchema,
    target: StepTargetSchema.optional(),
    audioCue: z.string().max(120).optional(),
  })
  .strict();

export const RepeatBlockSchema: z.ZodType<RepeatBlock> = z.lazy(() =>
  z
    .object({
      kind: z.literal('repeat'),
      label: z.string().max(80).optional(),
      repeats: z.number().int().min(2).max(50),
      steps: z.array(WorkoutStepNodeSchema).min(1),
    })
    .strict(),
);

export const WorkoutStepNodeSchema: z.ZodType<WorkoutStepNode> = z.lazy(() =>
  z.union([AtomicStepSchema, RepeatBlockSchema]),
);

export const WorkoutVariantSchema = z
  .object({
    title: z.string().min(1).max(100),
    summary: z.string().max(500).optional(),
    surface: SurfaceTypeSchema.optional(),
    estimatedDistanceMeters: z.number().min(0).optional(),
    estimatedDurationSec: z.number().int().min(0).optional(),
    recommendedShoe: z.string().min(1).max(100).optional(),
    steps: z.array(WorkoutStepNodeSchema),
  })
  .strict();

export const PlannedWorkoutSchema = z
  .object({
    id: IdentifierSchema,
    dayOfWeek: z.number().int().min(1).max(7),
    date: IsoDateSchema.optional(),
    type: WorkoutTypeSchema,
    estimatedTss: z.number().min(0).optional(),
    recommendedShoe: z.string().min(1).max(100).optional(),
    primary: WorkoutVariantSchema,
    alternative: WorkoutVariantSchema.optional(),
    activeVariant: VariantChoiceSchema.optional(),
    status: WorkoutStatusSchema.optional(),
    linkedActivityId: z.string().optional(),
  })
  .strict();

export const PlanShoeSpecSchema = z
  .object({
    name: z.string().min(1).max(100),
    brand: z.string().max(60).optional(),
    initialDistanceMeters: z.number().min(0).optional(),
    maxDistanceMeters: z.number().min(1000).optional(),
    defaultForTypes: z.array(WorkoutTypeSchema).optional(),
  })
  .strict();

export const PlanPhaseSchema = z
  .object({
    id: IdentifierSchema,
    name: z.string().min(1),
    type: PhaseTypeSchema,
    startWeek: z.number().int().min(1),
    endWeek: z.number().int().min(1),
    focus: z.string().optional(),
  })
  .strict()
  .superRefine((phase, ctx) => {
    if (phase.startWeek > phase.endWeek) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endWeek'],
        message: `Phase "${phase.id}" startWeek (${phase.startWeek}) must be <= endWeek (${phase.endWeek})`,
      });
    }
  });

export const PlanWeekSchema = z
  .object({
    weekNumber: z.number().int().min(1),
    phaseId: z.string().min(1),
    targetDistanceMeters: z.number().min(0).optional(),
    maxDistanceMeters: z.number().min(0).optional(),
    targetTss: z.number().min(0).optional(),
    notes: z.string().optional(),
    workouts: z.array(PlannedWorkoutSchema),
  })
  .strict();

export const GoalRaceSchema = z
  .object({
    name: z.string().optional(),
    date: IsoDateSchema.optional(),
    distanceMeters: z.number().min(100).optional(),
    targetTimeSec: z.number().int().min(10).optional(),
  })
  .strict();

export const PlanMetaSchema = z
  .object({
    title: z.string().min(1).max(120),
    description: z.string().max(1000).optional(),
    author: z.string().max(100).optional(),
    startDate: IsoDateSchema,
    goalRace: GoalRaceSchema.optional(),
    paceSystem: PaceSystemSchema.optional(),
    pacePolicy: PacePolicySchema.optional(),
    referenceVdot: z.number().min(20).max(90).optional(),
    tags: z.array(z.string()).optional(),
  })
  .strict();

export const OpenRunnerPlanV1Schema = z
  .object({
    schemaVersion: z.literal('1.0.0'),
    meta: PlanMetaSchema,
    shoes: z.array(PlanShoeSpecSchema).optional(),
    phases: z.array(PlanPhaseSchema).min(1),
    weeks: z.array(PlanWeekSchema).min(1),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const phaseIds = new Set(plan.phases.map((p) => p.id));
    plan.weeks.forEach((week, idx) => {
      if (!phaseIds.has(week.phaseId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['weeks', idx, 'phaseId'],
          message: `Week ${week.weekNumber} references unknown phaseId "${week.phaseId}"`,
        });
      }
    });
  });

/**
 * Stage-1 Two-Stage Generation schema: compact periodization blueprint
 * generated before expanding individual workout step trees in Stage 2.
 */
export const MacroWeekOutlineSchema = z
  .object({
    weekNumber: z.number().int().min(1),
    phaseId: z.string().min(1),
    targetDistanceMeters: z.number().min(0),
    maxDistanceMeters: z.number().min(0).optional(),
    targetTss: z.number().min(0).optional(),
    keySessionsSummary: z.string().min(1).max(500),
  })
  .strict();

export const MacroOutlineSchema = z
  .object({
    schemaVersion: z.literal('1.0.0').optional(),
    meta: PlanMetaSchema,
    phases: z.array(PlanPhaseSchema).min(1),
    weekOutlines: z.array(MacroWeekOutlineSchema).min(1),
  })
  .strict()
  .superRefine((outline, ctx) => {
    const phaseIds = new Set(outline.phases.map((p) => p.id));
    outline.weekOutlines.forEach((week, idx) => {
      if (!phaseIds.has(week.phaseId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['weekOutlines', idx, 'phaseId'],
          message: `Week outline ${week.weekNumber} references unknown phaseId "${week.phaseId}"`,
        });
      }
    });
  });

export type MacroWeekOutline = z.infer<typeof MacroWeekOutlineSchema>;
export type MacroOutline = z.infer<typeof MacroOutlineSchema>;

/**
 * Stage-2 Two-Stage Generation response wrapper: batch of expanded PlanWeeks.
 */
export const Stage2WeeksBatchSchema = z
  .object({
    weeks: z.array(PlanWeekSchema).min(1),
  })
  .strict();

/**
 * Immutably returns a copy of `plan` where every workout missing an explicit `date`
 * has its `date` populated from `plan.meta.startDate + week.weekNumber + workout.dayOfWeek`.
 * Workouts that already carry an explicit `date` keep it unchanged.
 */
export function normalizePlanDates(plan: OpenRunnerPlanV1): OpenRunnerPlanV1 {
  const startDate = plan.meta.startDate;
  return {
    ...plan,
    meta: {
      ...plan.meta,
      ...(plan.meta.goalRace ? { goalRace: { ...plan.meta.goalRace } } : {}),
      ...(plan.meta.tags ? { tags: [...plan.meta.tags] } : {}),
    },
    phases: plan.phases.map((phase) => ({ ...phase })),
    weeks: plan.weeks.map((week) => ({
      ...week,
      workouts: week.workouts.map((workout) => ({
        ...workout,
        date:
          workout.date ??
          computeWorkoutDate(startDate, week.weekNumber, workout.dayOfWeek),
      })),
    })),
  };
}
