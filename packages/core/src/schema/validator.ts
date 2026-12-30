import { z } from 'zod';
import type {
  OpenRunnerPatchV1,
  OpenRunnerPlanV1,
  PlannedWorkout,
  PlanShoeSpec,
  WorkoutType,
} from '../types';
import {
  MacroOutlineSchema,
  OpenRunnerPlanV1Schema,
  normalizePlanDates,
  type MacroOutline,
} from './plan.schema';
import { OpenRunnerPatchV1Schema } from './patch.schema';
import { buildAutoRepairPrompt } from '../ai/promptBuilder';

export interface ValidationErrorItem {
  path: string;
  message: string;
}

export type ParseRepairResult<T> =
  | { ok: true; data: T; warnings: string[] }
  | { ok: false; errors: ValidationErrorItem[]; repairPrompt: string };

/**
 * Parses a "m:ss" or "mm:ss" pace string (optionally suffixed with "/km")
 * into integer seconds per km. Returns null if not a valid pace string.
 */
function parseMmSsPaceToSec(raw: string): number | null {
  const cleaned = raw.trim().replace(/\s*\/km$/i, '').trim();
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(cleaned);
  if (!match) {
    return null;
  }
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  return minutes * 60 + seconds;
}

/**
 * Strips UTF-8 BOM, markdown code fences, and surrounding non-JSON prose.
 */
function extractJsonText(
  rawText: string,
  warnings: string[],
): string {
  let text = rawText.replace(/^\uFEFF/, '').trim();

  // Check for fenced code blocks: ```json ... ``` or ``` ... ```
  const fenceMatch = /```(?:json|jsonc|JSON)?\s*\r?\n?([\s\S]*?)```/.exec(text);
  if (fenceMatch && fenceMatch[1] !== undefined) {
    warnings.push('Stripped markdown code fences from JSON input.');
    text = fenceMatch[1].trim();
  } else {
    // If prose wraps a top-level JSON object, slice from first '{' to last '}'
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace > 0 || (lastBrace !== -1 && lastBrace < text.length - 1)) {
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        warnings.push('Extracted JSON object from surrounding non-JSON text.');
        text = text.slice(firstBrace, lastBrace + 1);
      }
    }
  }

  return text;
}

/**
 * Removes JS-style single-line (`//`) and block (`/* ... *\/`) comments as well as
 * trailing commas before `}` or `]`, while strictly preserving string literals.
 */
function repairJsonSyntax(input: string, warnings: string[]): string {
  // Pass 1: strip comments outside double-quoted strings
  let withoutComments = '';
  let inString = false;
  let escaped = false;
  let strippedComment = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    const next = input[i + 1];

    if (inString) {
      withoutComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      withoutComments += ch;
      continue;
    }

    // Single-line comment //
    if (ch === '/' && next === '/') {
      strippedComment = true;
      i += 2;
      while (i < input.length && input[i] !== '\n') {
        i += 1;
      }
      if (i < input.length && input[i] === '\n') {
        withoutComments += '\n';
      }
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      strippedComment = true;
      i += 2;
      while (
        i < input.length &&
        !(input[i] === '*' && input[i + 1] === '/')
      ) {
        i += 1;
      }
      i += 1; // loop increments past '/'
      continue;
    }

    withoutComments += ch;
  }

  if (strippedComment) {
    warnings.push('Stripped JSON comments outside string literals.');
  }

  // Pass 2: remove trailing commas before '}' or ']' outside string literals
  let result = '';
  inString = false;
  escaped = false;
  let fixedTrailingComma = false;

  for (let i = 0; i < withoutComments.length; i += 1) {
    const ch = withoutComments[i]!;

    if (inString) {
      result += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === ',') {
      // Look ahead past whitespace to see if next significant char is '}' or ']'
      let j = i + 1;
      while (j < withoutComments.length && /\s/.test(withoutComments[j]!)) {
        j += 1;
      }
      const nextSig = withoutComments[j];
      if (nextSig === '}' || nextSig === ']') {
        fixedTrailingComma = true;
        continue;
      }
    }

    result += ch;
  }

  if (fixedTrailingComma) {
    warnings.push('Removed trailing commas from JSON input.');
  }

  return result;
}

/**
 * Recursively walks a parsed JSON tree to normalize deterministic LLM quirks:
 * - Converts `"m:ss"` / `"mm:ss"` pace strings inside `paceRangeSecPerKm` into integer seconds.
 * - Converts `"m:ss-m:ss"` single-string `paceRangeSecPerKm` into `[fastSec, slowSec]`.
 * - Converts optional `simpleRun` shorthand on a `WorkoutVariant` into a 1-step `steps` array.
 */
function normalizeParsedTree(
  node: unknown,
  path: string,
  warnings: string[],
): unknown {
  if (Array.isArray(node)) {
    return node.map((item, idx) =>
      normalizeParsedTree(item, `${path}[${idx}]`, warnings),
    );
  }
  if (node === null || typeof node !== 'object') {
    return node;
  }

  const record = { ...(node as Record<string, unknown>) };

  // Normalize km-based shoe fields if an LLM emits initialDistanceKm / currentDistanceKm / maxDistanceKm
  if ('name' in record && typeof record.name === 'string') {
    const kmAliases: Array<[string, 'initialDistanceMeters' | 'maxDistanceMeters']> = [
      ['initialDistanceKm', 'initialDistanceMeters'],
      ['currentDistanceKm', 'initialDistanceMeters'],
      ['loggedDistanceKm', 'initialDistanceMeters'],
      ['maxDistanceKm', 'maxDistanceMeters'],
    ];
    for (const [alias, targetKey] of kmAliases) {
      if (alias in record && typeof record[alias] === 'number' && Number.isFinite(record[alias])) {
        if (!(targetKey in record)) {
          record[targetKey] = Math.round((record[alias] as number) * 1000);
        }
        delete record[alias];
        warnings.push(`Normalized shoe field "${alias}" to "${targetKey}" (meters) at ${path || '$'}.`);
      }
    }
  }

  // Normalize simpleRun shorthand on WorkoutVariant if steps is absent
  if (
    'simpleRun' in record &&
    !('steps' in record) &&
    record.simpleRun !== null &&
    typeof record.simpleRun === 'object'
  ) {
    const simple = record.simpleRun as Record<string, unknown>;
    const duration =
      typeof simple.distanceMeters === 'number'
        ? { kind: 'distance', meters: simple.distanceMeters }
        : typeof simple.durationSec === 'number'
          ? { kind: 'time', seconds: simple.durationSec }
          : { kind: 'lap_button' };
    const target: Record<string, unknown> = {};
    if (simple.paceZone !== undefined) target.paceZone = simple.paceZone;
    if (simple.paceRangeSecPerKm !== undefined) {
      target.paceRangeSecPerKm = simple.paceRangeSecPerKm;
    }
    if (simple.hrZone !== undefined) target.hrZone = simple.hrZone;
    if (simple.rpeRange !== undefined) target.rpeRange = simple.rpeRange;

    record.steps = [
      {
        kind: 'step',
        role: 'work',
        label: typeof record.title === 'string' ? record.title : 'Run',
        duration,
        ...(Object.keys(target).length > 0 ? { target } : {}),
      },
    ];
    delete record.simpleRun;
    warnings.push(`Normalized simpleRun shorthand into steps array at ${path || '$'}.`);
  }

  // Normalize paceRangeSecPerKm strings -> integer seconds
  if ('paceRangeSecPerKm' in record) {
    const rawRange = record.paceRangeSecPerKm;
    const rangePath = path ? `${path}.paceRangeSecPerKm` : 'paceRangeSecPerKm';

    if (typeof rawRange === 'string') {
      const pairMatch =
        /^(\d{1,2}:[0-5]\d)\s*(?:-|–|to)\s*(\d{1,2}:[0-5]\d)(?:\s*\/km)?$/i.exec(
          rawRange.trim(),
        );
      if (pairMatch && pairMatch[1] && pairMatch[2]) {
        const fast = parseMmSsPaceToSec(pairMatch[1]);
        const slow = parseMmSsPaceToSec(pairMatch[2]);
        if (fast !== null && slow !== null) {
          record.paceRangeSecPerKm = [fast, slow];
          warnings.push(
            `Normalized paceRangeSecPerKm string "${rawRange}" to [${fast}, ${slow}] at ${rangePath}.`,
          );
        }
      }
    } else if (Array.isArray(rawRange)) {
      record.paceRangeSecPerKm = rawRange.map((entry, idx) => {
        if (typeof entry === 'string') {
          const parsed = parseMmSsPaceToSec(entry);
          if (parsed !== null) {
            warnings.push(
              `Normalized pace string "${entry}" to ${parsed} sec/km at ${rangePath}[${idx}].`,
            );
            return parsed;
          }
        }
        return entry;
      });
    }
  }

  for (const key of Object.keys(record)) {
    const childPath = path ? `${path}.${key}` : key;
    record[key] = normalizeParsedTree(record[key], childPath, warnings);
  }

  return record;
}

function formatPath(segments: Array<string | number>): string {
  if (segments.length === 0) {
    return '$';
  }
  let out = '';
  for (const seg of segments) {
    if (typeof seg === 'number') {
      out += `[${seg}]`;
    } else {
      out += out.length === 0 ? seg : `.${seg}`;
    }
  }
  return out;
}

/**
 * Reads a value at a Zod path inside an unknown object so union errors can
 * select the relevant discriminated branch (`kind: "step"` vs `kind: "repeat"`).
 */
function getValueAtPath(
  root: unknown,
  segments: Array<string | number>,
): unknown {
  let curr: unknown = root;
  for (const seg of segments) {
    if (curr === null || curr === undefined) {
      return undefined;
    }
    if (typeof seg === 'number' && Array.isArray(curr)) {
      curr = curr[seg];
    } else if (typeof seg === 'string' && typeof curr === 'object') {
      curr = (curr as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return curr;
}

function flattenZodIssues(
  issues: z.ZodIssue[],
  rootInput: unknown,
): ValidationErrorItem[] {
  const out: ValidationErrorItem[] = [];

  for (const issue of issues) {
    if (issue.code === z.ZodIssueCode.invalid_union && issue.unionErrors.length > 0) {
      const valueAtIssue = getValueAtPath(rootInput, issue.path);
      const kindVal =
        valueAtIssue !== null &&
        typeof valueAtIssue === 'object' &&
        'kind' in valueAtIssue
          ? (valueAtIssue as Record<string, unknown>).kind
          : undefined;

      // Prefer the branch that did NOT fail on the `kind` literal itself
      let chosenBranch: z.ZodError | undefined;
      if (typeof kindVal === 'string') {
        chosenBranch = issue.unionErrors.find(
          (branchErr) =>
            !branchErr.issues.some(
              (sub) =>
                sub.path.length === issue.path.length + 1 &&
                sub.path[sub.path.length - 1] === 'kind',
            ),
        );
      }

      if (chosenBranch) {
        out.push(...flattenZodIssues(chosenBranch.issues, rootInput));
        continue;
      }
    }

    out.push({
      path: formatPath(issue.path),
      message: issue.message,
    });
  }

  // Deduplicate identical (path, message) pairs
  const seen = new Set<string>();
  return out.filter((err) => {
    const key = `${err.path}::${err.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function collectPlanCrossReferenceWarnings(
  plan: OpenRunnerPlanV1,
  warnings: string[],
): void {
  const phaseMap = new Map<string, { startWeek: number; endWeek: number }>();
  for (const phase of plan.phases) {
    if (phaseMap.has(phase.id)) {
      warnings.push(`Duplicate phase id "${phase.id}" found in phases.`);
    }
    phaseMap.set(phase.id, {
      startWeek: phase.startWeek,
      endWeek: phase.endWeek,
    });
  }

  const seenWeeks = new Set<number>();
  const seenWorkoutIds = new Set<string>();

  for (const week of plan.weeks) {
    if (seenWeeks.has(week.weekNumber)) {
      warnings.push(`Duplicate weekNumber ${week.weekNumber} found in weeks.`);
    }
    seenWeeks.add(week.weekNumber);

    const phase = phaseMap.get(week.phaseId);
    if (
      phase &&
      (week.weekNumber < phase.startWeek || week.weekNumber > phase.endWeek)
    ) {
      warnings.push(
        `Week ${week.weekNumber} falls outside phase "${week.phaseId}" range (${phase.startWeek}-${phase.endWeek}).`,
      );
    }

    if (
      week.targetDistanceMeters !== undefined &&
      week.maxDistanceMeters !== undefined &&
      week.targetDistanceMeters > week.maxDistanceMeters
    ) {
      warnings.push(
        `Week ${week.weekNumber} targetDistanceMeters (${week.targetDistanceMeters}) exceeds maxDistanceMeters (${week.maxDistanceMeters}).`,
      );
    }

    for (const workout of week.workouts) {
      if (seenWorkoutIds.has(workout.id)) {
        warnings.push(`Duplicate workout id "${workout.id}" found in plan.`);
      }
      seenWorkoutIds.add(workout.id);
    }
  }
}

const PLAN_ROOT_OPTIONAL_NULLABLE = ['shoes'] as const;

const META_OPTIONAL_NULLABLE = [
  'description',
  'author',
  'goalRace',
  'paceSystem',
  'pacePolicy',
  'referenceVdot',
  'tags',
] as const;

const GOAL_RACE_OPTIONAL_NULLABLE = [
  'name',
  'date',
  'distanceMeters',
  'targetTimeSec',
] as const;

const SHOE_OPTIONAL_NULLABLE = [
  'brand',
  'initialDistanceMeters',
  'maxDistanceMeters',
  'defaultForTypes',
] as const;

const PHASE_OPTIONAL_NULLABLE = ['focus'] as const;

const WEEK_OPTIONAL_NULLABLE = [
  'targetDistanceMeters',
  'maxDistanceMeters',
  'targetTss',
  'notes',
] as const;

const MACRO_WEEK_OPTIONAL_NULLABLE = [
  'maxDistanceMeters',
  'targetTss',
] as const;

const WORKOUT_OPTIONAL_NULLABLE = [
  'date',
  'estimatedTss',
  'recommendedShoe',
  'alternative',
  'activeVariant',
  'status',
  'linkedActivityId',
  'notes',
] as const;

const VARIANT_OPTIONAL_NULLABLE = [
  'summary',
  'surface',
  'estimatedDistanceMeters',
  'estimatedDurationSec',
  'recommendedShoe',
] as const;

const STEP_OPTIONAL_NULLABLE = ['label', 'audioCue'] as const;

const REPEAT_OPTIONAL_NULLABLE = ['label'] as const;

const TARGET_OPTIONAL_NULLABLE = [
  'paceZone',
  'paceRangeSecPerKm',
  'hrZone',
  'hrBpmRange',
  'rpeRange',
  'cadenceRangeSpm',
  'notes',
] as const;

const OPEN_DURATION_ALIASES = new Set([
  'open',
  'none',
  'lap',
  'lap_button',
  'until_lap',
  'rest',
  'free',
]);

function stripNullOptionalFields(
  obj: Record<string, unknown>,
  keys: readonly string[],
  path: string,
  warnings: string[],
): number {
  let removed = 0;
  for (const key of keys) {
    if (key in obj && obj[key] === null) {
      delete obj[key];
      removed += 1;
      warnings.push(`Removed null optional field "${key}" at ${path || '$'}.`);
    }
  }
  return removed;
}

function clampNonNegativeMetric(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  warnings: string[],
): void {
  const val = obj[key];
  if (typeof val === 'number' && Number.isFinite(val) && val < 0) {
    obj[key] = 0;
    warnings.push(`Clamped negative "${key}" (${val}) to 0 at ${path || '$'}.`);
  }
}

function normalizeStepDuration(
  rawDuration: unknown,
  path: string,
  warnings: string[],
): Record<string, unknown> {
  if (
    rawDuration === null ||
    rawDuration === undefined ||
    typeof rawDuration !== 'object' ||
    Array.isArray(rawDuration)
  ) {
    warnings.push(
      `Repaired missing/invalid step duration to { kind: "lap_button" } at ${path}.`,
    );
    return { kind: 'lap_button' };
  }

  const dur = { ...(rawDuration as Record<string, unknown>) };
  const rawKind =
    typeof dur.kind === 'string' ? dur.kind.trim().toLowerCase() : '';

  if (rawKind === 'time') {
    const parsed =
      typeof dur.seconds === 'number'
        ? dur.seconds
        : typeof dur.seconds === 'string' && dur.seconds.trim() !== ''
          ? Number(dur.seconds)
          : NaN;
    if (!Number.isFinite(parsed) || parsed < 5) {
      warnings.push(
        `Repaired invalid time duration (${String(dur.seconds)}) to { kind: "lap_button" } at ${path}.`,
      );
      return { kind: 'lap_button' };
    }
    const intSec = Math.round(parsed);
    if (intSec !== dur.seconds) {
      warnings.push(
        `Normalized time duration seconds (${String(dur.seconds)}) to ${intSec} at ${path}.`,
      );
    }
    if (Object.keys(dur).length > 2) {
      warnings.push(`Stripped extra fields from time duration at ${path}.`);
    }
    return { kind: 'time', seconds: intSec };
  }

  if (rawKind === 'distance') {
    const parsed =
      typeof dur.meters === 'number'
        ? dur.meters
        : typeof dur.meters === 'string' && dur.meters.trim() !== ''
          ? Number(dur.meters)
          : NaN;
    if (!Number.isFinite(parsed) || parsed < 10) {
      warnings.push(
        `Repaired invalid distance duration (${String(dur.meters)}) to { kind: "lap_button" } at ${path}.`,
      );
      return { kind: 'lap_button' };
    }
    if (parsed !== dur.meters) {
      warnings.push(
        `Normalized distance duration meters (${String(dur.meters)}) to ${parsed} at ${path}.`,
      );
    }
    if (Object.keys(dur).length > 2) {
      warnings.push(`Stripped extra fields from distance duration at ${path}.`);
    }
    return { kind: 'distance', meters: parsed };
  }

  if (rawKind === 'lap_button') {
    if (Object.keys(dur).length > 1) {
      warnings.push(`Stripped extra fields from lap_button duration at ${path}.`);
    }
    return { kind: 'lap_button' };
  }

  if (OPEN_DURATION_ALIASES.has(rawKind)) {
    warnings.push(
      `Normalized duration kind "${String(dur.kind)}" to { kind: "lap_button" } at ${path}.`,
    );
    return { kind: 'lap_button' };
  }

  return dur;
}

function normalizeStepTarget(
  rawTarget: unknown,
  path: string,
  warnings: string[],
): Record<string, unknown> {
  if (
    rawTarget === null ||
    rawTarget === undefined ||
    typeof rawTarget !== 'object' ||
    Array.isArray(rawTarget)
  ) {
    warnings.push(
      `Repaired null/invalid step target to { paceZone: "FREE" } at ${path}.`,
    );
    return { paceZone: 'FREE' };
  }

  const target = { ...(rawTarget as Record<string, unknown>) };
  stripNullOptionalFields(target, TARGET_OPTIONAL_NULLABLE, path, warnings);

  for (const key of ['paceZone', 'hrZone'] as const) {
    if (typeof target[key] === 'string' && target[key].trim() === '') {
      delete target[key];
      warnings.push(`Removed empty "${key}" from step target at ${path}.`);
    }
  }

  for (const key of ['paceRangeSecPerKm', 'hrBpmRange', 'rpeRange'] as const) {
    if (Array.isArray(target[key]) && target[key].length === 0) {
      delete target[key];
      warnings.push(`Removed empty "${key}" array from step target at ${path}.`);
    }
  }

  if (Object.keys(target).length === 0) {
    warnings.push(
      `Repaired empty step target to { paceZone: "FREE" } at ${path}.`,
    );
    return { paceZone: 'FREE' };
  }

  return target;
}

function normalizeStepArray(
  rawSteps: unknown[],
  path: string,
  warnings: string[],
): unknown[] {
  const out: unknown[] = [];

  for (let i = 0; i < rawSteps.length; i += 1) {
    const rawNode = rawSteps[i];
    const nodePath = `${path}[${i}]`;

    if (rawNode === null || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
      out.push(rawNode);
      continue;
    }

    const node = { ...(rawNode as Record<string, unknown>) };

    if (node.kind === 'repeat') {
      stripNullOptionalFields(node, REPEAT_OPTIONAL_NULLABLE, nodePath, warnings);
      const innerRaw = Array.isArray(node.steps) ? node.steps : [];
      const innerSteps = normalizeStepArray(
        innerRaw,
        `${nodePath}.steps`,
        warnings,
      );

      if (innerSteps.length === 0) {
        warnings.push(`Dropped empty repeat block at ${nodePath}.`);
        continue;
      }

      const rawRepeats =
        typeof node.repeats === 'number'
          ? node.repeats
          : typeof node.repeats === 'string' && node.repeats.trim() !== ''
            ? Number(node.repeats)
            : NaN;

      if (!Number.isFinite(rawRepeats) || rawRepeats < 1) {
        warnings.push(
          `Dropped repeat block with invalid repeats (${String(node.repeats)}) at ${nodePath}.`,
        );
        continue;
      }

      const roundedRepeats = Math.round(rawRepeats);
      if (roundedRepeats === 1) {
        warnings.push(`Unwrapped single-repeat block at ${nodePath}.`);
        out.push(...innerSteps);
        continue;
      }

      if (roundedRepeats > 50) {
        warnings.push(
          `Clamped repeat block repeats (${roundedRepeats}) to 50 at ${nodePath}.`,
        );
        node.repeats = 50;
      } else if (roundedRepeats !== node.repeats) {
        warnings.push(
          `Normalized repeat block repeats (${String(node.repeats)}) to ${roundedRepeats} at ${nodePath}.`,
        );
        node.repeats = roundedRepeats;
      }

      node.steps = innerSteps;
      out.push(node);
      continue;
    }

    if (node.kind === 'step' || 'duration' in node || 'role' in node) {
      stripNullOptionalFields(node, STEP_OPTIONAL_NULLABLE, nodePath, warnings);
      node.duration = normalizeStepDuration(
        node.duration,
        `${nodePath}.duration`,
        warnings,
      );
      if ('target' in node) {
        node.target = normalizeStepTarget(
          node.target,
          `${nodePath}.target`,
          warnings,
        );
      }
      out.push(node);
      continue;
    }

    out.push(node);
  }

  return out;
}

function normalizeVariantObject(
  rawVariant: unknown,
  workoutType: unknown,
  path: string,
  warnings: string[],
): unknown {
  if (
    rawVariant === null ||
    typeof rawVariant !== 'object' ||
    Array.isArray(rawVariant)
  ) {
    return rawVariant;
  }

  const variant = { ...(rawVariant as Record<string, unknown>) };
  stripNullOptionalFields(variant, VARIANT_OPTIONAL_NULLABLE, path, warnings);

  if (typeof variant.recommendedShoe === 'string' && variant.recommendedShoe.trim() === '') {
    delete variant.recommendedShoe;
    warnings.push(`Removed empty "recommendedShoe" at ${path}.`);
  }

  clampNonNegativeMetric(variant, 'estimatedDistanceMeters', path, warnings);
  clampNonNegativeMetric(variant, 'estimatedDurationSec', path, warnings);

  const isRest = workoutType === 'rest';
  const defaultTitle =
    typeof variant.title === 'string' && variant.title.trim().length > 0
      ? variant.title.trim().slice(0, 80)
      : isRest
        ? 'Rest Day'
        : 'Workout';

  const makeFallbackStep = () => ({
    kind: 'step',
    role: isRest ? 'recovery' : 'work',
    label: defaultTitle,
    duration: { kind: 'lap_button' },
    target: { paceZone: 'FREE' },
  });

  if (!Array.isArray(variant.steps)) {
    variant.steps = [makeFallbackStep()];
    warnings.push(
      `Synthesized fallback step for missing steps array at ${path}.`,
    );
  } else {
    const normalizedSteps = normalizeStepArray(
      variant.steps,
      `${path}.steps`,
      warnings,
    );
    if (normalizedSteps.length === 0 && !isRest) {
      variant.steps = [makeFallbackStep()];
      warnings.push(
        `Synthesized fallback step for empty steps array at ${path}.`,
      );
    } else {
      variant.steps = normalizedSteps;
    }
  }

  return variant;
}

function normalizeWorkoutObject(
  rawWorkout: unknown,
  path: string,
  warnings: string[],
): unknown {
  if (
    rawWorkout === null ||
    typeof rawWorkout !== 'object' ||
    Array.isArray(rawWorkout)
  ) {
    return rawWorkout;
  }

  const workout = { ...(rawWorkout as Record<string, unknown>) };
  stripNullOptionalFields(workout, WORKOUT_OPTIONAL_NULLABLE, path, warnings);

  if (typeof workout.date === 'string' && workout.date.trim() === '') {
    delete workout.date;
    warnings.push(`Removed empty "date" string at ${path}.`);
  }

  if (
    typeof workout.recommendedShoe === 'string' &&
    workout.recommendedShoe.trim() === ''
  ) {
    delete workout.recommendedShoe;
    warnings.push(`Removed empty "recommendedShoe" at ${path}.`);
  }

  clampNonNegativeMetric(workout, 'estimatedTss', path, warnings);

  if ('primary' in workout) {
    workout.primary = normalizeVariantObject(
      workout.primary,
      workout.type,
      `${path}.primary`,
      warnings,
    );
  }
  if ('alternative' in workout && workout.alternative !== undefined) {
    workout.alternative = normalizeVariantObject(
      workout.alternative,
      workout.type,
      `${path}.alternative`,
      warnings,
    );
  }

  return workout;
}

function normalizeMetaObject(
  rawMeta: unknown,
  path: string,
  warnings: string[],
): unknown {
  if (rawMeta === null || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
    return rawMeta;
  }

  const meta = { ...(rawMeta as Record<string, unknown>) };
  stripNullOptionalFields(meta, META_OPTIONAL_NULLABLE, path, warnings);

  if (
    meta.goalRace !== null &&
    typeof meta.goalRace === 'object' &&
    !Array.isArray(meta.goalRace)
  ) {
    const goalRace = { ...(meta.goalRace as Record<string, unknown>) };
    const removedCount = stripNullOptionalFields(
      goalRace,
      GOAL_RACE_OPTIONAL_NULLABLE,
      `${path}.goalRace`,
      warnings,
    );
    if (typeof goalRace.date === 'string' && goalRace.date.trim() === '') {
      delete goalRace.date;
      warnings.push(`Removed empty "date" string at ${path}.goalRace.`);
    }
    if (removedCount > 0 && Object.keys(goalRace).length === 0) {
      delete meta.goalRace;
      warnings.push(`Removed empty "goalRace" object at ${path}.`);
    } else {
      meta.goalRace = goalRace;
    }
  }

  return meta;
}

function normalizePhaseList(
  rawPhases: unknown,
  path: string,
  warnings: string[],
): unknown {
  if (!Array.isArray(rawPhases)) {
    return rawPhases;
  }
  return rawPhases.map((phase, idx) => {
    if (phase === null || typeof phase !== 'object' || Array.isArray(phase)) {
      return phase;
    }
    const copy = { ...(phase as Record<string, unknown>) };
    stripNullOptionalFields(
      copy,
      PHASE_OPTIONAL_NULLABLE,
      `${path}[${idx}]`,
      warnings,
    );
    return copy;
  });
}

function normalizePlanStructure(
  value: unknown,
  warnings: string[],
): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }

  const plan = { ...(value as Record<string, unknown>) };
  stripNullOptionalFields(plan, PLAN_ROOT_OPTIONAL_NULLABLE, '', warnings);

  if ('meta' in plan) {
    plan.meta = normalizeMetaObject(plan.meta, 'meta', warnings);
  }

  if (Array.isArray(plan.shoes)) {
    plan.shoes = plan.shoes.map((shoe, idx) => {
      if (shoe === null || typeof shoe !== 'object' || Array.isArray(shoe)) {
        return shoe;
      }
      const copy = { ...(shoe as Record<string, unknown>) };
      const shoePath = `shoes[${idx}]`;
      stripNullOptionalFields(copy, SHOE_OPTIONAL_NULLABLE, shoePath, warnings);
      clampNonNegativeMetric(copy, 'initialDistanceMeters', shoePath, warnings);
      return copy;
    });
  }

  if ('phases' in plan) {
    plan.phases = normalizePhaseList(plan.phases, 'phases', warnings);
  }

  if (Array.isArray(plan.weeks)) {
    plan.weeks = plan.weeks.map((week, wIdx) => {
      if (week === null || typeof week !== 'object' || Array.isArray(week)) {
        return week;
      }
      const copy = { ...(week as Record<string, unknown>) };
      const weekPath = `weeks[${wIdx}]`;
      stripNullOptionalFields(copy, WEEK_OPTIONAL_NULLABLE, weekPath, warnings);
      clampNonNegativeMetric(copy, 'targetDistanceMeters', weekPath, warnings);
      clampNonNegativeMetric(copy, 'maxDistanceMeters', weekPath, warnings);
      clampNonNegativeMetric(copy, 'targetTss', weekPath, warnings);
      if (Array.isArray(copy.workouts)) {
        copy.workouts = copy.workouts.map((wo, woIdx) =>
          normalizeWorkoutObject(wo, `${weekPath}.workouts[${woIdx}]`, warnings),
        );
      }
      return copy;
    });
  }

  return plan;
}

function normalizeMacroOutlineStructure(
  value: unknown,
  warnings: string[],
): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }

  const outline = { ...(value as Record<string, unknown>) };
  if ('meta' in outline) {
    outline.meta = normalizeMetaObject(outline.meta, 'meta', warnings);
  }
  if ('phases' in outline) {
    outline.phases = normalizePhaseList(outline.phases, 'phases', warnings);
  }
  if (Array.isArray(outline.weekOutlines)) {
    outline.weekOutlines = outline.weekOutlines.map((wo, idx) => {
      if (wo === null || typeof wo !== 'object' || Array.isArray(wo)) {
        return wo;
      }
      const copy = { ...(wo as Record<string, unknown>) };
      const woPath = `weekOutlines[${idx}]`;
      stripNullOptionalFields(
        copy,
        MACRO_WEEK_OPTIONAL_NULLABLE,
        woPath,
        warnings,
      );
      clampNonNegativeMetric(copy, 'targetDistanceMeters', woPath, warnings);
      clampNonNegativeMetric(copy, 'maxDistanceMeters', woPath, warnings);
      clampNonNegativeMetric(copy, 'targetTss', woPath, warnings);
      return copy;
    });
  }

  return outline;
}

export interface ParsePatchOptions {
  basePlan?: OpenRunnerPlanV1;
  defaultPlanId?: string;
}

function normalizePatchDateString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 8) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }
  const slashMatch = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(trimmed);
  if (slashMatch) {
    return `${slashMatch[1]}-${slashMatch[2]!.padStart(2, '0')}-${slashMatch[3]!.padStart(2, '0')}`;
  }
  return trimmed || undefined;
}

function canonicalWorkoutIdKey(id: string): string {
  return id
    .trim()
    .toLowerCase()
    .replace(/[-_\s]+/g, '_')
    .replace(/\b([wd])0+(\d+)/g, '$1$2');
}

function resolveWorkoutFromBasePlan(
  basePlan: OpenRunnerPlanV1 | undefined,
  rawId: unknown,
  hintDate?: string,
  hintWeek?: number,
  hintDay?: number,
): PlannedWorkout | undefined {
  if (!basePlan) return undefined;
  const idStr = typeof rawId === 'string' ? rawId.trim() : '';

  if (idStr) {
    for (const wk of basePlan.weeks) {
      const exact = wk.workouts.find((w) => w.id === idStr);
      if (exact) return exact;
    }
    const normKey = canonicalWorkoutIdKey(idStr);
    for (const wk of basePlan.weeks) {
      const fuzzy = wk.workouts.find((w) => canonicalWorkoutIdKey(w.id) === normKey);
      if (fuzzy) return fuzzy;
    }
  }

  if (hintDate && /^\d{4}-\d{2}-\d{2}$/.test(hintDate)) {
    for (const wk of basePlan.weeks) {
      const byDate = wk.workouts.find((w) => w.date === hintDate);
      if (byDate) return byDate;
    }
  }

  if (hintWeek !== undefined && hintDay !== undefined) {
    const wk = basePlan.weeks.find((w) => w.weekNumber === hintWeek);
    if (wk) {
      return wk.workouts.find((w) => w.dayOfWeek === hintDay);
    }
  }

  return undefined;
}

function toFiniteNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.trim().replace(/%$/, '').trim();
    if (!cleaned) return undefined;
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function normalizePatchOpAlias(rawOp: unknown): {
  op: string | undefined;
  defaultStatus?: 'skipped';
} {
  if (typeof rawOp !== 'string') return { op: undefined };
  const lower = rawOp.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['reschedule', 'move', 'move_workout', 'change_date', 'shift_workout'].includes(lower)) {
    return { op: 'reschedule' };
  }
  if (['swap_variant', 'switch_variant', 'toggle_variant', 'use_variant', 'change_variant'].includes(lower)) {
    return { op: 'swap_variant' };
  }
  if (['scale_week_volume', 'scale_week', 'scale_volume', 'adjust_week_volume', 'reduce_week_volume'].includes(lower)) {
    return { op: 'scale_week_volume' };
  }
  if (['replace_workout', 'update_workout', 'modify_workout', 'edit_workout', 'change_workout'].includes(lower)) {
    return { op: 'replace_workout' };
  }
  if (['skip_workout', 'skip'].includes(lower)) {
    return { op: 'set_status', defaultStatus: 'skipped' };
  }
  if (['set_status', 'update_status', 'mark_status'].includes(lower)) {
    return { op: 'set_status' };
  }
  return { op: rawOp.trim() };
}

function normalizePatchOperation(
  rawOp: unknown,
  idx: number,
  warnings: string[],
  options?: ParsePatchOptions,
): unknown {
  if (rawOp === null || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
    return rawOp;
  }

  const obj = rawOp as Record<string, unknown>;
  const { op: resolvedOp, defaultStatus } = normalizePatchOpAlias(
    obj.op ?? obj.type ?? obj.action ?? obj.operation,
  );
  if (resolvedOp && obj.op !== resolvedOp) {
    warnings.push(`Normalized patch operation alias "${String(obj.op ?? obj.type ?? obj.action)}" to "${resolvedOp}" at operations[${idx}].`);
  }

  const rawWorkoutId = obj.workoutId ?? obj.workout_id ?? obj.targetWorkoutId ?? obj.target_workout_id ?? obj.id;
  const hintDate = normalizePatchDateString(obj.date ?? obj.oldDate ?? obj.old_date ?? obj.workoutDate);
  const hintWeek = toFiniteNumber(obj.weekNumber ?? obj.week_number ?? obj.week ?? obj.weekIndex);
  const hintDay = toFiniteNumber(obj.dayOfWeek ?? obj.day_of_week ?? obj.day);

  const resolvedExisting = resolveWorkoutFromBasePlan(
    options?.basePlan,
    rawWorkoutId,
    hintDate,
    hintWeek !== undefined ? Math.round(hintWeek) : undefined,
    hintDay !== undefined ? Math.round(hintDay) : undefined,
  );
  const finalWorkoutId =
    resolvedExisting?.id ??
    (typeof rawWorkoutId === 'string' && rawWorkoutId.trim() ? rawWorkoutId.trim() : '');

  if (resolvedOp === 'reschedule') {
    const newDate = normalizePatchDateString(
      obj.newDate ?? obj.new_date ?? obj.date ?? obj.targetDate ?? obj.target_date ?? obj.toDate ?? obj.to_date,
    );
    return {
      op: 'reschedule',
      workoutId: finalWorkoutId,
      newDate: newDate ?? '',
    };
  }

  if (resolvedOp === 'swap_variant') {
    const rawVar = String(
      obj.variant ?? obj.activeVariant ?? obj.targetVariant ?? obj.toVariant ?? obj.choice ?? '',
    )
      .trim()
      .toLowerCase();
    const variant =
      rawVar === 'a' || rawVar === 'plan a' || rawVar === 'primary'
        ? 'A'
        : rawVar === 'b' || rawVar === 'plan b' || rawVar === 'alternative'
          ? 'B'
          : obj.variant;
    return {
      op: 'swap_variant',
      workoutId: finalWorkoutId,
      variant,
    };
  }

  if (resolvedOp === 'scale_week_volume') {
    const wkRaw = toFiniteNumber(obj.weekNumber ?? obj.week_number ?? obj.week ?? obj.weekIndex);
    const scaleCandidate = obj.scaleFactor ?? obj.scale_factor ?? obj.factor ?? obj.scale ?? obj.ratio ?? obj.multiplier ?? obj.percent;
    let scaleNum = toFiniteNumber(scaleCandidate);
    if (scaleNum !== undefined && scaleNum >= 30 && scaleNum <= 125) {
      scaleNum = Math.round(scaleNum) / 100;
      warnings.push(`Converted percentage scale value ${String(scaleCandidate)} to ${scaleNum} at operations[${idx}].`);
    }
    return {
      op: 'scale_week_volume',
      weekNumber: wkRaw !== undefined ? Math.round(wkRaw) : wkRaw,
      scaleFactor: scaleNum,
    };
  }

  if (resolvedOp === 'set_status') {
    const rawStatus = String(obj.status ?? obj.newStatus ?? obj.state ?? defaultStatus ?? '')
      .trim()
      .toLowerCase();
    const statusMap: Record<string, string> = {
      planned: 'planned',
      pending: 'planned',
      active: 'planned',
      todo: 'planned',
      skipped: 'skipped',
      skip: 'skipped',
      completed: 'completed',
      done: 'completed',
      complete: 'completed',
      modified: 'modified',
    };
    return {
      op: 'set_status',
      workoutId: finalWorkoutId,
      status: statusMap[rawStatus] ?? (defaultStatus ?? obj.status),
    };
  }

  if (resolvedOp === 'replace_workout') {
    const rawRepCandidate =
      obj.replacement ??
      obj.workout ??
      obj.newWorkout ??
      obj.new_workout ??
      obj.updatedWorkout ??
      obj.updated_workout ??
      obj.changes ??
      obj.patch;

    let repObj: Record<string, unknown>;
    if (rawRepCandidate && typeof rawRepCandidate === 'object' && !Array.isArray(rawRepCandidate)) {
      repObj = { ...(rawRepCandidate as Record<string, unknown>) };
    } else if (
      'title' in obj ||
      'primary' in obj ||
      'steps' in obj ||
      'type' in obj ||
      'summary' in obj
    ) {
      repObj = {};
      for (const k of [
        'id',
        'dayOfWeek',
        'date',
        'type',
        'status',
        'recommendedShoe',
        'estimatedTss',
        'primary',
        'alternative',
        'title',
        'summary',
        'surface',
        'steps',
        'estimatedDistanceMeters',
        'estimatedDurationSec',
      ]) {
        if (k in obj) repObj[k] = obj[k];
      }
    } else {
      return {
        op: 'replace_workout',
        workoutId: finalWorkoutId,
        replacement: rawRepCandidate,
      };
    }

    const repDate = normalizePatchDateString(repObj.date);
    const repMatchedExisting =
      resolvedExisting ??
      resolveWorkoutFromBasePlan(
        options?.basePlan,
        repObj.id,
        repDate,
        hintWeek !== undefined ? Math.round(hintWeek) : undefined,
        toFiniteNumber(repObj.dayOfWeek) !== undefined
          ? Math.round(toFiniteNumber(repObj.dayOfWeek)!)
          : undefined,
      );
    const effectiveWorkoutId =
      finalWorkoutId ||
      repMatchedExisting?.id ||
      (typeof repObj.id === 'string' ? repObj.id.trim() : '');

    // Gather flat primary variant fields if model omitted nested `primary` wrapper
    const FLAT_PRIMARY_KEYS = [
      'title',
      'summary',
      'surface',
      'steps',
      'estimatedDistanceMeters',
      'estimatedDurationSec',
      'recommendedShoe',
    ] as const;

    const hasExplicitPrimary =
      repObj.primary !== null &&
      typeof repObj.primary === 'object' &&
      !Array.isArray(repObj.primary);

    const flatPrimary: Record<string, unknown> = {};
    for (const key of FLAT_PRIMARY_KEYS) {
      if (key in repObj && key !== 'recommendedShoe') {
        flatPrimary[key] = repObj[key];
      }
    }

    if (!hasExplicitPrimary && Object.keys(flatPrimary).length > 0) {
      repObj.primary = flatPrimary;
      for (const key of Object.keys(flatPrimary)) {
        delete repObj[key];
      }
      warnings.push(`Wrapped flat variant fields into primary at operations[${idx}].replacement.`);
    }

    let hydrated: Record<string, unknown>;
    if (repMatchedExisting) {
      const existingPrimary = repMatchedExisting.primary;
      const incomingPrimary =
        repObj.primary && typeof repObj.primary === 'object' && !Array.isArray(repObj.primary)
          ? (repObj.primary as Record<string, unknown>)
          : {};

      const mergedPrimary: Record<string, unknown> = {
        ...existingPrimary,
        ...incomingPrimary,
      };

      // If estimatedDistanceMeters changed without new steps and existing has a single distance step, keep step aligned
      const newDist = toFiniteNumber(incomingPrimary.estimatedDistanceMeters);
      if (
        newDist !== undefined &&
        !('steps' in incomingPrimary) &&
        Array.isArray(existingPrimary.steps) &&
        existingPrimary.steps.length === 1 &&
        existingPrimary.steps[0]?.kind === 'step' &&
        existingPrimary.steps[0].duration.kind === 'distance'
      ) {
        mergedPrimary.steps = [
          {
            ...existingPrimary.steps[0],
            duration: { kind: 'distance', meters: Math.max(10, Math.round(newDist)) },
          },
        ];
      }

      hydrated = {
        ...repMatchedExisting,
        ...repObj,
        id: repObj.id ?? repMatchedExisting.id,
        dayOfWeek: repObj.dayOfWeek ?? repMatchedExisting.dayOfWeek,
        date: repDate ?? repMatchedExisting.date,
        type: repObj.type ?? repMatchedExisting.type,
        primary: mergedPrimary,
      };
      if (repObj.alternative === undefined && repMatchedExisting.alternative) {
        hydrated.alternative = repMatchedExisting.alternative;
      }
    } else {
      hydrated = {
        ...repObj,
        ...(effectiveWorkoutId && !repObj.id ? { id: effectiveWorkoutId } : {}),
        ...(repDate ? { date: repDate } : {}),
      };
    }

    // Strip any stray flat primary keys outside `primary`
    for (const key of ['title', 'summary', 'surface', 'steps', 'estimatedDistanceMeters', 'estimatedDurationSec']) {
      delete hydrated[key];
    }

    const normalizedReplacement = normalizeWorkoutObject(
      hydrated,
      `operations[${idx}].replacement`,
      warnings,
    );

    return {
      op: 'replace_workout',
      workoutId: effectiveWorkoutId,
      replacement: normalizedReplacement,
    };
  }

  return obj;
}

function normalizePatchStructure(
  value: unknown,
  warnings: string[],
  options?: ParsePatchOptions,
): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }

  let root = { ...(value as Record<string, unknown>) };
  if (root.patch && typeof root.patch === 'object' && !Array.isArray(root.patch)) {
    root = { ...(root.patch as Record<string, unknown>) };
    warnings.push('Unwrapped outer "patch" container.');
  } else if (root.planPatch && typeof root.planPatch === 'object' && !Array.isArray(root.planPatch)) {
    root = { ...(root.planPatch as Record<string, unknown>) };
    warnings.push('Unwrapped outer "planPatch" container.');
  }

  const schemaVersion = '1.0.0';
  const rawPlanId = root.planId ?? root.plan_id ?? options?.defaultPlanId ?? 'active-plan';
  const planId = typeof rawPlanId === 'string' && rawPlanId.trim() ? rawPlanId.trim() : (options?.defaultPlanId ?? 'active-plan');

  const rawRationale =
    root.rationale ?? root.reason ?? root.summary ?? root.description ?? 'Coach schedule adjustment';
  let rationale = typeof rawRationale === 'string' ? rawRationale.trim() : String(rawRationale ?? '').trim();
  if (!rationale) rationale = 'Coach schedule adjustment';
  if (rationale.length > 500) {
    rationale = rationale.slice(0, 497) + '...';
    warnings.push('Truncated rationale to 500 characters.');
  }

  let rawOps: unknown = root.operations ?? root.ops ?? root.changes ?? root.adjustments;
  if (typeof rawOps === 'string') {
    try {
      rawOps = JSON.parse(repairJsonSyntax(rawOps, warnings));
      warnings.push('Parsed stringified operations JSON array.');
    } catch {
      // Leave as string so Zod reports the error cleanly
    }
  }
  if (rawOps && typeof rawOps === 'object' && !Array.isArray(rawOps)) {
    rawOps = [rawOps];
    warnings.push('Wrapped single operation object into operations array.');
  }

  const normalizedOps = Array.isArray(rawOps)
    ? rawOps.map((op, idx) => normalizePatchOperation(op, idx, warnings, options))
    : rawOps;

  return {
    schemaVersion,
    planId,
    rationale,
    operations: normalizedOps,
  };
}

function parseJsonWithRepair(
  rawText: string,
  warnings: string[],
  mode: 'plan' | 'macro' | 'patch' = 'plan',
  patchOptions?: ParsePatchOptions,
): { ok: true; value: unknown } | { ok: false; error: ValidationErrorItem } {
  if (!rawText || rawText.trim().length === 0) {
    return {
      ok: false,
      error: { path: '$', message: 'Empty JSON input.' },
    };
  }

  const extracted = extractJsonText(rawText, warnings);
  const syntaxRepaired = repairJsonSyntax(extracted, warnings);

  try {
    const parsed: unknown = JSON.parse(syntaxRepaired);
    const treeNormalized = normalizeParsedTree(parsed, '', warnings);
    const normalized =
      mode === 'plan'
        ? normalizePlanStructure(treeNormalized, warnings)
        : mode === 'macro'
          ? normalizeMacroOutlineStructure(treeNormalized, warnings)
          : normalizePatchStructure(treeNormalized, warnings, patchOptions);
    return { ok: true, value: normalized };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: { path: '$', message: `Invalid JSON syntax: ${msg}` },
    };
  }
}

/**
 * Parses, deterministically repairs common LLM formatting issues, validates against
 * `OpenRunnerPlanV1Schema` (including phase/week cross-references and pace bounds),
 * and fills missing workout dates via `normalizePlanDates`.
 */
export function parseAndRepairPlanJson(
  rawText: string,
): ParseRepairResult<OpenRunnerPlanV1> {
  const warnings: string[] = [];
  const parsedJson = parseJsonWithRepair(rawText, warnings, 'plan');

  if (!parsedJson.ok) {
    const errors = [parsedJson.error];
    return {
      ok: false,
      errors,
      repairPrompt: buildAutoRepairPrompt(rawText, errors),
    };
  }

  const validated = OpenRunnerPlanV1Schema.safeParse(parsedJson.value);
  if (!validated.success) {
    const errors = flattenZodIssues(validated.error.issues, parsedJson.value);
    return {
      ok: false,
      errors,
      repairPrompt: buildAutoRepairPrompt(rawText, errors),
    };
  }

  const normalizedPlan = normalizePlanDates(validated.data);
  collectPlanCrossReferenceWarnings(normalizedPlan, warnings);

  return {
    ok: true,
    data: normalizedPlan,
    warnings,
  };
}

/**
 * Parses, deterministically repairs common LLM formatting issues, and validates
 * against `OpenRunnerPatchV1Schema`.
 */
export function parseAndRepairPatchJson(
  rawText: string,
  options?: ParsePatchOptions,
): ParseRepairResult<OpenRunnerPatchV1> {
  const warnings: string[] = [];
  const parsedJson = parseJsonWithRepair(rawText, warnings, 'patch', options);

  if (!parsedJson.ok) {
    const errors = [parsedJson.error];
    return {
      ok: false,
      errors,
      repairPrompt: buildAutoRepairPrompt(rawText, errors),
    };
  }

  const validated = OpenRunnerPatchV1Schema.safeParse(parsedJson.value);
  if (!validated.success) {
    const errors = flattenZodIssues(validated.error.issues, parsedJson.value);
    return {
      ok: false,
      errors,
      repairPrompt: buildAutoRepairPrompt(rawText, errors),
    };
  }

  return {
    ok: true,
    data: validated.data,
    warnings,
  };
}

/**
 * Parses, deterministically repairs, and validates a Stage-1 `MacroOutline`.
 */
export function parseAndRepairMacroOutlineJson(
  rawText: string,
): ParseRepairResult<MacroOutline> {
  const warnings: string[] = [];
  const parsedJson = parseJsonWithRepair(rawText, warnings, 'macro');

  if (!parsedJson.ok) {
    const errors = [parsedJson.error];
    return {
      ok: false,
      errors,
      repairPrompt: buildAutoRepairPrompt(rawText, errors),
    };
  }

  const validated = MacroOutlineSchema.safeParse(parsedJson.value);
  if (!validated.success) {
    const errors = flattenZodIssues(validated.error.issues, parsedJson.value);
    return {
      ok: false,
      errors,
      repairPrompt: buildAutoRepairPrompt(rawText, errors),
    };
  }

  return {
    ok: true,
    data: validated.data,
    warnings,
  };
}

/**
 * Extracts a deduplicated list of shoe specifications declared in `plan.shoes`
 * plus any shoe names referenced via `workout.recommendedShoe` or `variant.recommendedShoe`.
 * Useful when importing a plan to auto-create any shoes missing from the athlete's local roster.
 */
export function extractPlanShoeSpecs(plan: OpenRunnerPlanV1): PlanShoeSpec[] {
  const byKey = new Map<string, PlanShoeSpec>();
  const inferredTypes = new Map<string, Set<WorkoutType>>();

  const recordInferredType = (rawName: string | undefined, workoutType: WorkoutType) => {
    const trimmed = rawName?.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!inferredTypes.has(key)) {
      inferredTypes.set(key, new Set<WorkoutType>());
    }
    if (workoutType !== 'rest') {
      inferredTypes.get(key)!.add(workoutType);
    }
    if (!byKey.has(key)) {
      byKey.set(key, {
        name: trimmed,
        initialDistanceMeters: 0,
        maxDistanceMeters: 600_000,
      });
    }
  };

  for (const shoe of plan.shoes ?? []) {
    const trimmed = shoe.name.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    byKey.set(key, {
      name: trimmed,
      brand: shoe.brand?.trim() || undefined,
      initialDistanceMeters: shoe.initialDistanceMeters ?? 0,
      maxDistanceMeters: shoe.maxDistanceMeters ?? 600_000,
      defaultForTypes: shoe.defaultForTypes ? [...new Set(shoe.defaultForTypes)] : undefined,
    });
  }

  for (const week of plan.weeks) {
    for (const workout of week.workouts) {
      recordInferredType(workout.recommendedShoe, workout.type);
      recordInferredType(workout.primary.recommendedShoe, workout.type);
      recordInferredType(workout.alternative?.recommendedShoe, workout.type);
    }
  }

  return Array.from(byKey.entries()).map(([key, spec]) => {
    const types =
      spec.defaultForTypes && spec.defaultForTypes.length > 0
        ? spec.defaultForTypes
        : Array.from(inferredTypes.get(key) ?? []);
    return {
      ...spec,
      ...(types.length > 0 ? { defaultForTypes: types } : {}),
    };
  });
}
