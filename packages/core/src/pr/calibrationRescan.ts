import type { ActivityRecord, BestEffortCandidate, DistanceCategory, PersonalRecord } from '../types';
import { reconcileTrackpointsToDistance } from '../formats/gpx';
import { detectBestEfforts, evaluateNewPrs } from './bestEfforts';

/** Re-flags `isAllTimeBest` so exactly the fastest record per category is marked. */
export function normalizePrAllTimeFlags(prs: ReadonlyArray<PersonalRecord>): PersonalRecord[] {
  const bestByCategory = new Map<DistanceCategory, PersonalRecord>();
  for (const pr of prs) {
    const existing = bestByCategory.get(pr.distanceCategory);
    if (!existing || pr.durationSec < existing.durationSec) {
      bestByCategory.set(pr.distanceCategory, pr);
    }
  }
  return prs.map((pr) => ({
    ...pr,
    isAllTimeBest: bestByCategory.get(pr.distanceCategory)?.id === pr.id,
  }));
}

/** Distance edits beyond this many meters invalidate GPS-derived PRs of that activity. */
const PR_RESCAN_DISTANCE_DELTA_M = 5;

export function isPrRescanDistanceChange(previousMeters: number, nextMeters: number): boolean {
  return Math.abs(nextMeters - previousMeters) > PR_RESCAN_DISTANCE_DELTA_M;
}

/** Standard race category distances (meters) whose boundary crossings trigger PR rescan. */
const PR_CATEGORY_BOUNDARIES_M = [5000, 10000, 21097.5, 42195] as const;

function crossesPrCategoryBoundary(previousMeters: number, nextMeters: number): boolean {
  const low = Math.min(previousMeters, nextMeters);
  const high = Math.max(previousMeters, nextMeters);
  return PR_CATEGORY_BOUNDARIES_M.some((b) => low < b && high >= b);
}

function isLinkedAutoPr(pr: PersonalRecord, activityId: string): boolean {
  return (
    pr.activityId === activityId &&
    (pr.source === 'gps_auto' || pr.source === 'imported_gpx')
  );
}

/**
 * True when saving `next` over `previous` must re-validate GPS PRs: the activity
 * is marked simulated while owning auto PRs, the distance moved by more than 5 m,
 * crossed a standard PR category boundary in either direction (e.g. 4998 m <-> 5002 m),
 * or any linked `gps_auto` / `imported_gpx` PR now exceeds the activity distance.
 */
export function needsPrRescan(
  prs: ReadonlyArray<PersonalRecord>,
  previous: ActivityRecord,
  next: ActivityRecord,
): boolean {
  if (next.isSimulated === true && prs.some((pr) => isLinkedAutoPr(pr, next.id))) return true;
  if (isPrRescanDistanceChange(previous.distanceMeters, next.distanceMeters)) return true;
  if (crossesPrCategoryBoundary(previous.distanceMeters, next.distanceMeters)) return true;
  return prs.some(
    (pr) => isLinkedAutoPr(pr, next.id) && pr.distanceMeters > next.distanceMeters,
  );
}

function bestEffortsForActivity(act: ActivityRecord): BestEffortCandidate[] {
  if (act.isSimulated === true) return [];
  const tps = act.trackpoints;
  if (!tps || tps.length < 2) return [];
  const reconciled =
    act.distanceMeters > 0 ? reconcileTrackpointsToDistance(tps, act.distanceMeters) : tps;
  return detectBestEfforts(reconciled).filter(
    // Small drifts are not rescaled by reconcileTrackpointsToDistance; a best
    // effort can never be longer than the authoritative activity distance.
    (cand) => !(act.distanceMeters > 0 && cand.distanceMeters > act.distanceMeters),
  );
}

/**
 * Drops stale `gps_auto` / `imported_gpx` PRs linked to `activity` and rebuilds
 * every affected distance category from all eligible (non-simulated) activities,
 * so an uncalibrated distance can never leave a phantom PR on the wall and a
 * previously shadowed effort (from another run) is promoted when the stale record
 * disappears. Manual/race PRs are never touched.
 *
 * Simulated activities (`activity.isSimulated === true`) always yield zero
 * candidates and revoke any linked auto/imported PRs.
 *
 * Known limitation (#9): when the activity's trackpoints are not loaded (e.g.
 * summary-only state), only PRs that are provably impossible (longer than the
 * run) are dropped; historical PR progression across un-cached tracks requires
 * a full trackpoint reload / `recalculateAllMetrics`.
 */
export function rescanActivityGpsPrs(
  prs: ReadonlyArray<PersonalRecord>,
  activity: ActivityRecord,
  allActivities: ReadonlyArray<ActivityRecord>,
  fitnessVdot: number,
  nowMs: number = Date.now(),
): { prs: PersonalRecord[]; removedIds: string[]; addedIds: string[] } {
  const hasTracks = (activity.trackpoints?.length ?? 0) >= 2;
  const isSimulated = activity.isSimulated === true;
  const removedIds: string[] = [];
  const affected = new Map<DistanceCategory, number>();
  const kept: PersonalRecord[] = [];
  for (const pr of prs) {
    const linkedAuto = isLinkedAutoPr(pr, activity.id);
    if (linkedAuto && (isSimulated || hasTracks || pr.distanceMeters > activity.distanceMeters)) {
      removedIds.push(pr.id);
      affected.set(pr.distanceCategory, pr.distanceMeters);
    } else {
      kept.push(pr);
    }
  }

  type Owned = { cand: BestEffortCandidate; act: ActivityRecord };
  const fastest = new Map<DistanceCategory, Owned>();
  const consider = (act: ActivityRecord, onlyAffected: boolean) => {
    for (const cand of bestEffortsForActivity(act)) {
      if (onlyAffected && !affected.has(cand.distanceCategory)) continue;
      const prev = fastest.get(cand.distanceCategory);
      if (!prev || cand.durationSec < prev.cand.durationSec) {
        fastest.set(cand.distanceCategory, { cand, act });
      }
    }
  };

  consider(activity, false);
  if (affected.size > 0) {
    const minAffectedMeters = Math.min(...affected.values());
    for (const act of allActivities) {
      if (act.id === activity.id || act.distanceMeters < minAffectedMeters) continue;
      consider(act, true);
    }
  }

  const bestByCat: Partial<Record<DistanceCategory, PersonalRecord>> = {};
  for (const pr of kept) {
    const existing = bestByCat[pr.distanceCategory];
    if (!existing || pr.durationSec < existing.durationSec) {
      bestByCat[pr.distanceCategory] = pr;
    }
  }
  const ownerByCandidate = new Map(Array.from(fastest.values()).map((o) => [o.cand, o.act]));
  const evalRes = evaluateNewPrs(
    Array.from(fastest.values()).map((o) => o.cand),
    bestByCat,
    fitnessVdot,
  );

  const addedIds: string[] = [];
  const stamp = nowMs;
  evalRes.newPrs.forEach((cand, i) => {
    const owner = ownerByCandidate.get(cand);
    if (!owner) return;
    const duplicate = kept.some(
      (p) =>
        p.distanceCategory === cand.distanceCategory &&
        p.activityId === owner.id &&
        Math.abs(p.durationSec - Math.round(cand.durationSec)) <= 2,
    );
    if (duplicate) return;
    const created: PersonalRecord = {
      id: `pr-cal-${owner.id}-${cand.distanceCategory}-${stamp}-${i}`,
      distanceCategory: cand.distanceCategory,
      distanceMeters: cand.distanceMeters,
      durationSec: Math.round(cand.durationSec),
      avgPaceSecPerKm: Math.round(cand.avgPaceSecPerKm),
      estimatedVdot: Math.round(cand.estimatedVdot * 10) / 10,
      achievedAt: owner.startedAt,
      source: 'gps_auto',
      activityId: owner.id,
      isAllTimeBest: true,
    };
    kept.unshift(created);
    addedIds.push(created.id);
  });

  return { prs: normalizePrAllTimeFlags(kept), removedIds, addedIds };
}

