import { computeActivityAverageGap } from '../pace/gap';
import { estimateThresholdPaceFromVdot } from '../pace/vdot';
import { computeRtss, computeTrimp, type AthleteSex } from '../load/trainingLoad';
import { computeElevationGainLoss, haversineMeters } from '../running/paceSmoother';
import type { ActivityRecord, AthleteProfile, LapSplit, TrackPoint } from '../types';
import { findMatchingExistingActivity, isDuplicateActivity } from './batchImport';
import { mergeWatchSensorsIntoActivity } from './sensorMerge';

export interface StravaApiActivitySummary {
  id: number | string;
  name: string;
  type: string;
  sport_type?: string;
  start_date: string;
  elapsed_time: number;
  moving_time: number;
  distance: number;
  total_elevation_gain?: number;
  average_heartrate?: number;
  max_heartrate?: number;
  average_cadence?: number;
  suffer_score?: number;
  trainer?: boolean;
  external_id?: string | null;
}

export interface StravaApiStream<T> {
  data: T[];
  series_type?: string;
  original_size?: number;
  resolution?: string;
}

export interface StravaApiStreamsResponse {
  time?: StravaApiStream<number>;
  latlng?: StravaApiStream<[number, number]>;
  altitude?: StravaApiStream<number>;
  heartrate?: StravaApiStream<number>;
  cadence?: StravaApiStream<number>;
  distance?: StravaApiStream<number>;
}

export interface StravaSyncMergeItem {
  existingId: string;
  merged: ActivityRecord;
  addedHr: boolean;
  addedCadence: boolean;
}

export interface StravaSyncPlan {
  toImport: ActivityRecord[];
  toMerge: StravaSyncMergeItem[];
  skippedCount: number;
}

export type StravaSyncProfileInput = Partial<
  Pick<AthleteProfile, 'fitnessVdot' | 'thresholdPaceSecPerKm' | 'restingHr' | 'maxHr' | 'gender'>
>;

const MAX_TRACKPOINTS = 3600;
const DEFAULT_RESTING_HR = 60;
const DEFAULT_MAX_HR = 190;
const STRAVA_RUN_TYPES = new Set(['run', 'trailrun', 'virtualrun', 'treadmill']);

/**
 * Returns true for Strava running activities (`Run`, `TrailRun`, `VirtualRun`, `Treadmill`),
 * matched case-insensitively on `sport_type` or `type`.
 */
export function isStravaRunningActivity(
  summary: Pick<StravaApiActivitySummary, 'type' | 'sport_type'>,
): boolean {
  const sportType = (summary.sport_type ?? '').trim().toLowerCase();
  const baseType = (summary.type ?? '').trim().toLowerCase();
  return STRAVA_RUN_TYPES.has(sportType) || STRAVA_RUN_TYPES.has(baseType);
}

/**
 * Normalizes Strava cadence (single-foot strides/min when < 115) into total steps per minute (spm).
 */
export function normalizeStravaCadenceSpm(raw: number | undefined): number | undefined {
  if (raw === undefined || !Number.isFinite(raw) || raw <= 0) {
    return undefined;
  }
  const normalized = raw < 115 ? raw * 2 : raw;
  if (normalized > 260) {
    return undefined;
  }
  return Math.round(normalized);
}

function toAthleteSex(gender?: AthleteProfile['gender']): AthleteSex {
  if (gender === 'female') return 'female';
  if (gender === 'male') return 'male';
  return 'unspecified';
}

function resolveThresholdPace(profile?: StravaSyncProfileInput): number {
  if (profile?.thresholdPaceSecPerKm && profile.thresholdPaceSecPerKm > 0) {
    return profile.thresholdPaceSecPerKm;
  }
  if (profile?.fitnessVdot && profile.fitnessVdot > 0) {
    return estimateThresholdPaceFromVdot(profile.fitnessVdot);
  }
  return 0;
}

function computeRoundedTrimp(
  durationSec: number,
  avgHr: number | undefined,
  profile?: StravaSyncProfileInput,
): number | undefined {
  if (!avgHr || avgHr <= 0 || durationSec <= 0) {
    return undefined;
  }
  const trimp = computeTrimp(
    durationSec,
    avgHr,
    profile?.restingHr ?? DEFAULT_RESTING_HR,
    profile?.maxHr ?? DEFAULT_MAX_HR,
    toAthleteSex(profile?.gender),
  );
  return trimp > 0 ? Math.round(trimp * 10) / 10 : undefined;
}

function hasUsableHr(activity: ActivityRecord): boolean {
  return Boolean(activity.avgHr && activity.avgHr > 0);
}

function hasTrackpointHr(activity: ActivityRecord): boolean {
  return Boolean(activity.trackpoints?.some((tp) => tp.hrBpm !== undefined && tp.hrBpm > 0));
}

function hasUsableCadence(activity: ActivityRecord): boolean {
  return Boolean(activity.avgCadenceSpm && activity.avgCadenceSpm > 0);
}

function hasTrackpointCadence(activity: ActivityRecord): boolean {
  return Boolean(
    activity.trackpoints?.some((tp) => tp.cadenceSpm !== undefined && tp.cadenceSpm > 0),
  );
}

function countGeoPoints(activity: ActivityRecord): number {
  if (!activity.trackpoints) return 0;
  let count = 0;
  for (const tp of activity.trackpoints) {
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

function downsampleTrackpoints(
  points: ReadonlyArray<TrackPoint>,
  maxPoints: number = MAX_TRACKPOINTS,
): TrackPoint[] {
  if (points.length <= maxPoints) {
    return points.slice();
  }
  const result: TrackPoint[] = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? points.length - 1 : Math.round(i * step);
    const src = points[idx]!;
    result.push({
      ...src,
      seq: i,
    });
  }
  return result;
}

function buildKilometerLaps(
  trackpoints: ReadonlyArray<TrackPoint>,
  totalDistanceMeters: number,
  totalElapsedSec: number,
  totalMovingSec: number,
  summaryAvgHr?: number,
  summaryMaxHr?: number,
  summaryAvgCadence?: number,
): LapSplit[] {
  if (totalDistanceMeters <= 0) {
    return [];
  }

  if (trackpoints.length < 2 || totalDistanceMeters < 500) {
    return [
      {
        lapIndex: 0,
        label: 'Lap 1',
        distanceMeters: Math.round(totalDistanceMeters),
        elapsedSec: Math.round(totalElapsedSec),
        movingSec: Math.round(totalMovingSec),
        avgPaceSecPerKm:
          totalMovingSec > 0 ? Math.round((totalMovingSec / totalDistanceMeters) * 1000) : 0,
        avgHr: summaryAvgHr,
        maxHr: summaryMaxHr,
        avgCadenceSpm: summaryAvgCadence,
      },
    ];
  }

  const hasDistanceProgression =
    trackpoints[trackpoints.length - 1]!.cumDistanceM - trackpoints[0]!.cumDistanceM >= 500;
  if (!hasDistanceProgression) {
    return [
      {
        lapIndex: 0,
        label: 'Lap 1',
        distanceMeters: Math.round(totalDistanceMeters),
        elapsedSec: Math.round(totalElapsedSec),
        movingSec: Math.round(totalMovingSec),
        avgPaceSecPerKm:
          totalMovingSec > 0 ? Math.round((totalMovingSec / totalDistanceMeters) * 1000) : 0,
        avgHr: summaryAvgHr,
        maxHr: summaryMaxHr,
        avgCadenceSpm: summaryAvgCadence,
      },
    ];
  }

  const laps: LapSplit[] = [];
  let lapStartIdx = 0;
  let nextBoundaryM = trackpoints[0]!.cumDistanceM + 1000;

  const pushLap = (startIdx: number, endIdx: number, isFinal: boolean): void => {
    const first = trackpoints[startIdx]!;
    const last = trackpoints[endIdx]!;
    const coveredDist = laps.reduce((acc, l) => acc + l.distanceMeters, 0);
    const dist = isFinal
      ? Math.max(0, totalDistanceMeters - coveredDist)
      : Math.max(0, last.cumDistanceM - first.cumDistanceM);
    if (dist < 50 && laps.length > 0) {
      return;
    }

    const elapsed = Math.max(1, (last.timestampMs - first.timestampMs) / 1000);
    let hrSum = 0;
    let hrCnt = 0;
    let hrMax = 0;
    let cadSum = 0;
    let cadCnt = 0;

    for (let j = startIdx; j <= endIdx; j++) {
      const tp = trackpoints[j]!;
      if (tp.hrBpm && tp.hrBpm > 0) {
        hrSum += tp.hrBpm;
        hrCnt++;
        if (tp.hrBpm > hrMax) hrMax = tp.hrBpm;
      }
      if (tp.cadenceSpm && tp.cadenceSpm > 0) {
        cadSum += tp.cadenceSpm;
        cadCnt++;
      }
    }

    const lapIdx = laps.length;
    laps.push({
      lapIndex: lapIdx,
      label: isFinal && dist < 950 ? `Lap ${lapIdx + 1}` : `KM ${lapIdx + 1}`,
      distanceMeters: Math.round(dist),
      elapsedSec: Math.round(elapsed),
      movingSec: Math.round(elapsed),
      avgPaceSecPerKm: dist > 0 ? Math.round((elapsed / dist) * 1000) : 0,
      avgHr: hrCnt > 0 ? Math.round(hrSum / hrCnt) : undefined,
      maxHr: hrCnt > 0 ? Math.round(hrMax) : undefined,
      avgCadenceSpm: cadCnt > 0 ? Math.round(cadSum / cadCnt) : undefined,
    });
  };

  for (let i = 1; i < trackpoints.length; i++) {
    if (trackpoints[i]!.cumDistanceM >= nextBoundaryM) {
      pushLap(lapStartIdx, i, false);
      lapStartIdx = i;
      nextBoundaryM = trackpoints[i]!.cumDistanceM + 1000;
    }
  }
  if (lapStartIdx < trackpoints.length - 1) {
    pushLap(lapStartIdx, trackpoints.length - 1, true);
  }

  return laps.length > 0
    ? laps
    : [
        {
          lapIndex: 0,
          label: 'Lap 1',
          distanceMeters: Math.round(totalDistanceMeters),
          elapsedSec: Math.round(totalElapsedSec),
          movingSec: Math.round(totalMovingSec),
          avgPaceSecPerKm:
            totalMovingSec > 0 ? Math.round((totalMovingSec / totalDistanceMeters) * 1000) : 0,
          avgHr: summaryAvgHr,
          maxHr: summaryMaxHr,
          avgCadenceSpm: summaryAvgCadence,
        },
      ];
}

/**
 * Converts a Strava REST API v3 activity summary and optional streams payload into
 * a canonical openRunner `ActivityRecord`.
 *
 * Normalizes Strava single-foot cadence values (`< 115`) by `× 2` to total spm,
 * downsamples trackpoints exceeding 3,600 points, and computes per-km laps, GAP, rTSS, and TRIMP.
 */
export function convertStravaStreamsToActivity(
  summary: StravaApiActivitySummary,
  streams?: StravaApiStreamsResponse | null,
  profile?: StravaSyncProfileInput,
): ActivityRecord {
  const rawStartMs = Date.parse(summary.start_date);
  const hasValidStart = Number.isFinite(rawStartMs);
  const startMs = hasValidStart ? rawStartMs : 0;
  const startedAt = hasValidStart ? new Date(rawStartMs).toISOString() : new Date(0).toISOString();

  const elapsedSec = Math.max(0, Math.round(summary.elapsed_time || 0));
  const movingSec = Math.max(0, Math.round(summary.moving_time || elapsedSec));
  const endedAt = new Date(startMs + elapsedSec * 1000).toISOString();

  const timeArr = streams?.time?.data ?? [];
  const latlngArr = streams?.latlng?.data ?? [];
  const altArr = streams?.altitude?.data ?? [];
  const hrArr = streams?.heartrate?.data ?? [];
  const cadArr = streams?.cadence?.data ?? [];
  const distArr = streams?.distance?.data ?? [];

  const streamLen = Math.max(
    timeArr.length,
    latlngArr.length,
    altArr.length,
    hrArr.length,
    cadArr.length,
    distArr.length,
  );

  const fullTrackpoints: TrackPoint[] = [];
  let cumDistFromGeo = 0;
  let lastValidLat: number | undefined;
  let lastValidLon: number | undefined;
  let lastCumDist = 0;

  let hrSum = 0;
  let hrCnt = 0;
  let hrMax = 0;
  let cadSum = 0;
  let cadCnt = 0;

  for (let i = 0; i < streamLen; i++) {
    const rawTime = timeArr[i];
    const timeSec = rawTime !== undefined && Number.isFinite(rawTime) ? Math.max(0, rawTime) : i;
    const timestampMs = startMs + Math.round(timeSec * 1000);

    const rawLatLng = latlngArr[i];
    let lat: number | undefined;
    let lon: number | undefined;
    if (
      Array.isArray(rawLatLng) &&
      rawLatLng.length >= 2 &&
      Number.isFinite(rawLatLng[0]) &&
      Number.isFinite(rawLatLng[1]) &&
      Math.abs(rawLatLng[0]) <= 90 &&
      Math.abs(rawLatLng[1]) <= 180
    ) {
      lat = rawLatLng[0];
      lon = rawLatLng[1];
      if (lastValidLat !== undefined && lastValidLon !== undefined) {
        cumDistFromGeo += haversineMeters(lastValidLat, lastValidLon, lat, lon);
      }
      lastValidLat = lat;
      lastValidLon = lon;
    }

    const rawAlt = altArr[i];
    const elevationM = rawAlt !== undefined && Number.isFinite(rawAlt) ? rawAlt : undefined;

    const rawHr = hrArr[i];
    let hrBpm: number | undefined;
    if (rawHr !== undefined && Number.isFinite(rawHr) && rawHr >= 30 && rawHr <= 240) {
      hrBpm = Math.round(rawHr);
      hrSum += hrBpm;
      hrCnt++;
      if (hrBpm > hrMax) hrMax = hrBpm;
    }

    const cadenceSpm = normalizeStravaCadenceSpm(cadArr[i]);
    if (cadenceSpm !== undefined) {
      cadSum += cadenceSpm;
      cadCnt++;
    }

    const rawDist = distArr[i];
    let cumDistanceM: number;
    if (rawDist !== undefined && Number.isFinite(rawDist) && rawDist >= 0) {
      cumDistanceM = Math.max(lastCumDist, rawDist);
    } else {
      cumDistanceM = Math.max(lastCumDist, cumDistFromGeo);
    }
    lastCumDist = cumDistanceM;

    fullTrackpoints.push({
      seq: i,
      timestampMs,
      lat,
      lon,
      elevationM,
      cumDistanceM,
      hrBpm,
      cadenceSpm,
    });
  }

  const distanceMeters =
    summary.distance !== undefined && Number.isFinite(summary.distance) && summary.distance > 0
      ? Math.round(summary.distance)
      : Math.round(lastCumDist);

  const avgPaceSecPerKm =
    distanceMeters > 0 && movingSec > 0 ? Math.round((movingSec / distanceMeters) * 1000) : 0;

  const elevations = fullTrackpoints
    .map((tp) => tp.elevationM)
    .filter((v): v is number => v !== undefined && Number.isFinite(v));
  const elevStats =
    elevations.length >= 2
      ? computeElevationGainLoss(elevations)
      : { gainMeters: 0, lossMeters: 0 };

  const elevationGainMeters =
    summary.total_elevation_gain !== undefined &&
    Number.isFinite(summary.total_elevation_gain) &&
    summary.total_elevation_gain > 0
      ? Math.round(summary.total_elevation_gain)
      : Math.round(elevStats.gainMeters);
  const elevationLossMeters = Math.round(elevStats.lossMeters);

  const avgHr =
    summary.average_heartrate !== undefined &&
    Number.isFinite(summary.average_heartrate) &&
    summary.average_heartrate > 0
      ? Math.round(summary.average_heartrate)
      : hrCnt > 0
        ? Math.round(hrSum / hrCnt)
        : undefined;

  const maxHr =
    summary.max_heartrate !== undefined &&
    Number.isFinite(summary.max_heartrate) &&
    summary.max_heartrate > 0
      ? Math.round(summary.max_heartrate)
      : hrCnt > 0
        ? Math.round(hrMax)
        : undefined;

  const avgCadenceSpm =
    normalizeStravaCadenceSpm(summary.average_cadence) ??
    (cadCnt > 0 ? Math.round(cadSum / cadCnt) : undefined);

  const hasHr = Boolean(avgHr && avgHr > 0) || hrCnt > 0;

  let avgGapSecPerKm: number | undefined;
  if (!summary.trainer && fullTrackpoints.length >= 2) {
    const gap = computeActivityAverageGap(fullTrackpoints);
    if (gap !== null && Number.isFinite(gap) && gap > 0) {
      avgGapSecPerKm = Math.round(gap);
    }
  }

  const laps = buildKilometerLaps(
    fullTrackpoints,
    distanceMeters,
    elapsedSec,
    movingSec,
    avgHr,
    maxHr,
    avgCadenceSpm,
  );

  const thresholdPace = resolveThresholdPace(profile);
  const paceForLoad = avgGapSecPerKm ?? avgPaceSecPerKm;
  const rawRtss =
    thresholdPace > 0 && paceForLoad > 0 && movingSec > 0
      ? Math.round(computeRtss(movingSec, paceForLoad, thresholdPace) * 10) / 10
      : undefined;
  const computedRtss = rawRtss && rawRtss > 0 ? rawRtss : undefined;
  const computedTrimp = computeRoundedTrimp(movingSec, avgHr, profile);

  const trackpoints = downsampleTrackpoints(fullTrackpoints, MAX_TRACKPOINTS);

  return {
    id: `strava-${summary.id}`,
    externalId: `strava:${summary.id}`,
    source: 'strava_archive',
    hrSource: hasHr ? 'fit_merge' : undefined,
    title: summary.name?.trim() || 'Strava Run',
    startedAt,
    endedAt,
    elapsedSec,
    movingSec,
    distanceMeters,
    avgPaceSecPerKm,
    avgGapSecPerKm,
    elevationGainMeters,
    elevationLossMeters,
    avgHr,
    maxHr,
    avgCadenceSpm,
    computedRtss,
    computedTrimp,
    laps,
    trackpoints: trackpoints.length > 0 ? trackpoints : undefined,
  };
}

/**
 * Deduplicates and plans a Strava pull batch against existing activities:
 * - Skips activities with matching `externalId` unless the existing record lacks HR/cadence
 *   and the incoming Strava record supplies it (enqueued as a sensor merge).
 * - Merges HR, cadence, elevation, and route trackpoints into overlapping existing runs
 *   while preserving user edits (`shoeId`, `plannedWorkoutId`, `rpe`, `notes`, `title`).
 * - Queues genuinely new runs for import.
 */
export function planStravaPullBatch(
  existingActivities: ReadonlyArray<ActivityRecord>,
  incomingActivities: ReadonlyArray<ActivityRecord>,
): StravaSyncPlan {
  const toImport: ActivityRecord[] = [];
  const toMerge: StravaSyncMergeItem[] = [];
  let skippedCount = 0;

  const working: ActivityRecord[] = existingActivities.slice();

  for (const incoming of incomingActivities) {
    const exactMatch = incoming.externalId
      ? working.find((a) => a.externalId !== undefined && a.externalId === incoming.externalId)
      : undefined;

    const matched =
      exactMatch ??
      findMatchingExistingActivity(incoming, working) ??
      (isDuplicateActivity(incoming, working)
        ? working.find((a) => isDuplicateActivity(incoming, [a])) ?? null
        : null);

    if (!matched) {
      toImport.push(incoming);
      working.push(incoming);
      continue;
    }

    const isExactSameExternal = Boolean(
      exactMatch && matched.externalId && matched.externalId === incoming.externalId,
    );

    const existingNeedsHr = !hasUsableHr(matched);
    const incomingHasHr = hasUsableHr(incoming) || hasTrackpointHr(incoming);
    const existingNeedsCadence = !hasUsableCadence(matched);
    const incomingHasCadence = hasUsableCadence(incoming) || hasTrackpointCadence(incoming);
    const existingNeedsRoute = countGeoPoints(matched) === 0 && countGeoPoints(incoming) > 0;
    const existingNeedsElev =
      matched.elevationGainMeters <= 0 && incoming.elevationGainMeters > 0;

    const addedHr = existingNeedsHr && incomingHasHr;
    const addedCadence = existingNeedsCadence && incomingHasCadence;

    const shouldMerge = isExactSameExternal
      ? addedHr || addedCadence
      : addedHr || addedCadence || existingNeedsRoute || existingNeedsElev;

    if (!shouldMerge) {
      skippedCount++;
      continue;
    }

    let merged: ActivityRecord = matched;

    if (
      (addedHr || addedCadence) &&
      (matched.trackpoints?.length ?? 0) > 0 &&
      (hasTrackpointHr(incoming) || hasTrackpointCadence(incoming))
    ) {
      const sensorRes = mergeWatchSensorsIntoActivity(matched, incoming, {
        source: incoming.hrSource ?? 'fit_merge',
        maxDriftSec: 45,
        overwriteExisting: false,
        autoDetectOffset: true,
      });
      merged = sensorRes.activity;
    }

    const nextAvgHr =
      merged.avgHr && merged.avgHr > 0 ? merged.avgHr : addedHr ? incoming.avgHr : merged.avgHr;
    const nextMaxHr =
      merged.maxHr && incoming.maxHr
        ? Math.max(merged.maxHr, incoming.maxHr)
        : merged.maxHr && merged.maxHr > 0
          ? merged.maxHr
          : incoming.maxHr;
    const nextAvgCadence =
      merged.avgCadenceSpm && merged.avgCadenceSpm > 0
        ? merged.avgCadenceSpm
        : addedCadence
          ? incoming.avgCadenceSpm
          : merged.avgCadenceSpm;

    const nextTrackpoints =
      countGeoPoints(merged) === 0 && countGeoPoints(incoming) > 0
        ? incoming.trackpoints
        : merged.trackpoints;
    const nextElevGain =
      merged.elevationGainMeters > 0 ? merged.elevationGainMeters : incoming.elevationGainMeters;
    const nextElevLoss =
      merged.elevationLossMeters > 0 ? merged.elevationLossMeters : incoming.elevationLossMeters;
    const nextAvgGap = merged.avgGapSecPerKm ?? incoming.avgGapSecPerKm;
    const nextLaps =
      merged.laps.length <= 1 && incoming.laps.length > merged.laps.length
        ? incoming.laps
        : merged.laps;

    merged = {
      ...merged,
      id: matched.id,
      externalId: matched.externalId ?? incoming.externalId,
      plannedWorkoutId: matched.plannedWorkoutId,
      shoeId: matched.shoeId,
      rpe: matched.rpe,
      notes: matched.notes,
      title: matched.title && matched.title.trim().length > 0 ? matched.title : incoming.title,
      hrSource: addedHr ? incoming.hrSource ?? 'fit_merge' : merged.hrSource,
      avgHr: nextAvgHr,
      maxHr: nextMaxHr,
      avgCadenceSpm: nextAvgCadence,
      elevationGainMeters: nextElevGain,
      elevationLossMeters: nextElevLoss,
      avgGapSecPerKm: nextAvgGap,
      computedTrimp: matched.computedTrimp ?? incoming.computedTrimp,
      computedRtss: matched.computedRtss ?? incoming.computedRtss,
      trackpoints: nextTrackpoints,
      laps: nextLaps,
    };

    const idx = working.findIndex((a) => a.id === matched.id);
    if (idx >= 0) {
      working[idx] = merged;
    }

    toMerge.push({
      existingId: matched.id,
      merged,
      addedHr,
      addedCadence,
    });
  }

  return {
    toImport,
    toMerge,
    skippedCount,
  };
}
