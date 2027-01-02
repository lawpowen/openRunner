import type {
  ActivityRecord,
  AiProposal,
  AtomicStep,
  ExpandedStep,
  Locale,
  OpenRunnerPlanV1,
  PaceRangeSecPerKm,
  PaceZone,
  PaceZoneTable,
  PhaseType,
  PlannedWorkout,
  PlanWeek,
  StepDuration,
  StepRole,
  SurfaceType,
  UnitSystem,
  WorkoutStatus,
  WorkoutType,
} from '@openrunner/core';
import {
  computeWorkoutDate,
  formatDistance,
  formatDuration,
  METERS_PER_KM,
  METERS_PER_MILE,
  toActivityDayKey,
} from '@openrunner/core';
import type { TranslationKey, TranslationVars } from '../../i18n';

export type TranslateFn = (key: TranslationKey, vars?: TranslationVars) => string;

/** Lightweight bilingual selector for micro-copy not present in en.ts TranslationKey. */
export function pl(locale: Locale, enText: string, zhText: string): string {
  return locale === 'zh-CN' ? zhText : enText;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function getTodayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseIsoDateLocal(isoDate: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]) - 1;
  const d = Number(match[3]);
  return new Date(y, m, d, 12, 0, 0);
}

export function addDaysIsoLocal(isoDate: string, days: number): string {
  const base = parseIsoDateLocal(isoDate);
  if (!base) return isoDate;
  base.setDate(base.getDate() + days);
  return `${base.getFullYear()}-${pad2(base.getMonth() + 1)}-${pad2(base.getDate())}`;
}

export function daysBetweenIso(fromIso: string, toIso: string): number | null {
  const from = parseIsoDateLocal(fromIso);
  const to = parseIsoDateLocal(toIso);
  if (!from || !to) return null;
  return Math.round((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000));
}

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatShortDate(isoDate: string | undefined, locale: Locale): string {
  if (!isoDate) return '';
  const d = parseIsoDateLocal(isoDate);
  if (!d) return isoDate;
  const monthIdx = d.getMonth();
  const day = d.getDate();
  if (locale === 'zh-CN') {
    return `${monthIdx + 1}月${day}日`;
  }
  const monthName = EN_MONTHS[monthIdx] ?? `${monthIdx + 1}`;
  return `${monthName} ${day}`;
}

export function getWeekDateRange(
  planStartIso: string,
  week: PlanWeek,
): { startIso: string; endIso: string } {
  // Always use canonical ISO Mon-Sun week boundaries matching hydrateStoredPlan relocation
  // so mid-week start dates (e.g. Wednesday) never create overlapping week ranges.
  if (/^\d{4}-\d{2}-\d{2}$/.test(planStartIso)) {
    return {
      startIso: computeWorkoutDate(planStartIso, week.weekNumber, 1),
      endIso: computeWorkoutDate(planStartIso, week.weekNumber, 7),
    };
  }
  const startIso = addDaysIsoLocal(planStartIso, (week.weekNumber - 1) * 7);
  const endIso = addDaysIsoLocal(startIso, 6);
  return { startIso, endIso };
}

export function findInitialWeekNumber(plan: OpenRunnerPlanV1, todayIso: string): number {
  for (const week of plan.weeks) {
    const hasExactDay = week.workouts.some((w) => w.date === todayIso);
    if (hasExactDay) return week.weekNumber;

    const { startIso, endIso } = getWeekDateRange(plan.meta.startDate, week);
    if (todayIso >= startIso && todayIso <= endIso) {
      return week.weekNumber;
    }
  }
  return plan.weeks[0]?.weekNumber ?? 1;
}

/**
 * Selects activities belonging to a specific training week via direct linked workout ID
 * or date-range match (excluding activities explicitly linked to another week's workout).
 */
export function getWeekActivities(
  plan: OpenRunnerPlanV1,
  week: PlanWeek,
  activities: readonly ActivityRecord[],
): ActivityRecord[] {
  const weekWorkoutIds = new Set(week.workouts.map((w) => w.id));
  const otherWeekWorkoutIds = new Set<string>();
  for (const w of plan.weeks) {
    if (w.weekNumber === week.weekNumber) continue;
    for (const workout of w.workouts) {
      otherWeekWorkoutIds.add(workout.id);
    }
  }

  const { startIso, endIso } = getWeekDateRange(plan.meta.startDate, week);
  const matched: ActivityRecord[] = [];
  const seen = new Set<string>();

  for (const act of activities) {
    if (seen.has(act.id)) continue;
    if (act.plannedWorkoutId && weekWorkoutIds.has(act.plannedWorkoutId)) {
      seen.add(act.id);
      matched.push(act);
      continue;
    }
    if (act.plannedWorkoutId && otherWeekWorkoutIds.has(act.plannedWorkoutId)) {
      continue;
    }
    const actDate = toActivityDayKey(act.startedAt);
    if (actDate >= startIso && actDate <= endIso) {
      seen.add(act.id);
      matched.push(act);
    }
  }

  return matched;
}

export interface UnplannedWeekActivityItem {
  activity: ActivityRecord;
  dayOfWeek: number; // 1 (Mon) .. 7 (Sun)
  dateIso: string;
}

/**
 * Selects activities belonging to `week` that are NOT linked to any planned workout
 * (unplanned free runs or extra double-session runs), mapped to their local day inside `weekDays`.
 */
export function getWeekUnplannedActivities(
  plan: OpenRunnerPlanV1,
  week: PlanWeek,
  weekDays: readonly WeekCalendarDay[],
  activities: readonly ActivityRecord[],
): UnplannedWeekActivityItem[] {
  const weekActivities = getWeekActivities(plan, week, activities);
  const weekWorkoutIds = new Set(week.workouts.map((w) => w.id));
  const linkedIds = new Set<string>();
  for (const wo of week.workouts) {
    if (wo.linkedActivityId) {
      linkedIds.add(wo.linkedActivityId);
    }
  }
  for (const act of weekActivities) {
    if (act.plannedWorkoutId && weekWorkoutIds.has(act.plannedWorkoutId)) {
      linkedIds.add(act.id);
    }
  }

  const dayByIso = new Map<string, WeekCalendarDay>();
  for (const day of weekDays) {
    dayByIso.set(day.dateIso, day);
  }

  const items: UnplannedWeekActivityItem[] = [];
  for (const act of weekActivities) {
    if (linkedIds.has(act.id)) continue;

    const isoPrefix = toActivityDayKey(act.startedAt);
    let matchedDay = dayByIso.get(isoPrefix);
    let dateIso = isoPrefix;

    if (!matchedDay) {
      const parsed = new Date(act.startedAt);
      if (!Number.isNaN(parsed.getTime())) {
        const localIso = `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`;
        matchedDay = dayByIso.get(localIso);
        if (matchedDay) dateIso = localIso;
      }
    }

    if (!matchedDay) {
      const d = parseIsoDateLocal(isoPrefix);
      const jsDay = d ? d.getDay() : 1;
      const fallbackDow = jsDay === 0 ? 7 : jsDay;
      items.push({ activity: act, dayOfWeek: fallbackDow, dateIso });
    } else {
      items.push({ activity: act, dayOfWeek: matchedDay.dayOfWeek, dateIso: matchedDay.dateIso });
    }
  }

  items.sort((a, b) => {
    if (a.dayOfWeek !== b.dayOfWeek) return a.dayOfWeek - b.dayOfWeek;
    return a.activity.startedAt.localeCompare(b.activity.startedAt);
  });
  return items;
}

/** Resolve semantic PaceZone color key for any expanded workout step. */
export function getStepPaceZone(step: ExpandedStep): PaceZone {
  if (step.target?.paceZone) {
    return step.target.paceZone;
  }
  switch (step.role) {
    case 'recovery':
    case 'rest':
      return 'RECOVERY';
    case 'warmup':
    case 'cooldown':
      return 'E';
    case 'strides':
      return 'R';
    case 'work':
    default:
      return step.paceSource === 'override' ? 'M' : 'T';
  }
}

/** Relative visual height (0.25..1.0) for intensity-profile step bars. */
export function getStepIntensityHeightRatio(step: ExpandedStep): number {
  const zone = getStepPaceZone(step);
  switch (zone) {
    case 'RECOVERY':
      return step.role === 'rest' ? 0.24 : 0.34;
    case 'E':
      return step.role === 'warmup' || step.role === 'cooldown' ? 0.44 : 0.52;
    case 'M':
      return 0.68;
    case 'T':
      return 0.80;
    case 'I':
      return 0.92;
    case 'R':
      return 1.0;
    case 'FREE':
    default:
      return 0.58;
  }
}

export function formatStepDuration(
  duration: StepDuration,
  unitSystem: UnitSystem,
  t: TranslateFn,
): string {
  if (duration.kind === 'lap_button') {
    return t('plan.lapButton');
  }
  if (duration.kind === 'time') {
    if (duration.seconds < 60) {
      return `${Math.round(duration.seconds)}s`;
    }
    if (duration.seconds % 60 === 0 && duration.seconds < 3600) {
      return `${Math.round(duration.seconds / 60)} min`;
    }
    return formatDuration(duration.seconds);
  }
  // distance
  const meters = duration.meters;
  if (unitSystem === 'metric') {
    if (meters < 1000) {
      return `${Math.round(meters)} m`;
    }
    const km = meters / METERS_PER_KM;
    const decimals = Number.isInteger(km) ? 0 : km < 10 ? 1 : 1;
    return `${km.toFixed(decimals)} km`;
  }
  if (meters < 400) {
    return `${Math.round(meters)} m`;
  }
  const miles = meters / METERS_PER_MILE;
  return `${miles.toFixed(miles < 2 ? 2 : 1)} mi`;
}

export function formatCompactDistance(meters: number, unitSystem: UnitSystem): string {
  if (meters <= 0) return '0';
  const decimals = meters >= 10000 ? 1 : 1;
  return formatDistance(meters, unitSystem, decimals);
}

export function getWeekdayLabel(dayOfWeek: number, t: TranslateFn): string {
  const clamped = Math.min(7, Math.max(1, Math.round(dayOfWeek))) as
    | 1
    | 2
    | 3
    | 4
    | 5
    | 6
    | 7;
  return t(`weekday.${clamped}` as TranslationKey);
}

export function getPhaseTypeLabel(type: PhaseType, t: TranslateFn): string {
  return t(`phase.${type}` as TranslationKey);
}

export function getWorkoutTypeLabel(type: WorkoutType, t: TranslateFn): string {
  return t(`workoutType.${type}` as TranslationKey);
}

export function getWorkoutStatusLabel(status: WorkoutStatus | undefined, t: TranslateFn): string {
  const resolved: WorkoutStatus = status ?? 'planned';
  return t(`workoutStatus.${resolved}` as TranslationKey);
}

export function getStepRoleLabel(role: StepRole, t: TranslateFn): string {
  return t(`stepRole.${role}` as TranslationKey);
}

export function getProposalOriginLabel(origin: AiProposal['origin'], t: TranslateFn): string {
  return t(`coach.origin.${origin}` as TranslationKey);
}

export function getSurfaceLabel(surface: SurfaceType | undefined, locale: Locale): string | null {
  if (!surface || surface === 'any') return null;
  switch (surface) {
    case 'road':
      return pl(locale, 'Road', '路跑');
    case 'track':
      return pl(locale, 'Track', '操场跑道');
    case 'trail':
      return pl(locale, 'Trail', '越野');
    case 'treadmill':
      return pl(locale, 'Treadmill', '跑步机');
    default:
      return null;
  }
}

export interface WeekCalendarDay {
  dayOfWeek: number; // 1 (Mon) .. 7 (Sun)
  dateIso: string;
  dayNumber: number;
  shortLabel: string;
  workout?: PlannedWorkout;
}

const SHORT_WEEKDAYS_EN = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;
const SHORT_WEEKDAYS_ZH = ['一', '二', '三', '四', '五', '六', '日'] as const;

/** Build the 7 Monday–Sunday cells for the horizontal calendar strip with real week dates. */
export function getWeekCalendarDays(
  planStartIso: string,
  week: PlanWeek,
  locale: Locale,
): WeekCalendarDay[] {
  // Derive the exact Monday for this week from either a dated workout or plan startDate
  let weekMondayIso: string | null = null;
  for (const w of week.workouts) {
    if (w.date) {
      weekMondayIso = addDaysIsoLocal(w.date, -(w.dayOfWeek - 1));
      break;
    }
  }
  if (!weekMondayIso) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(planStartIso)) {
      weekMondayIso = computeWorkoutDate(planStartIso, week.weekNumber, 1);
    } else {
      const startLocal = parseIsoDateLocal(planStartIso);
      if (startLocal) {
        const jsDay = startLocal.getDay(); // 0=Sun..6=Sat
        const isoDay = jsDay === 0 ? 7 : jsDay;
        const week1Monday = addDaysIsoLocal(planStartIso, -(isoDay - 1));
        weekMondayIso = addDaysIsoLocal(week1Monday, (week.weekNumber - 1) * 7);
      } else {
        weekMondayIso = addDaysIsoLocal(planStartIso, (week.weekNumber - 1) * 7);
      }
    }
  }

  const workoutByDay = new Map<number, PlannedWorkout>();
  for (const w of week.workouts) {
    if (!workoutByDay.has(w.dayOfWeek)) {
      workoutByDay.set(w.dayOfWeek, w);
    }
  }

  const labels = locale === 'zh-CN' ? SHORT_WEEKDAYS_ZH : SHORT_WEEKDAYS_EN;
  const days: WeekCalendarDay[] = [];

  for (let dow = 1; dow <= 7; dow++) {
    const workout = workoutByDay.get(dow);
    const dateIso = workout?.date ?? addDaysIsoLocal(weekMondayIso, dow - 1);
    const parsed = parseIsoDateLocal(dateIso);
    const dayNumber = parsed ? parsed.getDate() : dow;
    days.push({
      dayOfWeek: dow,
      dateIso,
      dayNumber,
      shortLabel: labels[dow - 1] ?? String(dow),
      workout,
    });
  }

  return days;
}

/** Whether a workout counts as a key quality session for calendar strip dot accents. */
export function isKeyQualityWorkout(type: WorkoutType): boolean {
  return (
    type === 'interval' ||
    type === 'threshold' ||
    type === 'tempo' ||
    type === 'repetition' ||
    type === 'fartlek' ||
    type === 'progression' ||
    type === 'marathon_pace' ||
    type === 'long' ||
    type === 'race'
  );
}

/** Resolve target pace range for an atomic step (explicit override takes precedence over zone). */
export function resolveAtomicStepPaceRange(
  step: AtomicStep,
  paceZones: PaceZoneTable | null,
): PaceRangeSecPerKm | undefined {
  const override = step.target?.paceRangeSecPerKm;
  if (override && override[0] > 0 && override[1] > 0) {
    return override[0] <= override[1] ? [override[0], override[1]] : [override[1], override[0]];
  }
  const zone = step.target?.paceZone;
  if (paceZones && zone && zone !== 'FREE') {
    return paceZones.zones[zone];
  }
  return undefined;
}

/** Midpoint pace (sec/km) of a PaceZone range for crisp single-value hero strips. */
export function getZoneMidpointPace(range: PaceRangeSecPerKm): number {
  return Math.round((range[0] + range[1]) / 2);
}

/** Valid built-in sample template JSON for Quick Import Modal (passes parseAndRepairPlanJson). */
export function buildSampleImportPlanJson(): string {
  const now = new Date();
  const jsDay = now.getDay(); // 0=Sun..6=Sat
  const offsetToMonday = jsDay === 0 ? -6 : 1 - jsDay;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetToMonday, 12, 0, 0);
  const startDate = `${monday.getFullYear()}-${pad2(monday.getMonth() + 1)}-${pad2(monday.getDate())}`;
  const raceDate = addDaysIsoLocal(startDate, 27);
  const sample: OpenRunnerPlanV1 = {
    schemaVersion: '1.0.0',
    meta: {
      title: '10K Speed & Threshold 4-Week Block',
      description:
        'Crisp 4-week 10K sharpening plan with VDOT-based dynamic paces, track VO2 intervals, treadmill Plan B fallbacks, and goal-pace overrides.',
      author: 'openRunner Template',
      startDate,
      goalRace: {
        name: 'Downtown Fast 10K',
        date: raceDate,
        distanceMeters: 10000,
        targetTimeSec: 2430, // 40:30
      },
      paceSystem: 'vdot',
      pacePolicy: 'dynamic',
      referenceVdot: 50,
      tags: ['10k', 'speed', 'vdot', 'a-b-variants'],
    },
    phases: [
      {
        id: 'p-base',
        name: 'Aerobic Rhythm',
        type: 'base',
        startWeek: 1,
        endWeek: 1,
        focus: 'Establish smooth aerobic mileage and neuromuscular strides',
      },
      {
        id: 'p-build',
        name: 'VO2 & Threshold Build',
        type: 'build',
        startWeek: 2,
        endWeek: 2,
        focus: 'Lactate threshold cruise reps and 1000m track intervals',
      },
      {
        id: 'p-peak',
        name: '10K Specificity Peak',
        type: 'peak',
        startWeek: 3,
        endWeek: 3,
        focus: 'Goal 10K race pace intervals with controlled recovery',
      },
      {
        id: 'p-taper',
        name: 'Taper & Race Week',
        type: 'taper',
        startWeek: 4,
        endWeek: 4,
        focus: 'Drop volume 40% while keeping leg turnover sharp for race morning',
      },
    ],
    weeks: [
      {
        weekNumber: 1,
        phaseId: 'p-base',
        targetDistanceMeters: 38000,
        maxDistanceMeters: 42000,
        targetTss: 240,
        notes: 'Keep easy days truly conversational so Thursday threshold work feels controlled.',
        workouts: [
          {
            id: 't10k-w1-mon',
            dayOfWeek: 1,
            type: 'strides',
            estimatedTss: 42,
            primary: {
              title: 'Easy 7km + 4×100m Strides',
              summary: 'Relaxed aerobic base plus quick, tall strides.',
              surface: 'road',
              estimatedDistanceMeters: 7400,
              estimatedDurationSec: 2400,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: 'Easy Aerobic Run',
                  duration: { kind: 'distance', meters: 7000 },
                  target: { paceZone: 'E', hrZone: 'Z2', rpeRange: [3, 4] },
                },
                {
                  kind: 'repeat',
                  label: 'Neuromuscular Strides',
                  repeats: 4,
                  steps: [
                    {
                      kind: 'step',
                      role: 'strides',
                      label: '100m Smooth Stride',
                      duration: { kind: 'distance', meters: 100 },
                      target: { paceZone: 'R', rpeRange: [7, 8] },
                      audioCue: 'Tall posture, quick light feet.',
                    },
                    {
                      kind: 'step',
                      role: 'recovery',
                      label: '45s Walk/Jog',
                      duration: { kind: 'time', seconds: 45 },
                      target: { paceZone: 'RECOVERY' },
                    },
                  ],
                },
              ],
            },
          },
          {
            id: 't10k-w1-thu',
            dayOfWeek: 4,
            type: 'threshold',
            estimatedTss: 72,
            primary: {
              title: 'Cruise Intervals: 4 × 1600m @ T',
              summary: 'Steady threshold cruise intervals with 60s float jog.',
              surface: 'track',
              estimatedDistanceMeters: 10400,
              estimatedDurationSec: 2940,
              steps: [
                {
                  kind: 'step',
                  role: 'warmup',
                  label: '2km Warmup',
                  duration: { kind: 'distance', meters: 2000 },
                  target: { paceZone: 'E', hrZone: 'Z2' },
                },
                {
                  kind: 'repeat',
                  label: '4 × 1600m Threshold',
                  repeats: 4,
                  steps: [
                    {
                      kind: 'step',
                      role: 'work',
                      label: '1600m @ T-Pace',
                      duration: { kind: 'distance', meters: 1600 },
                      target: { paceZone: 'T', hrZone: 'Z4', rpeRange: [7, 8] },
                      audioCue: 'Settle into smooth threshold rhythm.',
                    },
                    {
                      kind: 'step',
                      role: 'recovery',
                      label: '60s Easy Jog',
                      duration: { kind: 'time', seconds: 60 },
                      target: { paceZone: 'RECOVERY' },
                    },
                  ],
                },
                {
                  kind: 'step',
                  role: 'cooldown',
                  label: '2km Cooldown',
                  duration: { kind: 'distance', meters: 2000 },
                  target: { paceZone: 'E' },
                },
              ],
            },
            alternative: {
              title: 'Treadmill 20min Continuous Tempo',
              summary: 'Indoor-friendly tempo substitute for bad weather.',
              surface: 'treadmill',
              estimatedDistanceMeters: 8500,
              estimatedDurationSec: 2400,
              steps: [
                {
                  kind: 'step',
                  role: 'warmup',
                  label: '10min Warmup',
                  duration: { kind: 'time', seconds: 600 },
                  target: { paceZone: 'E' },
                },
                {
                  kind: 'step',
                  role: 'work',
                  label: '20min Steady Tempo',
                  duration: { kind: 'time', seconds: 1200 },
                  target: { paceZone: 'T', rpeRange: [7, 8] },
                },
                {
                  kind: 'step',
                  role: 'cooldown',
                  label: '10min Cooldown',
                  duration: { kind: 'time', seconds: 600 },
                  target: { paceZone: 'E' },
                },
              ],
            },
          },
          {
            id: 't10k-w1-sun',
            dayOfWeek: 7,
            type: 'long',
            estimatedTss: 82,
            primary: {
              title: '14km Aerobic Long Run',
              summary: 'Steady rolling aerobic endurance.',
              surface: 'road',
              estimatedDistanceMeters: 14000,
              estimatedDurationSec: 4400,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: '14km Easy Endurance',
                  duration: { kind: 'distance', meters: 14000 },
                  target: { paceZone: 'E', hrZone: 'Z2', rpeRange: [4, 5] },
                },
              ],
            },
          },
        ],
      },
      {
        weekNumber: 2,
        phaseId: 'p-build',
        targetDistanceMeters: 44000,
        maxDistanceMeters: 48000,
        targetTss: 285,
        notes: 'Introduce VO2max 1000m repeats and protect recovery days.',
        workouts: [
          {
            id: 't10k-w2-tue',
            dayOfWeek: 2,
            type: 'interval',
            estimatedTss: 82,
            primary: {
              title: '5 × 1000m @ I-Pace',
              summary: 'Classic VO2max interval builder with 400m jog recoveries.',
              surface: 'track',
              estimatedDistanceMeters: 11000,
              estimatedDurationSec: 3060,
              steps: [
                {
                  kind: 'step',
                  role: 'warmup',
                  label: '2km Warmup',
                  duration: { kind: 'distance', meters: 2000 },
                  target: { paceZone: 'E' },
                },
                {
                  kind: 'repeat',
                  label: '5 × 1000m VO2',
                  repeats: 5,
                  steps: [
                    {
                      kind: 'step',
                      role: 'work',
                      label: '1000m @ I-Pace',
                      duration: { kind: 'distance', meters: 1000 },
                      target: { paceZone: 'I', hrZone: 'Z5', rpeRange: [8, 9] },
                      audioCue: 'Strong and rhythmic on interval pace!',
                    },
                    {
                      kind: 'step',
                      role: 'recovery',
                      label: '400m Recovery Jog',
                      duration: { kind: 'distance', meters: 400 },
                      target: { paceZone: 'RECOVERY' },
                    },
                  ],
                },
                {
                  kind: 'step',
                  role: 'cooldown',
                  label: '2km Cooldown',
                  duration: { kind: 'distance', meters: 2000 },
                  target: { paceZone: 'E' },
                },
              ],
            },
            alternative: {
              title: 'Fartlek 8 × (2min On / 2min Off)',
              summary: 'Time-based road fartlek if no track available.',
              surface: 'road',
              estimatedDistanceMeters: 9500,
              estimatedDurationSec: 2760,
              steps: [
                {
                  kind: 'step',
                  role: 'warmup',
                  label: '10min Warmup',
                  duration: { kind: 'time', seconds: 600 },
                  target: { paceZone: 'E' },
                },
                {
                  kind: 'repeat',
                  label: '8 × 2min Fartlek',
                  repeats: 8,
                  steps: [
                    {
                      kind: 'step',
                      role: 'work',
                      label: '2min Hard',
                      duration: { kind: 'time', seconds: 120 },
                      target: { paceZone: 'I' },
                    },
                    {
                      kind: 'step',
                      role: 'recovery',
                      label: '2min Easy',
                      duration: { kind: 'time', seconds: 120 },
                      target: { paceZone: 'RECOVERY' },
                    },
                  ],
                },
                {
                  kind: 'step',
                  role: 'cooldown',
                  label: '4min Cooldown',
                  duration: { kind: 'time', seconds: 240 },
                  target: { paceZone: 'E' },
                },
              ],
            },
          },
          {
            id: 't10k-w2-sat',
            dayOfWeek: 6,
            type: 'progression',
            estimatedTss: 94,
            primary: {
              title: '15km Progression (Final 3km @ 10K Goal)',
              summary: 'Absolute goal-pace override (4:02–4:07/km) over the closing 3km.',
              surface: 'road',
              estimatedDistanceMeters: 15000,
              estimatedDurationSec: 4500,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: '12km Easy Base',
                  duration: { kind: 'distance', meters: 12000 },
                  target: { paceZone: 'E', hrZone: 'Z2' },
                },
                {
                  kind: 'step',
                  role: 'work',
                  label: '3km Goal 10K Finish',
                  duration: { kind: 'distance', meters: 3000 },
                  target: {
                    paceZone: 'T',
                    paceRangeSecPerKm: [242, 247],
                    hrZone: 'Z4',
                    rpeRange: [8, 9],
                  },
                  audioCue: 'Lock into goal 10K pace!',
                },
              ],
            },
          },
        ],
      },
      {
        weekNumber: 3,
        phaseId: 'p-peak',
        targetDistanceMeters: 46000,
        maxDistanceMeters: 50000,
        targetTss: 305,
        notes: 'Peak race-pace sharpening: 3 × 2000m at goal 10K pace.',
        workouts: [
          {
            id: 't10k-w3-wed',
            dayOfWeek: 3,
            type: 'interval',
            estimatedTss: 88,
            primary: {
              title: 'Peak 3 × 2000m @ Goal 10K Pace',
              summary: 'Race-specific 2km intervals with explicit 4:01–4:06/km pace target.',
              surface: 'track',
              estimatedDistanceMeters: 11200,
              estimatedDurationSec: 3120,
              steps: [
                {
                  kind: 'step',
                  role: 'warmup',
                  label: '2km Warmup',
                  duration: { kind: 'distance', meters: 2000 },
                  target: { paceZone: 'E' },
                },
                {
                  kind: 'repeat',
                  label: '3 × 2000m 10K Pace',
                  repeats: 3,
                  steps: [
                    {
                      kind: 'step',
                      role: 'work',
                      label: '2000m @ Goal 10K',
                      duration: { kind: 'distance', meters: 2000 },
                      target: {
                        paceZone: 'I',
                        paceRangeSecPerKm: [241, 246],
                        hrZone: 'Z4',
                        rpeRange: [8, 9],
                      },
                      audioCue: 'Smooth, economical 10K rhythm!',
                    },
                    {
                      kind: 'step',
                      role: 'recovery',
                      label: '3min Easy Jog',
                      duration: { kind: 'time', seconds: 180 },
                      target: { paceZone: 'RECOVERY' },
                    },
                  ],
                },
                {
                  kind: 'step',
                  role: 'cooldown',
                  label: '2km Cooldown',
                  duration: { kind: 'distance', meters: 2000 },
                  target: { paceZone: 'E' },
                },
              ],
            },
          },
          {
            id: 't10k-w3-sun',
            dayOfWeek: 7,
            type: 'easy',
            estimatedTss: 58,
            primary: {
              title: '11km Relaxed Aerobic Run',
              surface: 'road',
              estimatedDistanceMeters: 11000,
              estimatedDurationSec: 3480,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: '11km Easy',
                  duration: { kind: 'distance', meters: 11000 },
                  target: { paceZone: 'E', hrZone: 'Z2' },
                },
              ],
            },
          },
        ],
      },
      {
        weekNumber: 4,
        phaseId: 'p-taper',
        targetDistanceMeters: 26000,
        maxDistanceMeters: 30000,
        targetTss: 185,
        notes: 'Race week! Stay fresh and hit the start line hungry.',
        workouts: [
          {
            id: 't10k-w4-tue',
            dayOfWeek: 2,
            type: 'tempo',
            estimatedTss: 36,
            primary: {
              title: 'Taper Sharpener: 4 × 400m @ 10K Pace',
              surface: 'track',
              estimatedDistanceMeters: 6200,
              estimatedDurationSec: 1860,
              steps: [
                {
                  kind: 'step',
                  role: 'warmup',
                  label: '2km Warmup',
                  duration: { kind: 'distance', meters: 2000 },
                  target: { paceZone: 'E' },
                },
                {
                  kind: 'repeat',
                  label: '4 × 400m Rhythm',
                  repeats: 4,
                  steps: [
                    {
                      kind: 'step',
                      role: 'work',
                      label: '400m Sharpener',
                      duration: { kind: 'distance', meters: 400 },
                      target: { paceZone: 'I' },
                    },
                    {
                      kind: 'step',
                      role: 'recovery',
                      label: '200m Jog',
                      duration: { kind: 'distance', meters: 200 },
                      target: { paceZone: 'RECOVERY' },
                    },
                  ],
                },
                {
                  kind: 'step',
                  role: 'cooldown',
                  label: '1.8km Cooldown',
                  duration: { kind: 'distance', meters: 1800 },
                  target: { paceZone: 'E' },
                },
              ],
            },
          },
          {
            id: 't10k-w4-sun',
            dayOfWeek: 7,
            type: 'race',
            estimatedTss: 98,
            primary: {
              title: 'Downtown Fast 10K Race',
              summary: 'Even splits through 6km, then lift cadence for a strong final 4km kick!',
              surface: 'road',
              estimatedDistanceMeters: 10000,
              estimatedDurationSec: 2430,
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: 'First 6km Even Split',
                  duration: { kind: 'distance', meters: 6000 },
                  target: { paceRangeSecPerKm: [242, 245] },
                  audioCue: 'Controlled opening, bank patience.',
                },
                {
                  kind: 'step',
                  role: 'work',
                  label: 'Final 4km Race Kick',
                  duration: { kind: 'distance', meters: 4000 },
                  target: { paceRangeSecPerKm: [236, 242] },
                  audioCue: 'Give it everything to the line!',
                },
              ],
            },
          },
        ],
      },
    ],
  };

  return JSON.stringify(sample, null, 2);
}
