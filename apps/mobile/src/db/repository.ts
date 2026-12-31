import { Platform } from 'react-native';
import { File as ExpoFile, Paths } from 'expo-file-system';
import type * as SQLite from 'expo-sqlite';
import {
  buildKmSplitsFromTrackpoints,
  buildRoutePreview,
  computeActivityAverageGap,
  computeFitnessCurve,
  computeTrackpointsHash,
  CURRENT_ANALYSIS_VERSION,
  estimateRealisticFitnessAndRaces,
  computeRtss,
  computeTrimp,
  detectBestEfforts,
  estimateThresholdPaceFromVdot,
  evaluateNewPrs,
  extractPlanShoeSpecs,
  reconcileShoesWithActivities,
  reconcileTrackpointsToDistance,
  resolveShoeIdByName,
  sanitizeActivityElevation,
  sanitizeAiProvidersForSync,
  setDayBucketTimeZone,
  needsPrRescan,
  normalizePrAllTimeFlags,
  rescanActivityGpsPrs,
  readActivityFieldClocks,
  stampActivityFieldClocks,
  type ActivityFieldClocks,
  type ActivityRecord,
  type ActivitySource,
  type AiProposal,
  type AiProviderConfig,
  type AthleteProfile,
  type CoachMemory,
  type DailyFitnessMetric,
  type DistanceCategory,
  type HrMergeSource,
  type LapSplit,
  type Locale,
  type OpenRunnerPlanV1,
  type PersonalRecord,
  type PlannedWorkout,
  type RoutePreviewPoint,
  type ShoeRecord,
  type TrackPoint,
  type UnitSystem,
  type VariantChoice,
  type WorkoutStatus,
  type WorkoutType,
  type WorkoutVariant,
} from '@openrunner/core';
import { CLEAR_ALL_TABLES_SQL } from './schemaSql';
import { openOpenRunnerNativeDb, type NativeSqliteDb } from './sqliteDriver';
import {
  clearWebTrackpoints,
  deleteWebTrackpoints,
  getWebTrackpoints,
  getWebTrackpointsBulk,
  putWebTrackpoints,
  putWebTrackpointsBulk,
} from './webTrackpointStore';
import {
  addDaysIso,
  computeDailyFitnessSeries,
  createCleanState,
  createSeedState,
  formatIsoDate,
  type AppStateSnapshot,
  type CleanStateOptions,
  type StoredTrainingPlan,
} from './seedData';

export type { AppStateSnapshot, CleanStateOptions, StoredTrainingPlan };

export interface SensorMergePayload {
  hrSource: HrMergeSource;
  avgHr?: number;
  maxHr?: number;
  avgCadenceSpm?: number;
  computedTrimp?: number;
  trackpoints?: TrackPoint[];
  laps?: LapSplit[];
}

export interface FullJsonBackup {
  backupVersion: '1.0.0';
  app: 'openRunner';
  exportedAt: string;
  data: AppStateSnapshot;
}

const WEB_STORAGE_KEY = 'openrunner_local_state_v1';
const WEB_ROLLBACK_KEY = 'openrunner_pre_sync_rollback_v1';
const NATIVE_ROLLBACK_FILENAME = 'openrunner-pre-sync-rollback.json';

export async function savePreSyncRollbackBackup(jsonString: string): Promise<void> {
  if (!jsonString.trim()) return;
  if (isWeb) {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        globalThis.localStorage.setItem(WEB_ROLLBACK_KEY, jsonString);
      } catch {
        // Ignore quota errors on rollback copy
      }
    }
    return;
  }
  try {
    const file = new ExpoFile(Paths.document, NATIVE_ROLLBACK_FILENAME);
    file.write(jsonString);
  } catch {
    // Best effort only
  }
}

export async function loadPreSyncRollbackBackup(): Promise<string | null> {
  if (isWeb) {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        return globalThis.localStorage.getItem(WEB_ROLLBACK_KEY);
      } catch {
        return null;
      }
    }
    return null;
  }
  try {
    const file = new ExpoFile(Paths.document, NATIVE_ROLLBACK_FILENAME);
    if (!file.exists) return null;
    return await file.text();
  } catch {
    return null;
  }
}

const isWeb = Platform.OS === 'web';

// Bucket runs / PRs / shoe baselines / recaps by the device's local calendar day
// (a 07:30 run in UTC+8 is stored as 23:30Z of the previous UTC day).
setDayBucketTimeZone('local');

let initialized = false;
let webMemoryCache: AppStateSnapshot | null = null;

// Bounded in-memory LRU cache for on-demand native trackpoint reads.
const TRACKPOINT_CACHE_MAX_ENTRIES = 8;
const TRACKPOINT_BULK_QUERY_CHUNK = 50;
const trackpointLruCache = new Map<string, TrackPoint[]>();
let trackpointCacheGeneration = 0;

function cloneTrackpoints(points: readonly TrackPoint[]): TrackPoint[] {
  return points.map((p) => ({ ...p }));
}

function getCachedTrackpoints(activityId: string): TrackPoint[] | undefined {
  const hit = trackpointLruCache.get(activityId);
  if (hit === undefined) return undefined;
  trackpointLruCache.delete(activityId);
  trackpointLruCache.set(activityId, hit);
  return cloneTrackpoints(hit);
}

function setCachedTrackpoints(
  activityId: string,
  points: readonly TrackPoint[],
  expectedGeneration = trackpointCacheGeneration,
): void {
  if (expectedGeneration !== trackpointCacheGeneration) return;
  trackpointLruCache.delete(activityId);
  trackpointLruCache.set(activityId, cloneTrackpoints(points));
  while (trackpointLruCache.size > TRACKPOINT_CACHE_MAX_ENTRIES) {
    const oldestKey = trackpointLruCache.keys().next().value;
    if (oldestKey === undefined) break;
    trackpointLruCache.delete(oldestKey);
  }
}

function invalidateTrackpointCache(activityId?: string): void {
  trackpointCacheGeneration += 1;
  if (activityId === undefined) {
    trackpointLruCache.clear();
  } else {
    trackpointLruCache.delete(activityId);
  }
}

function stripTrackpointsSummary(activity: ActivityRecord): ActivityRecord {
  if (activity.trackpoints === undefined) return activity;
  const { trackpoints: _dropped, ...rest } = activity;
  return rest;
}

function stripStateTrackpoints(state: AppStateSnapshot): AppStateSnapshot {
  if (state.activities.every((a) => a.trackpoints === undefined)) return state;
  return {
    ...state,
    activities: state.activities.map(stripTrackpointsSummary),
  };
}

function stampPreviewMetadata(activity: ActivityRecord): ActivityRecord {
  if (activity.trackpoints === undefined) return activity;
  const pts = activity.trackpoints;
  const reconciledPts =
    pts.length >= 2 && activity.distanceMeters > 0
      ? reconcileTrackpointsToDistance(pts, activity.distanceMeters)
      : pts;
  const kmSplits =
    reconciledPts.length >= 2
      ? buildKmSplitsFromTrackpoints(reconciledPts, 1000, 'KM')
      : [];
  const trackpointsHash = computeTrackpointsHash(pts);
  return {
    ...activity,
    routePreview: buildRoutePreview(pts),
    trackpointCount: pts.length,
    analysisVersion: CURRENT_ANALYSIS_VERSION,
    kmSplits,
    trackpointsHash,
  };
}

function cloneState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function readWebStore(): AppStateSnapshot | null {
  if (webMemoryCache) {
    return cloneState(webMemoryCache);
  }
  if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      const raw = globalThis.localStorage.getItem(WEB_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as AppStateSnapshot;
        if (parsed && parsed.profile && Array.isArray(parsed.plans)) {
          webMemoryCache = parsed;
          return cloneState(parsed);
        }
      }
    } catch {
      // Ignore storage access errors (private mode / sandbox)
    }
  }
  return null;
}

function writeWebStore(state: AppStateSnapshot): void {
  const summaryState = stripStateTrackpoints(state);
  webMemoryCache = cloneState(summaryState);
  if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      globalThis.localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(webMemoryCache));
    } catch {
      // Ignore storage access/quota errors (summary-only payload stays tiny)
    }
  }
}

async function migrateLegacyWebTrackpoints(state: AppStateSnapshot): Promise<{
  state: AppStateSnapshot;
  migrated: boolean;
}> {
  const hasInlineTrackpoints = state.activities.some((a) => Array.isArray(a.trackpoints));
  if (!hasInlineTrackpoints) {
    return { state, migrated: false };
  }
  const bulkEntries = state.activities
    .filter((a) => Array.isArray(a.trackpoints) && a.trackpoints.length > 0)
    .map((a) => ({ activityId: a.id, points: a.trackpoints! }));
  if (bulkEntries.length > 0) {
    await putWebTrackpointsBulk(bulkEntries);
  }
  const enriched = recomputeShoesAndFitness(state);
  const migratedActivities = enriched.activities.map((a) =>
    a.trackpoints !== undefined
      ? stripTrackpointsSummary(stampPreviewMetadata(a))
      : a.trackpointCount === undefined
        ? {
            ...a,
            routePreview: a.routePreview ?? [],
            trackpointCount: 0,
            analysisVersion: CURRENT_ANALYSIS_VERSION,
          }
        : a,
  );
  const migratedState: AppStateSnapshot = {
    ...enriched,
    activities: migratedActivities,
  };
  writeWebStore(migratedState);
  return { state: migratedState, migrated: true };
}

async function getNativeDb(): Promise<NativeSqliteDb> {
  return openOpenRunnerNativeDb();
}

export interface RecalculateMetricsOptions {
  forceActivityLoad?: boolean;
  recomputeFitnessCurve?: boolean;
  recomputeShoes?: boolean;
  rescanPrs?: boolean;
  calibrateVdot?: boolean;
  targetVdot?: number;
}

export interface RecalculateMetricsReport {
  updatedActivities: number;
  recomputedShoes: number;
  fitnessDays: number;
  newPrsAdded: number;
  calibratedVdot: boolean;
  before: {
    vdot: number;
    thresholdPaceSecPerKm?: number;
    ctl: number;
    atl: number;
    tsb: number;
  };
  after: {
    vdot: number;
    thresholdPaceSecPerKm?: number;
    ctl: number;
    atl: number;
    tsb: number;
  };
}

function enrichActivityDerivedMetrics(
  activity: ActivityRecord,
  profile: AthleteProfile,
  force = false,
): ActivityRecord {
  const sanitized = sanitizeActivityElevation(activity);
  const working = sanitized.changed ? sanitized.activity : activity;
  const forceLoad = force || sanitized.changed;

  let avgGapSecPerKm = working.avgGapSecPerKm;
  if (
    (force || avgGapSecPerKm === undefined || avgGapSecPerKm <= 0) &&
    working.trackpoints &&
    working.trackpoints.length >= 2
  ) {
    const gapPts =
      working.distanceMeters > 0
        ? reconcileTrackpointsToDistance(working.trackpoints, working.distanceMeters)
        : working.trackpoints;
    const computed = computeActivityAverageGap(gapPts);
    if (computed !== null && computed > 0) {
      avgGapSecPerKm = Math.round(computed);
    }
  }

  const durationSec = working.movingSec > 0 ? working.movingSec : working.elapsedSec;
  const paceForLoad =
    avgGapSecPerKm && avgGapSecPerKm > 0 ? avgGapSecPerKm : working.avgPaceSecPerKm;

  let computedRtss = working.computedRtss;
  if ((forceLoad || computedRtss === undefined || computedRtss <= 0) && durationSec > 0 && paceForLoad > 0) {
    const thresholdPace =
      profile.thresholdPaceSecPerKm ??
      estimateThresholdPaceFromVdot(profile.fitnessVdot || 45);
    const rtss = computeRtss(durationSec, paceForLoad, thresholdPace);
    if (Number.isFinite(rtss) && rtss > 0) {
      computedRtss = Math.round(rtss * 10) / 10;
    }
  }

  let computedTrimp = working.computedTrimp;
  if (
    (forceLoad || computedTrimp === undefined || computedTrimp <= 0) &&
    durationSec > 0 &&
    working.avgHr !== undefined &&
    working.avgHr > 0
  ) {
    const restingHr = profile.restingHr ?? 50;
    const maxHr = profile.maxHr ?? 190;
    const trimp = computeTrimp(durationSec, working.avgHr, restingHr, maxHr);
    if (Number.isFinite(trimp) && trimp > 0) {
      computedTrimp = Math.round(trimp * 10) / 10;
    }
  }

  if (
    !sanitized.changed &&
    avgGapSecPerKm === activity.avgGapSecPerKm &&
    computedRtss === activity.computedRtss &&
    computedTrimp === activity.computedTrimp
  ) {
    return activity;
  }

  return {
    ...working,
    avgGapSecPerKm,
    computedRtss,
    computedTrimp,
    ...(sanitized.changed ? { updatedAt: new Date().toISOString() } : {}),
  };
}

function recomputeShoesAndFitness(
  state: AppStateSnapshot,
  forceActivityLoad = false,
): AppStateSnapshot {
  const activities = state.activities.map((act) => {
    if (
      !forceActivityLoad &&
      act.analysisVersion === CURRENT_ANALYSIS_VERSION &&
      act.avgGapSecPerKm !== undefined &&
      act.computedRtss !== undefined &&
      (act.avgHr === undefined || act.computedTrimp !== undefined)
    ) {
      return act;
    }
    return enrichActivityDerivedMetrics(act, state.profile, forceActivityLoad);
  });
  const shoes = reconcileShoesWithActivities(state.shoes, activities);

  const todayIso = formatIsoDate(new Date());
  const startIso = addDaysIso(todayIso, -89);
  const isLegacyDemo =
    state.profile.id === 'athlete-01' &&
    activities.some((a) => /^act-0[1-9]$/.test(a.id));

  const rawCurve = computeFitnessCurve(
    activities.map((a) => ({
      startedAt: a.startedAt,
      distanceMeters: a.distanceMeters,
      computedTrimp: a.computedTrimp,
      computedRtss: a.computedRtss,
    })),
    startIso,
    todayIso,
    isLegacyDemo ? { initialCtl: 41.2, initialAtl: 37.8 } : {},
  );
  const dailyFitness = rawCurve.map((pt) => ({
    date: pt.date,
    totalDistanceMeters: Math.round(pt.totalDistanceMeters),
    dailyLoad: Math.round(pt.dailyLoad * 10) / 10,
    ctl: Math.round(pt.ctl * 10) / 10,
    atl: Math.round(pt.atl * 10) / 10,
    tsb: Math.round(pt.tsb * 10) / 10,
  }));

  return {
    ...state,
    activities,
    shoes,
    dailyFitness,
  };
}

function parseFieldClocksColumn(raw: string | null | undefined): { fieldUpdatedAt?: ActivityFieldClocks } {
  const parsed = safeJsonParse<ActivityFieldClocks | null>(raw, null);
  if (!parsed || typeof parsed !== 'object') return {};
  const clocks = readActivityFieldClocks({ fieldUpdatedAt: parsed } as unknown as ActivityRecord);
  return clocks ? { fieldUpdatedAt: clocks } : {};
}

async function persistFullStateToSqlite(db: SQLite.SQLiteDatabase, state: AppStateSnapshot): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.execAsync(CLEAR_ALL_TABLES_SQL);

    // 1. Athlete Profile
    await upsertProfileSqlite(db, state.profile);

    // 2. Shoes (before activities FK)
    for (const shoe of state.shoes) {
      await upsertShoeSqlite(db, shoe);
    }

    // 3. Activities + Trackpoints
    for (const activity of state.activities) {
      await upsertActivitySqlite(db, activity);
    }

    // 4. Personal Records
    for (const pr of state.prs) {
      await upsertPrSqlite(db, pr);
    }

    // 5. Training Plans (phases, weeks, workouts)
    for (const storedPlan of state.plans) {
      await upsertPlanSqlite(db, storedPlan);
    }

    // 6. Daily Fitness Metrics
    await replaceDailyFitnessSqlite(db, state.dailyFitness);

    // 7. AI Providers
    for (const provider of state.aiProviders) {
      await upsertAiProviderSqlite(db, provider);
    }

    // 8. AI Proposals
    for (const proposal of state.proposals) {
      await upsertProposalSqlite(db, proposal);
    }
  });
}

async function upsertProfileSqlite(db: SQLite.SQLiteDatabase, profile: AthleteProfile): Promise<void> {
  await db.runAsync(
    `INSERT INTO athlete_profiles (
      id, display_name, unit_system, locale, fitness_vdot, threshold_pace_sec_per_km,
      max_hr, resting_hr, gender, birth_year, height_cm, weight_kg, bio, coach_memory_json,
      custom_pace_zones_json, allow_os_ai_direct_write, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      display_name = excluded.display_name,
      unit_system = excluded.unit_system,
      locale = excluded.locale,
      fitness_vdot = excluded.fitness_vdot,
      threshold_pace_sec_per_km = excluded.threshold_pace_sec_per_km,
      max_hr = excluded.max_hr,
      resting_hr = excluded.resting_hr,
      gender = excluded.gender,
      birth_year = excluded.birth_year,
      height_cm = excluded.height_cm,
      weight_kg = excluded.weight_kg,
      bio = excluded.bio,
      coach_memory_json = excluded.coach_memory_json,
      custom_pace_zones_json = excluded.custom_pace_zones_json,
      allow_os_ai_direct_write = excluded.allow_os_ai_direct_write,
      updated_at = excluded.updated_at`,
    profile.id,
    profile.displayName,
    profile.unitSystem,
    profile.locale,
    profile.fitnessVdot,
    profile.thresholdPaceSecPerKm ?? null,
    profile.maxHr ?? null,
    profile.restingHr ?? null,
    profile.gender ?? null,
    profile.birthYear ?? null,
    profile.heightCm ?? null,
    profile.weightKg ?? null,
    profile.bio ?? null,
    profile.coachMemory ? JSON.stringify(profile.coachMemory) : null,
    null,
    profile.allowOsAiDirectWrite ? 1 : 0,
    profile.updatedAt,
  );
}

async function upsertShoeSqlite(db: SQLite.SQLiteDatabase, shoe: ShoeRecord): Promise<void> {
  await db.runAsync(
    `INSERT INTO shoes (
      id, name, brand, initial_distance_meters, logged_distance_meters,
      max_distance_meters, default_for_types_json, is_retired,
      mileage_baseline_date, mileage_baseline_runs, mileage_locked, updated_at,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      brand = excluded.brand,
      initial_distance_meters = excluded.initial_distance_meters,
      logged_distance_meters = excluded.logged_distance_meters,
      max_distance_meters = excluded.max_distance_meters,
      default_for_types_json = excluded.default_for_types_json,
      is_retired = excluded.is_retired,
      mileage_baseline_date = excluded.mileage_baseline_date,
      mileage_baseline_runs = excluded.mileage_baseline_runs,
      mileage_locked = excluded.mileage_locked,
      updated_at = excluded.updated_at,
      created_at = excluded.created_at`,
    shoe.id,
    shoe.name,
    shoe.brand ?? null,
    shoe.initialDistanceMeters,
    shoe.loggedDistanceMeters,
    shoe.maxDistanceMeters,
    JSON.stringify(shoe.defaultForTypes),
    shoe.isRetired ? 1 : 0,
    shoe.mileageBaselineDate ?? null,
    shoe.mileageBaselineRuns ?? null,
    shoe.mileageLocked ? 1 : 0,
    shoe.updatedAt ?? null,
    shoe.createdAt,
  );
}

function areTrackpointsUnchanged(
  prev?: readonly TrackPoint[],
  next?: readonly TrackPoint[],
): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i]!;
    const b = next[i]!;
    if (
      a.seq !== b.seq ||
      a.timestampMs !== b.timestampMs ||
      a.cumDistanceM !== b.cumDistanceM ||
      a.elevationM !== b.elevationM ||
      a.hrBpm !== b.hrBpm ||
      a.cadenceSpm !== b.cadenceSpm ||
      a.lat !== b.lat ||
      a.lon !== b.lon ||
      Boolean(a.isPaused) !== Boolean(b.isPaused)
    ) {
      return false;
    }
  }
  return true;
}

const TRACKPOINT_BATCH_SIZE = 60; // 60 * 14 = 840 params (< 999 SQLITE_MAX_VARIABLE_NUMBER)

async function replaceActivityBestEffortsSqlite(
  db: SQLite.SQLiteDatabase,
  activity: ActivityRecord,
): Promise<void> {
  await db.runAsync('DELETE FROM activity_best_efforts WHERE activity_id = ?', activity.id);
  const pts = activity.trackpoints;
  if (!pts || pts.length < 2) return;
  const reconciledPts =
    activity.distanceMeters > 0
      ? reconcileTrackpointsToDistance(pts, activity.distanceMeters)
      : pts;
  const candidates = detectBestEfforts(reconciledPts).filter(
    (cand) => !(activity.distanceMeters > 0 && cand.distanceMeters > activity.distanceMeters),
  );
  for (const cand of candidates) {
    await db.runAsync(
      `INSERT INTO activity_best_efforts (
        activity_id, distance_category, distance_meters, duration_sec,
        avg_pace_sec_per_km, estimated_vdot, achieved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      activity.id,
      cand.distanceCategory,
      cand.distanceMeters,
      Math.round(cand.durationSec),
      Math.round(cand.avgPaceSecPerKm),
      Math.round(cand.estimatedVdot * 10) / 10,
      activity.startedAt,
    );
  }
}

async function upsertActivitySqlite(
  db: SQLite.SQLiteDatabase,
  activity: ActivityRecord,
  options?: { skipTrackpoints?: boolean },
): Promise<void> {
  const fieldClocks = readActivityFieldClocks(activity);
  const writingTrackpoints = activity.trackpoints !== undefined && !options?.skipTrackpoints;
  const pts = writingTrackpoints ? activity.trackpoints! : undefined;
  const reconciledPts =
    pts && pts.length >= 2 && activity.distanceMeters > 0
      ? reconcileTrackpointsToDistance(pts, activity.distanceMeters)
      : pts;
  const routePreviewJson = writingTrackpoints
    ? JSON.stringify(activity.routePreview ?? buildRoutePreview(pts))
    : activity.routePreview !== undefined
      ? JSON.stringify(activity.routePreview)
      : null;
  const trackpointCount = writingTrackpoints
    ? pts!.length
    : activity.trackpointCount ?? null;
  const analysisVersion = writingTrackpoints
    ? activity.analysisVersion ?? CURRENT_ANALYSIS_VERSION
    : activity.analysisVersion ?? null;
  const kmSplitsJson = writingTrackpoints
    ? JSON.stringify(
        activity.kmSplits ??
          (reconciledPts && reconciledPts.length >= 2
            ? buildKmSplitsFromTrackpoints(reconciledPts, 1000, 'KM')
            : []),
      )
    : activity.kmSplits !== undefined
      ? JSON.stringify(activity.kmSplits)
      : null;
  const trackpointsHash = writingTrackpoints
    ? (activity.trackpointsHash ?? computeTrackpointsHash(pts) ?? null)
    : activity.trackpointsHash ?? null;

  await db.runAsync(
    `INSERT INTO activities (
      id, planned_workout_id, shoe_id, source, hr_source, external_id, title,
      started_at, ended_at, elapsed_sec, moving_sec, distance_meters,
      avg_pace_sec_per_km, avg_gap_sec_per_km, elevation_gain_meters, elevation_loss_meters,
      avg_hr, max_hr, avg_cadence_spm, rpe, computed_rtss, computed_trimp,
      laps_json, notes, field_updated_at_json, route_preview_json, trackpoint_count,
      analysis_version, km_splits_json, trackpoints_hash, updated_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      planned_workout_id = excluded.planned_workout_id,
      shoe_id = excluded.shoe_id,
      source = excluded.source,
      hr_source = excluded.hr_source,
      external_id = excluded.external_id,
      title = excluded.title,
      started_at = excluded.started_at,
      ended_at = excluded.ended_at,
      elapsed_sec = excluded.elapsed_sec,
      moving_sec = excluded.moving_sec,
      distance_meters = excluded.distance_meters,
      avg_pace_sec_per_km = excluded.avg_pace_sec_per_km,
      avg_gap_sec_per_km = excluded.avg_gap_sec_per_km,
      elevation_gain_meters = excluded.elevation_gain_meters,
      elevation_loss_meters = excluded.elevation_loss_meters,
      avg_hr = excluded.avg_hr,
      max_hr = excluded.max_hr,
      avg_cadence_spm = excluded.avg_cadence_spm,
      rpe = excluded.rpe,
      computed_rtss = excluded.computed_rtss,
      computed_trimp = excluded.computed_trimp,
      laps_json = excluded.laps_json,
      notes = excluded.notes,
      field_updated_at_json = COALESCE(excluded.field_updated_at_json, activities.field_updated_at_json),
      route_preview_json = COALESCE(excluded.route_preview_json, activities.route_preview_json),
      trackpoint_count = COALESCE(excluded.trackpoint_count, activities.trackpoint_count),
      analysis_version = COALESCE(excluded.analysis_version, activities.analysis_version),
      km_splits_json = COALESCE(excluded.km_splits_json, activities.km_splits_json),
      trackpoints_hash = COALESCE(excluded.trackpoints_hash, activities.trackpoints_hash),
      updated_at = excluded.updated_at,
      created_at = excluded.created_at`,
    activity.id,
    activity.plannedWorkoutId ?? null,
    activity.shoeId ?? null,
    activity.source,
    activity.hrSource ?? null,
    activity.externalId ?? null,
    activity.title ?? null,
    activity.startedAt,
    activity.endedAt,
    activity.elapsedSec,
    activity.movingSec,
    activity.distanceMeters,
    activity.avgPaceSecPerKm,
    activity.avgGapSecPerKm ?? null,
    activity.elevationGainMeters,
    activity.elevationLossMeters,
    activity.avgHr ?? null,
    activity.maxHr ?? null,
    activity.avgCadenceSpm ?? null,
    activity.rpe ?? null,
    activity.computedRtss ?? null,
    activity.computedTrimp ?? null,
    JSON.stringify(activity.laps ?? []),
    activity.notes ?? null,
    fieldClocks ? JSON.stringify(fieldClocks) : null,
    routePreviewJson,
    trackpointCount,
    analysisVersion,
    kmSplitsJson,
    trackpointsHash,
    activity.updatedAt ?? null,
    activity.startedAt,
  );

  if (writingTrackpoints) {
    await db.runAsync('DELETE FROM activity_trackpoints WHERE activity_id = ?', activity.id);
    const tpList = pts!;
    for (let start = 0; start < tpList.length; start += TRACKPOINT_BATCH_SIZE) {
      const slice = tpList.slice(start, start + TRACKPOINT_BATCH_SIZE);
      const placeholders = slice.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
      const params: Array<string | number | null> = [];
      for (const pt of slice) {
        params.push(
          activity.id,
          pt.seq,
          pt.timestampMs,
          pt.lat ?? null,
          pt.lon ?? null,
          pt.elevationM ?? null,
          pt.accuracyM ?? null,
          pt.cumDistanceM,
          pt.isPaused ? 1 : 0,
          pt.smoothedPaceSecPerKm ?? null,
          pt.gapSecPerKm ?? null,
          pt.hrBpm ?? null,
          pt.cadenceSpm ?? null,
          pt.stepIndex ?? null,
        );
      }
      await db.runAsync(
        `INSERT INTO activity_trackpoints (
          activity_id, seq, timestamp_ms, lat, lon, elevation_m, accuracy_m,
          cum_distance_m, is_paused, smoothed_pace_sec_per_km, gap_sec_per_km,
          hr_bpm, cadence_spm, step_index
        ) VALUES ${placeholders}`,
        ...params,
      );
    }
    await replaceActivityBestEffortsSqlite(db, activity);
  }
}

async function upsertPrSqlite(db: SQLite.SQLiteDatabase, pr: PersonalRecord): Promise<void> {
  await db.runAsync(
    `INSERT INTO personal_records (
      id, distance_category, distance_meters, duration_sec, avg_pace_sec_per_km,
      estimated_vdot, achieved_at, source, activity_id, race_name, is_all_time_best, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      distance_category = excluded.distance_category,
      distance_meters = excluded.distance_meters,
      duration_sec = excluded.duration_sec,
      avg_pace_sec_per_km = excluded.avg_pace_sec_per_km,
      estimated_vdot = excluded.estimated_vdot,
      achieved_at = excluded.achieved_at,
      source = excluded.source,
      activity_id = excluded.activity_id,
      race_name = excluded.race_name,
      is_all_time_best = excluded.is_all_time_best,
      created_at = excluded.created_at`,
    pr.id,
    pr.distanceCategory,
    pr.distanceMeters,
    pr.durationSec,
    pr.avgPaceSecPerKm,
    pr.estimatedVdot,
    pr.achievedAt,
    pr.source,
    pr.activityId ?? null,
    pr.raceName ?? null,
    pr.isAllTimeBest ? 1 : 0,
    pr.achievedAt,
  );
}

async function upsertPlanSqlite(db: SQLite.SQLiteDatabase, stored: StoredTrainingPlan): Promise<void> {
  const { plan } = stored;
  const rawJson = JSON.stringify(plan, null, 2);

  await db.runAsync(
    `INSERT INTO training_plans (
      id, schema_version, title, goal_race_name, goal_race_date, goal_distance_meters,
      goal_time_sec, start_date, pace_policy, locked_vdot, status, raw_source_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      schema_version = excluded.schema_version,
      title = excluded.title,
      goal_race_name = excluded.goal_race_name,
      goal_race_date = excluded.goal_race_date,
      goal_distance_meters = excluded.goal_distance_meters,
      goal_time_sec = excluded.goal_time_sec,
      start_date = excluded.start_date,
      pace_policy = excluded.pace_policy,
      locked_vdot = excluded.locked_vdot,
      status = excluded.status,
      raw_source_json = excluded.raw_source_json,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at`,
    stored.id,
    plan.schemaVersion,
    plan.meta.title,
    plan.meta.goalRace?.name ?? null,
    plan.meta.goalRace?.date ?? null,
    plan.meta.goalRace?.distanceMeters ?? null,
    plan.meta.goalRace?.targetTimeSec ?? null,
    plan.meta.startDate,
    plan.meta.pacePolicy ?? 'dynamic',
    plan.meta.referenceVdot ?? null,
    stored.status,
    rawJson,
    stored.createdAt,
    stored.updatedAt,
  );

  // Replace relational children so Kotlin AppFunctions & SQL queries see normalized rows
  await db.runAsync('DELETE FROM planned_workouts WHERE plan_id = ?', stored.id);
  await db.runAsync('DELETE FROM plan_weeks WHERE plan_id = ?', stored.id);
  await db.runAsync('DELETE FROM plan_phases WHERE plan_id = ?', stored.id);

  for (let idx = 0; idx < plan.phases.length; idx++) {
    const phase = plan.phases[idx];
    if (!phase) continue;
    await db.runAsync(
      `INSERT INTO plan_phases (
        id, plan_id, phase_index, name, phase_type, start_week, end_week, focus_notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      `${stored.id}:${phase.id}`,
      stored.id,
      idx,
      phase.name,
      phase.type,
      phase.startWeek,
      phase.endWeek,
      phase.focus ?? null,
    );
  }

  for (const week of plan.weeks) {
    const weekRowId = `${stored.id}:wk-${week.weekNumber}`;
    const weekStartDate = addDaysIso(plan.meta.startDate, (week.weekNumber - 1) * 7);
    await db.runAsync(
      `INSERT INTO plan_weeks (
        id, plan_id, phase_id, week_number, start_date,
        target_distance_meters, max_distance_meters, target_tss, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      weekRowId,
      stored.id,
      week.phaseId ? `${stored.id}:${week.phaseId}` : null,
      week.weekNumber,
      weekStartDate,
      week.targetDistanceMeters ?? null,
      week.maxDistanceMeters ?? null,
      week.targetTss ?? null,
      week.notes ?? null,
    );

    for (const workout of week.workouts) {
      const scheduledDate =
        workout.date ?? addDaysIso(plan.meta.startDate, (week.weekNumber - 1) * 7 + (workout.dayOfWeek - 1));
      const activeVariant: VariantChoice = workout.activeVariant ?? 'A';
      const activeObj = activeVariant === 'B' && workout.alternative ? workout.alternative : workout.primary;

      await db.runAsync(
        `INSERT INTO planned_workouts (
          id, plan_id, week_id, day_of_week, scheduled_date, active_variant, title,
          workout_type, estimated_distance_meters, estimated_duration_sec, estimated_tss,
          variant_a_json, variant_b_json, status, linked_activity_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        workout.id,
        stored.id,
        weekRowId,
        workout.dayOfWeek,
        scheduledDate,
        activeVariant,
        activeObj.title,
        workout.type,
        activeObj.estimatedDistanceMeters ?? null,
        activeObj.estimatedDurationSec ?? null,
        workout.estimatedTss ?? null,
        JSON.stringify(workout.primary),
        workout.alternative ? JSON.stringify(workout.alternative) : null,
        workout.status ?? 'planned',
        workout.linkedActivityId ?? null,
        stored.updatedAt,
      );
    }
  }
}

async function replaceDailyFitnessSqlite(
  db: SQLite.SQLiteDatabase,
  metrics: DailyFitnessMetric[],
): Promise<void> {
  await db.runAsync('DELETE FROM daily_fitness_metrics');
  for (const item of metrics) {
    await db.runAsync(
      `INSERT INTO daily_fitness_metrics (
        date, total_distance_meters, daily_load, ctl, atl, tsb
      ) VALUES (?, ?, ?, ?, ?, ?)`,
      item.date,
      item.totalDistanceMeters,
      item.dailyLoad,
      item.ctl,
      item.atl,
      item.tsb,
    );
  }
}

async function upsertAiProviderSqlite(db: SQLite.SQLiteDatabase, provider: AiProviderConfig): Promise<void> {
  if (provider.isDefault) {
    await db.runAsync('UPDATE ai_providers SET is_default = 0');
  }
  await db.runAsync(
    `INSERT INTO ai_providers (
      id, name, provider_type, base_url, model_id, api_key_ref,
      custom_headers_json, is_default, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      provider_type = excluded.provider_type,
      base_url = excluded.base_url,
      model_id = excluded.model_id,
      api_key_ref = excluded.api_key_ref,
      custom_headers_json = excluded.custom_headers_json,
      is_default = excluded.is_default,
      created_at = excluded.created_at`,
    provider.id,
    provider.name,
    provider.providerType,
    provider.baseUrl,
    provider.modelId,
    `openrunner_ai_key_${provider.id}`,
    provider.customHeaders ? JSON.stringify(provider.customHeaders) : null,
    provider.isDefault ? 1 : 0,
    new Date().toISOString(),
  );
}

async function upsertProposalSqlite(db: SQLite.SQLiteDatabase, proposal: AiProposal): Promise<void> {
  await db.runAsync(
    `INSERT INTO ai_proposals (
      id, origin, proposal_type, target_plan_id, summary,
      payload_json, status, created_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      origin = excluded.origin,
      proposal_type = excluded.proposal_type,
      target_plan_id = excluded.target_plan_id,
      summary = excluded.summary,
      payload_json = excluded.payload_json,
      status = excluded.status,
      created_at = excluded.created_at,
      resolved_at = excluded.resolved_at`,
    proposal.id,
    proposal.origin,
    proposal.proposalType,
    proposal.targetPlanId ?? null,
    proposal.summary,
    proposal.payloadJson,
    proposal.status,
    proposal.createdAt,
    proposal.resolvedAt ?? null,
  );
}

async function recordSyncChangelogSqlite(
  db: SQLite.SQLiteDatabase,
  entityType: string,
  entityId: string,
  operation: 'upsert' | 'delete',
  payload?: unknown,
): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_changelog (entity_type, entity_id, operation, payload_json, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
    entityType,
    entityId,
    operation,
    payload ? JSON.stringify(payload) : null,
    new Date().toISOString(),
  );
}

// SQLite Row interfaces
interface ProfileRow {
  id: string;
  display_name: string;
  unit_system: string;
  locale: string;
  fitness_vdot: number | null;
  threshold_pace_sec_per_km: number | null;
  max_hr: number | null;
  resting_hr: number | null;
  gender: string | null;
  birth_year: number | null;
  height_cm: number | null;
  weight_kg: number | null;
  bio: string | null;
  coach_memory_json: string | null;
  allow_os_ai_direct_write: number;
  updated_at: string;
}

interface PlanRow {
  id: string;
  status: string;
  raw_source_json: string;
  created_at: string;
  updated_at: string;
}

interface WorkoutRow {
  id: string;
  plan_id: string;
  week_id: string;
  day_of_week: number;
  scheduled_date: string;
  active_variant: string;
  workout_type: string;
  estimated_tss: number | null;
  variant_a_json: string;
  variant_b_json: string | null;
  status: string;
  linked_activity_id: string | null;
}

interface ActivityRow {
  id: string;
  planned_workout_id: string | null;
  shoe_id: string | null;
  source: string;
  hr_source: string | null;
  external_id: string | null;
  title: string | null;
  started_at: string;
  ended_at: string;
  elapsed_sec: number;
  moving_sec: number;
  distance_meters: number;
  avg_pace_sec_per_km: number;
  avg_gap_sec_per_km: number | null;
  elevation_gain_meters: number | null;
  elevation_loss_meters: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  avg_cadence_spm: number | null;
  rpe: number | null;
  computed_rtss: number | null;
  computed_trimp: number | null;
  laps_json: string | null;
  notes: string | null;
  updated_at: string | null;
  /** Per-field-group sync edit clocks (added by migrateActivityColumns). */
  field_updated_at_json?: string | null;
  /** Compact L0 route thumbnail JSON (<= 64 points, added by migrateActivityColumns). */
  route_preview_json?: string | null;
  /** Stored count of rows in activity_trackpoints (NULL means legacy unmigrated row). */
  trackpoint_count?: number | null;
  /** Canonical analysis version stamp (added by migrateActivityColumns). */
  analysis_version?: number | null;
  /** Cached canonical 1 km splits JSON (added by migrateActivityColumns). */
  km_splits_json?: string | null;
  /** Deterministic content hash of trackpoints (added by migrateActivityColumns). */
  trackpoints_hash?: string | null;
}

interface BestEffortRow {
  activity_id: string;
  distance_category: string;
  distance_meters: number;
  duration_sec: number;
  avg_pace_sec_per_km: number;
  estimated_vdot: number;
  achieved_at: string;
}

interface TrackPointRow {
  activity_id: string;
  seq: number;
  timestamp_ms: number;
  lat: number | null;
  lon: number | null;
  elevation_m: number | null;
  accuracy_m: number | null;
  cum_distance_m: number;
  is_paused: number;
  smoothed_pace_sec_per_km: number | null;
  gap_sec_per_km: number | null;
  hr_bpm: number | null;
  cadence_spm: number | null;
  step_index: number | null;
}

interface PrRow {
  id: string;
  distance_category: string;
  distance_meters: number;
  duration_sec: number;
  avg_pace_sec_per_km: number;
  estimated_vdot: number;
  achieved_at: string;
  source: string;
  activity_id: string | null;
  race_name: string | null;
  is_all_time_best: number;
}

interface ShoeRow {
  id: string;
  name: string;
  brand: string | null;
  initial_distance_meters: number;
  logged_distance_meters: number;
  max_distance_meters: number;
  default_for_types_json: string | null;
  is_retired: number;
  mileage_baseline_date: string | null;
  mileage_baseline_runs: number | null;
  mileage_locked: number | null;
  updated_at: string | null;
  created_at: string;
}

function mapShoeRow(row: ShoeRow): ShoeRecord {
  return {
    id: row.id,
    name: row.name,
    brand: row.brand ?? undefined,
    initialDistanceMeters: row.initial_distance_meters,
    loggedDistanceMeters: row.logged_distance_meters,
    maxDistanceMeters: row.max_distance_meters,
    defaultForTypes: safeJsonParse<WorkoutType[]>(row.default_for_types_json, []),
    isRetired: row.is_retired === 1,
    mileageBaselineDate: row.mileage_baseline_date ?? undefined,
    mileageBaselineRuns: row.mileage_baseline_runs ?? undefined,
    mileageLocked: row.mileage_locked === 1,
    updatedAt: row.updated_at ?? undefined,
    createdAt: row.created_at,
  };
}

const SHOE_MIGRATION_COLUMNS: Array<{ name: string; sqlType: string }> = [
  { name: 'mileage_baseline_date', sqlType: 'TEXT' },
  { name: 'mileage_baseline_runs', sqlType: 'INTEGER' },
  { name: 'mileage_locked', sqlType: 'INTEGER NOT NULL DEFAULT 0' },
  { name: 'updated_at', sqlType: 'TEXT' },
];

async function migrateShoeColumns(db: NativeSqliteDb): Promise<void> {
  try {
    const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(shoes)');
    const existing = new Set(columns.map((c) => c.name));
    for (const col of SHOE_MIGRATION_COLUMNS) {
      if (existing.has(col.name)) continue;
      try {
        await db.execAsync(`ALTER TABLE shoes ADD COLUMN ${col.name} ${col.sqlType};`);
      } catch {
        // Column may already exist on upgraded database
      }
    }
  } catch {
    // Fallback per-column attempt if PRAGMA fails
    for (const col of SHOE_MIGRATION_COLUMNS) {
      try {
        await db.execAsync(`ALTER TABLE shoes ADD COLUMN ${col.name} ${col.sqlType};`);
      } catch {
        // Ignore duplicate column errors
      }
    }
  }
}

const ACTIVITY_MIGRATION_COLUMNS: Array<{ name: string; sqlType: string }> = [
  { name: 'field_updated_at_json', sqlType: 'TEXT' },
  { name: 'route_preview_json', sqlType: 'TEXT' },
  { name: 'trackpoint_count', sqlType: 'INTEGER' },
  { name: 'analysis_version', sqlType: 'INTEGER' },
  { name: 'km_splits_json', sqlType: 'TEXT' },
  { name: 'trackpoints_hash', sqlType: 'TEXT' },
  { name: 'updated_at', sqlType: 'TEXT' },
];

/**
 * Ensures optional `activities` columns exist on upgraded SQLite databases and
 * re-checks `PRAGMA table_info(activities)` after `ALTER TABLE`.
 * Throws if inspection fails or any required column remains missing so `initDb()`
 * stays uninitialized and does not run reads/backfills on an unverified schema.
 */
async function migrateActivityColumns(db: NativeSqliteDb): Promise<void> {
  const readColumns = async (): Promise<Set<string>> => {
    try {
      const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(activities)');
      return new Set(cols.map((c) => c.name));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`[openRunner] Failed to inspect activities schema: ${detail}`);
    }
  };

  let existing = await readColumns();
  const alterErrors = new Map<string, string>();
  for (const col of ACTIVITY_MIGRATION_COLUMNS) {
    if (existing.has(col.name)) continue;
    try {
      await db.execAsync(`ALTER TABLE activities ADD COLUMN ${col.name} ${col.sqlType};`);
    } catch (error) {
      // Column may already exist on a concurrent upgrade; re-check below.
      alterErrors.set(col.name, error instanceof Error ? error.message : String(error));
    }
  }

  existing = await readColumns();
  const missing = ACTIVITY_MIGRATION_COLUMNS.filter((c) => !existing.has(c.name)).map(
    (c) => c.name,
  );
  if (missing.length > 0) {
    const reasons = missing
      .map((name) => (alterErrors.has(name) ? `${name} (${alterErrors.get(name)})` : name))
      .join(', ');
    throw new Error(`[openRunner] activities schema migration failed; missing columns: ${reasons}`);
  }
}

interface FitnessRow {
  date: string;
  total_distance_meters: number;
  daily_load: number;
  ctl: number;
  atl: number;
  tsb: number;
}

interface AiProviderRow {
  id: string;
  name: string;
  provider_type: string;
  base_url: string;
  model_id: string;
  custom_headers_json: string | null;
  is_default: number;
}

interface ProposalRow {
  id: string;
  origin: string;
  proposal_type: string;
  target_plan_id: string | null;
  summary: string;
  payload_json: string;
  status: string;
  created_at: string;
  resolved_at: string | null;
}

function mapTrackPointRow(tp: TrackPointRow): TrackPoint {
  return {
    seq: tp.seq,
    timestampMs: tp.timestamp_ms,
    lat: tp.lat ?? undefined,
    lon: tp.lon ?? undefined,
    elevationM: tp.elevation_m ?? undefined,
    accuracyM: tp.accuracy_m ?? undefined,
    cumDistanceM: tp.cum_distance_m,
    isPaused: tp.is_paused === 1,
    smoothedPaceSecPerKm: tp.smoothed_pace_sec_per_km ?? undefined,
    gapSecPerKm: tp.gap_sec_per_km ?? undefined,
    hrBpm: tp.hr_bpm ?? undefined,
    cadenceSpm: tp.cadence_spm ?? undefined,
    stepIndex: tp.step_index ?? undefined,
  };
}

function mapActivityRow(row: ActivityRow, trackpoints?: TrackPoint[]): ActivityRecord {
  const parsedPreview = row.route_preview_json
    ? safeJsonParse<RoutePreviewPoint[] | undefined>(row.route_preview_json, undefined)
    : undefined;
  const parsedKmSplits = row.km_splits_json
    ? safeJsonParse<LapSplit[] | undefined>(row.km_splits_json, undefined)
    : undefined;
  return {
    ...parseFieldClocksColumn(row.field_updated_at_json),
    id: row.id,
    plannedWorkoutId: row.planned_workout_id ?? undefined,
    shoeId: row.shoe_id ?? undefined,
    source: row.source as ActivitySource,
    hrSource: (row.hr_source as HrMergeSource | null) ?? undefined,
    externalId: row.external_id ?? undefined,
    title: row.title ?? undefined,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    elapsedSec: row.elapsed_sec,
    movingSec: row.moving_sec,
    distanceMeters: row.distance_meters,
    avgPaceSecPerKm: row.avg_pace_sec_per_km,
    avgGapSecPerKm: row.avg_gap_sec_per_km ?? undefined,
    elevationGainMeters: row.elevation_gain_meters ?? 0,
    elevationLossMeters: row.elevation_loss_meters ?? 0,
    avgHr: row.avg_hr ?? undefined,
    maxHr: row.max_hr ?? undefined,
    avgCadenceSpm: row.avg_cadence_spm ?? undefined,
    rpe: row.rpe ?? undefined,
    computedRtss: row.computed_rtss ?? undefined,
    computedTrimp: row.computed_trimp ?? undefined,
    laps: safeJsonParse<LapSplit[]>(row.laps_json, []),
    ...(trackpoints !== undefined ? { trackpoints } : {}),
    ...(parsedPreview !== undefined ? { routePreview: parsedPreview } : {}),
    ...(typeof row.trackpoint_count === 'number' ? { trackpointCount: row.trackpoint_count } : {}),
    ...(typeof row.analysis_version === 'number' ? { analysisVersion: row.analysis_version } : {}),
    ...(parsedKmSplits !== undefined ? { kmSplits: parsedKmSplits } : {}),
    ...(row.trackpoints_hash ? { trackpointsHash: row.trackpoints_hash } : {}),
    notes: row.notes ?? undefined,
    updatedAt: row.updated_at ?? undefined,
  };
}

function mapPrRow(row: PrRow): PersonalRecord {
  return {
    id: row.id,
    distanceCategory: row.distance_category as DistanceCategory,
    distanceMeters: row.distance_meters,
    durationSec: row.duration_sec,
    avgPaceSecPerKm: row.avg_pace_sec_per_km,
    estimatedVdot: row.estimated_vdot,
    achievedAt: row.achieved_at,
    source: row.source as PersonalRecord['source'],
    activityId: row.activity_id ?? undefined,
    raceName: row.race_name ?? undefined,
    isAllTimeBest: row.is_all_time_best === 1,
  };
}

function hydrateStoredPlan(row: PlanRow, workoutRows: WorkoutRow[]): StoredTrainingPlan | null {
  const parsedPlan = safeJsonParse<OpenRunnerPlanV1 | null>(row.raw_source_json, null);
  if (!parsedPlan) return null;
  const workoutRowById = new Map<string, WorkoutRow>();
  for (const w of workoutRows) {
    workoutRowById.set(`${w.plan_id}::${w.id}`, w);
  }
  for (const week of parsedPlan.weeks) {
    for (const workout of week.workouts) {
      const dbWorkout = workoutRowById.get(`${row.id}::${workout.id}`);
      if (dbWorkout) {
        workout.activeVariant = (dbWorkout.active_variant === 'B' ? 'B' : 'A') as VariantChoice;
        workout.status = dbWorkout.status as WorkoutStatus;
        workout.linkedActivityId = dbWorkout.linked_activity_id ?? undefined;
        workout.date = dbWorkout.scheduled_date;
        workout.primary = safeJsonParse<WorkoutVariant>(dbWorkout.variant_a_json, workout.primary);
        if (dbWorkout.variant_b_json) {
          workout.alternative = safeJsonParse<WorkoutVariant>(
            dbWorkout.variant_b_json,
            workout.alternative as WorkoutVariant,
          );
        }
      }
    }
  }
  return {
    id: row.id,
    status: row.status as StoredTrainingPlan['status'],
    plan: parsedPlan,
    rawSourceJson: row.raw_source_json,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function queryActivityTrackpointsSqlite(
  db: SQLite.SQLiteDatabase,
  activityId: string,
): Promise<TrackPoint[]> {
  const tpRows = await db.getAllAsync<TrackPointRow>(
    'SELECT * FROM activity_trackpoints WHERE activity_id = ? ORDER BY seq ASC',
    activityId,
  );
  return tpRows.map(mapTrackPointRow);
}

async function queryActivitiesTrackpointsMapSqlite(
  db: SQLite.SQLiteDatabase,
  activityIds: string[],
): Promise<Map<string, TrackPoint[]>> {
  const result = new Map<string, TrackPoint[]>();
  const uniqueIds = Array.from(new Set(activityIds.filter(Boolean)));
  if (uniqueIds.length === 0) return result;

  const cacheGen = trackpointCacheGeneration;
  const missingIds: string[] = [];
  for (const id of uniqueIds) {
    const cached = getCachedTrackpoints(id);
    if (cached !== undefined) {
      result.set(id, cached);
    } else {
      missingIds.push(id);
      result.set(id, []);
    }
  }

  for (let start = 0; start < missingIds.length; start += TRACKPOINT_BULK_QUERY_CHUNK) {
    const chunk = missingIds.slice(start, start + TRACKPOINT_BULK_QUERY_CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = await db.getAllAsync<TrackPointRow>(
      `SELECT * FROM activity_trackpoints WHERE activity_id IN (${placeholders}) ORDER BY activity_id, seq ASC`,
      ...chunk,
    );
    for (const row of rows) {
      const list = result.get(row.activity_id);
      if (list) {
        list.push(mapTrackPointRow(row));
      } else {
        result.set(row.activity_id, [mapTrackPointRow(row)]);
      }
    }
  }

  // Only populate the LRU cache for small lookups to avoid thrashing hot entries on bulk scans.
  if (missingIds.length <= TRACKPOINT_CACHE_MAX_ENTRIES) {
    for (const id of missingIds) {
      setCachedTrackpoints(id, result.get(id) ?? [], cacheGen);
    }
  }

  return result;
}

async function loadPlanByIdSqlite(
  db: SQLite.SQLiteDatabase,
  planId: string,
): Promise<StoredTrainingPlan | null> {
  const planRow = await db.getFirstAsync<PlanRow>(
    'SELECT * FROM training_plans WHERE id = ? LIMIT 1',
    planId,
  );
  if (!planRow) return null;
  const workoutRows = await db.getAllAsync<WorkoutRow>(
    'SELECT * FROM planned_workouts WHERE plan_id = ?',
    planId,
  );
  return hydrateStoredPlan(planRow, workoutRows);
}

async function loadPrsFromSqlite(db: SQLite.SQLiteDatabase): Promise<PersonalRecord[]> {
  const prRows = await db.getAllAsync<PrRow>('SELECT * FROM personal_records ORDER BY achieved_at DESC');
  return prRows.map(mapPrRow);
}

async function loadSummaryActivitiesFromSqlite(
  db: SQLite.SQLiteDatabase,
): Promise<ActivityRecord[]> {
  const activityRows = await db.getAllAsync<ActivityRow>('SELECT * FROM activities ORDER BY started_at DESC');
  return activityRows.map((row) => mapActivityRow(row));
}

async function loadStateFromSqlite(
  db: SQLite.SQLiteDatabase,
  includeTrackpoints = false,
): Promise<AppStateSnapshot> {
  const profileRow = await db.getFirstAsync<ProfileRow>('SELECT * FROM athlete_profiles LIMIT 1');
  if (!profileRow) {
    const clean = createCleanState();
    await persistFullStateToSqlite(db, clean);
    return clean;
  }

  const profile: AthleteProfile = {
    id: profileRow.id,
    displayName: profileRow.display_name,
    unitSystem: (profileRow.unit_system === 'imperial' ? 'imperial' : 'metric') as UnitSystem,
    locale: (profileRow.locale === 'zh-CN' ? 'zh-CN' : 'en') as Locale,
    fitnessVdot: profileRow.fitness_vdot ?? 49.5,
    thresholdPaceSecPerKm: profileRow.threshold_pace_sec_per_km ?? undefined,
    maxHr: profileRow.max_hr ?? undefined,
    restingHr: profileRow.resting_hr ?? undefined,
    gender:
      profileRow.gender === 'male' || profileRow.gender === 'female' || profileRow.gender === 'other'
        ? profileRow.gender
        : undefined,
    birthYear: profileRow.birth_year ?? undefined,
    heightCm: profileRow.height_cm ?? undefined,
    weightKg: profileRow.weight_kg ?? undefined,
    bio: profileRow.bio ?? undefined,
    coachMemory: safeJsonParse<CoachMemory | undefined>(profileRow.coach_memory_json, undefined),
    allowOsAiDirectWrite: profileRow.allow_os_ai_direct_write === 1,
    updatedAt: profileRow.updated_at,
  };

  // Load plans + overlay live workout state from planned_workouts table
  const planRows = await db.getAllAsync<PlanRow>('SELECT * FROM training_plans ORDER BY updated_at DESC');
  const workoutRows = await db.getAllAsync<WorkoutRow>('SELECT * FROM planned_workouts');
  const plans: StoredTrainingPlan[] = [];
  for (const row of planRows) {
    const hydrated = hydrateStoredPlan(row, workoutRows);
    if (hydrated) plans.push(hydrated);
  }

  // Load activities summary rows; only read activity_trackpoints when explicitly requested!
  const activityRows = await db.getAllAsync<ActivityRow>('SELECT * FROM activities ORDER BY started_at DESC');
  const tpByActivity = new Map<string, TrackPoint[]>();
  if (includeTrackpoints) {
    const tpRows = await db.getAllAsync<TrackPointRow>(
      'SELECT * FROM activity_trackpoints ORDER BY activity_id, seq ASC',
    );
    for (const tp of tpRows) {
      const list = tpByActivity.get(tp.activity_id) ?? [];
      list.push(mapTrackPointRow(tp));
      tpByActivity.set(tp.activity_id, list);
    }
  }

  const activities: ActivityRecord[] = activityRows.map((row) =>
    mapActivityRow(row, includeTrackpoints ? tpByActivity.get(row.id) ?? [] : undefined),
  );

  // One-time self-healing migration ONLY for legacy rows where trackpoint_count IS NULL.
  // Once populated, every subsequent summary-only launch reads 0 rows from activity_trackpoints.
  const legacyIndices: number[] = [];
  for (let i = 0; i < activityRows.length; i++) {
    const row = activityRows[i]!;
    if (row.trackpoint_count === null || row.trackpoint_count === undefined) {
      legacyIndices.push(i);
    }
  }

  if (legacyIndices.length > 0) {
    const healedFullUpdates: ActivityRecord[] = [];
    const healedMetaUpdates: ActivityRecord[] = [];
    const healedIds: string[] = [];

    for (const idx of legacyIndices) {
      const row = activityRows[idx]!;
      const baseAct = activities[idx]!;
      const pts = includeTrackpoints
        ? tpByActivity.get(row.id) ?? []
        : await queryActivityTrackpointsSqlite(db, row.id);
      const withTracks: ActivityRecord = { ...baseAct, trackpoints: pts };
      const sanitized = sanitizeActivityElevation(withTracks);
      const enriched = stampPreviewMetadata(
        enrichActivityDerivedMetrics(sanitized.changed ? sanitized.activity : withTracks, profile),
      );
      if (sanitized.changed) {
        healedFullUpdates.push(enriched);
      } else {
        healedMetaUpdates.push(enriched);
      }
      healedIds.push(row.id);
      activities[idx] = includeTrackpoints ? enriched : stripTrackpointsSummary(enriched);
    }

    for (const id of healedIds) {
      invalidateTrackpointCache(id);
    }
    await db.withTransactionAsync(async () => {
      for (const act of healedFullUpdates) {
        await upsertActivitySqlite(db, act);
      }
      for (const act of healedMetaUpdates) {
        await db.runAsync(
          `UPDATE activities
             SET route_preview_json = ?,
                 trackpoint_count = ?,
                 analysis_version = ?,
                 km_splits_json = ?,
                 trackpoints_hash = ?,
                 avg_gap_sec_per_km = ?,
                 computed_rtss = ?,
                 computed_trimp = ?
           WHERE id = ?`,
          JSON.stringify(act.routePreview ?? []),
          act.trackpointCount ?? 0,
          act.analysisVersion ?? CURRENT_ANALYSIS_VERSION,
          JSON.stringify(act.kmSplits ?? []),
          act.trackpointsHash ?? null,
          act.avgGapSecPerKm ?? null,
          act.computedRtss ?? null,
          act.computedTrimp ?? null,
          act.id,
        );
        await replaceActivityBestEffortsSqlite(db, act);
      }
    });
    for (const id of healedIds) {
      invalidateTrackpointCache(id);
    }
  }

  const prs: PersonalRecord[] = await loadPrsFromSqlite(db);

  const shoeRows = await db.getAllAsync<ShoeRow>('SELECT * FROM shoes ORDER BY is_retired ASC, created_at DESC');
  const rawShoes: ShoeRecord[] = shoeRows.map(mapShoeRow);
  const shoes: ShoeRecord[] = reconcileShoesWithActivities(rawShoes, activities);

  const fitnessRows = await db.getAllAsync<FitnessRow>('SELECT * FROM daily_fitness_metrics ORDER BY date ASC');
  const dailyFitness: DailyFitnessMetric[] = fitnessRows.map((row) => ({
    date: row.date,
    totalDistanceMeters: row.total_distance_meters,
    dailyLoad: row.daily_load,
    ctl: row.ctl,
    atl: row.atl,
    tsb: row.tsb,
  }));

  const providerRows = await db.getAllAsync<AiProviderRow>('SELECT * FROM ai_providers ORDER BY is_default DESC, name ASC');
  const aiProviders: AiProviderConfig[] = providerRows.map((row) => ({
    id: row.id,
    name: row.name,
    providerType: row.provider_type as AiProviderConfig['providerType'],
    baseUrl: row.base_url,
    modelId: row.model_id,
    customHeaders: safeJsonParse<Record<string, string> | undefined>(row.custom_headers_json, undefined),
    isDefault: row.is_default === 1,
  }));

  const proposalRows = await db.getAllAsync<ProposalRow>('SELECT * FROM ai_proposals ORDER BY created_at DESC');
  const proposals: AiProposal[] = proposalRows.map((row) => ({
    id: row.id,
    origin: row.origin as AiProposal['origin'],
    proposalType: row.proposal_type as AiProposal['proposalType'],
    targetPlanId: row.target_plan_id ?? undefined,
    summary: row.summary,
    payloadJson: row.payload_json,
    status: row.status as AiProposal['status'],
    createdAt: row.created_at,
    resolvedAt: row.resolved_at ?? undefined,
  }));

  const baseState: AppStateSnapshot = {
    profile,
    plans,
    activities,
    prs,
    shoes,
    dailyFitness,
    aiProviders,
    proposals,
  };

  // Backfill derived metrics without scanning activity_trackpoints on summary-only loads.
  const needsBackfill = activities.some(
    (a) =>
      (a.computedRtss === undefined && a.avgPaceSecPerKm > 0 && (a.movingSec > 0 || a.elapsedSec > 0)) ||
      (a.computedTrimp === undefined && a.avgHr !== undefined && a.avgHr > 0) ||
      (includeTrackpoints &&
        ((a.avgGapSecPerKm === undefined && (a.trackpoints?.length ?? 0) >= 2) ||
          sanitizeActivityElevation(a).changed)),
  );
  if (!needsBackfill) {
    return baseState;
  }
  const prevActMap = new Map(activities.map((a) => [a.id, a]));
  const enriched = recomputeShoesAndFitness(baseState);
  const changedWithTracks: string[] = [];
  for (const act of enriched.activities) {
    const prev = prevActMap.get(act.id);
    if (prev !== act && includeTrackpoints) {
      changedWithTracks.push(act.id);
    }
  }
  for (const id of changedWithTracks) {
    invalidateTrackpointCache(id);
  }
  await db.withTransactionAsync(async () => {
    for (const act of enriched.activities) {
      const prev = prevActMap.get(act.id);
      if (prev !== act) {
        await upsertActivitySqlite(db, act, { skipTrackpoints: !includeTrackpoints });
      }
    }
    await replaceDailyFitnessSqlite(db, enriched.dailyFitness);
  });
  for (const id of changedWithTracks) {
    invalidateTrackpointCache(id);
  }
  return enriched;
}

function mutateWorkoutInPlan(
  stored: StoredTrainingPlan,
  workoutId: string,
  mutator: (workout: PlannedWorkout) => void,
): { updated: StoredTrainingPlan; found: boolean } {
  const next = cloneState(stored);
  let found = false;
  for (const week of next.plan.weeks) {
    for (const workout of week.workouts) {
      if (workout.id === workoutId) {
        mutator(workout);
        found = true;
      }
    }
  }
  if (found) {
    next.updatedAt = new Date().toISOString();
    next.rawSourceJson = JSON.stringify(next.plan, null, 2);
  }
  return { updated: next, found };
}

// ============================================================================
// Public Cross-Platform Repository API
// ============================================================================

export async function initDb(): Promise<void> {
  if (initialized) return;

  if (isWeb) {
    const existing = readWebStore();
    if (!existing) {
      const clean = createCleanState();
      writeWebStore(clean);
    } else {
      await migrateLegacyWebTrackpoints(existing);
    }
    initialized = true;
    return;
  }

  const db = await getNativeDb();
  await migrateShoeColumns(db);
  await migrateActivityColumns(db);
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS activity_best_efforts (
      activity_id TEXT NOT NULL,
      distance_category TEXT NOT NULL,
      distance_meters REAL NOT NULL,
      duration_sec INTEGER NOT NULL,
      avg_pace_sec_per_km INTEGER NOT NULL,
      estimated_vdot REAL NOT NULL,
      achieved_at TEXT NOT NULL,
      PRIMARY KEY (activity_id, distance_category),
      FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_best_efforts_rank
      ON activity_best_efforts (distance_category, duration_sec ASC);
  `);
  const countRow = await db.getFirstAsync<{ count: number }>(
    'SELECT COUNT(*) as count FROM athlete_profiles',
  );
  if (!countRow || countRow.count === 0) {
    const clean = createCleanState();
    await persistFullStateToSqlite(db, clean);
  }
  initialized = true;
}

export interface LoadAppStateOptions {
  /** Load full high-frequency trackpoint arrays (false by default for summary-only reads). */
  includeTrackpoints?: boolean;
}

export async function getActivityTrackpoints(activityId: string): Promise<TrackPoint[]> {
  await initDb();
  if (isWeb) {
    return getWebTrackpoints(activityId);
  }
  const cached = getCachedTrackpoints(activityId);
  if (cached !== undefined) return cached;
  const cacheGen = trackpointCacheGeneration;
  const db = await getNativeDb();
  const points = await queryActivityTrackpointsSqlite(db, activityId);
  setCachedTrackpoints(activityId, points, cacheGen);
  return cloneTrackpoints(points);
}

export async function getActivitiesTrackpointsMap(
  activityIds: string[],
): Promise<Map<string, TrackPoint[]>> {
  await initDb();
  const uniqueIds = Array.from(new Set(activityIds.filter(Boolean)));
  const result = new Map<string, TrackPoint[]>();
  if (uniqueIds.length === 0) return result;
  if (isWeb) {
    return getWebTrackpointsBulk(uniqueIds);
  }
  const db = await getNativeDb();
  return queryActivitiesTrackpointsMapSqlite(db, uniqueIds);
}

export async function loadAppState(
  options: LoadAppStateOptions = {},
): Promise<AppStateSnapshot> {
  await initDb();
  const includeTrackpoints = options.includeTrackpoints ?? false;
  if (isWeb) {
    const existing = readWebStore();
    let summaryState: AppStateSnapshot;
    if (existing) {
      const migration = await migrateLegacyWebTrackpoints(existing);
      summaryState = migration.state;
      if (!migration.migrated) {
        const reconciledShoes = reconcileShoesWithActivities(
          summaryState.shoes,
          summaryState.activities,
        );
        const shoeStale = reconciledShoes.some(
          (s, idx) => s.loggedDistanceMeters !== summaryState.shoes[idx]?.loggedDistanceMeters,
        );
        const needsBackfill = summaryState.activities.some(
          (a) =>
            (a.computedRtss === undefined && a.avgPaceSecPerKm > 0 && (a.movingSec > 0 || a.elapsedSec > 0)) ||
            (a.computedTrimp === undefined && a.avgHr !== undefined && a.avgHr > 0) ||
            a.trackpointCount === undefined,
        );
        if (needsBackfill) {
          const enriched = recomputeShoesAndFitness(summaryState);
          summaryState = stripStateTrackpoints({
            ...enriched,
            activities: enriched.activities.map((a) =>
              a.trackpointCount === undefined
                ? {
                    ...a,
                    routePreview: a.routePreview ?? [],
                    trackpointCount: 0,
                    analysisVersion: CURRENT_ANALYSIS_VERSION,
                  }
                : a,
            ),
          });
          writeWebStore(summaryState);
        } else if (shoeStale) {
          summaryState = { ...summaryState, shoes: reconciledShoes };
          writeWebStore(summaryState);
        }
      }
    } else {
      summaryState = createCleanState();
      writeWebStore(summaryState);
    }

    if (!includeTrackpoints) {
      return cloneState(stripStateTrackpoints(summaryState));
    }

    const tracksMap = await getWebTrackpointsBulk(summaryState.activities.map((a) => a.id));
    return {
      ...cloneState(summaryState),
      activities: summaryState.activities.map((a) => ({
        ...cloneState(a),
        trackpoints: tracksMap.get(a.id) ?? [],
      })),
    };
  }
  const db = await getNativeDb();
  return loadStateFromSqlite(db, includeTrackpoints);
}

export async function saveProfile(profile: AthleteProfile): Promise<AthleteProfile> {
  await initDb();
  const updated: AthleteProfile = {
    ...profile,
    updatedAt: new Date().toISOString(),
  };

  if (isWeb) {
    const state = await loadAppState();
    state.profile = updated;
    writeWebStore(state);
    return updated;
  }

  const db = await getNativeDb();
  await upsertProfileSqlite(db, updated);
  await recordSyncChangelogSqlite(db, 'athlete_profile', updated.id, 'upsert', updated);
  return updated;
}

export async function savePlan(
  storedPlan: StoredTrainingPlan,
  options?: { setActive?: boolean },
): Promise<StoredTrainingPlan> {
  await initDb();
  const nowIso = new Date().toISOString();
  const normalized: StoredTrainingPlan = {
    ...storedPlan,
    status: options?.setActive ? 'active' : storedPlan.status,
    rawSourceJson: JSON.stringify(storedPlan.plan, null, 2),
    createdAt: storedPlan.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const planShoes = extractPlanShoeSpecs(normalized.plan);

  const buildMissingShoes = (existingShoes: ShoeRecord[]): ShoeRecord[] => {
    const knownShoes: ShoeRecord[] = [...existingShoes];
    const created: ShoeRecord[] = [];
    for (let i = 0; i < planShoes.length; i += 1) {
      const spec = planShoes[i]!;
      const trimmedName = spec.name.trim();
      if (!trimmedName) continue;
      // Never modify or overwrite an existing shoe matched by normalized name
      if (resolveShoeIdByName(knownShoes, trimmedName)) continue;
      const key = trimmedName.toLowerCase();
      const slug = key.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'shoe';
      const newShoe: ShoeRecord = {
        id: `shoe-auto-${slug}-${Date.now()}-${i}`,
        name: trimmedName,
        brand: spec.brand?.trim() || undefined,
        initialDistanceMeters: Math.max(0, Math.round(spec.initialDistanceMeters ?? 0)),
        loggedDistanceMeters: 0,
        maxDistanceMeters: Math.max(1000, Math.round(spec.maxDistanceMeters ?? 600_000)),
        defaultForTypes: spec.defaultForTypes ?? [],
        isRetired: false,
        updatedAt: nowIso,
        createdAt: nowIso,
      };
      knownShoes.push(newShoe);
      created.push(newShoe);
    }
    return created;
  };

  if (isWeb) {
    const state = await loadAppState();
    const plans = state.plans.map((p) =>
      options?.setActive && p.id !== normalized.id && p.status === 'active'
        ? { ...p, status: 'archived' as const, updatedAt: nowIso }
        : p,
    );
    const idx = plans.findIndex((p) => p.id === normalized.id);
    if (idx >= 0) {
      plans[idx] = normalized;
    } else {
      plans.unshift(normalized);
    }
    state.plans = plans;
    const autoShoes = buildMissingShoes(state.shoes);
    if (autoShoes.length > 0) {
      state.shoes = [...autoShoes, ...state.shoes];
    }
    writeWebStore(state);
    return normalized;
  }

  const db = await getNativeDb();
  const existingShoeRows = await db.getAllAsync<ShoeRow>('SELECT * FROM shoes');
  const existingShoes: ShoeRecord[] = existingShoeRows.map(mapShoeRow);
  const autoShoes = buildMissingShoes(existingShoes);

  await db.withTransactionAsync(async () => {
    if (options?.setActive) {
      await db.runAsync(
        `UPDATE training_plans SET status = 'archived', updated_at = ? WHERE id != ? AND status = 'active'`,
        nowIso,
        normalized.id,
      );
    }
    await upsertPlanSqlite(db, normalized);
    for (const shoe of autoShoes) {
      await upsertShoeSqlite(db, shoe);
      await recordSyncChangelogSqlite(db, 'shoe', shoe.id, 'upsert', shoe);
    }
    await recordSyncChangelogSqlite(db, 'training_plan', normalized.id, 'upsert', {
      id: normalized.id,
      title: normalized.plan.meta.title,
    });
  });
  return normalized;
}

export async function toggleWorkoutVariant(
  planId: string,
  workoutId: string,
  variant?: VariantChoice,
): Promise<StoredTrainingPlan | null> {
  await initDb();
  let targetPlan: StoredTrainingPlan | null = null;
  if (isWeb) {
    const state = await loadAppState();
    targetPlan = state.plans.find((p) => p.id === planId) ?? null;
  } else {
    const db = await getNativeDb();
    targetPlan = await loadPlanByIdSqlite(db, planId);
  }
  if (!targetPlan) return null;

  const { updated, found } = mutateWorkoutInPlan(targetPlan, workoutId, (workout) => {
    const nextVariant: VariantChoice =
      variant ?? (workout.activeVariant === 'B' ? 'A' : workout.alternative ? 'B' : 'A');
    workout.activeVariant = nextVariant;
  });

  if (!found) return null;
  await savePlan(updated);
  return updated;
}

export async function updateWorkoutStatus(
  planId: string,
  workoutId: string,
  status: WorkoutStatus,
  linkedActivityId?: string,
): Promise<StoredTrainingPlan | null> {
  await initDb();
  let targetPlan: StoredTrainingPlan | null = null;
  if (isWeb) {
    const state = await loadAppState();
    targetPlan = state.plans.find((p) => p.id === planId) ?? null;
  } else {
    const db = await getNativeDb();
    targetPlan = await loadPlanByIdSqlite(db, planId);
  }
  if (!targetPlan) return null;

  const { updated, found } = mutateWorkoutInPlan(targetPlan, workoutId, (workout) => {
    workout.status = status;
    if (linkedActivityId !== undefined) {
      workout.linkedActivityId = linkedActivityId;
    }
  });

  if (!found) return null;
  await savePlan(updated);
  return updated;
}

export async function saveActivityWithState(
  activity: ActivityRecord,
): Promise<{ activity: ActivityRecord; state: AppStateSnapshot }> {
  await initDb();
  const state = await loadAppState();
  const rawExisting = state.activities.find((a) => a.id === activity.id);
  let existingActivity = rawExisting;

  // On summary-only loads (native SQLite or web IndexedDB), hydrate ONLY this activity's
  // trackpoints when the caller provides trackpoints so field-clock HR diffing and
  // skipTrackpoints remain exact.
  if (
    rawExisting !== undefined &&
    activity.trackpoints !== undefined &&
    rawExisting.trackpoints === undefined
  ) {
    const existingTracks = await getActivityTrackpoints(rawExisting.id);
    existingActivity = { ...rawExisting, trackpoints: existingTracks };
  }

  const nowIso = new Date().toISOString();
  // Stamp per-field-group edit clocks (shoe/RPE/notes vs watch HR) for field-level sync merge.
  // `stampActivityFieldClocks` also advances `updatedAt` monotonically whenever any group changes.
  const stampedActivity: ActivityRecord = stampActivityFieldClocks(
    existingActivity,
    { ...activity, updatedAt: activity.updatedAt ?? nowIso },
    nowIso,
  );
  const enrichedBase = enrichActivityDerivedMetrics(stampedActivity, state.profile);
  const preservedSummaryMeta: ActivityRecord =
    enrichedBase.trackpoints === undefined && rawExisting !== undefined
      ? {
          ...enrichedBase,
          routePreview: enrichedBase.routePreview ?? rawExisting.routePreview,
          trackpointCount: enrichedBase.trackpointCount ?? rawExisting.trackpointCount,
          analysisVersion: enrichedBase.analysisVersion ?? rawExisting.analysisVersion,
          kmSplits: enrichedBase.kmSplits ?? rawExisting.kmSplits,
          trackpointsHash: enrichedBase.trackpointsHash ?? rawExisting.trackpointsHash,
        }
      : enrichedBase;
  const enrichedActivity: ActivityRecord =
    preservedSummaryMeta.trackpoints !== undefined
      ? stampPreviewMetadata(preservedSummaryMeta)
      : rawExisting === undefined && preservedSummaryMeta.trackpointCount === undefined
        ? {
            ...preservedSummaryMeta,
            routePreview: [],
            trackpointCount: 0,
            analysisVersion: CURRENT_ANALYSIS_VERSION,
          }
        : preservedSummaryMeta;

  const skipTrackpoints =
    enrichedActivity.trackpoints === undefined ||
    (existingActivity !== undefined &&
      areTrackpointsUnchanged(existingActivity.trackpoints, enrichedActivity.trackpoints));

  const idx = state.activities.findIndex((a) => a.id === enrichedActivity.id);
  if (idx >= 0) {
    state.activities[idx] = enrichedActivity;
  } else {
    state.activities.unshift(enrichedActivity);
  }
  state.activities.sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  // Distance calibration invalidates GPS-derived PRs of this activity: drop & re-scan.
  let prRescan: ReturnType<typeof rescanActivityGpsPrs> | null = null;
  if (existingActivity !== undefined && needsPrRescan(state.prs, existingActivity, enrichedActivity)) {
    const enrichedForRescan: ActivityRecord =
      enrichedActivity.trackpoints !== undefined
        ? enrichedActivity
        : { ...enrichedActivity, trackpoints: await getActivityTrackpoints(enrichedActivity.id) };

    const linkedGpsPrs = state.prs.filter(
      (pr) => pr.activityId === enrichedActivity.id && pr.source === 'gps_auto',
    );
    let candidateActivities: ActivityRecord[] = [];
    if (linkedGpsPrs.length > 0) {
      const minAffectedMeters = Math.min(...linkedGpsPrs.map((pr) => pr.distanceMeters));
      const candidates = state.activities.filter(
        (a) =>
          a.id !== enrichedActivity.id &&
          a.distanceMeters >= minAffectedMeters &&
          (a.trackpointCount === undefined || a.trackpointCount >= 2),
      );
      const tracksMap = await getActivitiesTrackpointsMap(candidates.map((c) => c.id));
      candidateActivities = candidates.map((c) => ({
        ...c,
        trackpoints: tracksMap.get(c.id) ?? [],
      }));
    }
    prRescan = rescanActivityGpsPrs(
      state.prs,
      enrichedForRescan,
      candidateActivities,
      state.profile.fitnessVdot,
    );
  }
  const prsChanged = Boolean(prRescan && (prRescan.removedIds.length > 0 || prRescan.addedIds.length > 0));
  if (prRescan && prsChanged) {
    state.prs = prRescan.prs;
  }

  const recomputed = recomputeShoesAndFitness(state);

  if (isWeb) {
    if (!skipTrackpoints && enrichedActivity.trackpoints !== undefined) {
      await putWebTrackpoints(enrichedActivity.id, enrichedActivity.trackpoints);
    }
    writeWebStore(recomputed);
    if (enrichedActivity.plannedWorkoutId) {
      const owningIdx = recomputed.plans.findIndex((p) =>
        p.plan.weeks.some((w) => w.workouts.some((wo) => wo.id === enrichedActivity.plannedWorkoutId)),
      );
      if (owningIdx >= 0) {
        const updatedPlan = await updateWorkoutStatus(
          recomputed.plans[owningIdx]!.id,
          enrichedActivity.plannedWorkoutId,
          'completed',
          enrichedActivity.id,
        );
        if (updatedPlan) {
          recomputed.plans[owningIdx] = updatedPlan;
        }
      }
    }
    return { activity: enrichedActivity, state: stripStateTrackpoints(recomputed) };
  }

  const db = await getNativeDb();
  if (!skipTrackpoints) {
    invalidateTrackpointCache(enrichedActivity.id);
  }
  await db.withTransactionAsync(async () => {
    await upsertActivitySqlite(db, enrichedActivity, { skipTrackpoints });
    if (prsChanged) {
      await db.runAsync(
        `DELETE FROM personal_records WHERE activity_id = ? AND source = 'gps_auto'`,
        enrichedActivity.id,
      );
      for (const pr of recomputed.prs) {
        await upsertPrSqlite(db, pr);
      }
      for (const removedId of prRescan!.removedIds) {
        await recordSyncChangelogSqlite(db, 'personal_record', removedId, 'delete', { id: removedId });
      }
    }
    for (const shoe of recomputed.shoes) {
      await upsertShoeSqlite(db, shoe);
    }
    await replaceDailyFitnessSqlite(db, recomputed.dailyFitness);
    await recordSyncChangelogSqlite(db, 'activity', enrichedActivity.id, 'upsert', {
      id: enrichedActivity.id,
      distanceMeters: enrichedActivity.distanceMeters,
    });
  });

  if (!skipTrackpoints) {
    invalidateTrackpointCache(enrichedActivity.id);
  }

  if (enrichedActivity.plannedWorkoutId) {
    const owningIdx = recomputed.plans.findIndex((p) =>
      p.plan.weeks.some((w) => w.workouts.some((wo) => wo.id === enrichedActivity.plannedWorkoutId)),
    );
    if (owningIdx >= 0) {
      const updatedPlan = await updateWorkoutStatus(
        recomputed.plans[owningIdx]!.id,
        enrichedActivity.plannedWorkoutId,
        'completed',
        enrichedActivity.id,
      );
      if (updatedPlan) {
        recomputed.plans[owningIdx] = updatedPlan;
      }
    }
  }
  return { activity: enrichedActivity, state: stripStateTrackpoints(recomputed) };
}

export async function saveActivity(activity: ActivityRecord): Promise<ActivityRecord> {
  const { activity: saved } = await saveActivityWithState(activity);
  return saved;
}

export async function mergeActivitySensors(
  activityId: string,
  payload: SensorMergePayload,
): Promise<ActivityRecord | null> {
  await initDb();
  const state = await loadAppState();
  const existing = state.activities.find((a) => a.id === activityId);
  if (!existing) return null;

  const nextAvgHr = payload.avgHr ?? existing.avgHr;
  const nextComputedTrimp =
    payload.computedTrimp !== undefined && payload.computedTrimp > 0
      ? payload.computedTrimp
      : payload.avgHr !== undefined && payload.avgHr !== existing.avgHr
        ? undefined
        : existing.computedTrimp;

  const merged: ActivityRecord = {
    ...existing,
    hrSource: payload.hrSource,
    avgHr: nextAvgHr,
    maxHr: payload.maxHr ?? existing.maxHr,
    avgCadenceSpm: payload.avgCadenceSpm ?? existing.avgCadenceSpm,
    computedTrimp: nextComputedTrimp,
    laps: payload.laps ?? existing.laps,
    trackpoints: payload.trackpoints ?? existing.trackpoints,
    updatedAt: new Date().toISOString(),
  };

  return await saveActivity(merged);
}

export async function upsertPr(pr: PersonalRecord): Promise<PersonalRecord> {
  await initDb();
  if (isWeb) {
    const state = await loadAppState();
    const idx = state.prs.findIndex((item) => item.id === pr.id);
    if (idx >= 0) {
      state.prs[idx] = pr;
    } else {
      state.prs.unshift(pr);
    }
    const normalizedList = normalizePrAllTimeFlags(state.prs);
    const savedPr = normalizedList.find((item) => item.id === pr.id) ?? pr;
    state.prs = normalizedList;
    writeWebStore(state);
    return savedPr;
  }

  const db = await getNativeDb();
  const currentPrs = await loadPrsFromSqlite(db);
  const idx = currentPrs.findIndex((item) => item.id === pr.id);
  if (idx >= 0) {
    currentPrs[idx] = pr;
  } else {
    currentPrs.unshift(pr);
  }
  const normalizedList = normalizePrAllTimeFlags(currentPrs);
  const savedPr = normalizedList.find((item) => item.id === pr.id) ?? pr;

  await db.withTransactionAsync(async () => {
    for (const item of normalizedList) {
      await upsertPrSqlite(db, item);
    }
    await recordSyncChangelogSqlite(db, 'personal_record', savedPr.id, 'upsert', savedPr);
  });
  return savedPr;
}

export async function deletePr(prId: string): Promise<boolean> {
  await initDb();
  if (isWeb) {
    const state = await loadAppState();
    const exists = state.prs.some((item) => item.id === prId);
    if (!exists) return false;
    state.prs = normalizePrAllTimeFlags(state.prs.filter((item) => item.id !== prId));
    writeWebStore(state);
    return true;
  }

  const db = await getNativeDb();
  const currentPrs = await loadPrsFromSqlite(db);
  if (!currentPrs.some((item) => item.id === prId)) return false;

  const normalizedList = normalizePrAllTimeFlags(currentPrs.filter((item) => item.id !== prId));
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM personal_records WHERE id = ?', prId);
    for (const item of normalizedList) {
      await upsertPrSqlite(db, item);
    }
    await recordSyncChangelogSqlite(db, 'personal_record', prId, 'delete', { id: prId });
  });
  return true;
}

export async function saveShoe(shoe: ShoeRecord): Promise<ShoeRecord> {
  await initDb();
  const stampedShoe: ShoeRecord = {
    ...shoe,
    updatedAt: new Date().toISOString(),
  };

  if (isWeb) {
    const state = await loadAppState();
    const idx = state.shoes.findIndex((s) => s.id === stampedShoe.id);
    if (idx >= 0) {
      state.shoes[idx] = stampedShoe;
    } else {
      state.shoes.unshift(stampedShoe);
    }
    const recomputed = recomputeShoesAndFitness(state);
    const savedShoe = recomputed.shoes.find((s) => s.id === stampedShoe.id) ?? stampedShoe;
    writeWebStore(recomputed);
    return savedShoe;
  }

  const db = await getNativeDb();
  const shoeRows = await db.getAllAsync<ShoeRow>('SELECT * FROM shoes ORDER BY is_retired ASC, created_at DESC');
  const shoes = shoeRows.map(mapShoeRow);
  const idx = shoes.findIndex((s) => s.id === stampedShoe.id);
  if (idx >= 0) {
    shoes[idx] = stampedShoe;
  } else {
    shoes.unshift(stampedShoe);
  }
  const summaryActivities = await loadSummaryActivitiesFromSqlite(db);
  const reconciledShoes = reconcileShoesWithActivities(shoes, summaryActivities);
  const savedShoe = reconciledShoes.find((s) => s.id === stampedShoe.id) ?? stampedShoe;

  await upsertShoeSqlite(db, savedShoe);
  await recordSyncChangelogSqlite(db, 'shoe', savedShoe.id, 'upsert', savedShoe);
  return savedShoe;
}

export async function retireShoe(shoeId: string, isRetired = true): Promise<ShoeRecord | null> {
  await initDb();
  let existing: ShoeRecord | null = null;
  if (isWeb) {
    const state = await loadAppState();
    existing = state.shoes.find((s) => s.id === shoeId) ?? null;
  } else {
    const db = await getNativeDb();
    const row = await db.getFirstAsync<ShoeRow>('SELECT * FROM shoes WHERE id = ? LIMIT 1', shoeId);
    existing = row ? mapShoeRow(row) : null;
  }
  if (!existing) return null;

  const updated: ShoeRecord = {
    ...existing,
    isRetired,
    updatedAt: new Date().toISOString(),
  };
  return saveShoe(updated);
}

export async function saveAiProvider(provider: AiProviderConfig): Promise<AiProviderConfig> {
  await initDb();
  // Never persist raw API keys inside SQLite/localStorage state (handled by SecureStore in aiClient)
  const sanitized: AiProviderConfig = {
    ...provider,
    apiKey: undefined,
  };

  if (isWeb) {
    const state = await loadAppState();
    const providers = state.aiProviders.map((p) =>
      sanitized.isDefault ? { ...p, isDefault: false } : p,
    );
    const idx = providers.findIndex((p) => p.id === sanitized.id);
    if (idx >= 0) {
      providers[idx] = sanitized;
    } else {
      providers.push(sanitized);
    }
    state.aiProviders = providers;
    writeWebStore(state);
    return sanitized;
  }

  const db = await getNativeDb();
  await db.withTransactionAsync(async () => {
    await upsertAiProviderSqlite(db, sanitized);
  });
  return sanitized;
}

export async function deleteAiProvider(providerId: string): Promise<void> {
  await initDb();
  if (isWeb) {
    const state = await loadAppState();
    state.aiProviders = state.aiProviders.filter((p) => p.id !== providerId);
    writeWebStore(state);
    return;
  }
  const db = await getNativeDb();
  await db.runAsync('DELETE FROM ai_providers WHERE id = ?', providerId);
}

export async function saveProposal(proposal: AiProposal): Promise<AiProposal> {
  await initDb();
  if (isWeb) {
    const state = await loadAppState();
    const idx = state.proposals.findIndex((p) => p.id === proposal.id);
    if (idx >= 0) {
      state.proposals[idx] = proposal;
    } else {
      state.proposals.unshift(proposal);
    }
    writeWebStore(state);
    return proposal;
  }

  const db = await getNativeDb();
  await upsertProposalSqlite(db, proposal);
  return proposal;
}

export async function resolveProposal(
  proposalId: string,
  status: 'applied' | 'rejected' | 'reverted',
): Promise<AiProposal | null> {
  await initDb();
  let existing: AiProposal | null = null;
  if (isWeb) {
    const state = await loadAppState();
    existing = state.proposals.find((p) => p.id === proposalId) ?? null;
  } else {
    const db = await getNativeDb();
    const row = await db.getFirstAsync<ProposalRow>(
      'SELECT * FROM ai_proposals WHERE id = ? LIMIT 1',
      proposalId,
    );
    existing = row
      ? {
          id: row.id,
          origin: row.origin as AiProposal['origin'],
          proposalType: row.proposal_type as AiProposal['proposalType'],
          targetPlanId: row.target_plan_id ?? undefined,
          summary: row.summary,
          payloadJson: row.payload_json,
          status: row.status as AiProposal['status'],
          createdAt: row.created_at,
          resolvedAt: row.resolved_at ?? undefined,
        }
      : null;
  }
  if (!existing) return null;

  const resolved: AiProposal = {
    ...existing,
    status,
    resolvedAt: new Date().toISOString(),
  };

  await saveProposal(resolved);
  return resolved;
}

export async function resetToCleanState(
  options: CleanStateOptions = {},
): Promise<AppStateSnapshot> {
  await initDb();
  const clean = createCleanState(options);
  invalidateTrackpointCache();

  if (isWeb) {
    await clearWebTrackpoints();
    writeWebStore(clean);
    return cloneState(stripStateTrackpoints(clean));
  }

  const db = await getNativeDb();
  await persistFullStateToSqlite(db, clean);
  invalidateTrackpointCache();
  return clean;
}

export async function resetToSeedData(locale: Locale = 'en'): Promise<AppStateSnapshot> {
  await initDb();
  const seeded = createSeedState(new Date(), locale);
  invalidateTrackpointCache();

  if (isWeb) {
    await clearWebTrackpoints();
    const seedEntries = seeded.activities
      .filter((a) => a.trackpoints !== undefined && a.trackpoints.length > 0)
      .map((a) => ({ activityId: a.id, points: a.trackpoints! }));
    if (seedEntries.length > 0) {
      await putWebTrackpointsBulk(seedEntries);
    }
    const stampedSeed: AppStateSnapshot = {
      ...seeded,
      activities: seeded.activities.map((a) =>
        a.trackpoints !== undefined ? stampPreviewMetadata(a) : a,
      ),
    };
    writeWebStore(stampedSeed);
    return cloneState(stripStateTrackpoints(stampedSeed));
  }

  const db = await getNativeDb();
  await persistFullStateToSqlite(db, seeded);
  invalidateTrackpointCache();
  return seeded;
}

export async function deleteActivity(activityId: string): Promise<boolean> {
  await initDb();
  const state = await loadAppState();
  const exists = state.activities.some((a) => a.id === activityId);
  if (!exists) return false;

  const remaining = state.activities.filter((a) => a.id !== activityId);
  const nowIso = new Date().toISOString();
  const cleanedPlans = state.plans.map((sp) => {
    let changed = false;
    const nextWeeks = sp.plan.weeks.map((week) => ({
      ...week,
      workouts: week.workouts.map((wo) => {
        if (wo.linkedActivityId === activityId) {
          changed = true;
          const replacement = remaining
            .filter((a) => a.plannedWorkoutId === wo.id)
            .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
          if (replacement) {
            return { ...wo, linkedActivityId: replacement.id, status: 'completed' as WorkoutStatus };
          }
          return { ...wo, linkedActivityId: undefined, status: 'planned' as WorkoutStatus };
        }
        return wo;
      }),
    }));
    if (!changed) return sp;
    const nextPlan: OpenRunnerPlanV1 = { ...sp.plan, weeks: nextWeeks };
    return {
      ...sp,
      plan: nextPlan,
      rawSourceJson: JSON.stringify(nextPlan, null, 2),
      updatedAt: nowIso,
    };
  });

  const recomputed = recomputeShoesAndFitness({
    ...state,
    activities: remaining,
    plans: cleanedPlans,
  });

  if (isWeb) {
    await deleteWebTrackpoints(activityId);
    writeWebStore(recomputed);
    return true;
  }

  const ownedGpsPrs = state.prs.filter(
    (pr) => pr.activityId === activityId && pr.source === 'gps_auto',
  );
  const affectedCategories = Array.from(
    new Set(ownedGpsPrs.map((pr) => pr.distanceCategory)),
  );
  const ownedGpsPrIds = new Set(ownedGpsPrs.map((pr) => pr.id));
  const remainingPrs = ownedGpsPrs.length > 0
    ? state.prs.filter((pr) => !ownedGpsPrIds.has(pr.id))
    : state.prs;

  const db = await getNativeDb();
  invalidateTrackpointCache(activityId);
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM activities WHERE id = ?', activityId);
    if (ownedGpsPrs.length > 0) {
      const delPlaceholders = ownedGpsPrs.map(() => '?').join(', ');
      await db.runAsync(
        `DELETE FROM personal_records WHERE id IN (${delPlaceholders})`,
        ...ownedGpsPrs.map((pr) => pr.id),
      );
      for (const pr of ownedGpsPrs) {
        await recordSyncChangelogSqlite(db, 'personal_record', pr.id, 'delete', { id: pr.id });
      }

      const nextPrs = [...remainingPrs];
      const promotedPrs: PersonalRecord[] = [];
      const stamp = Date.now();
      for (let i = 0; i < affectedCategories.length; i += 1) {
        const category = affectedCategories[i]!;
        const bestEffort = await db.getFirstAsync<BestEffortRow>(
          `SELECT activity_id, distance_category, distance_meters, duration_sec,
                  avg_pace_sec_per_km, estimated_vdot, achieved_at
             FROM activity_best_efforts
            WHERE distance_category = ?
              AND activity_id != ?
            ORDER BY duration_sec ASC
            LIMIT 1`,
          category,
          activityId,
        );
        if (!bestEffort) continue;

        const fastestRemaining = nextPrs
          .filter((pr) => pr.distanceCategory === category)
          .sort((a, b) => a.durationSec - b.durationSec)[0];
        if (fastestRemaining && fastestRemaining.durationSec <= bestEffort.duration_sec) {
          continue;
        }
        const alreadyTracked = nextPrs.some(
          (pr) =>
            pr.distanceCategory === category &&
            pr.activityId === bestEffort.activity_id &&
            Math.abs(pr.durationSec - bestEffort.duration_sec) <= 2,
        );
        if (alreadyTracked) continue;

        const promoted: PersonalRecord = {
          id: `pr-promo-${bestEffort.activity_id}-${category}-${stamp}-${i}`,
          distanceCategory: category,
          distanceMeters: bestEffort.distance_meters,
          durationSec: bestEffort.duration_sec,
          avgPaceSecPerKm: bestEffort.avg_pace_sec_per_km,
          estimatedVdot: bestEffort.estimated_vdot,
          achievedAt: bestEffort.achieved_at,
          source: 'gps_auto',
          activityId: bestEffort.activity_id,
          isAllTimeBest: true,
        };
        nextPrs.unshift(promoted);
        promotedPrs.push(promoted);
      }

      const normalizedPrs = normalizePrAllTimeFlags(nextPrs);
      const affectedSet = new Set<DistanceCategory>(affectedCategories);
      for (const pr of normalizedPrs) {
        if (affectedSet.has(pr.distanceCategory)) {
          await upsertPrSqlite(db, pr);
        }
      }
      for (const promoted of promotedPrs) {
        await recordSyncChangelogSqlite(db, 'personal_record', promoted.id, 'upsert', promoted);
      }
    }
    for (const sp of cleanedPlans) {
      if (sp.updatedAt === nowIso) {
        await upsertPlanSqlite(db, sp);
      }
    }
    for (const shoe of recomputed.shoes) {
      await upsertShoeSqlite(db, shoe);
    }
    await replaceDailyFitnessSqlite(db, recomputed.dailyFitness);
    await recordSyncChangelogSqlite(db, 'activity', activityId, 'delete', { id: activityId });
  });
  invalidateTrackpointCache(activityId);
  return true;
}

export async function recalculateAllMetrics(
  options: RecalculateMetricsOptions = {},
): Promise<{ state: AppStateSnapshot; report: RecalculateMetricsReport }> {
  await initDb();
  const forceActivityLoad = options.forceActivityLoad ?? true;
  const shouldRecomputeFitness = options.recomputeFitnessCurve ?? true;
  const shouldRecomputeShoes = options.recomputeShoes ?? true;
  const shouldRescanPrs = options.rescanPrs ?? true;
  const shouldCalibrateVdot = Boolean(options.calibrateVdot);
  const current = await loadAppState({ includeTrackpoints: forceActivityLoad || shouldRescanPrs });

  const prevLatestFit = current.dailyFitness[current.dailyFitness.length - 1];
  const before = {
    vdot: current.profile.fitnessVdot,
    thresholdPaceSecPerKm: current.profile.thresholdPaceSecPerKm,
    ctl: prevLatestFit?.ctl ?? 0,
    atl: prevLatestFit?.atl ?? 0,
    tsb: prevLatestFit?.tsb ?? 0,
  };

  let nextProfile = current.profile;
  let calibratedVdot = false;
  if (shouldCalibrateVdot) {
    const forecast = estimateRealisticFitnessAndRaces({
      prs: current.prs,
      activities: current.activities,
      anchorVdot: current.profile.fitnessVdot,
      maxHr: current.profile.maxHr,
      dailyFitness: current.dailyFitness,
    });
    const rawTarget =
      typeof options.targetVdot === 'number' &&
      Number.isFinite(options.targetVdot) &&
      options.targetVdot >= 20 &&
      options.targetVdot <= 90
        ? options.targetVdot
        : forecast.effectiveVdot;
    const roundedTarget = Math.round(rawTarget * 10) / 10;
    nextProfile = {
      ...current.profile,
      fitnessVdot: roundedTarget,
      thresholdPaceSecPerKm: estimateThresholdPaceFromVdot(roundedTarget),
      updatedAt: new Date().toISOString(),
    };
    calibratedVdot = true;
  }

  let nextPrs = [...current.prs];
  let newPrsAdded = 0;
  if (shouldRescanPrs) {
    const bestByCat: Partial<Record<DistanceCategory, PersonalRecord>> = {};
    for (const pr of nextPrs) {
      const existing = bestByCat[pr.distanceCategory];
      if (!existing || pr.durationSec < existing.durationSec) {
        bestByCat[pr.distanceCategory] = pr;
      }
    }
    const sortedActs = [...current.activities].sort((a, b) =>
      a.startedAt.localeCompare(b.startedAt),
    );
    for (const act of sortedActs) {
      if (!act.trackpoints || act.trackpoints.length < 2) continue;
      const candidates = detectBestEfforts(act.trackpoints);
      if (candidates.length === 0) continue;
      const evalRes = evaluateNewPrs(candidates, bestByCat, nextProfile.fitnessVdot);
      for (const cand of evalRes.newPrs) {
        const duplicate = nextPrs.some(
          (p) =>
            p.distanceCategory === cand.distanceCategory &&
            p.activityId === act.id &&
            Math.abs(p.durationSec - Math.round(cand.durationSec)) <= 2,
        );
        if (duplicate) continue;
        const created: PersonalRecord = {
          id: `pr-recalc-${cand.distanceCategory}-${Date.now()}-${newPrsAdded}`,
          distanceCategory: cand.distanceCategory,
          distanceMeters: cand.distanceMeters,
          durationSec: Math.round(cand.durationSec),
          avgPaceSecPerKm: Math.round(cand.avgPaceSecPerKm),
          estimatedVdot: Math.round(cand.estimatedVdot * 10) / 10,
          achievedAt: act.startedAt,
          source: 'gps_auto',
          activityId: act.id,
          isAllTimeBest: true,
        };
        nextPrs.unshift(created);
        bestByCat[cand.distanceCategory] = created;
        newPrsAdded += 1;
      }
    }
    nextPrs = normalizePrAllTimeFlags(nextPrs);
  }

  const prevActMap = new Map(current.activities.map((a) => [a.id, a]));
  const workingState: AppStateSnapshot = {
    ...current,
    profile: nextProfile,
    prs: nextPrs,
  };
  const recomputed = recomputeShoesAndFitness(workingState, forceActivityLoad);

  const finalState: AppStateSnapshot = {
    ...recomputed,
    activities: forceActivityLoad ? recomputed.activities : current.activities,
    shoes: shouldRecomputeShoes ? recomputed.shoes : current.shoes,
    dailyFitness: shouldRecomputeFitness ? recomputed.dailyFitness : current.dailyFitness,
  };

  let updatedActivities = 0;
  const elevationUpdatedIds = new Set<string>();
  for (const act of finalState.activities) {
    const prev = prevActMap.get(act.id);
    const elevationOrTrackChanged = Boolean(
      prev &&
        (prev.elevationGainMeters !== act.elevationGainMeters ||
          prev.elevationLossMeters !== act.elevationLossMeters ||
          prev.laps !== act.laps ||
          prev.trackpoints !== act.trackpoints),
    );
    if (elevationOrTrackChanged) {
      elevationUpdatedIds.add(act.id);
    }
    if (
      !prev ||
      elevationOrTrackChanged ||
      prev.avgGapSecPerKm !== act.avgGapSecPerKm ||
      prev.computedRtss !== act.computedRtss ||
      prev.computedTrimp !== act.computedTrimp
    ) {
      updatedActivities += 1;
    }
  }

  if (isWeb) {
    if (forceActivityLoad && elevationUpdatedIds.size > 0) {
      await putWebTrackpointsBulk(
        finalState.activities
          .filter((a) => elevationUpdatedIds.has(a.id) && a.trackpoints !== undefined)
          .map((a) => ({ activityId: a.id, points: a.trackpoints! })),
      );
    }
    const stampedWebState: AppStateSnapshot = forceActivityLoad
      ? {
          ...finalState,
          activities: finalState.activities.map((a) =>
            a.trackpoints !== undefined ? stampPreviewMetadata(a) : a,
          ),
        }
      : finalState;
    writeWebStore(stampedWebState);
  } else {
    const db = await getNativeDb();
    if (forceActivityLoad && elevationUpdatedIds.size > 0) {
      invalidateTrackpointCache();
    }
    await db.withTransactionAsync(async () => {
      if (calibratedVdot) {
        await upsertProfileSqlite(db, finalState.profile);
      }
      if (forceActivityLoad) {
        for (const act of finalState.activities) {
          if (elevationUpdatedIds.has(act.id)) {
            await upsertActivitySqlite(db, stampPreviewMetadata(act));
          } else {
            const stamped = act.trackpoints !== undefined ? stampPreviewMetadata(act) : act;
            await db.runAsync(
              `UPDATE activities
                 SET avg_gap_sec_per_km = ?,
                     computed_rtss = ?,
                     computed_trimp = ?,
                     km_splits_json = COALESCE(?, km_splits_json),
                     trackpoints_hash = COALESCE(?, trackpoints_hash)
               WHERE id = ?`,
              stamped.avgGapSecPerKm ?? null,
              stamped.computedRtss ?? null,
              stamped.computedTrimp ?? null,
              stamped.kmSplits !== undefined ? JSON.stringify(stamped.kmSplits) : null,
              stamped.trackpointsHash ?? null,
              stamped.id,
            );
            if (stamped.trackpoints !== undefined) {
              await replaceActivityBestEffortsSqlite(db, stamped);
            }
          }
        }
      }
      if (shouldRecomputeShoes) {
        for (const shoe of finalState.shoes) {
          await upsertShoeSqlite(db, shoe);
        }
      }
      if (shouldRescanPrs && newPrsAdded > 0) {
        for (const pr of finalState.prs) {
          await upsertPrSqlite(db, pr);
        }
      }
      if (shouldRecomputeFitness) {
        await replaceDailyFitnessSqlite(db, finalState.dailyFitness);
      }
    });
    if (forceActivityLoad && elevationUpdatedIds.size > 0) {
      invalidateTrackpointCache();
    }
  }

  const afterLatestFit = finalState.dailyFitness[finalState.dailyFitness.length - 1];
  const report: RecalculateMetricsReport = {
    updatedActivities,
    recomputedShoes: shouldRecomputeShoes ? finalState.shoes.length : 0,
    fitnessDays: finalState.dailyFitness.length,
    newPrsAdded,
    calibratedVdot,
    before,
    after: {
      vdot: finalState.profile.fitnessVdot,
      thresholdPaceSecPerKm: finalState.profile.thresholdPaceSecPerKm,
      ctl: afterLatestFit?.ctl ?? 0,
      atl: afterLatestFit?.atl ?? 0,
      tsb: afterLatestFit?.tsb ?? 0,
    },
  };

  const returnedState = stripStateTrackpoints(finalState);
  return { state: returnedState, report };
}

export async function exportFullJsonBackup(): Promise<string> {
  const state = await loadAppState({ includeTrackpoints: true });
  const sanitizedState: AppStateSnapshot = {
    ...state,
    aiProviders: sanitizeAiProvidersForSync(state.aiProviders),
  };
  const backup: FullJsonBackup = {
    backupVersion: '1.0.0',
    app: 'openRunner',
    exportedAt: new Date().toISOString(),
    data: sanitizedState,
  };
  return JSON.stringify(backup, null, 2);
}

export async function importFullJsonBackup(jsonString: string): Promise<AppStateSnapshot> {
  await initDb();
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString);
  } catch (error) {
    throw new Error(`Invalid backup JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  const record = parsed as Partial<FullJsonBackup> & Partial<AppStateSnapshot>;
  const data = (record.data ?? record) as Partial<AppStateSnapshot>;

  if (!data || !data.profile || !Array.isArray(data.plans) || !Array.isArray(data.activities)) {
    throw new Error('Backup JSON is missing required openRunner fields (profile, plans, activities).');
  }

  const rawNormalized: AppStateSnapshot = recomputeShoesAndFitness({
    profile: data.profile,
    plans: data.plans,
    activities: data.activities,
    prs: normalizePrAllTimeFlags(Array.isArray(data.prs) ? data.prs : []),
    shoes: Array.isArray(data.shoes) ? data.shoes : [],
    dailyFitness: Array.isArray(data.dailyFitness) ? data.dailyFitness : [],
    aiProviders: sanitizeAiProvidersForSync(
      Array.isArray(data.aiProviders) ? data.aiProviders : [],
    ),
    proposals: Array.isArray(data.proposals) ? data.proposals : [],
  });
  const normalized: AppStateSnapshot = {
    ...rawNormalized,
    activities: rawNormalized.activities.map((a) =>
      a.trackpoints !== undefined
        ? stampPreviewMetadata(a)
        : a.trackpointCount === undefined
          ? {
              ...a,
              routePreview: [],
              trackpointCount: 0,
              analysisVersion: CURRENT_ANALYSIS_VERSION,
            }
          : a,
    ),
  };

  invalidateTrackpointCache();

  if (isWeb) {
    await clearWebTrackpoints();
    const tpEntries = normalized.activities
      .filter((a) => a.trackpoints !== undefined && a.trackpoints.length > 0)
      .map((a) => ({ activityId: a.id, points: a.trackpoints! }));
    if (tpEntries.length > 0) {
      await putWebTrackpointsBulk(tpEntries);
    }
    writeWebStore(normalized);
    return cloneState(stripStateTrackpoints(normalized));
  }

  const db = await getNativeDb();
  await persistFullStateToSqlite(db, normalized);
  invalidateTrackpointCache();
  return stripStateTrackpoints(normalized);
}
