import { z } from 'zod';
import {
  IsoDateSchema,
  PlannedWorkoutSchema,
  VariantChoiceSchema,
} from './plan.schema';

export const RescheduleOperationSchema = z
  .object({
    op: z.literal('reschedule'),
    workoutId: z.string().min(1),
    newDate: IsoDateSchema,
  })
  .strict();

export const SwapVariantOperationSchema = z
  .object({
    op: z.literal('swap_variant'),
    workoutId: z.string().min(1),
    variant: VariantChoiceSchema,
  })
  .strict();

export const ScaleWeekVolumeOperationSchema = z
  .object({
    op: z.literal('scale_week_volume'),
    weekNumber: z.number().int().min(1),
    scaleFactor: z.number().min(0.3).max(1.25),
  })
  .strict();

export const ReplaceWorkoutOperationSchema = z
  .object({
    op: z.literal('replace_workout'),
    workoutId: z.string().min(1),
    replacement: PlannedWorkoutSchema,
  })
  .strict();

export const SetStatusOperationSchema = z
  .object({
    op: z.literal('set_status'),
    workoutId: z.string().min(1),
    status: z.enum(['planned', 'skipped', 'completed', 'modified']),
  })
  .strict();

export const PatchOperationSchema = z.discriminatedUnion('op', [
  RescheduleOperationSchema,
  SwapVariantOperationSchema,
  ScaleWeekVolumeOperationSchema,
  ReplaceWorkoutOperationSchema,
  SetStatusOperationSchema,
]);

export const OpenRunnerPatchV1Schema = z
  .object({
    schemaVersion: z.literal('1.0.0'),
    planId: z.string().min(1),
    rationale: z.string().max(500),
    operations: z.array(PatchOperationSchema).min(1),
  })
  .strict();
