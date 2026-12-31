import { Platform } from 'react-native';
import { File as ExpoFile, Paths } from 'expo-file-system';
import type * as SQLite from 'expo-sqlite';
import {
  computeActivityAverageGap,
  computeFitnessCurve,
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

let initialized = false;
let webMemoryCache: AppStateSnapshot | null = null;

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
  webMemoryCache = cloneState(state);
  if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      globalThis.localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(webMemoryCache));
    } catch {
      // If quota is exceeded due to large trackpoint arrays, keep in-memory cache intact
    }
  }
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
  const activities = state.activities.map((act) =>
    enrichActivityDerivedMetrics(act, state.profile, forceActivityLoad),
  );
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

function normalizePrAllTimeFlags(prs: PersonalRecord[]): PersonalRecord[] {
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

async function upsertActivitySqlite(
  db: SQLite.SQLiteDatabase,
  activity: ActivityRecord,
  options?: { skipTrackpoints?: boolean },
): Promise<void> {
  await db.runAsync(
    `INSERT INTO activities (
      id, planned_workout_id, shoe_id, source, hr_source, external_id, title,
      started_at, ended_at, elapsed_sec, moving_sec, distance_meters,
      avg_pace_sec_per_km, avg_gap_sec_per_km, elevation_gain_meters, elevation_loss_meters,
      avg_hr, max_hr, avg_cadence_spm, rpe, computed_rtss, computed_trimp,
      laps_json, notes, updated_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    activity.updatedAt ?? null,
    activity.startedAt,
  );

  if (activity.trackpoints && !options?.skipTrackpoints) {
    await db.runAsync('DELETE FROM activity_trackpoints WHERE activity_id = ?', activity.id);
    const pts = activity.trackpoints;
    for (let start = 0; start < pts.length; start += TRACKPOINT_BATCH_SIZE) {
      const slice = pts.slice(start, start + TRACKPOINT_BATCH_SIZE);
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

async function migrateActivityColumns(db: NativeSqliteDb): Promise<void> {
  try {
    const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(activities)');
    const existing = new Set(columns.map((c) => c.name));
    if (!existing.has('updated_at')) {
      try {
        await db.execAsync('ALTER TABLE activities ADD COLUMN updated_at TEXT;');
      } catch {
        // Column may already exist on upgraded database
      }
    }
  } catch {
    try {
      await db.execAsync('ALTER TABLE activities ADD COLUMN updated_at TEXT;');
    } catch {
      // Ignore duplicate column errors
    }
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

async function loadStateFromSqlite(db: SQLite.SQLiteDatabase): Promise<AppStateSnapshot> {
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
  const workoutRowById = new Map<string, WorkoutRow>();
  for (const w of workoutRows) {
    workoutRowById.set(`${w.plan_id}::${w.id}`, w);
  }

  const plans: StoredTrainingPlan[] = [];
  for (const row of planRows) {
    const parsedPlan = safeJsonParse<OpenRunnerPlanV1 | null>(row.raw_source_json, null);
    if (!parsedPlan) continue;
    // Sync runtime mutations from relational table (in case Kotlin AppFunctions updated a row!)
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
            workout.alternative = safeJsonParse<WorkoutVariant>(dbWorkout.variant_b_json, workout.alternative as WorkoutVariant);
          }
        }
      }
    }
    plans.push({
      id: row.id,
      status: row.status as StoredTrainingPlan['status'],
      plan: parsedPlan,
      rawSourceJson: row.raw_source_json,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  // Load activities + trackpoints
  const activityRows = await db.getAllAsync<ActivityRow>('SELECT * FROM activities ORDER BY started_at DESC');
  const tpRows = await db.getAllAsync<TrackPointRow>(
    'SELECT * FROM activity_trackpoints ORDER BY activity_id, seq ASC',
  );
  const tpByActivity = new Map<string, TrackPoint[]>();
  for (const tp of tpRows) {
    const list = tpByActivity.get(tp.activity_id) ?? [];
    list.push({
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
    });
    tpByActivity.set(tp.activity_id, list);
  }

  const activities: ActivityRecord[] = activityRows.map((row) => ({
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
    trackpoints: tpByActivity.get(row.id) ?? [],
    notes: row.notes ?? undefined,
    updatedAt: row.updated_at ?? undefined,
  }));

  const prRows = await db.getAllAsync<PrRow>('SELECT * FROM personal_records ORDER BY achieved_at DESC');
  const prs: PersonalRecord[] = prRows.map((row) => ({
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
  }));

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

  // Backfill derived GAP / rTSS / TRIMP, heal corrupted elevation & recompute CTL/ATL/TSB automatically
  const needsBackfill = activities.some(
    (a) =>
      (a.computedRtss === undefined && a.avgPaceSecPerKm > 0 && (a.movingSec > 0 || a.elapsedSec > 0)) ||
      (a.computedTrimp === undefined && a.avgHr !== undefined && a.avgHr > 0) ||
      (a.avgGapSecPerKm === undefined && (a.trackpoints?.length ?? 0) >= 2) ||
      sanitizeActivityElevation(a).changed,
  );
  if (!needsBackfill) {
    return baseState;
  }
  const prevActMap = new Map(activities.map((a) => [a.id, a]));
  const enriched = recomputeShoesAndFitness(baseState);
  await db.withTransactionAsync(async () => {
    for (const act of enriched.activities) {
      const prev = prevActMap.get(act.id);
      if (prev !== act) {
        await upsertActivitySqlite(db, act);
      }
    }
    await replaceDailyFitnessSqlite(db, enriched.dailyFitness);
  });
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
    }
    initialized = true;
    return;
  }

  const db = await getNativeDb();
  await migrateShoeColumns(db);
  await migrateActivityColumns(db);
  const countRow = await db.getFirstAsync<{ count: number }>(
    'SELECT COUNT(*) as count FROM athlete_profiles',
  );
  if (!countRow || countRow.count === 0) {
    const clean = createCleanState();
    await persistFullStateToSqlite(db, clean);
  }
  initialized = true;
}

export async function loadAppState(): Promise<AppStateSnapshot> {
  await initDb();
  if (isWeb) {
    const existing = readWebStore();
    if (existing) {
      const reconciledShoes = reconcileShoesWithActivities(existing.shoes, existing.activities);
      const shoeStale = reconciledShoes.some(
        (s, idx) => s.loggedDistanceMeters !== existing.shoes[idx]?.loggedDistanceMeters,
      );
      const needsBackfill = existing.activities.some(
        (a) =>
          (a.computedRtss === undefined && a.avgPaceSecPerKm > 0 && (a.movingSec > 0 || a.elapsedSec > 0)) ||
          (a.computedTrimp === undefined && a.avgHr !== undefined && a.avgHr > 0) ||
          (a.avgGapSecPerKm === undefined && (a.trackpoints?.length ?? 0) >= 2) ||
          sanitizeActivityElevation(a).changed,
      );
      if (needsBackfill) {
        const enriched = recomputeShoesAndFitness(existing);
        writeWebStore(enriched);
        return cloneState(enriched);
      }
      if (shoeStale) {
        const reconciled = { ...existing, shoes: reconciledShoes };
        writeWebStore(reconciled);
        return cloneState(reconciled);
      }
      return existing;
    }
    const clean = createCleanState();
    writeWebStore(clean);
    return cloneState(clean);
  }
  const db = await getNativeDb();
  return loadStateFromSqlite(db);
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
  const state = await loadAppState();
  const targetPlan = state.plans.find((p) => p.id === planId);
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
  const state = await loadAppState();
  const targetPlan = state.plans.find((p) => p.id === planId);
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
  const existingActivity = state.activities.find((a) => a.id === activity.id);
  const stampedActivity: ActivityRecord = {
    ...activity,
    updatedAt: activity.updatedAt ?? new Date().toISOString(),
  };
  const enrichedActivity = enrichActivityDerivedMetrics(stampedActivity, state.profile);
  const skipTrackpoints =
    existingActivity !== undefined &&
    areTrackpointsUnchanged(existingActivity.trackpoints, enrichedActivity.trackpoints);

  const idx = state.activities.findIndex((a) => a.id === enrichedActivity.id);
  if (idx >= 0) {
    state.activities[idx] = enrichedActivity;
  } else {
    state.activities.unshift(enrichedActivity);
  }
  state.activities.sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  const recomputed = recomputeShoesAndFitness(state);

  if (isWeb) {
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
    return { activity: enrichedActivity, state: recomputed };
  }

  const db = await getNativeDb();
  await db.withTransactionAsync(async () => {
    await upsertActivitySqlite(db, enrichedActivity, { skipTrackpoints });
    for (const shoe of recomputed.shoes) {
      await upsertShoeSqlite(db, shoe);
    }
    await replaceDailyFitnessSqlite(db, recomputed.dailyFitness);
    await recordSyncChangelogSqlite(db, 'activity', enrichedActivity.id, 'upsert', {
      id: enrichedActivity.id,
      distanceMeters: enrichedActivity.distanceMeters,
    });
  });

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
  return { activity: enrichedActivity, state: recomputed };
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
  const state = await loadAppState();
  const idx = state.prs.findIndex((item) => item.id === pr.id);
  if (idx >= 0) {
    state.prs[idx] = pr;
  } else {
    state.prs.unshift(pr);
  }
  const normalizedList = normalizePrAllTimeFlags(state.prs);
  const savedPr = normalizedList.find((item) => item.id === pr.id) ?? pr;

  if (isWeb) {
    state.prs = normalizedList;
    writeWebStore(state);
    return savedPr;
  }

  const db = await getNativeDb();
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
  const state = await loadAppState();
  const exists = state.prs.some((item) => item.id === prId);
  if (!exists) return false;

  const remaining = state.prs.filter((item) => item.id !== prId);
  const normalizedList = normalizePrAllTimeFlags(remaining);

  if (isWeb) {
    state.prs = normalizedList;
    writeWebStore(state);
    return true;
  }

  const db = await getNativeDb();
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
  const state = await loadAppState();
  const idx = state.shoes.findIndex((s) => s.id === stampedShoe.id);
  if (idx >= 0) {
    state.shoes[idx] = stampedShoe;
  } else {
    state.shoes.unshift(stampedShoe);
  }
  const recomputed = recomputeShoesAndFitness(state);
  const savedShoe = recomputed.shoes.find((s) => s.id === stampedShoe.id) ?? stampedShoe;

  if (isWeb) {
    writeWebStore(recomputed);
    return savedShoe;
  }

  const db = await getNativeDb();
  await upsertShoeSqlite(db, savedShoe);
  await recordSyncChangelogSqlite(db, 'shoe', savedShoe.id, 'upsert', savedShoe);
  return savedShoe;
}

export async function retireShoe(shoeId: string, isRetired = true): Promise<ShoeRecord | null> {
  await initDb();
  const state = await loadAppState();
  const existing = state.shoes.find((s) => s.id === shoeId);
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
  const state = await loadAppState();
  const existing = state.proposals.find((p) => p.id === proposalId);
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

  if (isWeb) {
    writeWebStore(clean);
    return cloneState(clean);
  }

  const db = await getNativeDb();
  await persistFullStateToSqlite(db, clean);
  return clean;
}

export async function resetToSeedData(locale: Locale = 'en'): Promise<AppStateSnapshot> {
  await initDb();
  const seeded = createSeedState(new Date(), locale);

  if (isWeb) {
    writeWebStore(seeded);
    return cloneState(seeded);
  }

  const db = await getNativeDb();
  await persistFullStateToSqlite(db, seeded);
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
    writeWebStore(recomputed);
    return true;
  }

  const db = await getNativeDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM activities WHERE id = ?', activityId);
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
  return true;
}

export async function recalculateAllMetrics(
  options: RecalculateMetricsOptions = {},
): Promise<{ state: AppStateSnapshot; report: RecalculateMetricsReport }> {
  await initDb();
  const current = await loadAppState();
  const forceActivityLoad = options.forceActivityLoad ?? true;
  const shouldRecomputeFitness = options.recomputeFitnessCurve ?? true;
  const shouldRecomputeShoes = options.recomputeShoes ?? true;
  const shouldRescanPrs = options.rescanPrs ?? true;
  const shouldCalibrateVdot = Boolean(options.calibrateVdot);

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
    writeWebStore(finalState);
  } else {
    const db = await getNativeDb();
    await db.withTransactionAsync(async () => {
      if (calibratedVdot) {
        await upsertProfileSqlite(db, finalState.profile);
      }
      if (forceActivityLoad) {
        for (const act of finalState.activities) {
          if (elevationUpdatedIds.has(act.id)) {
            await upsertActivitySqlite(db, act);
          } else {
            await db.runAsync(
              `UPDATE activities SET avg_gap_sec_per_km = ?, computed_rtss = ?, computed_trimp = ? WHERE id = ?`,
              act.avgGapSecPerKm ?? null,
              act.computedRtss ?? null,
              act.computedTrimp ?? null,
              act.id,
            );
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

  return { state: cloneState(finalState), report };
}

export async function exportFullJsonBackup(): Promise<string> {
  const state = await loadAppState();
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

  const normalized: AppStateSnapshot = recomputeShoesAndFitness({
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

  if (isWeb) {
    writeWebStore(normalized);
    return cloneState(normalized);
  }

  const db = await getNativeDb();
  await persistFullStateToSqlite(db, normalized);
  return normalized;
}
