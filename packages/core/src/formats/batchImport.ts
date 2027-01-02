import { computeActivityAverageGap } from '../pace/gap';
import { resolveShoeIdByName } from '../stats/shoeMileage';
import { toActivityDayKey } from '../utils/localDate';
import type {
  ActivityDeviceMeta,
  ActivityDistanceAudit,
  ActivityRecord,
  PlannedWorkout,
  ShoeRecord,
} from '../types';
import { buildKmSplitsFromTrackpoints, reconcileTrackpointsToDistance } from './gpx';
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
 * Combines device provenance from two files of the same run: prefers a concrete watch brand over
 * `unknown`, keeps the primary's fields and fills gaps from the companion (never drops `hasStrydAccessory`).
 */
function mergeDeviceMeta(
  primary: ActivityDeviceMeta | undefined,
  companion: ActivityDeviceMeta | undefined,
): ActivityDeviceMeta | undefined {
  if (!primary) return companion ? { ...companion } : undefined;
  if (!companion) return { ...primary };
  const primaryKnown = primary.brand !== 'unknown';
  const base = primaryKnown || companion.brand === 'unknown' ? primary : companion;
  const other = base === primary ? companion : primary;
  const merged: ActivityDeviceMeta = { ...other, ...base, brand: base.brand };
  // Prefer informative values over `unknown` placeholders
  if (base.samplingMode === undefined || base.samplingMode === 'unknown') {
    merged.samplingMode = other.samplingMode ?? base.samplingMode;
  }
  if (base.elevationSource === undefined || base.elevationSource === 'unknown') {
    merged.elevationSource = other.elevationSource ?? base.elevationSource;
  }
  if (base.cadenceUnitInferred === undefined || base.cadenceUnitInferred === 'none') {
    merged.cadenceUnitInferred = other.cadenceUnitInferred ?? base.cadenceUnitInferred;
  }
  if (primary.hasStrydAccessory || companion.hasStrydAccessory) {
    merged.hasStrydAccessory = true;
  }
  return merged;
}

/**
 * Keeps the distance audit consistent with the final fused distance: when a watch-calibrated companion
 * distance replaced the primary's, the audit records it as watch-authoritative.
 */
function reconcileDistanceAudit(
  primary: ActivityDistanceAudit | undefined,
  companion: ActivityDistanceAudit | undefined,
  finalDistanceMeters: number,
  adoptedCompanionDistance: boolean,
  companionDistanceMeters: number,
): ActivityDistanceAudit | undefined {
  const base = primary ?? companion;
  if (!base) return undefined;
  const audit: ActivityDistanceAudit = { ...base };
  if (!primary && companion) {
    audit.selectedDistanceMeters = finalDistanceMeters;
  }
  if (adoptedCompanionDistance) {
    audit.sourceTotalMeters = Math.round(companionDistanceMeters * 100) / 100;
    audit.selectedSource = 'watch_authoritative';
    audit.selectedDistanceMeters = Math.round(finalDistanceMeters * 100) / 100;
    audit.confidence = Math.max(audit.confidence, 0.9);
    audit.notes = [...(audit.notes ?? []), 'Watch companion distance adopted during fusion'];
  } else if (Math.abs(audit.selectedDistanceMeters - finalDistanceMeters) > 0.5) {
    audit.selectedDistanceMeters = Math.round(finalDistanceMeters * 100) / 100;
  }
  if (!audit.loopCandidate && companion?.loopCandidate) {
    audit.loopCandidate = companion.loopCandidate;
    audit.loopCalibratedMeters = audit.loopCalibratedMeters ?? companion.loopCalibratedMeters;
  }
  return audit;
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
  let nextAvgGap = result.avgGapSecPerKm ?? companion.avgGapSecPerKm;
  let nextTrackpoints = result.trackpoints;
  let nextLaps =
    result.laps.length <= 1 && companion.laps.length > result.laps.length
      ? companion.laps
      : result.laps;

  // Prefer watch-calibrated TCX/FIT distance for both chord clipping and GPS jitter inflation
  let nextDistance = result.distanceMeters;
  let nextAvgPace = result.avgPaceSecPerKm;
  const companionIsWatchSummary =
    companion.source === 'tcx_import' || companion.source === 'fit_import';
  const resultIsGpsTrack = result.source === 'gpx_import' || result.source === 'phone_gps';
  const maxDist = Math.max(1, companion.distanceMeters, result.distanceMeters);
  if (
    companionIsWatchSummary &&
    companion.distanceMeters > 0 &&
    ((resultIsGpsTrack && Math.abs(companion.distanceMeters - result.distanceMeters) / maxDist <= 0.35) ||
      (companion.distanceMeters > result.distanceMeters &&
        (companion.distanceMeters - result.distanceMeters) / Math.max(1, companion.distanceMeters) <= 0.08))
  ) {
    nextDistance = companion.distanceMeters;
  }

  const adoptedCompanionDistance = nextDistance !== result.distanceMeters;
  if (nextDistance !== result.distanceMeters) {
    const durSec = result.movingSec > 0 ? result.movingSec : result.elapsedSec;
    if (durSec > 0 && nextDistance > 0) {
      nextAvgPace = Math.round((durSec / nextDistance) * 1000);
    }
    if ((result.trackpoints?.length ?? 0) >= 2) {
      nextTrackpoints = reconcileTrackpointsToDistance(result.trackpoints!, nextDistance);
      const recomputedGap = computeActivityAverageGap(nextTrackpoints);
      if (recomputedGap !== null && recomputedGap > 0) {
        nextAvgGap = Math.round(recomputedGap);
      } else {
        nextAvgGap = companion.avgGapSecPerKm ?? result.avgGapSecPerKm;
      }
      const tps = result.trackpoints!;
      const avgSpacingM = nextDistance / Math.max(1, tps.length - 1);
      // Never fabricate interpolated 1 km splits from a very sparse (> 400 m between points) track
      const trackDenseEnough = avgSpacingM <= 400;
      if (
        trackDenseEnough &&
        (result.laps.length <= 1 || result.laps.every((l) => /^KM\s+\d+/i.test(l.label)))
      ) {
        nextLaps = buildKmSplitsFromTrackpoints(nextTrackpoints);
      }
    }
  }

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
    trackpoints: nextTrackpoints,
    ...withProvenance(
      mergeDeviceMeta(result.deviceMeta, companion.deviceMeta),
      reconcileDistanceAudit(
        result.distanceAudit,
        companion.distanceAudit,
        nextDistance,
        adoptedCompanionDistance,
        companion.distanceMeters,
      ),
    ),
  };
}

function withProvenance(
  deviceMeta: ActivityDeviceMeta | undefined,
  distanceAudit: ActivityDistanceAudit | undefined,
): Pick<ActivityRecord, 'deviceMeta' | 'distanceAudit'> {
  return {
    ...(deviceMeta ? { deviceMeta } : {}),
    ...(distanceAudit ? { distanceAudit } : {}),
  };
}

export interface MergeExistingActivityResult {
  merged: ActivityRecord;
  changed: boolean;
}

export interface DuplicateActivityPair {
  primary: ActivityRecord;
  duplicate: ActivityRecord;
  reason: 'manual_vs_sensor' | 'same_timestamp' | 'same_external_id';
}

function isGenericImportedTitle(title?: string): boolean {
  return !title?.trim() || /^(TCX|GPX|FIT)\s+Run\b/i.test(title.trim());
}

function isSameDuration(a: ActivityRecord, b: ActivityRecord): boolean {
  const aDur = a.movingSec > 0 ? a.movingSec : a.elapsedSec;
  const bDur = b.movingSec > 0 ? b.movingSec : b.elapsedSec;
  if (aDur <= 0 || bDur <= 0) return false;
  const maxDur = Math.max(aDur, bDur, 1);
  const diffDur = Math.abs(aDur - bDur);
  return diffDur <= 120 || diffDur / maxDur <= 0.1;
}

function isGpsVsWatchPair(a: ActivityRecord, b: ActivityRecord): boolean {
  const aGps = a.source === 'gpx_import' || a.source === 'phone_gps';
  const bGps = b.source === 'gpx_import' || b.source === 'phone_gps';
  const aWatch = a.source === 'tcx_import' || a.source === 'fit_import';
  const bWatch = b.source === 'tcx_import' || b.source === 'fit_import';
  return (aGps && bWatch) || (bGps && aWatch);
}

function isSamePhysicalRun(a: ActivityRecord, b: ActivityRecord): boolean {
  if (a.externalId && b.externalId && a.externalId === b.externalId) {
    return true;
  }
  const aMs = parseStartMs(a);
  const bMs = parseStartMs(b);
  const maxDist = Math.max(a.distanceMeters, b.distanceMeters, 1);
  const diffDist = Math.abs(a.distanceMeters - b.distanceMeters);
  if (aMs !== null && bMs !== null && Math.abs(aMs - bMs) <= 180_000) {
    if (diffDist <= 400 || diffDist / maxDist <= 0.15) return true;
    // Allow wider distance tolerance when a jitter-inflated GPX pairs with a watch TCX/FIT of matching duration
    if (isGpsVsWatchPair(a, b) && diffDist / maxDist <= 0.35 && isSameDuration(a, b)) {
      return true;
    }
  }

  const isManualSensorPair = (a.source === 'manual') !== (b.source === 'manual');
  if (!isManualSensorPair || toActivityDayKey(a.startedAt) !== toActivityDayKey(b.startedAt)) return false;
  if (!(diffDist <= 250 || diffDist / maxDist <= 0.06)) return false;
  if (a.movingSec > 0 && b.movingSec > 0) {
    const maxDur = Math.max(a.movingSec, b.movingSec, 1);
    const diffDur = Math.abs(a.movingSec - b.movingSec);
    if (!(diffDur <= 45 || diffDur / maxDur <= 0.06)) return false;
  }
  return true;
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

function richerActivity(a: ActivityRecord, b: ActivityRecord): ActivityRecord {
  const score = (activity: ActivityRecord) => [
    activity.source === 'manual' ? 0 : 1,
    countGeoPoints(activity) > 0 || (activity.routePreview?.length ?? 0) >= 2 ? 1 : 0,
    activity.avgHr && activity.avgHr > 0 ? 1 : 0,
    activity.trackpoints?.length ?? activity.trackpointCount ?? 0,
  ];
  const left = score(a);
  const right = score(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i]! > right[i]! ? a : b;
  }
  return a;
}

export function detectLikelyDuplicateActivities(
  activities: ReadonlyArray<ActivityRecord>,
): DuplicateActivityPair[] {
  const paired = new Set<string>();
  const pairs: DuplicateActivityPair[] = [];
  for (let i = 0; i < activities.length; i++) {
    const a = activities[i]!;
    if (paired.has(a.id)) continue;
    for (let j = i + 1; j < activities.length; j++) {
      const b = activities[j]!;
      if (paired.has(b.id) || !isSamePhysicalRun(a, b)) continue;
      const primary = richerActivity(a, b);
      const duplicate = primary.id === a.id ? b : a;
      const reason: DuplicateActivityPair['reason'] =
        (a.source === 'manual') !== (b.source === 'manual')
          ? 'manual_vs_sensor'
          : a.externalId && b.externalId && a.externalId === b.externalId
            ? 'same_external_id'
            : 'same_timestamp';
      pairs.push({ primary, duplicate, reason });
      paired.add(a.id);
      paired.add(b.id);
      break;
    }
  }
  return pairs;
}

export function mergeDuplicatePair(
  primary: ActivityRecord,
  duplicate: ActivityRecord,
): ActivityRecord {
  const manual = primary.source === 'manual' ? primary : duplicate.source === 'manual' ? duplicate : null;
  return {
    ...primary,
    id: primary.id,
    plannedWorkoutId: primary.plannedWorkoutId ?? duplicate.plannedWorkoutId,
    shoeId: primary.shoeId ?? duplicate.shoeId,
    rpe: primary.rpe ?? duplicate.rpe,
    notes: primary.notes ?? duplicate.notes,
    title: !isGenericImportedTitle(primary.title)
      ? primary.title
      : manual?.title && !isGenericImportedTitle(manual.title)
        ? manual.title
        : duplicate.title ?? primary.title,
  };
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
  const upgradingManualToSensor = existing.source === 'manual' && incoming.source !== 'manual';
  const existingGeo = countGeoPoints(existing);
  const incomingGeo = countGeoPoints(incoming);
  const base = upgradingManualToSensor ? incoming : incomingGeo > existingGeo ? incoming : existing;
  const other = base === incoming ? existing : incoming;

  const fused = fuseCompanionIntoPrimary(base, other);

  const hasExistingTitle = Boolean(existing.title && existing.title.trim().length > 0);
  const isGenericTitle = /^(gpx|tcx|fit)\s+run\b|^run\b|^outdoor run\b/i.test(
    (existing.title ?? '').trim(),
  );
  const mergedTitle = upgradingManualToSensor
    ? hasExistingTitle && !isGenericTitle
      ? existing.title
      : incoming.title ?? existing.title
    : hasExistingTitle && !isGenericTitle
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
    ...(upgradingManualToSensor
      ? {
          startedAt: incoming.startedAt,
          endedAt: incoming.endedAt,
          source: incoming.source,
          externalId: incoming.externalId,
          trackpoints: incoming.trackpoints,
          laps: incoming.laps,
          elevationGainMeters: incoming.elevationGainMeters,
          elevationLossMeters: incoming.elevationLossMeters,
          avgHr: incoming.avgHr,
          maxHr: incoming.maxHr,
          avgCadenceSpm: incoming.avgCadenceSpm,
          hrSource: incoming.hrSource,
          elapsedSec: incoming.elapsedSec > 0 ? incoming.elapsedSec : existing.elapsedSec,
          movingSec: incoming.movingSec > 0 ? incoming.movingSec : existing.movingSec,
          distanceMeters: incoming.distanceMeters > 0 ? incoming.distanceMeters : existing.distanceMeters,
          avgPaceSecPerKm: incoming.avgPaceSecPerKm > 0 ? incoming.avgPaceSecPerKm : existing.avgPaceSecPerKm,
        }
      : {}),
    plannedWorkoutId: existing.plannedWorkoutId ?? incoming.plannedWorkoutId,
    shoeId: resolvedShoeId,
    rpe: existing.rpe ?? incoming.rpe,
    notes: existing.notes ?? incoming.notes,
    title: mergedTitle,
    externalId: upgradingManualToSensor
      ? incoming.externalId
      : existing.externalId ?? incoming.externalId,
    hrSource: upgradingManualToSensor
      ? incoming.hrSource
      : fused.hrSource ?? existing.hrSource ?? incoming.hrSource,
  };

  // Keep provenance coherent with the final merged distance (manual -> sensor upgrades may override it)
  if (merged.distanceAudit && Math.abs(merged.distanceAudit.selectedDistanceMeters - merged.distanceMeters) > 0.5) {
    merged.distanceAudit = {
      ...merged.distanceAudit,
      selectedDistanceMeters: Math.round(merged.distanceMeters * 100) / 100,
    };
  }
  if (!merged.deviceMeta) {
    const meta = mergeDeviceMeta(existing.deviceMeta, incoming.deviceMeta);
    if (meta) merged.deviceMeta = meta;
  }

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
  const gainedDistance = Math.abs(merged.distanceMeters - existing.distanceMeters) >= 10;
  const gainedGap =
    merged.avgGapSecPerKm !== existing.avgGapSecPerKm && merged.avgGapSecPerKm !== undefined;
  const gainedShoe = !existing.shoeId && Boolean(merged.shoeId);
  const gainedManualSensorUpgrade = upgradingManualToSensor && existing.source !== merged.source;
  const gainedProvenance =
    (!existing.deviceMeta && Boolean(merged.deviceMeta)) ||
    (!existing.distanceAudit && Boolean(merged.distanceAudit));

  const changed =
    gainedGeo ||
    gainedHrPoints ||
    gainedAvgHr ||
    gainedMaxHr ||
    gainedCadence ||
    gainedElevation ||
    gainedLaps ||
    gainedDistance ||
    gainedGap ||
    gainedShoe ||
    gainedProvenance ||
    gainedManualSensorUpgrade;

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
          if (
            diffDist <= 400 ||
            diffDist / maxDist <= 0.15 ||
            (isGpsVsWatchPair(act, rep) && diffDist / maxDist <= 0.35 && isSameDuration(act, rep))
          ) {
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
