import type {
  AthleteContextSnapshot,
  CoachMemory,
  DistanceCategory,
  Locale,
  OpenRunnerPlanV1,
  PaceRangeSecPerKm,
  PaceZone,
  UnitSystem,
  VariantChoice,
} from '../types';
import type { MacroOutline } from '../schema/plan.schema';
import { sanitizeCoachMemoryForPrompt } from './harness/memoryFirewall';
import { toActivityDayKey, toLocalIsoDate } from '../utils/localDate';
import type { RoutedKnowledgeResult } from './harness/knowledgeRouter';
import {
  formatPmcDiagnosticsForPrompt,
  type PmcDiagnosticsSnapshot,
} from './harness/pmcDiagnostics';
import {
  formatWeekLoadSimulationForPrompt,
  type WeekLoadSimulationResult,
} from './harness/planLoadSimulator';

export interface PlanGoalInput {
  goalRaceName?: string;
  goalDistanceMeters?: number;
  goalDistanceLabel?: string;
  goalDate?: string;
  goalTimeSec?: number;
  isGeneralFitness?: boolean;
  startDate?: string;
  totalWeeks?: number;
  daysPerWeek?: number;
  longRunDay?: string;
  currentWeeklyKm?: number;
  notes?: string;
}

export interface ActivePlanWorkoutSummary {
  id: string;
  date?: string;
  dayOfWeek: number;
  type: string;
  title: string;
  status?: string;
  activeVariant?: VariantChoice;
  hasAlternative?: boolean;
  alternativeTitle?: string;
  estimatedDistanceMeters?: number;
  estimatedTss?: number;
}

export interface ActivePlanWeekSummary {
  weekNumber: number;
  phaseName?: string;
  targetDistanceMeters?: number;
  maxDistanceMeters?: number;
  targetTss?: number;
  workouts: ActivePlanWorkoutSummary[];
}

export interface ActivePlanSummary {
  planId: string;
  title: string;
  currentWeekNumber?: number;
  weeks: ActivePlanWeekSummary[];
}

export interface PromptValidationError {
  path: string;
  message: string;
}

const KM_PER_MILE = 1.609344;

function formatPace(secPerKm: number, unit: UnitSystem): string {
  const secPerUnit =
    unit === 'imperial' ? Math.round(secPerKm * KM_PER_MILE) : Math.round(secPerKm);
  const mins = Math.floor(secPerUnit / 60);
  const secs = secPerUnit % 60;
  const suffix = unit === 'imperial' ? '/mi' : '/km';
  return `${mins}:${String(secs).padStart(2, '0')} ${suffix}`;
}

function formatPaceRange(range: PaceRangeSecPerKm, unit: UnitSystem): string {
  const fast = formatPace(range[0], unit).replace(/ \/(km|mi)$/, '');
  const slow = formatPace(range[1], unit);
  return `${fast}-${slow}`;
}

function formatDurationHms(totalSec: number): string {
  const rounded = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(rounded / 3600);
  const mins = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatDistance(meters: number, unit: UnitSystem): string {
  if (unit === 'imperial') {
    return `${(meters / (KM_PER_MILE * 1000)).toFixed(2)} mi`;
  }
  return `${(meters / 1000).toFixed(2)} km`;
}

function formatPrEntry(
  context: AthleteContextSnapshot,
  category: DistanceCategory,
): string {
  const pr = context.allTimePrs[category];
  if (!pr) {
    return 'N/A';
  }
  return `${formatDurationHms(pr.durationSec)} (VDOT ${pr.estimatedVdot.toFixed(1)}, ${toActivityDayKey(pr.achievedAt)})`;
}

function formatPaceZonesBlock(context: AthleteContextSnapshot): string {
  const unit = context.profile.unitSystem;
  const order: Array<Exclude<PaceZone, 'FREE'>> = [
    'RECOVERY',
    'E',
    'M',
    'T',
    'I',
    'R',
  ];
  return order
    .map((zone) => {
      const range = context.paceZones.zones[zone];
      return `  - ${zone}: ${formatPaceRange(range, unit)} (${range[0]}-${range[1]} sec/km)`;
    })
    .join('\n');
}

function formatAthleteProfileSection(
  context: AthleteContextSnapshot,
  goalInput?: PlanGoalInput,
): string {
  const unit = context.profile.unitSystem;
  const thresholdSec =
    context.profile.thresholdPaceSecPerKm ??
    context.paceZones.thresholdPaceSecPerKm;
  const ctl = context.latestFitness
    ? context.latestFitness.ctl.toFixed(1)
    : 'N/A';
  const atl = context.latestFitness
    ? context.latestFitness.atl.toFixed(1)
    : 'N/A';
  const tsb = context.latestFitness
    ? context.latestFitness.tsb.toFixed(1)
    : 'N/A';
  const loadLine = context.latestFitness
    ? `- Training Load State (Banister/Coggan daily TRIMP/rTSS load points, NOT km/week): CTL (Fitness)=${ctl} [42d EMA], ATL (Fatigue)=${atl} [7d EMA], TSB (Form)=${tsb} [today's pre-session form = prevDayCTL - prevDayATL; positive=fresh, negative=fatigued; tomorrow's projected TSB = today's CTL - ATL = ${(context.latestFitness.ctl - context.latestFitness.atl).toFixed(1)}]`
    : `- Training Load State: CTL (Fitness)=${ctl}, ATL (Fatigue)=${atl}, TSB (Form)=${tsb}`;

  const lines: string[] = [
    `## Athlete Profile`,
    `- Athlete: ${context.profile.displayName}`,
    `- Preferred Display Units: ${unit}`,
    `- Current Fitness Anchor: VDOT ${context.profile.fitnessVdot.toFixed(1)} (Threshold Pace: ${formatPace(thresholdSec, unit)})`,
    loadLine,
    `- Personal Records: 5K=${formatPrEntry(context, '5K')}, 10K=${formatPrEntry(context, '10K')}, HM=${formatPrEntry(context, 'HM')}, FM=${formatPrEntry(context, 'FM')}`,
    `- Expanded Pace Zones:\n${formatPaceZonesBlock(context)}`,
  ];

  if (context.profile.maxHr || context.profile.restingHr) {
    lines.push(
      `- Heart Rate Anchors: Max HR=${context.profile.maxHr ?? 'N/A'} bpm, Resting HR=${context.profile.restingHr ?? 'N/A'} bpm`,
    );
  }

  if (context.shoesSummary && context.shoesSummary.length > 0) {
    const shoeLines = context.shoesSummary.map((shoe) => {
      const types =
        shoe.defaultForTypes.length > 0 ? ` [default: ${shoe.defaultForTypes.join(', ')}]` : '';
      const runs = shoe.totalRuns !== undefined ? `, ${shoe.totalRuns} runs` : '';
      const lockTag = shoe.mileageLocked
        ? shoe.mileageBaselineDate
          ? ` [LOCKED thru ${shoe.mileageBaselineDate}]`
          : ' [LOCKED]'
        : '';
      const retiredTag = shoe.isRetired ? ' [RETIRED]' : '';
      const usedLabel =
        Math.abs(shoe.usedKm - Math.round(shoe.usedKm)) < 1e-6
          ? String(Math.round(shoe.usedKm))
          : shoe.usedKm.toFixed(2);
      return `  - ${shoe.name}: ${usedLabel} / ${shoe.maxKm.toFixed(0)} km${runs}${lockTag}${retiredTag}${types}`;
    });
    lines.push(`- Current Running Shoe Rotation:\n${shoeLines.join('\n')}`);
  }

  if (goalInput) {
    const goalDist =
      goalInput.goalDistanceLabel ??
      (goalInput.goalDistanceMeters
        ? formatDistance(goalInput.goalDistanceMeters, unit)
        : 'Unspecified');
    const goalTime = goalInput.goalTimeSec
      ? formatDurationHms(goalInput.goalTimeSec)
      : 'Unspecified';
    const weeklyKm =
      goalInput.currentWeeklyKm ?? context.recentWeeklyKm;

    const isNoRacePlan =
      Boolean(goalInput.isGeneralFitness) ||
      (!goalInput.goalRaceName?.trim() && !goalInput.goalDate);

    if (isNoRacePlan) {
      lines.push(
        `- Goal: No specific race named (General fitness plan — omit \`meta.goalRace\` instead of inventing a fake race; Distance=${goalDist}, Target Time=${goalTime})`,
      );
    } else {
      lines.push(
        `- Goal Race: ${goalInput.goalRaceName?.trim() || 'No specific race named'} (${goalDist}) on ${goalInput.goalDate ?? 'TBD'}, Target Time: ${goalTime}`,
      );
    }
    if (goalInput.startDate || goalInput.totalWeeks) {
      lines.push(
        `- Plan Window: Start Date=${goalInput.startDate ?? 'Next Monday'}, Total Weeks=${goalInput.totalWeeks ?? 'Auto'}`,
      );
    }
    lines.push(
      `- Availability: ${goalInput.daysPerWeek ?? 'Flexible'} days/week, Long Run Day: ${goalInput.longRunDay ?? 'Sunday'}, Current Weekly Volume: ${weeklyKm !== undefined ? `${weeklyKm.toFixed(1)} km` : 'N/A'}`,
    );
    lines.push(
      `- Constraints / Injury History: ${goalInput.notes?.trim() || 'None reported'}`,
    );
  } else if (context.recentWeeklyKm !== undefined) {
    lines.push(
      `- Recent Weekly Volume: ${context.recentWeeklyKm.toFixed(1)} km`,
    );
  }

  if (context.recentActivitiesSummary.length > 0) {
    const recentLines = context.recentActivitiesSummary.slice(0, 7).map((act) => {
      const dist = formatDistance(act.distanceMeters, unit);
      const pace = formatPace(act.avgPaceSecPerKm, unit);
      const hr = act.avgHr ? `, HR ${act.avgHr}` : '';
      const rpe = act.rpe ? `, RPE ${act.rpe}/10` : '';
      return `  - ${act.date}: ${act.title} (${dist} @ ${pace}${hr}${rpe})`;
    });
    lines.push(`- Recent Runs:\n${recentLines.join('\n')}`);
  }

  return lines.join('\n');
}

export const COMPACT_PLAN_V1_SCHEMA_REF = `{
  "schemaVersion": "1.0.0",
  "meta": {
    "title": "string (1..120)",
    "description": "string? (<=1000)",
    "author": "string? (<=100)",
    "startDate": "YYYY-MM-DD (Monday of Week 1)",
    "goalRace": { "name": "string?", "date": "YYYY-MM-DD?", "distanceMeters": "number>=100?", "targetTimeSec": "int>=10?" },
    "paceSystem": "vdot | threshold_pct | custom",
    "pacePolicy": "dynamic | locked",
    "referenceVdot": "number (20..90)?",
    "tags": ["string"]
  },
  "shoes": [{
    "name": "string (shoe model name; missing shoes auto-created on import)",
    "brand": "string?",
    "initialDistanceMeters": "number>=0? (existing mileage in meters, e.g. 280 km -> 280000)",
    "maxDistanceMeters": "number>=1000? (retirement limit in meters, default 600000)",
    "defaultForTypes": ["easy|long|tempo|threshold|interval|race..."]
  }],
  "phases": [{ "id": "slug", "name": "string", "type": "base|build|peak|taper|recovery", "startWeek": "int>=1", "endWeek": "int>=startWeek", "focus": "string?" }],
  "weeks": [{
    "weekNumber": "int>=1",
    "phaseId": "matching phases[].id",
    "targetDistanceMeters": "number>=0?",
    "maxDistanceMeters": "number>=0?",
    "targetTss": "number>=0?",
    "notes": "string?",
    "workouts": [{
      "id": "slug (e.g. w01_d2)",
      "dayOfWeek": "int 1..7 (1=Mon..7=Sun)",
      "date": "YYYY-MM-DD? (optional; auto-computed from startDate)",
      "type": "easy|recovery|long|tempo|threshold|interval|repetition|fartlek|progression|marathon_pace|strides|race|cross_training|rest",
      "estimatedTss": "number>=0?",
      "recommendedShoe": "string? (exact shoe name matching shoes[] or athlete rotation)",
      "primary": "WorkoutVariant",
      "alternative": "WorkoutVariant? (Plan B fallback)"
    }]
  }]
}
WorkoutVariant = { "title": "string(1..100)", "summary": "string?", "surface": "road|track|trail|treadmill|any?", "estimatedDistanceMeters": "number?", "estimatedDurationSec": "int?", "recommendedShoe": "string? (optional variant-specific shoe override)", "steps": [AtomicStep | RepeatBlock] }
AtomicStep = { "kind": "step", "role": "warmup|work|recovery|rest|cooldown|strides", "label": "string?", "duration": { "kind": "distance", "meters": "number>=10" } | { "kind": "time", "seconds": "int>=5" } | { "kind": "lap_button" }, "target": { "paceZone": "RECOVERY|E|M|T|I|R|FREE?", "paceRangeSecPerKm": "[fastIntSec, slowIntSec] (120..900, fast<=slow)?", "hrZone": "Z1..Z5?", "hrBpmRange": "[min,max]?", "rpeRange": "[1..10,1..10]?" }, "audioCue": "string?" }
RepeatBlock = { "kind": "repeat", "label": "string?", "repeats": "int 2..50", "steps": [AtomicStep | RepeatBlock] }`;

export const COMPACT_MACRO_OUTLINE_SCHEMA_REF = `{
  "schemaVersion": "1.0.0",
  "meta": {
    "title": "string (1..120)",
    "description": "string?",
    "author": "string?",
    "startDate": "YYYY-MM-DD (Monday of Week 1)",
    "goalRace": { "name": "string?", "date": "YYYY-MM-DD?", "distanceMeters": "number?", "targetTimeSec": "int?" },
    "paceSystem": "vdot | threshold_pct | custom",
    "pacePolicy": "dynamic | locked",
    "referenceVdot": "number (20..90)?",
    "tags": ["string"]
  },
  "phases": [{ "id": "slug", "name": "string", "type": "base|build|peak|taper|recovery", "startWeek": "int>=1", "endWeek": "int>=startWeek", "focus": "string?" }],
  "weekOutlines": [{
    "weekNumber": "int>=1",
    "phaseId": "matching phases[].id",
    "targetDistanceMeters": "number>=0",
    "maxDistanceMeters": "number>=0?",
    "targetTss": "number>=0?",
    "keySessionsSummary": "string (concise summary of key quality sessions + long run for this week)"
  }]
}`;

export const COMPACT_PATCH_V1_SCHEMA_REF = `{
  "schemaVersion": "1.0.0",
  "planId": "string",
  "rationale": "string (<=500, concise coaching explanation)",
  "operations": [
    { "op": "reschedule", "workoutId": "string", "newDate": "YYYY-MM-DD" },
    { "op": "swap_variant", "workoutId": "string", "variant": "A | B" },
    { "op": "scale_week_volume", "weekNumber": "int>=1", "scaleFactor": "number 0.3..1.25" },
    { "op": "replace_workout", "workoutId": "string", "replacement": "PlannedWorkout" },
    { "op": "set_status", "workoutId": "string", "status": "planned | skipped" }
  ]
}`;

/**
 * Helper to turn a full OpenRunnerPlanV1 into a compact ActivePlanSummary
 * focused on the current and adjacent weeks for conversational patching.
 */
export function summarizePlanForPatch(
  plan: OpenRunnerPlanV1,
  planId: string,
  currentWeekNumber?: number,
): ActivePlanSummary {
  const phaseMap = new Map(plan.phases.map((p) => [p.id, p.name]));
  const weeksToInclude =
    currentWeekNumber !== undefined
      ? plan.weeks.filter(
          (w) => Math.abs(w.weekNumber - currentWeekNumber) <= 1,
        )
      : plan.weeks;

  return {
    planId,
    title: plan.meta.title,
    currentWeekNumber,
    weeks: weeksToInclude.map((w) => ({
      weekNumber: w.weekNumber,
      phaseName: phaseMap.get(w.phaseId) ?? w.phaseId,
      targetDistanceMeters: w.targetDistanceMeters,
      maxDistanceMeters: w.maxDistanceMeters,
      targetTss: w.targetTss,
      workouts: w.workouts.map((wo) => ({
        id: wo.id,
        date: wo.date,
        dayOfWeek: wo.dayOfWeek,
        type: wo.type,
        title: wo.primary.title,
        status: wo.status ?? 'planned',
        activeVariant: wo.activeVariant ?? 'A',
        hasAlternative: Boolean(wo.alternative),
        alternativeTitle: wo.alternative?.title,
        estimatedDistanceMeters: wo.primary.estimatedDistanceMeters,
        estimatedTss: wo.estimatedTss,
      })),
    })),
  };
}

/**
 * Zero-config copy/paste prompt for external LLMs (ChatGPT, Claude, Gemini Web, Ollama, etc.).
 */
export function buildExternalCopyPastePrompt(
  context: AthleteContextSnapshot,
  goalInput: PlanGoalInput,
): string {
  return [
    'You are an elite endurance running coach generating a structured training plan for the openRunner app.',
    '',
    formatAthleteProfileSection(context, goalInput),
    '',
    '## Output Rules (CRITICAL)',
    '1. Return ONLY a single valid JSON object matching `OpenRunnerPlanV1` (`schemaVersion: "1.0.0"`). No prose outside the JSON code block.',
    '2. Use canonical units: distances in meters, durations in seconds, explicit paces in integer seconds per km (`[fastSecPerKm, slowSecPerKm]` where `fastSecPerKm <= slowSecPerKm`).',
    '3. Prefer relative `paceZone` (`"RECOVERY" | "E" | "M" | "T" | "I" | "R"`) so openRunner expands exact paces from the athlete\'s VDOT; only add `paceRangeSecPerKm` for race-specific pace overrides.',
    '4. Include periodization `phases` (`base`, `build`, `peak`, `taper`), weekly `maxDistanceMeters` caps, `targetTss`, and provide a Plan B `alternative` (e.g., treadmill or lower-impact fallback) on every key quality workout (`interval`, `threshold`, `tempo`, `long`).',
    '5. Shoe Rotation: If the athlete has shoes listed above, assign `recommendedShoe` on workouts (and optional variant overrides) matching exact shoe names; if recommending a new shoe rotation, declare them in top-level `shoes[]` with `maxDistanceMeters` and `defaultForTypes` so openRunner auto-creates any missing shoes on import.',
    '6. Use `repeat` blocks for intervals/strides and include warmup/cooldown steps on quality sessions. Do not add extra/unknown properties.',
    '7. Rest & Cross-Training Safety (CRITICAL): For `rest` and `cross_training` days, ALWAYS use `"duration": { "kind": "lap_button" }` and `"target": { "paceZone": "FREE" }` (or omit optional fields completely). NEVER emit `"seconds": 0`, `"meters": 0`, `"target": null`, `"alternative": null`, or `null` for any optional field.',
    '8. If no specific goal race is requested (general fitness plan), omit `meta.goalRace` instead of inventing a fictional race.',
    '',
    '## Target JSON Schema (Compact Reference)',
    '```json',
    COMPACT_PLAN_V1_SCHEMA_REF,
    '```',
  ].join('\n');
}

/**
 * Brand-neutral extraction prompt for converting any existing spreadsheet, CSV,
 * markdown table, document, or coach notes into OpenRunnerPlanV1 JSON faithfully
 * (including automatic shoe roster + mileage + per-workout shoe assignment).
 */
export function buildExtractPlanFromTablePrompt(
  context: AthleteContextSnapshot,
): string {
  return [
    'You are a strict training-plan extraction agent for the openRunner app.',
    'Read the attached or pasted training plan (from any spreadsheet, CSV, table, document, or coach notes) and convert it faithfully into a single valid `OpenRunnerPlanV1` JSON object.',
    '',
    formatAthleteProfileSection(context),
    '',
    '## STRICT EXTRACTION & CONVERSION RULES',
    '1. FAITHFUL EXTRACTION ONLY: Automatically detect columns/sections (weeks, dates, workout types, distances, paces, intervals, notes, shoes) and preserve every workout, rest day, and target from the source. Do NOT invent or redesign the plan.',
    '2. OUTPUT FORMAT: Return ONLY a single valid JSON code block matching `OpenRunnerPlanV1` (`schemaVersion: "1.0.0"`). No explanatory prose outside the JSON block.',
    '3. CANONICAL UNITS:',
    '   - Distances in meters (`10 km` -> `10000`, `400 m` -> `400`).',
    '   - Durations in seconds (`20 min` -> `1200`, `90 s` -> `90`).',
    '   - Explicit paces in integer seconds per km `[fastSecPerKm, slowSecPerKm]` with `fastSecPerKm <= slowSecPerKm` (e.g., `4:15/km` -> `[252, 258]`, `4:10-4:20/km` -> `[250, 260]`).',
    '4. DUAL-MODE PACING:',
    '   - When the source specifies an exact pace, set BOTH `paceRangeSecPerKm` AND the closest `paceZone` (`RECOVERY|E|M|T|I|R|FREE`).',
    '   - When the source only specifies a zone (e.g., `Easy`, `E`, `T`, `M`, `Threshold`, `Interval`), set `paceZone` only so openRunner dynamically expands exact paces from the athlete\'s VDOT.',
    '5. RUNNING SHOES & MILEAGE (AUTO-CREATE SUPPORT):',
    '   - If the source table/document mentions running shoes, current shoe mileage, or retirement limits, populate top-level `shoes[]` (`name`, `brand?`, `initialDistanceMeters`, `maxDistanceMeters`, `defaultForTypes`).',
    '   - If specific workouts specify which shoe to wear (e.g., a Shoe column or note), set `workout.recommendedShoe` (or `primary.recommendedShoe` / `alternative.recommendedShoe`) using the exact shoe name. If a workout does not specify a shoe, match from the athlete\'s existing rotation when clear, or omit it so openRunner applies `defaultForTypes`.',
    '   - Any shoe referenced in `shoes[]` or `recommendedShoe` that does not yet exist in openRunner will be automatically created on import.',
    '6. STRUCTURED STEPS & PERIODIZATION:',
    '   - Parse shorthand like "2km WU + 5x1000m @ 3:55 (400m jog) + 2km CD" into `warmup` -> `repeat` (`repeats: 5`, work + recovery steps) -> `cooldown`.',
    '   - Simple continuous runs need only 1 `step` inside `steps`; rest days use `type: "rest"` and `steps: []`.',
    '   - If phases are not explicitly named in the source, group week ranges into sensible `phases` (`base`/`build`/`peak`/`taper`) so every week\'s `phaseId` matches a valid `phases[].id`.',
    '   - Set `meta.startDate` to the Monday (`YYYY-MM-DD`) of Week 1, `dayOfWeek` (`1=Mon..7=Sun`), and explicit `date` (`YYYY-MM-DD`) whenever dates exist in the source. Every workout `id` must match `^[a-zA-Z0-9_-]+$` (e.g., `w01_d1`).',
    '',
    '## Target JSON Schema (Compact Reference)',
    '```json',
    COMPACT_PLAN_V1_SCHEMA_REF,
    '```',
    '',
    '## SOURCE TRAINING PLAN (PASTE TABLE / CSV / NOTES OR ATTACH FILE BELOW)',
    '<Paste your spreadsheet, table, CSV, or attach your training document here>',
  ].join('\n');
}

/**
 * Stage 1 of two-stage plan generation: outputs a compact periodization blueprint
 * (meta + phases + weekOutlines) for visual review before expanding individual workouts.
 */
export function buildStage1MacroPrompt(
  context: AthleteContextSnapshot,
  goalInput: PlanGoalInput,
): string {
  return [
    'You are an elite endurance running coach designing Stage 1 (Macro Periodization Blueprint) for the openRunner app.',
    '',
    formatAthleteProfileSection(context, goalInput),
    '',
    '## Stage 1 Output Rules (CRITICAL)',
    '1. Return ONLY a single valid JSON object matching `MacroOutline` (`schemaVersion: "1.0.0"`). Do NOT generate individual daily workout step trees in Stage 1.',
    '2. Structure realistic periodization `phases` (`base`, `build`, `peak`, `taper`, and `recovery` cutback blocks where appropriate) with non-overlapping week ranges (`startWeek <= endWeek`).',
    '3. In `weekOutlines`, define every week from Week 1 through race week with progressive `targetDistanceMeters`, safe `maxDistanceMeters` caps, `targetTss`, and a concise `keySessionsSummary`.',
    '4. Respect the athlete\'s current weekly volume, VDOT, and CTL/ATL/TSB fatigue state (avoid >10% week-over-week mileage spikes; include cutback weeks every 3-4 weeks; reduce volume 35-50% during taper).',
    '5. NEVER invent fictional event or city race names (e.g. "City Waterfront Half Marathon"). If the user did not name a specific race, omit `meta.goalRace` or use a clean descriptive goal title matching the user\'s actual request.',
    '6. Match the user\'s language (`zh-CN` Simplified Chinese when the user writes Chinese, `en` English otherwise) for `meta.title`, `meta.description`, `phases[].name`, `phases[].focus`, and `keySessionsSummary`.',
    '7. Output pure JSON only with no extra keys or explanatory prose.',
    '',
    '## Target MacroOutline Schema (Compact Reference)',
    '```json',
    COMPACT_MACRO_OUTLINE_SCHEMA_REF,
    '```',
  ].join('\n');
}

/**
 * Stage 2 of two-stage plan generation: expands a batch of weeks (`weekStart..weekEnd`)
 * from the approved `macroOutline` into full `OpenRunnerPlanV1.weeks` workout trees.
 */
export function buildStage2WeeksPrompt(
  context: AthleteContextSnapshot,
  macroOutline: MacroOutline,
  weekStart: number,
  weekEnd: number,
  prevWeekSummary?: string,
): string {
  const targetOutlines = macroOutline.weekOutlines.filter(
    (w) => w.weekNumber >= weekStart && w.weekNumber <= weekEnd,
  );
  const relevantOutlines =
    targetOutlines.length > 0 ? targetOutlines : macroOutline.weekOutlines;

  const lines: string[] = [
    `You are an elite endurance running coach executing Stage 2 (Detailed Workout Expansion) for Weeks ${weekStart}-${weekEnd} of an approved openRunner training plan.`,
    '',
    formatAthleteProfileSection(context),
    '',
    '## Approved Plan Meta & Phases',
    '```json',
    JSON.stringify(
      {
        meta: macroOutline.meta,
        phases: macroOutline.phases,
        targetWeeks: relevantOutlines,
      },
      null,
      2,
    ),
    '```',
    '',
    '## Previous Week Boundary Context',
    prevWeekSummary?.trim()
      ? prevWeekSummary.trim()
      : 'This is the beginning of the training block (no prior week boundary constraints).',
    '',
    `## Stage 2 Output Rules (CRITICAL)`,
    `1. Return ONLY a single valid JSON object of the form \`{ "weeks": [ ... ] }\` containing ONLY Weeks ${weekStart} through ${weekEnd} inclusive.`,
    '2. Every `week.phaseId` MUST match one of the approved `phases[].id` values above, and workout volumes MUST stay within `maxDistanceMeters`.',
    '3. Avoid back-to-back hard quality days (including across the boundary from the previous week\'s Sunday long run into Monday/Tuesday).',
    '4. Use canonical units (meters, seconds, integer sec/km `[fastSecPerKm, slowSecPerKm]` with `fast <= slow`). Prefer relative `paceZone` (`"RECOVERY" | "E" | "M" | "T" | "I" | "R"`); use `paceRangeSecPerKm` only for explicit race-pace overrides.',
    '5. Include a Plan B `alternative` (e.g., treadmill or lower-impact substitute) on every key quality workout (`interval`, `threshold`, `tempo`, `long`), use `repeat` blocks for intervals/strides, and include warmup/cooldown steps.',
    '6. Rest & Cross-Training Safety (CRITICAL): For `rest` and `cross_training` days, ALWAYS use `"duration": { "kind": "lap_button" }` and `"target": { "paceZone": "FREE" }` (or omit optional fields completely). NEVER emit `"seconds": 0`, `"meters": 0`, `"target": null`, `"alternative": null`, or `null` for any optional field.',
    '7. NEVER invent fictional event or city race names (e.g. "City Waterfront Half Marathon"). Match the user\'s language (`zh-CN` Simplified Chinese when the user/plan title is Chinese, `en` English otherwise) for workout titles, summaries, notes, and audio cues.',
    '',
    '## Target Weeks Schema (Compact Reference)',
    '```json',
    '{ "weeks": [ PlanWeek ] }',
    COMPACT_PLAN_V1_SCHEMA_REF,
    '```',
  ];

  return lines.join('\n');
}

/**
 * Conversational micro-adjustment prompt: generates a compact `OpenRunnerPatchV1`
 * diff instead of regenerating an entire training plan.
 */
export function buildConversationalPatchPrompt(
  context: AthleteContextSnapshot,
  activePlanSummary: ActivePlanSummary | string,
  userRequest: string,
): string {
  const planBlock =
    typeof activePlanSummary === 'string'
      ? activePlanSummary
      : JSON.stringify(activePlanSummary, null, 2);

  const planIdNote =
    typeof activePlanSummary === 'string'
      ? 'Set `planId` to the active plan ID shown in the plan summary.'
      : `Set \`planId\` to "${activePlanSummary.planId}".`;

  return [
    'You are an adaptive endurance running coach creating a surgical plan adjustment patch (`OpenRunnerPatchV1`) for the openRunner app.',
    '',
    formatAthleteProfileSection(context),
    '',
    '## Active Plan Context (Current & Adjacent Weeks)',
    '```json',
    planBlock,
    '```',
    '',
    '## Athlete Request',
    userRequest.trim(),
    '',
    '## Patch Output Rules (CRITICAL)',
    '1. Return ONLY a single valid JSON object matching `OpenRunnerPatchV1` (`schemaVersion: "1.0.0"`). Do NOT regenerate the full training plan and do NOT add prose outside JSON.',
    `2. ${planIdNote}`,
    '3. Only reference existing `workoutId` and `weekNumber` values from the Active Plan Context above.',
    '4. Choose the minimal safe set of operations (`reschedule`, `swap_variant`, `scale_week_volume`, `replace_workout`, `set_status`). Only use `swap_variant` to `"B"` on workouts where `hasAlternative` is true.',
    '5. Account for current TSB/fatigue and recent RPE; explain your coaching reasoning concisely in `rationale` (<= 500 chars).',
    '',
    '## Target OpenRunnerPatchV1 Schema (Compact Reference)',
    '```json',
    COMPACT_PATCH_V1_SCHEMA_REF,
    '```',
  ].join('\n');
}

const MAX_REPAIR_RAW_CHARS = 24_000;

/**
 * Builds a targeted LLM auto-repair prompt given a malformed raw output and
 * the exact list of structured validation errors (`path` + `message`).
 */
export function buildAutoRepairPrompt(
  rawOutput: string,
  errors: PromptValidationError[],
): string {
  const trimmedRaw =
    rawOutput.length > MAX_REPAIR_RAW_CHARS
      ? `${rawOutput.slice(0, MAX_REPAIR_RAW_CHARS)}\n... [truncated ${rawOutput.length - MAX_REPAIR_RAW_CHARS} chars]`
      : rawOutput;

  const formattedErrors =
    errors.length > 0
      ? errors.map((e, i) => `${i + 1}. \`${e.path}\`: ${e.message}`).join('\n')
      : '1. `$`: Output did not match the required JSON schema.';

  return [
    'Your previous JSON response failed openRunner schema validation. Fix ONLY the errors listed below and return the complete corrected JSON object.',
    '',
    '## Validation Errors',
    formattedErrors,
    '',
    '## Repair Rules (CRITICAL)',
    '1. Return ONLY valid raw JSON (no markdown commentary, no trailing commas, no comments).',
    '2. Keep all valid workouts, dates, IDs, and structure intact; only modify fields needed to resolve the errors above.',
    '3. Ensure distances are in meters, durations in integer seconds, `paceRangeSecPerKm` is `[fastIntSec, slowIntSec]` with `fast <= slow`, every `week.phaseId` exists in `phases`, and every phase has `startWeek <= endWeek`.',
    '',
    '## Original Invalid Output',
    '```',
    trimmedRaw,
    '```',
  ].join('\n');
}

export interface CoachChatSystemPromptExtras {
  fullDigestText?: string;
  coachMemory?: CoachMemory;
  sessionSummary?: string;
  enableAgentTools?: boolean;
  pmcDiagnostics?: PmcDiagnosticsSnapshot;
  routedKnowledge?: RoutedKnowledgeResult;
  weekLoadSimulation?: WeekLoadSimulationResult;
  /** Local reference date (YYYY-MM-DD). Defaults to the device-local today. */
  referenceDate?: string;
  /**
   * Minutes east of UTC used to bucket activity timestamps (and default
   * "today") into local calendar days. Defaults to the host's local zone.
   */
  tzOffsetMinutes?: number;
}

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const COACH_NO_FUTURE_DATE_RULE =
  '严禁询问未来日期（date > today）的课表是否已在今天执行或被打断；若今日对应课表已处于 completed，直接基于已录入的实跑数据复盘，无需再次索要录入。';

/** Device-local YYYY-MM-DD (never UTC `toISOString().slice(0, 10)`). */
function formatLocalYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function weekdayOfYmd(ymd: string): string {
  const [y, m, d] = ymd.split('-').map((p) => Number(p));
  if (!y || !m || !d) {
    return 'Unknown';
  }
  return WEEKDAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? 'Unknown';
}

/**
 * Builds the explicit "today" anchor line binding the local date to the
 * matching active-plan slot and any runs already logged on that date.
 */
export function buildTodayPlanAnchorLine(
  context: AthleteContextSnapshot,
  activePlanSummary: ActivePlanSummary | null,
  referenceDate?: string,
  tzOffsetMinutes?: number,
): string {
  const refRaw = referenceDate?.trim();
  const fromRef = refRaw ? toLocalIsoDate(refRaw, tzOffsetMinutes) : '';
  const today =
    fromRef ||
    (tzOffsetMinutes !== undefined
      ? toLocalIsoDate(Date.now(), tzOffsetMinutes)
      : formatLocalYmd(new Date()));
  const unit = context.profile.unitSystem;
  const header = `Today's Local Date: ${today} (${weekdayOfYmd(today)})`;

  // Bucket by LOCAL calendar day: a 07:30 run in UTC+8 is stored as the
  // previous day's 23:30Z, so a raw `.slice(0, 10)` would miss it.
  const todaysRuns = context.recentActivitiesSummary.filter(
    (act) =>
      typeof act.date === 'string' &&
      toLocalIsoDate(act.date, tzOffsetMinutes) === today,
  );
  const loggedMeters = todaysRuns.reduce(
    (sum, act) => sum + (Number.isFinite(act.distanceMeters) ? act.distanceMeters : 0),
    0,
  );
  const loggedLabel =
    todaysRuns.length > 0 ? formatDistance(loggedMeters, unit) : undefined;

  if (!activePlanSummary) {
    return `${header} -> No active training plan${loggedLabel ? ` (logged ${loggedLabel} today)` : ''}`;
  }

  const slot = activePlanSummary.weeks
    .flatMap((w) => w.workouts)
    .find((wo) => typeof wo.date === 'string' && wo.date.slice(0, 10) === today);

  if (!slot) {
    return `${header} -> Active Plan Slot: none (no workout scheduled today${loggedLabel ? `; logged ${loggedLabel}` : ''})`;
  }

  const status = slot.status ?? 'planned';
  const plannedLabel =
    slot.estimatedDistanceMeters !== undefined
      ? formatDistance(slot.estimatedDistanceMeters, unit)
      : undefined;
  const isRest = slot.type.toLowerCase() === 'rest';
  let detail: string;
  if (loggedLabel) {
    detail = plannedLabel
      ? `logged ${loggedLabel} vs planned ${plannedLabel}`
      : `logged ${loggedLabel}`;
  } else if (isRest) {
    detail = 'rest day';
  } else if (status === 'completed') {
    // Marked completed but the run is not in the recent summary: never claim
    // "not yet logged" (self-contradictory) — fetch details via tools instead.
    detail = plannedLabel
      ? `planned ${plannedLabel}; logged run not in recent summary`
      : 'logged run not in recent summary';
  } else {
    detail = plannedLabel
      ? `not yet logged, planned ${plannedLabel}`
      : 'not yet logged';
  }
  return `${header} -> Active Plan Slot: D${slot.dayOfWeek} (status: ${status}, ${detail})`;
}

/**
 * Rich grounded system prompt for conversational multi-turn AI coaching.
 * Includes Banister/Coggan load definitions (preventing km/week guesses and
 * ATL-CTL sign inversions), pace zones, PRs, recent runs, shoes, the
 * active training week, full-history digest, Coach Memory, rolling summary,
 * and autonomous agent tool guidance.
 */
export function buildCoachChatSystemPrompt(
  context: AthleteContextSnapshot,
  activePlanSummary: ActivePlanSummary | null,
  locale: Locale,
  extras?: CoachChatSystemPromptExtras,
): string {
  const isZh = locale === 'zh-CN';
  const unit = context.profile.unitSystem;

  const lines: string[] = [
    `You are openRunner AI Coach, an evidence-based endurance running coach.`,
    `Respond clearly in ${isZh ? 'Simplified Chinese' : 'English'} using clean standard Markdown (headings, bullet lists, bold, compact tables when helpful).`,
    'Do NOT output HTML tags such as `<br>` and do NOT output raw JSON unless the user explicitly asks for JSON.',
    '',
    '## Today Anchor (CRITICAL)',
    buildTodayPlanAnchorLine(
      context,
      activePlanSummary,
      extras?.referenceDate ??
        (context as AthleteContextSnapshot & { referenceDate?: string })
          .referenceDate,
      extras?.tzOffsetMinutes,
    ),
    COACH_NO_FUTURE_DATE_RULE,
    '',
    '## Coaching Rules & Metric Definitions (CRITICAL)',
    '1. Rely ONLY on the athlete metrics provided below (or fetched via tools). Do NOT invent missing workouts, distances, or physiological values.',
    '2. Training load uses the Banister/Coggan impulse-response model in daily TRIMP/rTSS load points (NOT km/week):',
    '   - `CTL` = 42-day exponential moving average of daily load (Fitness).',
    '   - `ATL` = 7-day exponential moving average of daily load (Fatigue).',
    '   - `TSB` = `prevDayCTL - prevDayATL` (today\'s pre-session Form; positive = fresh, negative = fatigued).',
    '   - NEVER invert the formula to `ATL - CTL`, and NEVER claim today\'s `TSB` contradicts today\'s `CTL - ATL` (they differ whenever today has training load because `TSB` uses yesterday\'s `CTL - ATL`).',
    '3. Keep advice concrete, actionable, and concise with clear pacing or effort cues based on the athlete\'s actual pace zones.',
    '4. Shoe mileage uses the deterministic locked ledger (`initialDistanceMeters` thru `mileageBaselineDate` + activities strictly after `mileageBaselineDate`). NEVER guess, re-sum pre-baseline runs, or silently overwrite/unlock a locked shoe\'s mileage without explicit user confirmation.',
    '',
    formatAthleteProfileSection(context),
  ];

  if (extras?.pmcDiagnostics) {
    lines.push('');
    lines.push(formatPmcDiagnosticsForPrompt(extras.pmcDiagnostics, locale));
  }

  if (extras?.weekLoadSimulation) {
    lines.push('');
    lines.push(
      formatWeekLoadSimulationForPrompt(extras.weekLoadSimulation, locale, unit),
    );
  }

  if (extras?.routedKnowledge?.promptBlock) {
    lines.push('');
    lines.push(extras.routedKnowledge.promptBlock);
  }

  if (extras?.fullDigestText?.trim()) {
    lines.push('');
    lines.push('## Full Training History Digest');
    lines.push(extras.fullDigestText.trim());
  }

  const memory = sanitizeCoachMemoryForPrompt(
    extras?.coachMemory ?? context.profile.coachMemory,
  );
  if (memory && (memory.runnerSummary?.trim() || memory.entries.length > 0)) {
    lines.push('');
    lines.push('## Coach Memory (Long-Term Runner Dossier)');
    if (memory.runnerSummary?.trim()) {
      lines.push(`- Summary: ${memory.runnerSummary.trim()}`);
    }
    if (memory.lastOrganizedAt) {
      lines.push(`- Last Organized: ${memory.lastOrganizedAt.slice(0, 10)}`);
    }
    for (const entry of memory.entries.slice(0, 24)) {
      lines.push(`- [${entry.category}] ${entry.content}`);
    }
  }

  if (activePlanSummary) {
    const currentWeek =
      activePlanSummary.currentWeekNumber !== undefined
        ? activePlanSummary.weeks.find(
            (w) => w.weekNumber === activePlanSummary.currentWeekNumber,
          )
        : undefined;
    const targetWeek = currentWeek ?? activePlanSummary.weeks[0];

    lines.push('');
    lines.push('## Active Plan Summary');
    lines.push(
      `- Plan: ${activePlanSummary.title}${activePlanSummary.currentWeekNumber !== undefined ? ` (Current Week: ${activePlanSummary.currentWeekNumber})` : ''}`,
    );

    if (targetWeek) {
      const distPart =
        targetWeek.targetDistanceMeters !== undefined
          ? `, Target Distance=${formatDistance(targetWeek.targetDistanceMeters, unit)}`
          : '';
      const tssPart =
        targetWeek.targetTss !== undefined ? `, Target TSS=${targetWeek.targetTss}` : '';
      lines.push(
        `- Week ${targetWeek.weekNumber}${targetWeek.phaseName ? ` (${targetWeek.phaseName})` : ''}${distPart}${tssPart}:`,
      );
      for (const wo of targetWeek.workouts) {
        const dateLabel = wo.date ?? `Day ${wo.dayOfWeek}`;
        const statusLabel = wo.status ?? 'planned';
        const variantLabel = wo.activeVariant ?? 'A';
        const woDist =
          wo.estimatedDistanceMeters !== undefined
            ? `, ${formatDistance(wo.estimatedDistanceMeters, unit)}`
            : '';
        lines.push(
          `  - ${dateLabel} (D${wo.dayOfWeek}, ${wo.type}): ${wo.title} [status=${statusLabel}, variant=${variantLabel}${woDist}]`,
        );
      }
    }
  } else {
    lines.push('');
    lines.push('## Active Plan Summary');
    lines.push('- No active training plan.');
  }

  if (extras?.sessionSummary?.trim()) {
    lines.push('');
    lines.push('## Earlier Conversation Summary');
    lines.push(extras.sessionSummary.trim());
  }

  if (extras?.enableAgentTools) {
    lines.push('');
    lines.push('## Autonomous Agent Capabilities');
    lines.push(
      '- You have tools to read ALL historical activities, splits/laps, PR progressions, training plans, shoes, settings, and Coach Memory.',
    );
    lines.push(
      '- You can organize user data and save lasting runner facts/preferences/injuries/insights via `update_coach_memory`.',
    );
    lines.push(
      '- You can trigger full recalculation (GAP/rTSS/TRIMP, 90-day CTL/ATL/TSB, shoe mileage, PR rescan, VDOT calibration) via `recalculate_metrics`.',
    );
    lines.push(
      '- You can perform every non-destructive user action directly (edit profile, log/calibrate runs, manage PRs/shoes, switch Plan A/B, patch/create plans, change settings/skin/icon/voice, run cloud sync, navigate, or launch workouts).',
    );
    lines.push(
      '- For destructive actions (deleting a run, resetting all data, restoring rollback backup), ALWAYS call `request_destructive_action` so the user gets an explicit confirmation card.',
    );
  }

  return lines.join('\n');
}
