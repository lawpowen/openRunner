import { resolveShoeIdByName } from '../stats/shoeMileage';
import type { ActivityRecord, PlannedWorkout, ShoeRecord } from '../types';
import { mergeWatchSensorsIntoActivity } from './sensorMerge';

export interface ConsolidatedBatchResult {
  activities: ActivityRecord[];
  /** Number of companion files automatically merged into a primary same-run activity */
  mergedCompanionCount: number;
}

function parseStartMs(act: ActivityRecord): number | null {
  const t = Date.parse(act.startedAt);
  return Number.isFinite(t) ? t : null;
}

function countGeoPoints(act: ActivityRecord): number {
  if (!Array.isArray(act.trackpoints)) return 0;
  let count = 0;
  for (const tp of act.trackpoints) {
    if (
      tp.lat !== undefined &&
      tp.lon !== undefined &&
      Number.isFinite(tp.lat) &&
      Number.isFinite(tp.lon)
    ) {
      count++;
    }
  }
  return count;
}

function countHrPoints(act: ActivityRecord): number {
  if (!Array.isArray(act.trackpoints)) return 0;
  let count = 0;
  for (const tp of act.trackpoints) {
    if (tp.hrBpm !== undefined && Number.isFinite(tp.hrBpm) && tp.hrBpm > 0) {
      count++;
    }
  }
  return count;
}

/**
 * Checks whether `candidate` represents the same physical run as any activity in `existingList`
 * (start times within +/- 2 minutes AND distance within +/- 8% or 150 m).
 */
export function isDuplicateActivity(
  candidate: ActivityRecord,
  existingList: ReadonlyArray<ActivityRecord>,
): boolean {
  const candMs = parseStartMs(candidate);

  for (const existing of existingList) {
    if (candidate.externalId && existing.externalId && candidate.externalId === existing.externalId) {
      return true;
    }
    if (candMs === null) continue;
    const existMs = parseStartMs(existing);
    if (existMs === null) continue;
    if (Math.abs(candMs - existMs) > 120_000) continue;

    const maxDist = Math.max(candidate.distanceMeters, existing.distanceMeters, 1);
    const diffDist = Math.abs(candidate.distanceMeters - existing.distanceMeters);
    if (diffDist <= 150 || diffDist / maxDist <= 0.08) {
      return true;
    }
  }
  return false;
}

/**
 * Fuses a companion export of the same run (e.g. a watch .tcx with calibrated distance/HR/cadence
 * alongside a .gpx GPS track) into the primary activity without losing GPS geometry or sensor data.
 */
function fuseCompanionIntoPrimary(
  primary: ActivityRecord,
  companion: ActivityRecord,
): ActivityRecord {
  let result = primary;

  // 1. Merge timestamped HR & cadence samples via sensorMerge if both carry trackpoints
  if (
    (primary.trackpoints?.length ?? 0) > 0 &&
    (countHrPoints(companion) > 0 || (companion.trackpoints?.some((tp) => tp.cadenceSpm) ?? false))
  ) {
    const merged = mergeWatchSensorsIntoActivity(primary, companion, {
      overwriteExisting: countHrPoints(primary) === 0,
    });
    if (merged.matchedHrPoints > 0 || merged.matchedCadencePoints > 0) {
      result = merged.activity;
    }
  }

  // 2. Carry over summary HR / cadence / elevation / calibrated distance if primary is missing them
  const nextAvgHr = result.avgHr && result.avgHr > 0 ? result.avgHr : companion.avgHr;
  const nextMaxHr =
    result.maxHr && companion.maxHr
      ? Math.max(result.maxHr, companion.maxHr)
      : result.maxHr && result.maxHr > 0
        ? result.maxHr
        : companion.maxHr;
  const nextAvgCadence =
    result.avgCadenceSpm && result.avgCadenceSpm > 0
      ? result.avgCadenceSpm
      : companion.avgCadenceSpm;
  const nextElevGain =
    result.elevationGainMeters > 0 ? result.elevationGainMeters : companion.elevationGainMeters;
  const nextElevLoss =
    result.elevationLossMeters > 0 ? result.elevationLossMeters : companion.elevationLossMeters;
  const nextAvgGap = result.avgGapSecPerKm ?? companion.avgGapSecPerKm;

  // Prefer watch-calibrated TCX/FIT distance when primary GPX is slightly shorter (<= 8% chord clipping)
  let nextDistance = result.distanceMeters;
  let nextAvgPace = result.avgPaceSecPerKm;
  const companionIsWatchSummary =
    companion.source === 'tcx_import' || companion.source === 'fit_import';
  if (
    companionIsWatchSummary &&
    companion.distanceMeters > result.distanceMeters &&
    (companion.distanceMeters - result.distanceMeters) / Math.max(1, companion.distanceMeters) <= 0.08
  ) {
    nextDistance = companion.distanceMeters;
    const durSec = result.movingSec > 0 ? result.movingSec : result.elapsedSec;
    if (durSec > 0 && nextDistance > 0) {
      nextAvgPace = Math.round((durSec / nextDistance) * 1000);
    }
  }

  // Prefer richer laps if primary had none or only 1 flat lap while companion has split laps
  const nextLaps =
    result.laps.length <= 1 && companion.laps.length > result.laps.length
      ? companion.laps
      : result.laps;

  return {
    ...result,
    shoeId: result.shoeId ?? companion.shoeId,
    distanceMeters: nextDistance,
    avgPaceSecPerKm: nextAvgPace,
    avgGapSecPerKm: nextAvgGap,
    avgHr: nextAvgHr,
    maxHr: nextMaxHr,
    avgCadenceSpm: nextAvgCadence,
    elevationGainMeters: nextElevGain,
    elevationLossMeters: nextElevLoss,
    laps: nextLaps,
  };
}

export interface MergeExistingActivityResult {
  merged: ActivityRecord;
  changed: boolean;
}

function isSamePhysicalRun(a: ActivityRecord, b: ActivityRecord): boolean {
  if (a.externalId && b.externalId && a.externalId === b.externalId) {
    return true;
  }
  const aMs = parseStartMs(a);
  const bMs = parseStartMs(b);
  if (aMs === null || bMs === null) return false;
  if (Math.abs(aMs - bMs) > 180_000) return false;
  const maxDist = Math.max(a.distanceMeters, b.distanceMeters, 1);
  const diffDist = Math.abs(a.distanceMeters - b.distanceMeters);
  return diffDist <= 400 || diffDist / maxDist <= 0.15;
}

/**
 * Finds an already-saved activity representing the same physical run
 * (matching `externalId`, or `startedAt` within +/- 3 min AND distance within +/- 400 m or 15%).
 */
export function findMatchingExistingActivity(
  candidate: ActivityRecord,
  existingList: ReadonlyArray<ActivityRecord>,
): ActivityRecord | null {
  for (const existing of existingList) {
    if (isSamePhysicalRun(candidate, existing)) {
      return existing;
    }
  }
  return null;
}

export interface ImportShoeAssignmentOptions {
  existingShoeId?: string;
  matchedWorkout?: Pick<
    PlannedWorkout,
    'type' | 'recommendedShoe' | 'activeVariant' | 'primary' | 'alternative'
  >;
  shoes?: ReadonlyArray<ShoeRecord>;
}

/**
 * Resolves the shoeId for an imported activity while strictly preserving any
 * existing assignment. Falls back to the matched workout's recommended shoe
 * (active variant first, then workout level), then non-retired defaultForTypes.
 */
export function resolveImportedActivityShoeId(
  activity: Pick<ActivityRecord, 'shoeId'>,
  options?: ImportShoeAssignmentOptions,
): string | undefined {
  if (options?.existingShoeId) return options.existingShoeId;
  if (activity.shoeId) return activity.shoeId;
  const shoes = options?.shoes;
  if (!shoes || shoes.length === 0) return undefined;

  const wo = options?.matchedWorkout;
  if (wo) {
    const activeVariant =
      wo.activeVariant === 'B' && wo.alternative ? wo.alternative : wo.primary;
    const recommendedName = activeVariant?.recommendedShoe ?? wo.recommendedShoe;
    const matchedByName = resolveShoeIdByName(shoes, recommendedName);
    if (matchedByName) return matchedByName;

    const matchedByType = shoes.find(
      (s) => !s.isRetired && s.defaultForTypes.includes(wo.type),
    );
    if (matchedByType) return matchedByType.id;
  }

  return undefined;
}

/**
 * Merges a separately uploaded companion file (e.g. `.gpx` uploaded first, `.fit`/`.tcx` later,
 * or vice versa) into the existing activity record without creating a duplicate or dropping user metadata.
 */
export function mergeIntoExistingActivity(
  existing: ActivityRecord,
  incoming: ActivityRecord,
  options?: Pick<ImportShoeAssignmentOptions, 'shoes' | 'matchedWorkout'>,
): MergeExistingActivityResult {
  const existingGeo = countGeoPoints(existing);
  const incomingGeo = countGeoPoints(incoming);
  const base = incomingGeo > existingGeo ? incoming : existing;
  const other = incomingGeo > existingGeo ? existing : incoming;

  const fused = fuseCompanionIntoPrimary(base, other);

  const hasExistingTitle = Boolean(existing.title && existing.title.trim().length > 0);
  const isGenericTitle = /^(gpx|tcx|fit)\s+run\b|^run\b|^outdoor run\b/i.test(
    (existing.title ?? '').trim(),
  );
  const mergedTitle =
    hasExistingTitle && !isGenericTitle
      ? existing.title
      : existing.title || incoming.title;

  const resolvedShoeId =
    existing.shoeId ??
    incoming.shoeId ??
    resolveImportedActivityShoeId(fused, {
      shoes: options?.shoes,
      matchedWorkout: options?.matchedWorkout,
    });

  const merged: ActivityRecord = {
    ...fused,
    id: existing.id,
    plannedWorkoutId: existing.plannedWorkoutId ?? incoming.plannedWorkoutId,
    shoeId: resolvedShoeId,
    rpe: existing.rpe ?? incoming.rpe,
    notes: existing.notes ?? incoming.notes,
    title: mergedTitle,
    externalId: existing.externalId ?? incoming.externalId,
    hrSource: fused.hrSource ?? existing.hrSource ?? incoming.hrSource,
  };

  const gainedGeo = countGeoPoints(merged) > existingGeo;
  const gainedHrPoints = countHrPoints(merged) > countHrPoints(existing);
  const gainedAvgHr = !(existing.avgHr && existing.avgHr > 0) && Boolean(merged.avgHr && merged.avgHr > 0);
  const gainedMaxHr = !(existing.maxHr && existing.maxHr > 0) && Boolean(merged.maxHr && merged.maxHr > 0);
  const gainedCadence =
    !(existing.avgCadenceSpm && existing.avgCadenceSpm > 0) &&
    Boolean(merged.avgCadenceSpm && merged.avgCadenceSpm > 0);
  const gainedElevation =
    (existing.elevationGainMeters <= 0 && merged.elevationGainMeters > 0) ||
    (existing.elevationLossMeters <= 0 && merged.elevationLossMeters > 0);
  const gainedLaps = merged.laps.length > existing.laps.length;
  const gainedDistance =
    merged.distanceMeters > existing.distanceMeters &&
    merged.distanceMeters - existing.distanceMeters >= 10;
  const gainedShoe = !existing.shoeId && Boolean(merged.shoeId);

  const changed =
    gainedGeo ||
    gainedHrPoints ||
    gainedAvgHr ||
    gainedMaxHr ||
    gainedCadence ||
    gainedElevation ||
    gainedLaps ||
    gainedDistance ||
    gainedShoe;

  return { merged, changed };
}

/**
 * Groups simultaneously uploaded files belonging to the exact same run (startedAt within +/- 3 min)
 * and automatically merges companion sensor/summary files (e.g. .gpx + .tcx pair) into one rich record.
 */
export function consolidateCompanionActivities(
  parsedActivities: ReadonlyArray<ActivityRecord>,
): ConsolidatedBatchResult {
  if (parsedActivities.length <= 1) {
    return {
      activities: parsedActivities.slice(),
      mergedCompanionCount: 0,
    };
  }

  const groups: ActivityRecord[][] = [];

  for (const act of parsedActivities) {
    const actMs = parseStartMs(act);
    let matchedGroup: ActivityRecord[] | undefined;

    if (actMs !== null) {
      for (const group of groups) {
        const rep = group[0]!;
        const repMs = parseStartMs(rep);
        if (repMs === null) continue;
        if (Math.abs(actMs - repMs) <= 180_000) {
          const maxDist = Math.max(act.distanceMeters, rep.distanceMeters, 1);
          const diffDist = Math.abs(act.distanceMeters - rep.distanceMeters);
          if (diffDist <= 400 || diffDist / maxDist <= 0.15) {
            matchedGroup = group;
            break;
          }
        }
      }
    }

    if (matchedGroup) {
      matchedGroup.push(act);
    } else {
      groups.push([act]);
    }
  }

  const consolidated: ActivityRecord[] = [];
  let mergedCompanionCount = 0;

  for (const group of groups) {
    if (group.length === 1) {
      consolidated.push(group[0]!);
      continue;
    }

    // Choose richest GPS track carrier as primary; tie-break by HR point count then distance
    const ranked = group.slice().sort((a, b) => {
      const geoDiff = countGeoPoints(b) - countGeoPoints(a);
      if (geoDiff !== 0) return geoDiff;
      const hrDiff = countHrPoints(b) - countHrPoints(a);
      if (hrDiff !== 0) return hrDiff;
      return b.distanceMeters - a.distanceMeters;
    });

    let primary = ranked[0]!;
    for (let i = 1; i < ranked.length; i++) {
      primary = fuseCompanionIntoPrimary(primary, ranked[i]!);
      mergedCompanionCount += 1;
    }
    consolidated.push(primary);
  }

  return {
    activities: consolidated,
    mergedCompanionCount,
  };
}
