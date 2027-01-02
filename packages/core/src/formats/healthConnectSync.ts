import { computeActivityAverageGap } from '../pace/gap';
import { estimateThresholdPaceFromVdot } from '../pace/vdot';
import { computeRtss, computeTrimp, type AthleteSex } from '../load/trainingLoad';
import { computeElevationGainLoss, haversineMeters } from '../running/paceSmoother';
import type {
  ActivityRecord,
  AthleteProfile,
  LapSplit,
  Locale,
  TrackPoint,
} from '../types';
import { findMatchingExistingActivity, isDuplicateActivity } from './batchImport';
import { mergeWatchSensorsIntoActivity, type WatchSensorSample } from './sensorMerge';

export interface HealthConnectHrSample {
  timestampMs: number;
  hrBpm: number;
}

export interface HealthConnectCadenceSample {
  timestampMs: number;
  cadenceSpm: number;
}

export interface HealthConnectRoutePoint {
  timestampMs: number;
  lat: number;
  lon: number;
  elevationM?: number;
}

export interface HealthConnectSessionInput {
  id: string;
  startIso: string;
  endIso: string;
  title: string;
  exerciseType: number;
  sourcePackage: string;
  distanceMeters: number;
  movingSec: number;
  elapsedSec: number;
  avgHr?: number;
  maxHr?: number;
  avgCadenceSpm?: number;
  hrSamples: HealthConnectHrSample[];
  cadenceSamples: HealthConnectCadenceSample[];
  routePoints: HealthConnectRoutePoint[];
}

export interface HealthConnectBackfillOptions {
  /** Maximum drift window (seconds) for interpolating sparse watch HR/cadence samples. Default: 45 */
  maxDriftSec?: number;
  /** Whether to overwrite existing HR/cadence samples on the activity. Default: false */
  overwriteExisting?: boolean;
}

export interface HealthConnectBackfillResult {
  merged: ActivityRecord;
  matchedHrPoints: number;
  matchedCadencePoints: number;
  detectedOffsetSec: number;
  changed: boolean;
}

export interface HealthConnectActivityHrPayload {
  hrSamples: HealthConnectHrSample[];
  cadenceSamples?: HealthConnectCadenceSample[];
  sourcePackages?: string[];
}

export interface HealthConnectSyncBackfillItem {
  activityId: string;
  existing: ActivityRecord;
  merged: ActivityRecord;
  matchedHrPoints: number;
  matchedCadencePoints: number;
  sourcePackage?: string;
}

export interface HealthConnectSyncSessionMergeItem {
  sessionId: string;
  targetActivityId: string;
  existing: ActivityRecord;
  merged: ActivityRecord;
  matchedHrPoints: number;
  sourcePackage: string;
}

export interface HealthConnectSyncImportItem {
  sessionId: string;
  activity: ActivityRecord;
  sourcePackage: string;
}

export type HealthConnectSkipReason =
  | 'already_imported'
  | 'duplicate_with_hr'
  | 'no_new_data'
  | 'invalid_session';

export interface HealthConnectSyncSkipItem {
  sessionId: string;
  reason: HealthConnectSkipReason;
  matchedActivityId?: string;
}

export interface HealthConnectSyncPlan {
  backfills: HealthConnectSyncBackfillItem[];
  sessionMerges: HealthConnectSyncSessionMergeItem[];
  imports: HealthConnectSyncImportItem[];
  skipped: HealthConnectSyncSkipItem[];
}

export type HealthConnectProfileInput = Pick<
  AthleteProfile,
  'fitnessVdot' | 'thresholdPaceSecPerKm' | 'restingHr' | 'maxHr' | 'gender' | 'locale'
>;

const DEFAULT_RESTING_HR = 50;
const DEFAULT_MAX_HR = 190;
const WINDOW_PAD_MS = 120_000;

const SOURCE_LABELS: Record<string, { en: string; 'zh-CN': string }> = {
  'com.mi.health': { en: 'Xiaomi Mi Fitness', 'zh-CN': '小米运动健康' },
  'com.xiaomi.wearable': { en: 'Xiaomi Fitness', 'zh-CN': '小米运动健康' },
  'com.xiaomi.hm.health': { en: 'Zepp Life', 'zh-CN': 'Zepp Life' },
  'com.huami.watch.hmwatchmanager': { en: 'Zepp', 'zh-CN': 'Zepp' },
  'com.garmin.android.apps.connectmobile': { en: 'Garmin Connect', 'zh-CN': '佳明 Connect' },
  'com.sec.android.app.shealth': { en: 'Samsung Health', 'zh-CN': '三星健康' },
  'com.huawei.health': { en: 'Huawei Health', 'zh-CN': '华为运动健康' },
  'com.coros.coros': { en: 'COROS', 'zh-CN': 'COROS 高驰' },
  'com.stt.android.suunto': { en: 'Suunto', 'zh-CN': '颂拓 Suunto' },
  'fi.polar.polarflow': { en: 'Polar Flow', 'zh-CN': 'Polar Flow' },
  'com.fitbit.FitbitMobile': { en: 'Fitbit', 'zh-CN': 'Fitbit' },
  'com.google.android.apps.fitness': { en: 'Google Fit', 'zh-CN': 'Google Fit' },
  'com.google.android.apps.healthdata': { en: 'Health Connect', 'zh-CN': 'Health Connect' },
  'com.strava': { en: 'Strava', 'zh-CN': 'Strava' },
  'com.nike.plusgps': { en: 'Nike Run Club', 'zh-CN': 'Nike Run Club' },
  'com.heytap.health': { en: 'HeyTap Health', 'zh-CN': '欢太健康' },
  'com.coloros.health': { en: 'HeyTap Health', 'zh-CN': '欢太健康' },
  'com.vivo.health': { en: 'vivo Health', 'zh-CN': 'vivo 健康' },
};

/**
 * Maps an Android Health Connect source package name to a localized, user-facing app label.
 */
export function formatHealthConnectSourceLabel(
  packageName: string,
  locale: Locale = 'en',
): string {
  const normalized = packageName.trim().toLowerCase();
  if (!normalized) {
    return 'Health Connect';
  }
  const exact = SOURCE_LABELS[normalized];
  if (exact) {
    return exact[locale] ?? exact.en;
  }
  const segments = normalized.split('.').filter(Boolean);
  const tail = segments[segments.length - 1];
  if (!tail) {
    return 'Health Connect';
  }
  return tail.charAt(0).toUpperCase() + tail.slice(1);
}

function toAthleteSex(gender?: AthleteProfile['gender']): AthleteSex {
  if (gender === 'female') return 'female';
  if (gender === 'male') return 'male';
  return 'unspecified';
}

function resolveThresholdPace(
  profile?: Partial<Pick<AthleteProfile, 'fitnessVdot' | 'thresholdPaceSecPerKm'>>,
): number {
  if (profile?.thresholdPaceSecPerKm && profile.thresholdPaceSecPerKm > 0) {
    return profile.thresholdPaceSecPerKm;
  }
  if (profile?.fitnessVdot && profile.fitnessVdot > 0) {
    return estimateThresholdPaceFromVdot(profile.fitnessVdot);
  }
  return 0;
}

function normalizeHrSamples(
  samples: ReadonlyArray<HealthConnectHrSample>,
): HealthConnectHrSample[] {
  return samples
    .filter(
      (s) =>
        Number.isFinite(s.timestampMs) &&
        Number.isFinite(s.hrBpm) &&
        s.hrBpm >= 30 &&
        s.hrBpm <= 240,
    )
    .map((s) => ({
      timestampMs: Math.round(s.timestampMs),
      hrBpm: Math.round(s.hrBpm),
    }))
    .sort((a, b) => a.timestampMs - b.timestampMs);
}

function normalizeCadenceSamples(
  samples: ReadonlyArray<HealthConnectCadenceSample>,
): HealthConnectCadenceSample[] {
  return samples
    .filter(
      (s) =>
        Number.isFinite(s.timestampMs) &&
        Number.isFinite(s.cadenceSpm) &&
        s.cadenceSpm > 0 &&
        s.cadenceSpm <= 260,
    )
    .map((s) => ({
      timestampMs: Math.round(s.timestampMs),
      cadenceSpm: Math.round(s.cadenceSpm),
    }))
    .sort((a, b) => a.timestampMs - b.timestampMs);
}

function combineSamples(
  hrSamples: ReadonlyArray<HealthConnectHrSample>,
  cadenceSamples: ReadonlyArray<HealthConnectCadenceSample>,
): WatchSensorSample[] {
  const byTs = new Map<number, WatchSensorSample>();
  for (const s of hrSamples) {
    const existing = byTs.get(s.timestampMs);
    if (existing) {
      existing.hrBpm = s.hrBpm;
    } else {
      byTs.set(s.timestampMs, { timestampMs: s.timestampMs, hrBpm: s.hrBpm });
    }
  }
  for (const s of cadenceSamples) {
    const existing = byTs.get(s.timestampMs);
    if (existing) {
      existing.cadenceSpm = s.cadenceSpm;
    } else {
      byTs.set(s.timestampMs, { timestampMs: s.timestampMs, cadenceSpm: s.cadenceSpm });
    }
  }
  return Array.from(byTs.values()).sort((a, b) => a.timestampMs - b.timestampMs);
}

function summarizeHr(samples: ReadonlyArray<HealthConnectHrSample>): {
  avgHr?: number;
  maxHr?: number;
} {
  if (samples.length === 0) return {};
  let sum = 0;
  let max = 0;
  for (const s of samples) {
    sum += s.hrBpm;
    if (s.hrBpm > max) max = s.hrBpm;
  }
  return {
    avgHr: Math.round(sum / samples.length),
    maxHr: Math.round(max),
  };
}

function summarizeCadence(samples: ReadonlyArray<HealthConnectCadenceSample>): number | undefined {
  if (samples.length === 0) return undefined;
  let sum = 0;
  for (const s of samples) {
    sum += s.cadenceSpm;
  }
  return Math.round(sum / samples.length);
}

function hasUsableHr(activity: ActivityRecord): boolean {
  return Boolean(activity.avgHr && activity.avgHr > 0);
}

function hasTrackpointHr(activity: ActivityRecord): boolean {
  return Boolean(activity.trackpoints?.some((tp) => tp.hrBpm !== undefined && tp.hrBpm > 0));
}

/**
 * Returns true when an activity lacks usable HR or has trackpoints missing
 * continuous point-level `hrBpm` samples (even when scalar `avgHr` is set).
 * Shared by the Health Connect query stage and sync planner so both agree.
 */
export function activityNeedsPointLevelHr(activity: ActivityRecord): boolean {
  return (
    !hasUsableHr(activity) ||
    ((activity.trackpoints?.length ?? 0) > 0 && !hasTrackpointHr(activity))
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

function computeRoundedTrimp(
  durationSec: number,
  avgHr: number | undefined,
  profile: Partial<Pick<AthleteProfile, 'restingHr' | 'maxHr' | 'gender'>>,
): number | undefined {
  if (!avgHr || avgHr <= 0 || durationSec <= 0) return undefined;
  const trimp = computeTrimp(
    durationSec,
    avgHr,
    profile.restingHr ?? DEFAULT_RESTING_HR,
    profile.maxHr ?? DEFAULT_MAX_HR,
    toAthleteSex(profile.gender),
  );
  return trimp > 0 ? Math.round(trimp * 10) / 10 : undefined;
}

function sanitizeIdPart(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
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

  const laps: LapSplit[] = [];
  let lapStartIdx = 0;
  let lapStartDist = trackpoints[0]!.cumDistanceM;
  let nextBoundaryM = lapStartDist + 1000;

  const pushLap = (startIdx: number, endIdx: number, isFinal: boolean): void => {
    const first = trackpoints[startIdx]!;
    const last = trackpoints[endIdx]!;
    const dist = isFinal
      ? Math.max(0, totalDistanceMeters - laps.reduce((acc, l) => acc + l.distanceMeters, 0))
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
 * Backfills Health Connect heart-rate and cadence samples (e.g. from Xiaomi Mi Fitness)
 * onto an existing phone-recorded ActivityRecord, recomputing avgHr, maxHr, avgCadenceSpm,
 * and Banister TRIMP using the athlete's restingHr / maxHr profile.
 */
export function backfillActivityFromHealthConnect(
  activity: ActivityRecord,
  hrSamples: ReadonlyArray<HealthConnectHrSample>,
  cadenceSamples: ReadonlyArray<HealthConnectCadenceSample>,
  profile: Partial<Pick<AthleteProfile, 'restingHr' | 'maxHr' | 'gender'>>,
  options: HealthConnectBackfillOptions = {},
): HealthConnectBackfillResult {
  const cleanHr = normalizeHrSamples(hrSamples);
  const cleanCadence = normalizeCadenceSamples(cadenceSamples);
  const watchSamples = combineSamples(cleanHr, cleanCadence);

  if (watchSamples.length === 0) {
    return {
      merged: { ...activity },
      matchedHrPoints: 0,
      matchedCadencePoints: 0,
      detectedOffsetSec: 0,
      changed: false,
    };
  }

  const maxDriftSec = options.maxDriftSec ?? 45;
  const overwriteExisting = options.overwriteExisting ?? false;

  const mergeRes = mergeWatchSensorsIntoActivity(activity, watchSamples, {
    source: 'health_connect_merge',
    maxDriftSec,
    overwriteExisting,
    autoDetectOffset: true,
    maxOffsetSearchSec: 60,
  });

  let merged = mergeRes.activity;
  let matchedHrPoints = mergeRes.matchedHrPoints;
  let matchedCadencePoints = mergeRes.matchedCadencePoints;

  // Fallback for very sparse background HR (e.g. 1-5 min polling) where trackpoint drift rejects points
  const startMs = Date.parse(activity.startedAt);
  const endMs = Date.parse(activity.endedAt);
  const hasWindow = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs;

  if (matchedHrPoints === 0 && cleanHr.length > 0 && (!hasUsableHr(merged) || overwriteExisting)) {
    const inWindowHr = hasWindow
      ? cleanHr.filter((s) => s.timestampMs >= startMs - WINDOW_PAD_MS && s.timestampMs <= endMs + WINDOW_PAD_MS)
      : cleanHr;
    if (inWindowHr.length > 0) {
      const stats = summarizeHr(inWindowHr);
      merged = {
        ...merged,
        hrSource: 'health_connect_merge',
        avgHr: stats.avgHr ?? merged.avgHr,
        maxHr: stats.maxHr ?? merged.maxHr,
      };
      matchedHrPoints = inWindowHr.length;
    }
  }

  if (
    matchedCadencePoints === 0 &&
    cleanCadence.length > 0 &&
    (!(merged.avgCadenceSpm && merged.avgCadenceSpm > 0) || overwriteExisting)
  ) {
    const inWindowCad = hasWindow
      ? cleanCadence.filter(
          (s) => s.timestampMs >= startMs - WINDOW_PAD_MS && s.timestampMs <= endMs + WINDOW_PAD_MS,
        )
      : cleanCadence;
    const avgCad = summarizeCadence(inWindowCad);
    if (avgCad !== undefined) {
      merged = {
        ...merged,
        avgCadenceSpm: avgCad,
      };
      matchedCadencePoints = inWindowCad.length;
    }
  }

  const durationSec = merged.movingSec > 0 ? merged.movingSec : merged.elapsedSec;
  const computedTrimp = computeRoundedTrimp(durationSec, merged.avgHr, profile);
  if (computedTrimp !== undefined) {
    merged = { ...merged, computedTrimp };
  }

  const changed =
    merged.avgHr !== activity.avgHr ||
    merged.maxHr !== activity.maxHr ||
    merged.avgCadenceSpm !== activity.avgCadenceSpm ||
    merged.hrSource !== activity.hrSource ||
    merged.computedTrimp !== activity.computedTrimp ||
    matchedHrPoints > 0 && !hasTrackpointHr(activity) && hasTrackpointHr(merged);

  return {
    merged,
    matchedHrPoints,
    matchedCadencePoints,
    detectedOffsetSec: mergeRes.detectedOffsetSec,
    changed,
  };
}

/**
 * Converts a Health Connect running session (watch-only GPS, indoor/treadmill without route,
 * or HR-only session) into a canonical openRunner ActivityRecord.
 */
export function convertHealthConnectSessionToActivity(
  session: HealthConnectSessionInput,
  profile: Partial<HealthConnectProfileInput> = {},
): ActivityRecord {
  const cleanHr = normalizeHrSamples(session.hrSamples ?? []);
  const cleanCadence = normalizeCadenceSamples(session.cadenceSamples ?? []);
  const cleanRoute = (session.routePoints ?? [])
    .filter(
      (p) =>
        Number.isFinite(p.timestampMs) &&
        Number.isFinite(p.lat) &&
        Number.isFinite(p.lon) &&
        Math.abs(p.lat) <= 90 &&
        Math.abs(p.lon) <= 180,
    )
    .sort((a, b) => a.timestampMs - b.timestampMs);

  let cumDistanceM = 0;
  const rawTrackpoints: TrackPoint[] = cleanRoute.map((pt, idx) => {
    if (idx > 0) {
      const prev = cleanRoute[idx - 1]!;
      cumDistanceM += haversineMeters(prev.lat, prev.lon, pt.lat, pt.lon);
    }
    return {
      seq: idx,
      timestampMs: Math.round(pt.timestampMs),
      lat: pt.lat,
      lon: pt.lon,
      elevationM:
        pt.elevationM !== undefined && Number.isFinite(pt.elevationM) ? pt.elevationM : undefined,
      cumDistanceM,
    };
  });

  const startMs = Date.parse(session.startIso);
  const endMs = Date.parse(session.endIso);
  const spanSec =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
      ? Math.round((endMs - startMs) / 1000)
      : 0;
  const elapsedSec = session.elapsedSec > 0 ? Math.round(session.elapsedSec) : spanSec;
  const movingSec = session.movingSec > 0 ? Math.round(session.movingSec) : elapsedSec;
  const distanceMeters =
    session.distanceMeters > 0 ? Math.round(session.distanceMeters) : Math.round(cumDistanceM);

  const avgPaceSecPerKm =
    distanceMeters > 0 && movingSec > 0 ? Math.round((movingSec / distanceMeters) * 1000) : 0;

  const elevations = rawTrackpoints
    .map((tp) => tp.elevationM)
    .filter((v): v is number => v !== undefined && Number.isFinite(v));
  const { gainMeters, lossMeters } =
    elevations.length >= 2
      ? computeElevationGainLoss(elevations)
      : { gainMeters: 0, lossMeters: 0 };

  const hrSummary = summarizeHr(cleanHr);
  const avgHr =
    hrSummary.avgHr ?? (session.avgHr && session.avgHr > 0 ? Math.round(session.avgHr) : undefined);
  const maxHr =
    hrSummary.maxHr ?? (session.maxHr && session.maxHr > 0 ? Math.round(session.maxHr) : undefined);
  const avgCadenceSpm =
    summarizeCadence(cleanCadence) ??
    (session.avgCadenceSpm && session.avgCadenceSpm > 0
      ? Math.round(session.avgCadenceSpm)
      : undefined);

  const sourceLabel = formatHealthConnectSourceLabel(session.sourcePackage, profile.locale ?? 'en');
  const defaultTitle =
    profile.locale === 'zh-CN' ? `${sourceLabel} 跑步` : `${sourceLabel} Run`;
  const title = session.title?.trim() || defaultTitle;
  const idPart = sanitizeIdPart(session.id) || String(Number.isFinite(startMs) ? startMs : 0);

  let activity: ActivityRecord = {
    id: `hc-${idPart}`,
    source: 'health_connect',
    hrSource: cleanHr.length > 0 || (avgHr !== undefined && avgHr > 0) ? 'health_connect_merge' : undefined,
    externalId: `hc:${session.id}`,
    title,
    startedAt: session.startIso,
    endedAt: session.endIso,
    elapsedSec,
    movingSec,
    distanceMeters,
    avgPaceSecPerKm,
    elevationGainMeters: Math.round(gainMeters),
    elevationLossMeters: Math.round(lossMeters),
    avgHr,
    maxHr,
    avgCadenceSpm,
    laps: [],
    trackpoints: rawTrackpoints.length > 0 ? rawTrackpoints : undefined,
  };

  if (rawTrackpoints.length > 0 && (cleanHr.length > 0 || cleanCadence.length > 0)) {
    const mergedRes = mergeWatchSensorsIntoActivity(
      activity,
      combineSamples(cleanHr, cleanCadence),
      {
        source: 'health_connect_merge',
        maxDriftSec: 45,
        overwriteExisting: false,
        autoDetectOffset: true,
      },
    );
    activity = {
      ...mergedRes.activity,
      avgHr: mergedRes.activity.avgHr ?? avgHr,
      maxHr: mergedRes.activity.maxHr ?? maxHr,
      avgCadenceSpm: mergedRes.activity.avgCadenceSpm ?? avgCadenceSpm,
      hrSource:
        cleanHr.length > 0 || (avgHr !== undefined && avgHr > 0)
          ? 'health_connect_merge'
          : undefined,
    };
  }

  const finalTrackpoints = activity.trackpoints ?? [];
  if (finalTrackpoints.length >= 2) {
    const gap = computeActivityAverageGap(finalTrackpoints);
    if (gap !== null && Number.isFinite(gap) && gap > 0) {
      activity = { ...activity, avgGapSecPerKm: Math.round(gap) };
    }
  }

  const laps = buildKilometerLaps(
    finalTrackpoints,
    activity.distanceMeters,
    activity.elapsedSec,
    activity.movingSec,
    activity.avgHr,
    activity.maxHr,
    activity.avgCadenceSpm,
  );

  const thresholdPace = resolveThresholdPace(profile);
  const paceForLoad = activity.avgGapSecPerKm ?? activity.avgPaceSecPerKm;
  const computedRtss =
    thresholdPace > 0 && paceForLoad > 0 && activity.movingSec > 0
      ? Math.round(computeRtss(activity.movingSec, paceForLoad, thresholdPace) * 10) / 10
      : undefined;
  const computedTrimp = computeRoundedTrimp(activity.movingSec, activity.avgHr, profile);

  return {
    ...activity,
    laps,
    computedRtss: computedRtss && computedRtss > 0 ? computedRtss : undefined,
    computedTrimp,
  };
}

/**
 * Pure deterministic planner for a Health Connect sync batch:
 * 1. Backfills existing phone runs missing HR using window-matched `hrByActivityId` samples.
 * 2. Deduplicates incoming `hcSessions` via `externalId` and `findMatchingExistingActivity` / `isDuplicateActivity`.
 * 3. Merges HR/cadence (or route points if missing) into overlapping runs, or queues watch-only runs for import.
 */
export function planHealthConnectSyncBatch(
  existingActivities: ReadonlyArray<ActivityRecord>,
  hcSessions: ReadonlyArray<HealthConnectSessionInput>,
  hrByActivityId: Record<string, HealthConnectActivityHrPayload>,
  profile: Partial<HealthConnectProfileInput> = {},
): HealthConnectSyncPlan {
  const backfills: HealthConnectSyncBackfillItem[] = [];
  const sessionMerges: HealthConnectSyncSessionMergeItem[] = [];
  const imports: HealthConnectSyncImportItem[] = [];
  const skipped: HealthConnectSyncSkipItem[] = [];

  const workingById = new Map<string, ActivityRecord>();
  const workingList: ActivityRecord[] = existingActivities.map((act) => {
    workingById.set(act.id, act);
    return act;
  });

  // Step 1: Backfill existing phone runs missing HR from per-activity sample queries
  for (let i = 0; i < workingList.length; i++) {
    const existing = workingList[i]!;
    const needsHr = activityNeedsPointLevelHr(existing);
    if (!needsHr) {
      continue;
    }
    const payload = hrByActivityId[existing.id];
    if (!payload) {
      continue;
    }
    const res = backfillActivityFromHealthConnect(
      existing,
      payload.hrSamples ?? [],
      payload.cadenceSamples ?? [],
      profile,
    );
    if (res.changed) {
      backfills.push({
        activityId: existing.id,
        existing,
        merged: res.merged,
        matchedHrPoints: res.matchedHrPoints,
        matchedCadencePoints: res.matchedCadencePoints,
        sourcePackage: payload.sourcePackages?.[0],
      });
      workingList[i] = res.merged;
      workingById.set(existing.id, res.merged);
    }
  }

  // Step 2: Process Health Connect running sessions chronologically
  const sortedSessions = hcSessions.slice().sort((a, b) => a.startIso.localeCompare(b.startIso));

  for (const session of sortedSessions) {
    const startMs = Date.parse(session.startIso);
    const hasDuration = session.movingSec > 0 || session.elapsedSec > 0 || Date.parse(session.endIso) > startMs;
    if (!session.id || !Number.isFinite(startMs) || (!hasDuration && session.distanceMeters <= 0)) {
      skipped.push({ sessionId: session.id || 'unknown', reason: 'invalid_session' });
      continue;
    }

    const candidate = convertHealthConnectSessionToActivity(session, profile);
    const exactExternal = workingList.find(
      (a) => a.externalId !== undefined && a.externalId === candidate.externalId,
    );

    const matched =
      exactExternal ??
      findMatchingExistingActivity(candidate, workingList) ??
      (isDuplicateActivity(candidate, workingList)
        ? workingList.find((a) => isDuplicateActivity(candidate, [a])) ?? null
        : null);

    if (matched) {
      const target = workingById.get(matched.id) ?? matched;
      const isExactSameImport = Boolean(
        target.externalId && target.externalId === candidate.externalId,
      );

      // Prepare synthetic samples if session only had summary avgHr/maxHr
      const hasSessionSamples =
        (session.hrSamples?.length ?? 0) > 0 || (session.cadenceSamples?.length ?? 0) > 0;
      const targetNeedsHr = !hasUsableHr(target);
      const targetNeedsCadence = !(target.avgCadenceSpm && target.avgCadenceSpm > 0);
      const targetNeedsRoute =
        countGeoPoints(target) === 0 && countGeoPoints(candidate) > 0;

      const candidateHasHr =
        (session.hrSamples?.length ?? 0) > 0 || Boolean(candidate.avgHr && candidate.avgHr > 0);
      const candidateHasCadence =
        (session.cadenceSamples?.length ?? 0) > 0 ||
        Boolean(candidate.avgCadenceSpm && candidate.avgCadenceSpm > 0);

      const canAddHr = targetNeedsHr && candidateHasHr;
      const canAddCadence = targetNeedsCadence && candidateHasCadence;

      if (!canAddHr && !canAddCadence && !targetNeedsRoute) {
        skipped.push({
          sessionId: session.id,
          reason: isExactSameImport ? 'already_imported' : hasUsableHr(target) ? 'duplicate_with_hr' : 'no_new_data',
          matchedActivityId: target.id,
        });
        continue;
      }

      let upgraded: ActivityRecord = target;
      let matchedHrPoints = 0;
      let changed = false;

      if (hasSessionSamples && (targetNeedsHr || targetNeedsCadence)) {
        const res = backfillActivityFromHealthConnect(
          upgraded,
          session.hrSamples ?? [],
          session.cadenceSamples ?? [],
          profile,
        );
        if (res.changed) {
          upgraded = res.merged;
          matchedHrPoints = res.matchedHrPoints;
          changed = true;
        }
      }

      if (!hasUsableHr(upgraded) && candidate.avgHr && candidate.avgHr > 0) {
        const durSec = upgraded.movingSec > 0 ? upgraded.movingSec : upgraded.elapsedSec;
        upgraded = {
          ...upgraded,
          hrSource: 'health_connect_merge',
          avgHr: candidate.avgHr,
          maxHr: candidate.maxHr ?? upgraded.maxHr,
          computedTrimp: computeRoundedTrimp(durSec, candidate.avgHr, profile) ?? upgraded.computedTrimp,
        };
        matchedHrPoints = Math.max(matchedHrPoints, 1);
        changed = true;
      }

      if (
        !(upgraded.avgCadenceSpm && upgraded.avgCadenceSpm > 0) &&
        candidate.avgCadenceSpm &&
        candidate.avgCadenceSpm > 0
      ) {
        upgraded = { ...upgraded, avgCadenceSpm: candidate.avgCadenceSpm };
        changed = true;
      }

      if (targetNeedsRoute && candidate.trackpoints && candidate.trackpoints.length > 0) {
        upgraded = {
          ...upgraded,
          trackpoints: candidate.trackpoints,
          avgGapSecPerKm: upgraded.avgGapSecPerKm ?? candidate.avgGapSecPerKm,
          elevationGainMeters:
            upgraded.elevationGainMeters > 0
              ? upgraded.elevationGainMeters
              : candidate.elevationGainMeters,
          elevationLossMeters:
            upgraded.elevationLossMeters > 0
              ? upgraded.elevationLossMeters
              : candidate.elevationLossMeters,
          laps: upgraded.laps.length <= 1 && candidate.laps.length > upgraded.laps.length
            ? candidate.laps
            : upgraded.laps,
        };
        changed = true;
      }

      if (changed) {
        sessionMerges.push({
          sessionId: session.id,
          targetActivityId: target.id,
          existing: target,
          merged: upgraded,
          matchedHrPoints,
          sourcePackage: session.sourcePackage,
        });
        const idx = workingList.findIndex((a) => a.id === target.id);
        if (idx >= 0) {
          workingList[idx] = upgraded;
        }
        workingById.set(target.id, upgraded);
      } else {
        skipped.push({
          sessionId: session.id,
          reason: isExactSameImport ? 'already_imported' : 'no_new_data',
          matchedActivityId: target.id,
        });
      }
      continue;
    }

    imports.push({
      sessionId: session.id,
      activity: candidate,
      sourcePackage: session.sourcePackage,
    });
    workingList.push(candidate);
    workingById.set(candidate.id, candidate);
  }

  return {
    backfills,
    sessionMerges,
    imports,
    skipped,
  };
}
