import {
  calculatePaceZonesFromVdot,
  summarizePlanForPatch,
  toActivityDayKey,
  type ActivePlanSummary,
  type ActivityRecord,
  type AthleteContextSnapshot,
  type AthleteProfile,
  type DailyFitnessMetric,
  type DistanceCategory,
  type OpenRunnerPlanV1,
  type PersonalRecord,
  type ShoeRecord,
} from '@openrunner/core';
import type { StoredTrainingPlan } from '../../store/AppContext';
import { formatIsoDate } from '../../db/seedData';

const PR_CATEGORIES: readonly DistanceCategory[] = ['5K', '10K', 'HM', 'FM'];

export function buildAthleteContextSnapshot(params: {
  profile: AthleteProfile;
  prs: PersonalRecord[];
  activities: ActivityRecord[];
  dailyFitness: DailyFitnessMetric[];
  shoes?: ShoeRecord[];
}): AthleteContextSnapshot {
  const { profile, prs, activities, dailyFitness, shoes = [] } = params;
  const safeVdot = Number.isFinite(profile.fitnessVdot) && profile.fitnessVdot > 20
    ? profile.fitnessVdot
    : 45;
  const paceZones = calculatePaceZonesFromVdot(safeVdot);

  const allTimePrs: Partial<Record<DistanceCategory, PersonalRecord>> = {};
  for (const cat of PR_CATEGORIES) {
    const matching = prs.filter((p) => p.distanceCategory === cat);
    const preferred =
      matching.find((p) => p.isAllTimeBest) ??
      matching.sort((a, b) => a.durationSec - b.durationSec)[0];
    if (preferred) {
      allTimePrs[cat] = preferred;
    }
  }

  const sortedFitness = [...dailyFitness].sort((a, b) => a.date.localeCompare(b.date));
  const latestFitness = sortedFitness[sortedFitness.length - 1];

  const sortedActivities = [...activities].sort(
    (a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt),
  );

  const sevenDaysAgoMs = Date.now() - 7 * 86_400_000;
  const recent7dMeters = sortedActivities
    .filter((act) => Date.parse(act.startedAt) >= sevenDaysAgoMs)
    .reduce((sum, act) => sum + act.distanceMeters, 0);

  const recentActivitiesSummary = sortedActivities.slice(0, 7).map((act) => ({
    date: toActivityDayKey(act.startedAt),
    title: act.title?.trim() || 'Run',
    distanceMeters: act.distanceMeters,
    avgPaceSecPerKm: act.avgPaceSecPerKm,
    avgGapSecPerKm: act.avgGapSecPerKm,
    avgHr: act.avgHr,
    rpe: act.rpe,
    load: act.computedTrimp ?? act.computedRtss,
  }));

  const shoesSummary = shoes
    .filter((s) => !s.isRetired)
    .map((s) => ({
      name: s.name,
      brand: s.brand,
      usedKm: Math.round(((s.initialDistanceMeters + s.loggedDistanceMeters) / 1000) * 10) / 10,
      maxKm: Math.round((s.maxDistanceMeters / 1000) * 10) / 10,
      defaultForTypes: s.defaultForTypes,
    }));

  return {
    profile,
    paceZones,
    allTimePrs,
    latestFitness,
    recentWeeklyKm: Math.round((recent7dMeters / 1000) * 10) / 10,
    ...(shoesSummary.length > 0 ? { shoesSummary } : {}),
    recentActivitiesSummary,
  };
}

export function findCurrentWeekNumber(plan: OpenRunnerPlanV1): number {
  const todayIso = formatIsoDate(new Date());
  for (const week of plan.weeks) {
    const dates = week.workouts
      .map((w) => w.date)
      .filter((d): d is string => typeof d === 'string' && d.length >= 10)
      .sort();
    const first = dates[0];
    const last = dates[dates.length - 1];
    if (first && last && todayIso >= first && todayIso <= last) {
      return week.weekNumber;
    }
  }

  // Fallback to first week with an upcoming uncompleted workout
  const nextUpcoming = plan.weeks.find((week) =>
    week.workouts.some(
      (wo) => wo.status !== 'completed' && wo.status !== 'skipped' && (wo.date ?? '') >= todayIso,
    ),
  );
  if (nextUpcoming) {
    return nextUpcoming.weekNumber;
  }

  return plan.weeks[0]?.weekNumber ?? 1;
}

export function buildActivePlanSummary(activePlan: StoredTrainingPlan): ActivePlanSummary {
  const currentWeek = findCurrentWeekNumber(activePlan.plan);
  return summarizePlanForPatch(activePlan.plan, activePlan.id, currentWeek);
}

/**
 * Extracts a JSON block (fenced or bare top-level object) from LLM output,
 * returning null if the message looks like pure conversational prose.
 */
export function extractJsonCandidate(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const fenceMatch = /```(?:json|jsonc|JSON)?\s*\r?\n?([\s\S]*?)```/.exec(trimmed);
  if (fenceMatch && fenceMatch[1] && fenceMatch[1].trim().startsWith('{')) {
    return fenceMatch[1].trim();
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }

  return null;
}

/**
 * Removes embedded JSON code blocks from assistant messages when we already render
 * an interactive MacroOutlineCard, PlanDiffCard, or Plan Apply Card underneath.
 */
export function stripJsonFencesForDisplay(rawText: string): string {
  const withoutFences = rawText
    .replace(/```(?:json|jsonc|JSON)?\s*\r?\n?[\s\S]*?```/g, '')
    .trim();
  if (withoutFences.length > 0 && !withoutFences.startsWith('{')) {
    return withoutFences;
  }
  return '';
}

export function estimatePlanStats(plan: OpenRunnerPlanV1): {
  totalWeeks: number;
  totalWorkouts: number;
  totalDistanceMeters: number;
  totalTss: number;
} {
  let totalWorkouts = 0;
  let totalDistanceMeters = 0;
  let totalTss = 0;

  for (const week of plan.weeks) {
    totalWorkouts += week.workouts.length;
    if (week.targetDistanceMeters !== undefined) {
      totalDistanceMeters += week.targetDistanceMeters;
    } else {
      for (const wo of week.workouts) {
        totalDistanceMeters += wo.primary.estimatedDistanceMeters ?? 0;
      }
    }
    if (week.targetTss !== undefined) {
      totalTss += week.targetTss;
    } else {
      for (const wo of week.workouts) {
        totalTss += wo.estimatedTss ?? 0;
      }
    }
  }

  return {
    totalWeeks: plan.weeks.length,
    totalWorkouts,
    totalDistanceMeters,
    totalTss: Math.round(totalTss),
  };
}
