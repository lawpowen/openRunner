import type {
  OpenRunnerPatchV1,
  OpenRunnerPlanV1,
  PlanDiffItem,
  PlannedWorkout,
  PlanWeek,
  WorkoutStepNode,
  WorkoutVariant,
} from '../types';
import {
  computeWorkoutDate,
  getIsoDayOfWeek,
  getWeek1MondayUtc,
  isValidIsoDate,
  normalizePlanDates,
  parseIsoDateUtc,
} from '../schema/plan.schema';

export interface PatchPreviewResult {
  updatedPlan: OpenRunnerPlanV1;
  diffs: PlanDiffItem[];
  errors: string[];
}

const MS_PER_DAY = 86_400_000;

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function findWorkoutLocation(
  plan: OpenRunnerPlanV1,
  workoutId: string,
): { week: PlanWeek; workoutIndex: number; workout: PlannedWorkout } | null {
  for (const week of plan.weeks) {
    const idx = week.workouts.findIndex((w) => w.id === workoutId);
    if (idx !== -1) {
      const workout = week.workouts[idx];
      if (workout) {
        return { week, workoutIndex: idx, workout };
      }
    }
  }
  return null;
}

function scaleStepNodes(
  steps: WorkoutStepNode[],
  scaleFactor: number,
): WorkoutStepNode[] {
  return steps.map((node) => {
    if (node.kind === 'repeat') {
      return {
        ...node,
        steps: scaleStepNodes(node.steps, scaleFactor),
      };
    }

    if (node.duration.kind === 'distance') {
      return {
        ...node,
        duration: {
          kind: 'distance',
          meters: Math.max(10, Math.round(node.duration.meters * scaleFactor)),
        },
      };
    }

    if (node.duration.kind === 'time') {
      return {
        ...node,
        duration: {
          kind: 'time',
          seconds: Math.max(5, Math.round(node.duration.seconds * scaleFactor)),
        },
      };
    }

    return {
      ...node,
      duration: { kind: 'lap_button' },
    };
  });
}

function scaleVariant(
  variant: WorkoutVariant,
  scaleFactor: number,
): WorkoutVariant {
  return {
    ...variant,
    ...(variant.estimatedDistanceMeters !== undefined
      ? {
          estimatedDistanceMeters: Math.max(
            0,
            Math.round(variant.estimatedDistanceMeters * scaleFactor),
          ),
        }
      : {}),
    ...(variant.estimatedDurationSec !== undefined
      ? {
          estimatedDurationSec: Math.max(
            0,
            Math.round(variant.estimatedDurationSec * scaleFactor),
          ),
        }
      : {}),
    steps: scaleStepNodes(variant.steps, scaleFactor),
  };
}

function computeWeekNumberForDate(startDate: string, targetDate: string): number {
  const week1Monday = getWeek1MondayUtc(startDate);
  const targetUtc = parseIsoDateUtc(targetDate);
  const diffDays = Math.floor(
    (targetUtc.getTime() - week1Monday.getTime()) / MS_PER_DAY,
  );
  return Math.floor(diffDays / 7) + 1;
}

function formatKm(meters: number | undefined): string {
  if (meters === undefined) return 'N/A';
  return `${(meters / 1000).toFixed(1)} km`;
}

/**
 * Immutably previews applying an `OpenRunnerPatchV1` onto an `OpenRunnerPlanV1`.
 * Returns the updated plan clone, structured human-readable visual `diffs`, and any
 * non-fatal `errors` encountered (e.g. missing workout IDs or missing Plan B variant).
 */
export function previewPlanPatch(
  plan: OpenRunnerPlanV1,
  patch: OpenRunnerPatchV1,
): PatchPreviewResult {
  const updatedPlan = normalizePlanDates(deepClone(plan));
  const diffs: PlanDiffItem[] = [];
  const errors: string[] = [];

  for (const op of patch.operations) {
    switch (op.op) {
      case 'reschedule': {
        if (!isValidIsoDate(op.newDate)) {
          errors.push(
            `Invalid newDate "${op.newDate}" for reschedule of workout "${op.workoutId}".`,
          );
          break;
        }
        const loc = findWorkoutLocation(updatedPlan, op.workoutId);
        if (!loc) {
          errors.push(
            `Workout "${op.workoutId}" not found for reschedule operation.`,
          );
          break;
        }

        const beforeDate =
          loc.workout.date ??
          computeWorkoutDate(
            updatedPlan.meta.startDate,
            loc.week.weekNumber,
            loc.workout.dayOfWeek,
          );
        const title = loc.workout.primary.title;
        const newDayOfWeek = getIsoDayOfWeek(op.newDate);

        loc.workout.date = op.newDate;
        loc.workout.dayOfWeek = newDayOfWeek;
        if (loc.workout.status !== 'completed') {
          loc.workout.status = 'modified';
        }

        // If rescheduled date falls in another existing week in the plan, relocate cleanly
        const targetWeekNum = computeWeekNumberForDate(
          updatedPlan.meta.startDate,
          op.newDate,
        );
        if (targetWeekNum !== loc.week.weekNumber) {
          const destWeek = updatedPlan.weeks.find(
            (w) => w.weekNumber === targetWeekNum,
          );
          if (destWeek) {
            const [moved] = loc.week.workouts.splice(loc.workoutIndex, 1);
            if (moved) {
              destWeek.workouts.push(moved);
              destWeek.workouts.sort((a, b) => a.dayOfWeek - b.dayOfWeek);
            }
          }
        } else {
          loc.week.workouts.sort((a, b) => a.dayOfWeek - b.dayOfWeek);
        }

        diffs.push({
          op: 'reschedule',
          targetId: op.workoutId,
          description: `Reschedule "${title}" from ${beforeDate} to ${op.newDate}`,
          beforeSummary: `${beforeDate} — ${title}`,
          afterSummary: `${op.newDate} — ${title}`,
        });
        break;
      }

      case 'swap_variant': {
        const loc = findWorkoutLocation(updatedPlan, op.workoutId);
        if (!loc) {
          errors.push(
            `Workout "${op.workoutId}" not found for swap_variant operation.`,
          );
          break;
        }
        if (op.variant === 'B' && !loc.workout.alternative) {
          errors.push(
            `Workout "${op.workoutId}" does not define a Plan B alternative variant.`,
          );
          break;
        }

        const beforeVariant = loc.workout.activeVariant ?? 'A';
        const beforeTitle =
          beforeVariant === 'B' && loc.workout.alternative
            ? loc.workout.alternative.title
            : loc.workout.primary.title;

        loc.workout.activeVariant = op.variant;
        const afterTitle =
          op.variant === 'B' && loc.workout.alternative
            ? loc.workout.alternative.title
            : loc.workout.primary.title;

        diffs.push({
          op: 'swap_variant',
          targetId: op.workoutId,
          description: `Switch "${loc.workout.primary.title}" from Plan ${beforeVariant} to Plan ${op.variant}`,
          beforeSummary: `Plan ${beforeVariant}: ${beforeTitle}`,
          afterSummary: `Plan ${op.variant}: ${afterTitle}`,
        });
        break;
      }

      case 'scale_week_volume': {
        if (!Number.isFinite(op.scaleFactor) || op.scaleFactor <= 0) {
          errors.push(
            `Invalid scaleFactor (${op.scaleFactor}) for week ${op.weekNumber}.`,
          );
          break;
        }
        const week = updatedPlan.weeks.find(
          (w) => w.weekNumber === op.weekNumber,
        );
        if (!week) {
          errors.push(
            `Week ${op.weekNumber} not found for scale_week_volume operation.`,
          );
          break;
        }

        const beforeTargetDist = week.targetDistanceMeters;
        const beforeTargetTss = week.targetTss;

        if (week.targetDistanceMeters !== undefined) {
          week.targetDistanceMeters = Math.max(
            0,
            Math.round(week.targetDistanceMeters * op.scaleFactor),
          );
        }
        if (week.maxDistanceMeters !== undefined) {
          week.maxDistanceMeters = Math.max(
            0,
            Math.round(week.maxDistanceMeters * op.scaleFactor),
          );
        }
        if (week.targetTss !== undefined) {
          week.targetTss = Math.max(
            0,
            Math.round(week.targetTss * op.scaleFactor),
          );
        }

        let scaledWorkoutsCount = 0;
        week.workouts = week.workouts.map((workout) => {
          if (workout.status === 'completed' || workout.status === 'skipped') {
            return workout;
          }
          scaledWorkoutsCount += 1;
          return {
            ...workout,
            ...(workout.estimatedTss !== undefined
              ? {
                  estimatedTss: Math.max(
                    0,
                    Math.round(workout.estimatedTss * op.scaleFactor),
                  ),
                }
              : {}),
            primary: scaleVariant(workout.primary, op.scaleFactor),
            ...(workout.alternative
              ? { alternative: scaleVariant(workout.alternative, op.scaleFactor) }
              : {}),
          };
        });

        const pctDelta = Math.round((op.scaleFactor - 1) * 100);
        const sign = pctDelta >= 0 ? '+' : '';

        diffs.push({
          op: 'scale_week_volume',
          targetId: `week-${op.weekNumber}`,
          description: `Scale Week ${op.weekNumber} volume to ${Math.round(op.scaleFactor * 100)}% (${sign}${pctDelta}%) across ${scaledWorkoutsCount} workout(s)`,
          beforeSummary: `Target ${formatKm(beforeTargetDist)}, TSS ${beforeTargetTss ?? 'N/A'}`,
          afterSummary: `Target ${formatKm(week.targetDistanceMeters)}, TSS ${week.targetTss ?? 'N/A'}`,
        });
        break;
      }

      case 'replace_workout': {
        const loc = findWorkoutLocation(updatedPlan, op.workoutId);
        if (!loc) {
          errors.push(
            `Workout "${op.workoutId}" not found for replace_workout operation.`,
          );
          break;
        }

        const beforeTitle = loc.workout.primary.title;
        const beforeType = loc.workout.type;
        const replacementClone = deepClone(op.replacement);
        if (!replacementClone.date) {
          replacementClone.date = computeWorkoutDate(
            updatedPlan.meta.startDate,
            loc.week.weekNumber,
            replacementClone.dayOfWeek,
          );
        }

        loc.week.workouts[loc.workoutIndex] = replacementClone;
        loc.week.workouts.sort((a, b) => a.dayOfWeek - b.dayOfWeek);

        diffs.push({
          op: 'replace_workout',
          targetId: op.workoutId,
          description: `Replace "${beforeTitle}" with "${replacementClone.primary.title}"`,
          beforeSummary: `${beforeType}: ${beforeTitle}`,
          afterSummary: `${replacementClone.type}: ${replacementClone.primary.title}`,
        });
        break;
      }

      case 'set_status': {
        const loc = findWorkoutLocation(updatedPlan, op.workoutId);
        if (!loc) {
          errors.push(
            `Workout "${op.workoutId}" not found for set_status operation.`,
          );
          break;
        }

        const beforeStatus = loc.workout.status ?? 'planned';
        loc.workout.status = op.status;

        diffs.push({
          op: 'set_status',
          targetId: op.workoutId,
          description: `Set "${loc.workout.primary.title}" status from ${beforeStatus} to ${op.status}`,
          beforeSummary: `Status: ${beforeStatus}`,
          afterSummary: `Status: ${op.status}`,
        });
        break;
      }
    }
  }

  return { updatedPlan, diffs, errors };
}
