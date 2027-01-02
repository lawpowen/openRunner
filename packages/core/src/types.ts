/**
 * Canonical shared domain types for @openrunner/core and @openrunner/mobile.
 * All internal units are metric/SI: meters, seconds, seconds per kilometer.
 */

export type UnitSystem = 'metric' | 'imperial';
export type Locale = 'en' | 'zh-CN';

export type PaceZone = 'RECOVERY' | 'E' | 'M' | 'T' | 'I' | 'R' | 'FREE';
export type HrZone = 'Z1' | 'Z2' | 'Z3' | 'Z4' | 'Z5';

export type PhaseType = 'base' | 'build' | 'peak' | 'taper' | 'recovery';
export type PaceSystem = 'vdot' | 'threshold_pct' | 'custom';
export type PacePolicy = 'dynamic' | 'locked';
export type SurfaceType = 'road' | 'track' | 'trail' | 'treadmill' | 'any';

export type WorkoutType =
  | 'easy'
  | 'recovery'
  | 'long'
  | 'tempo'
  | 'threshold'
  | 'interval'
  | 'repetition'
  | 'fartlek'
  | 'progression'
  | 'marathon_pace'
  | 'strides'
  | 'race'
  | 'cross_training'
  | 'rest';

export type StepRole = 'warmup' | 'work' | 'recovery' | 'rest' | 'cooldown' | 'strides';
export type WorkoutStatus = 'planned' | 'completed' | 'skipped' | 'modified';
export type VariantChoice = 'A' | 'B';

export interface StepTarget {
  paceZone?: PaceZone;
  /** [fastestSecPerKm, slowestSecPerKm], overrides paceZone when present */
  paceRangeSecPerKm?: [number, number];
  hrZone?: HrZone;
  hrBpmRange?: [number, number];
  rpeRange?: [number, number];
}

export type StepDuration =
  | { kind: 'distance'; meters: number }
  | { kind: 'time'; seconds: number }
  | { kind: 'lap_button' };

export interface AtomicStep {
  kind: 'step';
  role: StepRole;
  label?: string;
  duration: StepDuration;
  target?: StepTarget;
  audioCue?: string;
}

export interface RepeatBlock {
  kind: 'repeat';
  label?: string;
  repeats: number;
  steps: WorkoutStepNode[];
}

export type WorkoutStepNode = AtomicStep | RepeatBlock;

export interface WorkoutVariant {
  title: string;
  summary?: string;
  surface?: SurfaceType;
  estimatedDistanceMeters?: number;
  estimatedDurationSec?: number;
  /** Optional shoe model name recommended specifically for this variant (overrides workout.recommendedShoe) */
  recommendedShoe?: string;
  steps: WorkoutStepNode[];
}

export interface PlannedWorkout {
  id: string;
  /** ISO weekday: 1=Monday .. 7=Sunday */
  dayOfWeek: number;
  /** YYYY-MM-DD (optional in input JSON; computed from startDate + weekNumber + dayOfWeek) */
  date?: string;
  type: WorkoutType;
  estimatedTss?: number;
  /** Optional shoe model name recommended for this session (auto-created on import if missing) */
  recommendedShoe?: string;
  primary: WorkoutVariant;
  alternative?: WorkoutVariant;
  /** Runtime execution state (managed by app, optional in raw plan JSON) */
  activeVariant?: VariantChoice;
  status?: WorkoutStatus;
  linkedActivityId?: string;
}

export interface PlanShoeSpec {
  name: string;
  brand?: string;
  /** Already logged mileage before importing this plan (meters) */
  initialDistanceMeters?: number;
  /** Retirement alert limit in meters (defaults to 600000 = 600 km if omitted) */
  maxDistanceMeters?: number;
  /** Workout types this shoe is automatically assigned to when a workout has no explicit recommendedShoe */
  defaultForTypes?: WorkoutType[];
}

export interface PlanPhase {
  id: string;
  name: string;
  type: PhaseType;
  startWeek: number;
  endWeek: number;
  focus?: string;
}

export interface PlanWeek {
  weekNumber: number;
  phaseId: string;
  targetDistanceMeters?: number;
  maxDistanceMeters?: number;
  targetTss?: number;
  notes?: string;
  workouts: PlannedWorkout[];
}

export interface GoalRace {
  name?: string;
  date?: string;
  distanceMeters?: number;
  targetTimeSec?: number;
}

export interface PlanMeta {
  title: string;
  description?: string;
  author?: string;
  startDate: string; // YYYY-MM-DD
  goalRace?: GoalRace;
  paceSystem?: PaceSystem;
  pacePolicy?: PacePolicy;
  referenceVdot?: number;
  tags?: string[];
}

export interface OpenRunnerPlanV1 {
  schemaVersion: '1.0.0';
  meta: PlanMeta;
  /** Optional shoe rotation roster with current mileage & workout-type defaults (missing shoes auto-created on import) */
  shoes?: PlanShoeSpec[];
  phases: PlanPhase[];
  weeks: PlanWeek[];
}

export type PatchOperation =
  | { op: 'reschedule'; workoutId: string; newDate: string }
  | { op: 'swap_variant'; workoutId: string; variant: VariantChoice }
  | { op: 'scale_week_volume'; weekNumber: number; scaleFactor: number }
  | { op: 'replace_workout'; workoutId: string; replacement: PlannedWorkout }
  | { op: 'set_status'; workoutId: string; status: 'planned' | 'skipped' | 'completed' | 'modified' };

export interface OpenRunnerPatchV1 {
  schemaVersion: '1.0.0';
  planId: string;
  rationale: string;
  operations: PatchOperation[];
}

export interface PlanDiffItem {
  op: PatchOperation['op'];
  targetId: string;
  description: string;
  beforeSummary: string;
  afterSummary: string;
}

/** [fastestSecPerKm, slowestSecPerKm] */
export type PaceRangeSecPerKm = [number, number];

export interface PaceZoneTable {
  vdot: number;
  thresholdPaceSecPerKm: number;
  zones: Record<Exclude<PaceZone, 'FREE'>, PaceRangeSecPerKm>;
}

export interface ExpandedStep {
  index: number;
  role: StepRole;
  label: string;
  repeatContext?: {
    iteration: number;
    totalRepeats: number;
    blockLabel?: string;
  };
  duration: StepDuration;
  target?: StepTarget;
  resolvedPaceRangeSecPerKm?: PaceRangeSecPerKm;
  paceSource: 'override' | 'zone' | 'none';
  estimatedDistanceMeters: number;
  estimatedDurationSec: number;
  audioCue?: string;
}

export interface ExpandedWorkout {
  workoutId: string;
  variant: VariantChoice;
  title: string;
  type: WorkoutType;
  steps: ExpandedStep[];
  totalEstimatedDistanceMeters: number;
  totalEstimatedDurationSec: number;
  estimatedTss: number;
}

export type DistanceCategory = '5K' | '10K' | 'HM' | 'FM';

export interface PersonalRecord {
  id: string;
  distanceCategory: DistanceCategory;
  distanceMeters: number;
  durationSec: number;
  avgPaceSecPerKm: number;
  estimatedVdot: number;
  achievedAt: string;
  source: 'gps_auto' | 'manual_race' | 'manual_training' | 'imported_gpx';
  activityId?: string;
  raceName?: string;
  isAllTimeBest: boolean;
}

export interface BestEffortCandidate {
  distanceCategory: DistanceCategory;
  distanceMeters: number;
  durationSec: number;
  avgPaceSecPerKm: number;
  estimatedVdot: number;
  startSeq: number;
  endSeq: number;
  startTimestampMs: number;
  endTimestampMs: number;
}

/**
 * Compact coordinate point strictly for L0 thumbnail route rendering (feed cards, calendar, etc.).
 * NEVER use for distance, PR, split, lap, elevation, or GAP math.
 */
export interface RoutePreviewPoint {
  lat: number;
  lon: number;
}

export interface TrackPoint {
  seq: number;
  timestampMs: number;
  lat?: number;
  lon?: number;
  elevationM?: number;
  accuracyM?: number;
  cumDistanceM: number;
  isPaused?: boolean;
  smoothedPaceSecPerKm?: number;
  gapSecPerKm?: number;
  hrBpm?: number;
  cadenceSpm?: number;
  stepIndex?: number;
}

export interface LapSplit {
  lapIndex: number;
  label: string;
  stepIndex?: number;
  /** Optional wall/monotonic start timestamp (ms) for exact RTS boundary distance slicing */
  startedAtMs?: number;
  /** Optional wall/monotonic end timestamp (ms) for exact RTS boundary distance slicing */
  endedAtMs?: number;
  distanceMeters: number;
  elapsedSec: number;
  movingSec: number;
  avgPaceSecPerKm: number;
  avgGapSecPerKm?: number;
  avgHr?: number;
  maxHr?: number;
  avgCadenceSpm?: number;
}

export type ActivitySource =
  | 'phone_gps'
  | 'treadmill'
  | 'manual'
  | 'gpx_import'
  | 'fit_import'
  | 'tcx_import'
  | 'strava_archive'
  | 'healthkit'
  | 'health_connect';

export type HrMergeSource =
  | 'ble_hr'
  | 'health_connect_merge'
  | 'healthkit_merge'
  | 'fit_merge'
  | 'tcx_merge'
  | 'gpx_merge';

export type WatchBrand =
  | 'garmin'
  | 'coros'
  | 'apple'
  | 'huawei'
  | 'xiaomi_zepp'
  | 'suunto'
  | 'polar'
  | 'stryd'
  | 'unknown';

export type SamplingMode = '1hz' | 'smart_recording' | 'summary_only' | 'unknown';

export interface ActivityDeviceMeta {
  brand: WatchBrand;
  /** Official FIT `manufacturer` enum id (file_id / device_info) when decoded from a .fit file */
  manufacturerId?: number;
  productName?: string;
  /** Raw TCX `<Creator><Name>` / `<Author><Name>` or GPX `creator="..."` string */
  creator?: string;
  samplingMode?: SamplingMode;
  elevationSource?: 'barometric' | 'gps' | 'unknown';
  /** How the cadence stream was normalized (decided once per coherent stream) */
  cadenceUnitInferred?: 'half_rpm_doubled' | 'full_spm' | 'none';
  hasStrydAccessory?: boolean;
}

export interface LoopCalibrationCandidate {
  /** Total loops completed including fractional start/end partial laps (e.g. 10.19) */
  detectedLoops: number;
  topology: 'oval' | 'figure_eight' | 'closed_loop';
  referenceLapMeters: number;
  healthyLapCount: number;
  damagedLapIndices: number[];
  rawTotalMeters: number;
  calibratedTotalMeters: number;
  /** 0..1 */
  confidence: number;
  reason: string;
}

export interface ActivityDistanceAudit {
  sourceTotalMeters?: number;
  rawTrackMeters?: number;
  reconstructedMeters?: number;
  loopCalibratedMeters?: number;
  selectedSource: 'watch_authoritative' | 'rts_reconstructed' | 'loop_calibrated' | 'raw_track';
  selectedDistanceMeters: number;
  /** 0..1 */
  confidence: number;
  trimmedPreRunPoints?: number;
  implicitPauseCount?: number;
  implicitPauseSec?: number;
  loopCandidate?: LoopCalibrationCandidate;
  notes?: string[];
}

export interface ActivityRecord {
  id: string;
  plannedWorkoutId?: string;
  shoeId?: string;
  source: ActivitySource;
  hrSource?: HrMergeSource;
  externalId?: string;
  title?: string;
  startedAt: string;
  endedAt: string;
  elapsedSec: number;
  movingSec: number;
  distanceMeters: number;
  avgPaceSecPerKm: number;
  avgGapSecPerKm?: number;
  elevationGainMeters: number;
  elevationLossMeters: number;
  avgHr?: number;
  maxHr?: number;
  avgCadenceSpm?: number;
  rpe?: number;
  computedRtss?: number;
  computedTrimp?: number;
  laps: LapSplit[];
  trackpoints?: TrackPoint[];
  /** Compact simplified route preview strictly for L0 thumbnail rendering (<= 64 pts) */
  routePreview?: RoutePreviewPoint[];
  /** Persisted count of full-resolution trackpoints (enables lazy hydration without scanning trackpoints table) */
  trackpointCount?: number;
  /** Pipeline version of the precomputed canonical activity analysis */
  analysisVersion?: number;
  /** Cached canonical 1 km splits for instant UI display */
  kmSplits?: LapSplit[];
  /** Deterministic content hash of trackpoints for Sync v2 dedup */
  trackpointsHash?: string;
  /** Watch brand / sampling / cadence-unit provenance (optional; absent on legacy records) */
  deviceMeta?: ActivityDeviceMeta;
  /** 3-tier distance arbitration provenance (optional; absent on legacy records) */
  distanceAudit?: ActivityDistanceAudit;
  /** True when the activity was generated by the live simulator rather than real sensors */
  isSimulated?: boolean;
  notes?: string;
  updatedAt?: string;
}

export interface ShoeRecord {
  id: string;
  name: string;
  brand?: string;
  initialDistanceMeters: number;
  loggedDistanceMeters: number;
  maxDistanceMeters: number;
  defaultForTypes: WorkoutType[];
  isRetired: boolean;
  createdAt: string;
  /** YYYY-MM-DD inclusive cutoff; when set, initialDistanceMeters is the authoritative mileage thru this date and only activities strictly after it sum into loggedDistanceMeters */
  mileageBaselineDate?: string;
  /** Authoritative run count up to & including mileageBaselineDate */
  mileageBaselineRuns?: number;
  /** When true, historical mileage is locked against accidental drift & silent AI overwrites */
  mileageLocked?: boolean;
  /** ISO timestamp for deterministic newest-wins sync merge */
  updatedAt?: string;
}

export interface DailyFitnessMetric {
  date: string; // YYYY-MM-DD
  totalDistanceMeters: number;
  dailyLoad: number;
  ctl: number; // 42d Fitness
  atl: number; // 7d Fatigue
  tsb: number; // Form = prevCtl - prevAtl
}

export type CoachMemoryCategory =
  | 'goal'
  | 'preference'
  | 'injury'
  | 'lifestyle'
  | 'insight'
  | 'data_summary';

export interface CoachMemoryEntry {
  id: string;
  category: CoachMemoryCategory;
  content: string;
  updatedAt: string;
  source: 'ai' | 'user';
}

export interface CoachMemory {
  entries: CoachMemoryEntry[];
  runnerSummary?: string;
  lastOrganizedAt?: string;
  updatedAt: string;
}

export interface AthleteProfile {
  id: string;
  displayName: string;
  unitSystem: UnitSystem;
  locale: Locale;
  fitnessVdot: number;
  thresholdPaceSecPerKm?: number;
  maxHr?: number;
  restingHr?: number;
  gender?: 'male' | 'female' | 'other';
  birthYear?: number;
  heightCm?: number;
  weightKg?: number;
  bio?: string;
  coachMemory?: CoachMemory;
  allowOsAiDirectWrite: boolean;
  updatedAt: string;
}

export interface AthleteContextSnapshot {
  profile: AthleteProfile;
  paceZones: PaceZoneTable;
  allTimePrs: Partial<Record<DistanceCategory, PersonalRecord>>;
  latestFitness?: DailyFitnessMetric;
  recentWeeklyKm?: number;
  shoesSummary?: Array<{
    name: string;
    brand?: string;
    usedKm: number;
    maxKm: number;
    defaultForTypes: WorkoutType[];
    totalRuns?: number;
    isRetired?: boolean;
    mileageLocked?: boolean;
    mileageBaselineDate?: string;
  }>;
  recentActivitiesSummary: Array<{
    date: string;
    title: string;
    distanceMeters: number;
    avgPaceSecPerKm: number;
    avgGapSecPerKm?: number;
    avgHr?: number;
    rpe?: number;
    load?: number;
  }>;
}

export interface AiProviderConfig {
  id: string;
  name: string;
  providerType: 'openai_compat' | 'anthropic' | 'gemini';
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
  isDefault: boolean;
}

export interface AiProposal {
  id: string;
  origin: 'in_app_chat' | 'android_appfunction' | 'ios_app_intent' | 'manual_import';
  proposalType: 'full_plan' | 'plan_patch';
  targetPlanId?: string;
  summary: string;
  payloadJson: string;
  status: 'pending' | 'applied' | 'rejected' | 'reverted';
  createdAt: string;
  resolvedAt?: string;
}
