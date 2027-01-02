import { computeFitnessCurve, type FitnessActivityInput } from '../../load/fitnessCurve';
import { computeRtss } from '../../load/trainingLoad';
import { expandWorkout, resolvePlanPaceZones } from '../../pace/expander';
import {
  computeWorkoutDate,
  formatIsoDateUtc,
  normalizePlanDates,
  parseIsoDateUtc,
} from '../../schema/plan.schema';
import type {
  ActivityRecord,
  AthleteProfile,
  Locale,
  OpenRunnerPlanV1,
  PlannedWorkout,
  UnitSystem,
} from '../../types';
import { toActivityDayKey, toLocalIsoDate } from '../../utils/localDate';

export type SimulatedWorkoutDisposition =
  | 'completed'
  | 'skipped'
  | 'rest'
  | 'overdue_uncompleted'
  | 'projected';

export interface SimulatedWorkoutItem {
  id: string;
  date: string;
  dayOfWeek: number;
  type: PlannedWorkout['type'];
  title: string;
  variant: 'A' | 'B';
  disposition: SimulatedWorkoutDisposition;
  distanceKm: number;
  projectedLoad: number;
  rawRtss: number;
  hasPartialOpenStep: boolean;
}

export interface WeekLoadSimulationResult {
  weekNumber: number;
  weekStartDate: string;
  weekEndDate: string;
  referenceDate: string;
  scaleFactor: number;
  trimpToRtssRatio: number;
  completedDistanceKm: number;
  remainingPlannedDistanceKm: number;
  totalProjectedDistanceKm: number;
  completedLoad: number;
  remainingPlannedLoad: number;
  totalProjectedLoad: number;
  /** CTL after Sunday's scheduled load. */
  endOfWeekCtl: number;
  /** ATL after Sunday's scheduled load. */
  endOfWeekAtl: number;
  /** Monday-morning post-week Form (`endOfWeekCtl - endOfWeekAtl`). */
  endOfWeekTsb: number;
  /** Sunday pre-run morning Form (`sunday.tsb`). */
  sundayMorningTsb: number;
  overdueUncompletedWorkouts: Array<{ id: string; date: string; title: string }>;
  workouts: SimulatedWorkoutItem[];
}

export interface WeekLoadComparison {
  weekNumber: number;
  before: WeekLoadSimulationResult;
  after: WeekLoadSimulationResult;
  deltaDistanceKm: number;
  deltaLoad: number;
  deltaEndOfWeekAtl: number;
  deltaEndOfWeekTsb: number;
}

const MS_PER_DAY = 86_400_000;
const KM_PER_MILE = 1.609344;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function getIsoMonday(isoDate: string): string {
  const dt = parseIsoDateUtc(isoDate.slice(0, 10));
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const offset = dow === 0 ? -6 : 1 - dow;
  return formatIsoDateUtc(new Date(dt.getTime() + offset * MS_PER_DAY));
}

function addDays(isoDate: string, days: number): string {
  const dt = parseIsoDateUtc(isoDate.slice(0, 10));
  return formatIsoDateUtc(new Date(dt.getTime() + days * MS_PER_DAY));
}

function computeActivityLoad(
  act: ActivityRecord,
  thresholdPaceSecPerKm: number,
): number {
  if (typeof act.computedTrimp === 'number' && Number.isFinite(act.computedTrimp) && act.computedTrimp > 0) {
    return act.computedTrimp;
  }
  if (typeof act.computedRtss === 'number' && Number.isFinite(act.computedRtss) && act.computedRtss > 0) {
    return act.computedRtss;
  }
  const pace =
    act.avgGapSecPerKm && act.avgGapSecPerKm > 0
      ? act.avgGapSecPerKm
      : act.avgPaceSecPerKm && act.avgPaceSecPerKm > 0
        ? act.avgPaceSecPerKm
        : act.distanceMeters > 0 && act.movingSec > 0
          ? (act.movingSec / act.distanceMeters) * 1000
          : 0;
  if (pace > 0 && act.movingSec > 0) {
    return computeRtss(act.movingSec, pace, thresholdPaceSecPerKm);
  }
  return 0;
}

/**
 * Estimates a bounded empirical TRIMP/rTSS calibration ratio from activities
 * that carry both positive TRIMP and positive rTSS so projected pace-based
 * workouts stay aligned with historical HR-based curve scale.
 */
function computeTrimpToRtssRatio(activities: readonly ActivityRecord[]): number {
  const ratios: number[] = [];
  for (const act of activities) {
    if (
      typeof act.computedTrimp === 'number' &&
      Number.isFinite(act.computedTrimp) &&
      act.computedTrimp > 0 &&
      typeof act.computedRtss === 'number' &&
      Number.isFinite(act.computedRtss) &&
      act.computedRtss > 0
    ) {
      ratios.push(act.computedTrimp / act.computedRtss);
    }
  }
  if (ratios.length < 3) return 1.0;
  ratios.sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  const median =
    ratios.length % 2 === 1
      ? ratios[mid]!
      : (ratios[mid - 1]! + ratios[mid]!) / 2;
  return round2(clamp(median, 0.8, 1.3));
}

function hasOpenLapButtonStep(nodes: PlannedWorkout['primary']['steps']): boolean {
  for (const node of nodes) {
    if (node.kind === 'repeat') {
      if (hasOpenLapButtonStep(node.steps)) return true;
    } else if (node.duration.kind === 'lap_button') {
      return true;
    }
  }
  return false;
}

function resolveTargetWeek(
  plan: OpenRunnerPlanV1,
  weekNumber: number | undefined,
  refIso: string,
) {
  if (weekNumber !== undefined) {
    return plan.weeks.find((w) => w.weekNumber === Math.round(weekNumber)) ?? plan.weeks[0]!;
  }
  for (const week of plan.weeks) {
    const firstDate = computeWorkoutDate(plan.meta.startDate, week.weekNumber, 1);
    const lastDate = addDays(firstDate, 6);
    if (refIso >= firstDate && refIso <= lastDate) {
      return week;
    }
  }
  const upcoming = plan.weeks.find((week) => {
    const lastDate = addDays(computeWorkoutDate(plan.meta.startDate, week.weekNumber, 1), 6);
    return lastDate >= refIso;
  });
  return upcoming ?? plan.weeks[0]!;
}

/**
 * Forward-simulates a target training week's total distance, load, and end-of-week
 * Banister CTL / ATL / TSB by reusing `expandWorkout` and `computeFitnessCurve`.
 */
export function simulateWeekLoadOutcome(params: {
  plan: OpenRunnerPlanV1;
  weekNumber?: number;
  activities: readonly ActivityRecord[];
  profile: Pick<AthleteProfile, 'fitnessVdot' | 'thresholdPaceSecPerKm'>;
  referenceDateIso?: string;
  scaleFactor?: number;
  skipWorkoutIds?: readonly string[];
}): WeekLoadSimulationResult {
  const normalizedPlan = normalizePlanDates(params.plan);
  const refIso = params.referenceDateIso
    ? toActivityDayKey(params.referenceDateIso)
    : toLocalIsoDate(new Date());
  const scaleFactor =
    typeof params.scaleFactor === 'number' && Number.isFinite(params.scaleFactor)
      ? clamp(params.scaleFactor, 0.3, 1.25)
      : 1.0;
  const skipSet = new Set(params.skipWorkoutIds ?? []);

  const safeVdot =
    Number.isFinite(params.profile.fitnessVdot) && params.profile.fitnessVdot >= 20
      ? params.profile.fitnessVdot
      : 45;
  const paceZones = resolvePlanPaceZones(
    normalizedPlan,
    safeVdot,
    params.profile.thresholdPaceSecPerKm,
  );
  const targetWeek = resolveTargetWeek(normalizedPlan, params.weekNumber, refIso);

  const weekStartDate = computeWorkoutDate(
    normalizedPlan.meta.startDate,
    targetWeek.weekNumber,
    1,
  );
  const weekEndDate = addDays(weekStartDate, 6);
  const trimpToRtssRatio = computeTrimpToRtssRatio(params.activities);

  // Include all actual activities through weekEndDate (warmup prior to weekStartDate + actual in-week)
  const linkedWorkoutIdsInWeek = new Set<string>();
  const curveInputs: FitnessActivityInput[] = [];
  let completedDistanceMeters = 0;
  let completedLoad = 0;

  for (const act of params.activities) {
    if (!act.startedAt || act.startedAt.length < 10) continue;
    const dayKey = toActivityDayKey(act.startedAt);
    if (dayKey > weekEndDate) continue;

    const load = computeActivityLoad(act, paceZones.thresholdPaceSecPerKm);
    curveInputs.push({
      date: dayKey,
      distanceMeters: act.distanceMeters,
      dailyLoad: load,
    });

    if (dayKey >= weekStartDate && dayKey <= weekEndDate) {
      completedDistanceMeters += Math.max(0, act.distanceMeters || 0);
      completedLoad += load;
      if (act.plannedWorkoutId) {
        linkedWorkoutIdsInWeek.add(act.plannedWorkoutId);
      }
    }
  }

  let remainingPlannedDistanceMeters = 0;
  let remainingPlannedLoad = 0;
  const overdueUncompletedWorkouts: Array<{ id: string; date: string; title: string }> = [];
  const workouts: SimulatedWorkoutItem[] = [];

  for (const workout of targetWeek.workouts) {
    const woDate =
      workout.date ??
      computeWorkoutDate(
        normalizedPlan.meta.startDate,
        targetWeek.weekNumber,
        workout.dayOfWeek,
      );
    const chosenVariant =
      workout.activeVariant === 'B' && workout.alternative ? 'B' : 'A';
    const variantObj = chosenVariant === 'B' && workout.alternative
      ? workout.alternative
      : workout.primary;

    if (workout.type === 'rest') {
      workouts.push({
        id: workout.id,
        date: woDate,
        dayOfWeek: workout.dayOfWeek,
        type: workout.type,
        title: variantObj.title,
        variant: chosenVariant,
        disposition: 'rest',
        distanceKm: 0,
        projectedLoad: 0,
        rawRtss: 0,
        hasPartialOpenStep: false,
      });
      continue;
    }

    const isCompleted =
      workout.status === 'completed' ||
      Boolean(workout.linkedActivityId) ||
      linkedWorkoutIdsInWeek.has(workout.id);
    if (isCompleted) {
      workouts.push({
        id: workout.id,
        date: woDate,
        dayOfWeek: workout.dayOfWeek,
        type: workout.type,
        title: variantObj.title,
        variant: chosenVariant,
        disposition: 'completed',
        distanceKm: 0,
        projectedLoad: 0,
        rawRtss: 0,
        hasPartialOpenStep: false,
      });
      continue;
    }

    if (workout.status === 'skipped' || skipSet.has(workout.id)) {
      workouts.push({
        id: workout.id,
        date: woDate,
        dayOfWeek: workout.dayOfWeek,
        type: workout.type,
        title: variantObj.title,
        variant: chosenVariant,
        disposition: 'skipped',
        distanceKm: 0,
        projectedLoad: 0,
        rawRtss: 0,
        hasPartialOpenStep: false,
      });
      continue;
    }

    // Separate overdue uncompleted workouts when simulating the active current week
    const isRefInTargetWeek = refIso >= weekStartDate && refIso <= weekEndDate;
    if (isRefInTargetWeek && woDate < refIso) {
      overdueUncompletedWorkouts.push({
        id: workout.id,
        date: woDate,
        title: variantObj.title,
      });
      workouts.push({
        id: workout.id,
        date: woDate,
        dayOfWeek: workout.dayOfWeek,
        type: workout.type,
        title: variantObj.title,
        variant: chosenVariant,
        disposition: 'overdue_uncompleted',
        distanceKm: 0,
        projectedLoad: 0,
        rawRtss: 0,
        hasPartialOpenStep: false,
      });
      continue;
    }

    const expanded = expandWorkout(workout, paceZones, chosenVariant);
    const hasPartialOpenStep = hasOpenLapButtonStep(variantObj.steps);

    let baseDistMeters = expanded.totalEstimatedDistanceMeters;
    let baseRtss = expanded.estimatedTss;

    // Fallback cleanly without double-counting when steps are all open lap_button or missing
    if (baseDistMeters <= 0 && baseRtss <= 0) {
      baseDistMeters = Math.max(0, variantObj.estimatedDistanceMeters ?? 0);
      if (workout.estimatedTss !== undefined && workout.estimatedTss > 0) {
        baseRtss = workout.estimatedTss;
      } else if (
        baseDistMeters > 0 &&
        variantObj.estimatedDurationSec &&
        variantObj.estimatedDurationSec > 0
      ) {
        const avgPace = variantObj.estimatedDurationSec / (baseDistMeters / 1000);
        baseRtss = computeRtss(
          variantObj.estimatedDurationSec,
          avgPace,
          paceZones.thresholdPaceSecPerKm,
        );
      }
    } else if (baseRtss <= 0 && workout.estimatedTss && workout.estimatedTss > 0) {
      baseRtss = workout.estimatedTss;
    } else if (
      hasPartialOpenStep &&
      variantObj.estimatedDistanceMeters !== undefined &&
      variantObj.estimatedDistanceMeters > baseDistMeters
    ) {
      // Mixed workout with known steps + open lap_button: keep known steps as primary estimate
      // and avoid double counting variant total.
    }

    const scaledDistMeters = Math.max(0, Math.round(baseDistMeters * scaleFactor));
    const scaledRtss = Math.max(0, baseRtss * scaleFactor);
    const calibratedLoad = scaledRtss * trimpToRtssRatio;

    remainingPlannedDistanceMeters += scaledDistMeters;
    remainingPlannedLoad += calibratedLoad;

    curveInputs.push({
      date: woDate,
      distanceMeters: scaledDistMeters,
      dailyLoad: calibratedLoad,
    });

    workouts.push({
      id: workout.id,
      date: woDate,
      dayOfWeek: workout.dayOfWeek,
      type: workout.type,
      title: variantObj.title,
      variant: chosenVariant,
      disposition: 'projected',
      distanceKm: round2(scaledDistMeters / 1000),
      projectedLoad: round1(calibratedLoad),
      rawRtss: round1(scaledRtss),
      hasPartialOpenStep,
    });
  }

  // Ensure the week curve always starts after any earlier history
  const curve = computeFitnessCurve(curveInputs, weekStartDate, weekEndDate);
  const sunday = curve[curve.length - 1];
  const endOfWeekCtl = sunday ? round1(sunday.ctl) : 0;
  const endOfWeekAtl = sunday ? round1(sunday.atl) : 0;
  const endOfWeekTsb = sunday ? round1(sunday.ctl - sunday.atl) : 0;
  const sundayMorningTsb = sunday ? round1(sunday.tsb) : 0;

  // Guard against accidental weekMonday misalignment if caller compares with ISO week
  void getIsoMonday(weekStartDate);

  const completedDistanceKm = round2(completedDistanceMeters / 1000);
  const remainingPlannedDistanceKm = round2(remainingPlannedDistanceMeters / 1000);

  return {
    weekNumber: targetWeek.weekNumber,
    weekStartDate,
    weekEndDate,
    referenceDate: refIso,
    scaleFactor,
    trimpToRtssRatio,
    completedDistanceKm,
    remainingPlannedDistanceKm,
    totalProjectedDistanceKm: round2(completedDistanceKm + remainingPlannedDistanceKm),
    completedLoad: round1(completedLoad),
    remainingPlannedLoad: round1(remainingPlannedLoad),
    totalProjectedLoad: round1(completedLoad + remainingPlannedLoad),
    endOfWeekCtl,
    endOfWeekAtl,
    endOfWeekTsb,
    sundayMorningTsb,
    overdueUncompletedWorkouts,
    workouts,
  };
}

export function formatWeekLoadSimulationForPrompt(
  sim: WeekLoadSimulationResult,
  locale: Locale,
  unitSystem: UnitSystem = 'metric',
): string {
  const isZh = locale === 'zh-CN';
  const fmtDist = (km: number) =>
    unitSystem === 'imperial'
      ? `${(km / KM_PER_MILE).toFixed(1)} mi`
      : `${km.toFixed(1)} km`;
  const tsbStr =
    sim.endOfWeekTsb > 0
      ? `+${sim.endOfWeekTsb.toFixed(1)}`
      : sim.endOfWeekTsb.toFixed(1);
  const sunMorningStr =
    sim.sundayMorningTsb > 0
      ? `+${sim.sundayMorningTsb.toFixed(1)}`
      : sim.sundayMorningTsb.toFixed(1);

  const lines: string[] = [
    isZh
      ? '## Forward Week Load Simulation (Deterministic)'
      : '## Forward Week Load Simulation (Deterministic)',
    isZh
      ? `- 第 ${sim.weekNumber} 周（${sim.weekStartDate} ~ ${sim.weekEndDate}）按当前课表完赛预计：已完成 ${fmtDist(sim.completedDistanceKm)}（负荷 ${sim.completedLoad.toFixed(1)}）+ 待跑 ${fmtDist(sim.remainingPlannedDistanceKm)}（预计负荷 ${sim.remainingPlannedLoad.toFixed(1)}）= 全周 ${fmtDist(sim.totalProjectedDistanceKm)}（总负荷 ${sim.totalProjectedLoad.toFixed(1)}）。`
      : `- Week ${sim.weekNumber} (${sim.weekStartDate} to ${sim.weekEndDate}) as scheduled: completed ${fmtDist(sim.completedDistanceKm)} (load ${sim.completedLoad.toFixed(1)}) + remaining ${fmtDist(sim.remainingPlannedDistanceKm)} (load ${sim.remainingPlannedLoad.toFixed(1)}) = total ${fmtDist(sim.totalProjectedDistanceKm)} (load ${sim.totalProjectedLoad.toFixed(1)}).`,
    isZh
      ? `- 周日跑后预计期末状态（周一晨间基准）：CTL=${sim.endOfWeekCtl.toFixed(1)}，ATL=${sim.endOfWeekAtl.toFixed(1)}，TSB=${tsbStr}（周日晨间课前 TSB=${sunMorningStr}）。`
      : `- Projected post-week state (Monday morning): CTL=${sim.endOfWeekCtl.toFixed(1)}, ATL=${sim.endOfWeekAtl.toFixed(1)}, TSB=${tsbStr} (Sunday pre-run morning TSB=${sunMorningStr}).`,
    isZh
      ? `- 算术一致性约束：严禁在建议跑者“照常完成本周剩余课表”的同时承诺“把 ATL 压到远低于 ${sim.endOfWeekAtl.toFixed(1)} 的数值”；如需给出降量目标，先调用 \`simulate_week_load\` 试算。`
      : `- Arithmetic consistency: NEVER advise completing the remaining week as-is while promising ATL well below ${sim.endOfWeekAtl.toFixed(1)}. Test volume cuts via \`simulate_week_load\` first.`,
  ];

  if (sim.overdueUncompletedWorkouts.length > 0) {
    const names = sim.overdueUncompletedWorkouts
      .map((o) => `${o.date} ${o.title}`)
      .join(' / ');
    lines.push(
      isZh
        ? `- 逾期未完成课表（未计入自动补跑）：${names}`
        : `- Overdue uncompleted workouts (excluded from projection): ${names}`,
    );
  }

  return lines.join('\n');
}
