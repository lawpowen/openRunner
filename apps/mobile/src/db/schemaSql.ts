/**
 * Local SQLite WAL schema matching docs/architecture_design.md (Section 7).
 * Shared as the single source of truth between Expo (expo-sqlite) and
 * native OS AI bridges (e.g. Android Kotlin androidx.appfunctions).
 */

export const DB_NAME = 'openrunner.db';
export const SCHEMA_VERSION = 1;

export const TABLE_NAMES = [
  'athlete_profiles',
  'personal_records',
  'training_plans',
  'plan_phases',
  'plan_weeks',
  'planned_workouts',
  'shoes',
  'activities',
  'activity_trackpoints',
  'activity_best_efforts',
  'daily_fitness_metrics',
  'ai_providers',
  'ai_proposals',
  'sync_changelog',
] as const;

export type TableName = (typeof TABLE_NAMES)[number];

export const PRAGMA_WAL_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
`;

export const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. Athlete Profile & Active Fitness Anchor
CREATE TABLE IF NOT EXISTS athlete_profiles (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  unit_system TEXT NOT NULL DEFAULT 'metric',
  locale TEXT NOT NULL DEFAULT 'en',
  fitness_vdot REAL,
  threshold_pace_sec_per_km INTEGER,
  max_hr INTEGER,
  resting_hr INTEGER,
  gender TEXT,
  birth_year INTEGER,
  height_cm REAL,
  weight_kg REAL,
  bio TEXT,
  coach_memory_json TEXT,
  custom_pace_zones_json TEXT,
  allow_os_ai_direct_write INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- 7. Running Shoes / Gear Mileage Tracker (created before activities for FK order)
CREATE TABLE IF NOT EXISTS shoes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  brand TEXT,
  initial_distance_meters REAL NOT NULL DEFAULT 0,
  logged_distance_meters REAL NOT NULL DEFAULT 0,
  max_distance_meters REAL NOT NULL DEFAULT 600000,
  default_for_types_json TEXT,
  is_retired INTEGER NOT NULL DEFAULT 0,
  mileage_baseline_date TEXT,
  mileage_baseline_runs INTEGER,
  mileage_locked INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT,
  created_at TEXT NOT NULL
);

-- 8. Recorded & Imported Running Activities
CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  planned_workout_id TEXT,
  shoe_id TEXT,
  source TEXT NOT NULL,
  hr_source TEXT,
  external_id TEXT,
  title TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  elapsed_sec INTEGER NOT NULL,
  moving_sec INTEGER NOT NULL,
  distance_meters REAL NOT NULL,
  avg_pace_sec_per_km INTEGER NOT NULL,
  avg_gap_sec_per_km INTEGER,
  elevation_gain_meters REAL DEFAULT 0,
  elevation_loss_meters REAL DEFAULT 0,
  avg_hr INTEGER,
  max_hr INTEGER,
  avg_cadence_spm INTEGER,
  rpe INTEGER,
  computed_rtss REAL,
  computed_trimp REAL,
  laps_json TEXT,
  notes TEXT,
  field_updated_at_json TEXT,
  route_preview_json TEXT,
  trackpoint_count INTEGER,
  analysis_version INTEGER,
  km_splits_json TEXT,
  trackpoints_hash TEXT,
  updated_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (shoe_id) REFERENCES shoes(id) ON DELETE SET NULL
);

-- 2. Personal Records Wall (5K / 10K / HM / FM)
CREATE TABLE IF NOT EXISTS personal_records (
  id TEXT PRIMARY KEY,
  distance_category TEXT NOT NULL,
  distance_meters REAL NOT NULL,
  duration_sec INTEGER NOT NULL,
  avg_pace_sec_per_km INTEGER NOT NULL,
  estimated_vdot REAL NOT NULL,
  achieved_at TEXT NOT NULL,
  source TEXT NOT NULL,
  activity_id TEXT,
  race_name TEXT,
  is_all_time_best INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE SET NULL
);

-- 3. Training Plans (Periodized Root)
CREATE TABLE IF NOT EXISTS training_plans (
  id TEXT PRIMARY KEY,
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  title TEXT NOT NULL,
  goal_race_name TEXT,
  goal_race_date TEXT,
  goal_distance_meters REAL,
  goal_time_sec INTEGER,
  start_date TEXT NOT NULL,
  pace_policy TEXT NOT NULL DEFAULT 'dynamic',
  locked_vdot REAL,
  status TEXT NOT NULL DEFAULT 'active',
  raw_source_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 4. Periodization Phases (Base / Build / Peak / Taper / Recovery)
CREATE TABLE IF NOT EXISTS plan_phases (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  phase_index INTEGER NOT NULL,
  name TEXT NOT NULL,
  phase_type TEXT NOT NULL,
  start_week INTEGER NOT NULL,
  end_week INTEGER NOT NULL,
  focus_notes TEXT,
  FOREIGN KEY (plan_id) REFERENCES training_plans(id) ON DELETE CASCADE
);

-- 5. Weekly Containers (Mileage Caps & Training Load Targets)
CREATE TABLE IF NOT EXISTS plan_weeks (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  phase_id TEXT,
  week_number INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  target_distance_meters REAL,
  max_distance_meters REAL,
  target_tss REAL,
  notes TEXT,
  FOREIGN KEY (plan_id) REFERENCES training_plans(id) ON DELETE CASCADE,
  FOREIGN KEY (phase_id) REFERENCES plan_phases(id) ON DELETE SET NULL
);

-- 6. Planned Workouts (With A/B Variant & Structured Steps JSON)
CREATE TABLE IF NOT EXISTS planned_workouts (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  week_id TEXT NOT NULL,
  day_of_week INTEGER NOT NULL DEFAULT 1,
  scheduled_date TEXT NOT NULL,
  active_variant TEXT NOT NULL DEFAULT 'A',
  title TEXT NOT NULL,
  workout_type TEXT NOT NULL,
  estimated_distance_meters REAL,
  estimated_duration_sec INTEGER,
  estimated_tss REAL,
  variant_a_json TEXT NOT NULL,
  variant_b_json TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  linked_activity_id TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (plan_id) REFERENCES training_plans(id) ON DELETE CASCADE,
  FOREIGN KEY (week_id) REFERENCES plan_weeks(id) ON DELETE CASCADE,
  FOREIGN KEY (linked_activity_id) REFERENCES activities(id) ON DELETE SET NULL
);

-- 9. High-Frequency GPS & Sensor Trackpoints
CREATE TABLE IF NOT EXISTS activity_trackpoints (
  activity_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  lat REAL,
  lon REAL,
  elevation_m REAL,
  accuracy_m REAL,
  cum_distance_m REAL NOT NULL,
  is_paused INTEGER NOT NULL DEFAULT 0,
  smoothed_pace_sec_per_km INTEGER,
  gap_sec_per_km INTEGER,
  hr_bpm INTEGER,
  cadence_spm INTEGER,
  step_index INTEGER,
  PRIMARY KEY (activity_id, seq),
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE
);

-- 9b. Precomputed Best Efforts per Activity (Indexed for O(1) PR Promotion on Delete)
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

-- 10. Daily Fitness / Fatigue / Form Cache (CTL / ATL / TSB)
CREATE TABLE IF NOT EXISTS daily_fitness_metrics (
  date TEXT PRIMARY KEY,
  total_distance_meters REAL NOT NULL DEFAULT 0,
  daily_load REAL NOT NULL DEFAULT 0,
  ctl REAL NOT NULL DEFAULT 0,
  atl REAL NOT NULL DEFAULT 0,
  tsb REAL NOT NULL DEFAULT 0
);

-- 11. BYO AI Provider Configurations
CREATE TABLE IF NOT EXISTS ai_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider_type TEXT NOT NULL,
  base_url TEXT NOT NULL,
  model_id TEXT NOT NULL,
  api_key_ref TEXT,
  custom_headers_json TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- 12. Pending & Applied AI Proposals (In-App Chat + Android Gemini AppFunctions)
CREATE TABLE IF NOT EXISTS ai_proposals (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  proposal_type TEXT NOT NULL,
  target_plan_id TEXT,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

-- 13. Sync Changelog (Phase 1.5 Optional Self-Hosted Sync Server)
CREATE TABLE IF NOT EXISTS sync_changelog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload_json TEXT,
  updated_at TEXT NOT NULL,
  synced_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_planned_workouts_plan_date
  ON planned_workouts (plan_id, scheduled_date);

CREATE INDEX IF NOT EXISTS idx_activities_started_at
  ON activities (started_at DESC);

CREATE INDEX IF NOT EXISTS idx_activities_shoe_id
  ON activities (shoe_id);

CREATE INDEX IF NOT EXISTS idx_tp_activity_seq
  ON activity_trackpoints (activity_id, seq);

CREATE INDEX IF NOT EXISTS idx_best_efforts_rank
  ON activity_best_efforts (distance_category, duration_sec ASC);

CREATE INDEX IF NOT EXISTS idx_personal_records_category
  ON personal_records (distance_category, is_all_time_best);

CREATE INDEX IF NOT EXISTS idx_ai_proposals_status
  ON ai_proposals (status, created_at DESC);
`;

export const CLEAR_ALL_TABLES_SQL = `
DELETE FROM sync_changelog;
DELETE FROM ai_proposals;
DELETE FROM ai_providers;
DELETE FROM daily_fitness_metrics;
DELETE FROM activity_best_efforts;
DELETE FROM activity_trackpoints;
DELETE FROM planned_workouts;
DELETE FROM plan_weeks;
DELETE FROM plan_phases;
DELETE FROM training_plans;
DELETE FROM personal_records;
DELETE FROM activities;
DELETE FROM shoes;
DELETE FROM athlete_profiles;
`;
