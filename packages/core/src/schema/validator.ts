import { z } from 'zod';
import type { OpenRunnerPatchV1, OpenRunnerPlanV1, PlanShoeSpec, WorkoutType } from '../types';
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

function parseJsonWithRepair(
  rawText: string,
  warnings: string[],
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
    const normalized = normalizeParsedTree(parsed, '', warnings);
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
  const parsedJson = parseJsonWithRepair(rawText, warnings);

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
): ParseRepairResult<OpenRunnerPatchV1> {
  const warnings: string[] = [];
  const parsedJson = parseJsonWithRepair(rawText, warnings);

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
  const parsedJson = parseJsonWithRepair(rawText, warnings);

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
