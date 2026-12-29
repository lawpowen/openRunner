# openRunner Architecture Design Document (v1.0)

> **Vision**: The open-source, local-first running training & GPS coaching platform inspired by `openGym` — combining periodized training plans, open JSON/GPX data ownership, BYO AI/Agent/Local LLM coaching, real-time anti-spam voice pacing, and native OS AI invocation (Android Gemini AppFunctions).

---

## 1. Design Principles & Non-Functional Goals

1. **Local-First & Zero Lock-In**: All training plans, PR records, and high-frequency GPS/HR trackpoints live locally in SQLite on the user's phone. No cloud account is required. Complete data can be exported/imported losslessly as open JSON + GPX archives.
2. **English-First OSS, Global Runner Experience**: Codebase, JSON Schema (`v1.0.0`), and built-in LLM prompts are English-first for maximum international open-source reach and LLM adherence. The UI supports English & Simplified Chinese (`i18n`) and Metric (`min/km`, `km`) / Imperial (`min/mi`, `mi`) units seamlessly.
3. **BYO AI & Agent Interoperability**: Never hardcode a proprietary cloud AI subscription. Support any OpenAI-compatible endpoint (Cloud APIs, Ollama, LM Studio, vLLM, Dify, n8n, custom agents), Anthropic, Gemini, zero-config copy/paste prompts, and native **Android Gemini AppFunctions**.
4. **Runner-Grade Reliability Outdoors**: Background GPS recording, Kalman/rolling pace smoothing, audio ducking, and hysteresis-based voice alerts must work reliably with the screen locked while playing music/podcasts.

---

## 2. High-Level System Architecture

```mermaid
flowchart TD
    subgraph MobileApp["apps/mobile (React Native + Expo Prebuild)"]
        UI["UI Layer (Expo Router + i18n + Charts/Maps)"]
        State["Local State & Query Cache"]
        CoreBridge["@openrunner/core (Zod Schema, VDOT, PR, Diff, TSS)"]
        RunEngine["Live Run Engine (Background GPS, Pace Smoother, Audio Coach)"]
        AIGateway["BYO AI Gateway (OpenAI-Compat, Anthropic, Gemini, Prompt Export)"]
        SQLite["Local SQLite (openrunner.db)"]
        AppFn["Android AppFunctions Module (Kotlin / androidx.appfunctions)"]
        NativeSensors["Phase 2/3 Native Modules (BLE HR, HealthKit/Health Connect, FIT/WorkoutKit)"]
    end

    subgraph ExternalAI["External AI & Agents"]
        CloudLLM["Cloud APIs (OpenAI / Claude / Gemini / OpenRouter)"]
        LocalLLM["LAN Local LLM (Ollama / LM Studio / vLLM)"]
        CustomAgent["Custom Agents (Dify / n8n / OpenClaw)"]
        AndroidGemini["Android System Gemini (API 36+)"]
    end

    subgraph SelfHosted["Phase 1.5: apps/sync-server (Optional Docker)"]
        SyncAPI["Lightweight Sync API (Hono / Bun / SQLite)"]
    end

    UI --> State --> CoreBridge
    State --> SQLite
    UI --> RunEngine --> SQLite
    UI --> AIGateway
    AIGateway --> CoreBridge
    AIGateway --> CloudLLM
    AIGateway --> LocalLLM
    AIGateway --> CustomAgent
    AndroidGemini -- "EXECUTE_APP_FUNCTIONS" --> AppFn
    AppFn -- "Direct SQLite R/W + Proposal Queue" --> SQLite
    NativeSensors --> RunEngine
    NativeSensors --> SQLite
    SQLite -. "Optional Encrypted / Token Delta Sync" .-> SyncAPI
```

---

## 3. Monorepo Blueprint (`pnpm` + Turborepo)

```text
openRunner/
├── packages/
│   └── core/                          # Pure TypeScript, zero RN/Node runtime deps
│       ├── src/
│       │   ├── schema/                # Zod schemas & JSON Schema generator (v1.0.0)
│       │   │   ├── plan.schema.ts     # OpenRunnerPlanV1
│       │   │   ├── patch.schema.ts    # OpenRunnerPatchV1
│       │   │   └── validator.ts       # Schema validation + LLM JSON repair helpers
│       │   ├── pace/
│       │   │   ├── vdot.ts            # Jack Daniels VDOT <-> Race Times <-> E/M/T/I/R zones
│       │   │   ├── gap.ts             # Grade Adjusted Pace (Minetti metabolic cost model)
│       │   │   ├── expander.ts        # Expands relative zones into concrete min/km or min/mi
│       │   │   └── units.ts           # Metric / Imperial conversion & formatting
│       │   ├── pr/
│       │   │   └── bestEfforts.ts     # Sliding-window 5K/10K/HM/FM (strict elapsed time)
│       │   ├── load/
│       │   │   ├── trainingLoad.ts    # rTSS, TRIMP, weekly volume & compliance math
│       │   │   └── fitnessCurve.ts    # Banister CTL (42d) / ATL (7d) / TSB (Form) model
│       │   ├── running/
│       │   │   ├── paceSmoother.ts    # 1D Kalman + rolling-window GPS pace filter + Auto-Pause
│       │   │   ├── workoutRunner.ts   # Pure state machine for structured step execution
│       │   │   └── alertPolicy.ts     # Hysteresis + cooldown anti-spam alert rules (Pace/GAP)
│       │   ├── ai/
│       │   │   ├── promptBuilder.ts   # English-first System Prompts + athlete/TSB context packer
│       │   │   └── patchApplier.ts    # Immutable preview/diff engine for plan adjustments
│       │   └── formats/
│       │       ├── gpx.ts             # GPX 1.1 (w/ gpxtpx HR/cadence extensions) parser & serializer
│       │       ├── tcxFit.ts          # TCX & binary FIT activity parser (Xiaomi/Garmin/Strava)
│       │       ├── sensorMerge.ts     # Timestamp-aligned Watch HR/Cadence merge into Phone GPS run
│       │       ├── stravaImport.ts    # One-tap Strava Bulk Export ZIP importer
│       │       └── backup.ts          # Full JSON + GPX export/import manifest
│       └── test/                      # Vitest unit tests (100% coverage on math & schemas)
├── apps/
│   ├── mobile/                        # Expo Prebuild (iOS + Android)
│   │   ├── app/                       # Expo Router screens (Calendar, Run, PRs, AI Coach, Settings)
│   │   ├── src/
│   │   │   ├── db/                    # expo-sqlite + Drizzle ORM migrations
│   │   │   ├── services/
│   │   │   │   ├── gpsTracker.ts      # Background location + foreground service notification
│   │   │   │   ├── audioCoach.ts      # TTS + 3-2-1 tones + audio session ducking
│   │   │   │   ├── aiClient.ts        # Unified OpenAI-compat / Anthropic / Gemini client
│   │   │   │   └── deepLinks.ts       # openrunner://import & Share Sheet receiver
│   │   │   └── i18n/                  # en.json, zh-CN.json
│   │   └── modules/
│   │       └── openrunner-appfunctions/  # Local Expo native module (Android Kotlin AppFunctions)
│   └── sync-server/                   # Phase 1.5: Lightweight Docker self-hosted sync server
│       ├── src/                       # Hono + SQLite delta-sync REST endpoints
│       └── Dockerfile
├── docs/
│   ├── schemas/                       # Generated JSON Schema v1 files (published for LLMs/IDEs)
│   └── examples/                      # Sample marathon, 10K, 5K JSON plans
└── turbo.json
```

---

## 4. Core Domain Engines (`@openrunner/core`)

### 4.1 Dual-Mode Pace System & Plan Expansion
Every workout step supports **two resolution modes** plus **optional secondary targets**:
1. **Relative Zone Mode (`zone`)**: Step specifies `"zone": "E" | "M" | "T" | "I" | "R" | "RECOVERY" | "CUSTOM"`. At render and run time, `@openrunner/core/pace/expander.ts` resolves the zone using the athlete's **Active Fitness Anchor** (VDOT or custom Threshold Pace).
2. **Absolute Override Mode (`paceRangeSecPerKm`)**: Step explicitly sets `[minSecPerKm, maxSecPerKm]` (e.g., `[240, 250]` for `4:00–4:10 /km`). Always takes precedence over relative zones when present, allowing coaches/AI to pin exact race-specific paces.
3. **Secondary Targets (Phase 2 ready)**: Optional `hrZone` (`Z1`–`Z5`), `hrBpmRange`, and `rpeRange` (`1`–`10`) are stored in every step from day 1 for hilly/hot conditions and future BLE/watch heart-rate coaching.
4. **Plan Snapshot vs Dynamic Lock**: Each imported plan has `pacePolicy: "dynamic" | "locked"`. In `dynamic` mode, updating the Fitness Anchor recalculates all *future* uncompleted workouts while preserving historical completed workout targets untouched.

### 4.2 PR Wall vs. Current Fitness Anchor
To prevent injury from training at outdated all-time PR paces:
- **PR Wall (`personal_records`)**: Stores both **All-Time PRs** and **Seasonal/Yearly Best** across `5K` (`5000m`), `10K` (`10000m`), `HM` (`21097.5m`), and `FM` (`42195m`).
  - **Source 1 — Auto-Detected GPS Best Efforts (Strict Elapsed Time Rule)**: After every saved or imported GPX/FIT/TCX run, `bestEfforts.ts` runs an `O(N)` two-pointer sliding window over cumulative distance and **strict elapsed time** (not moving time — matching Strava's anti-cheat rule so pausing at lights or between intervals cannot manufacture fake PRs), with GPS spike filtering and minimum GPS quality check, to find the fastest contiguous `5K`/`10K`/`HM`/`FM` segment inside any longer run.
  - **Source 2 — Manual Official Race Entry**: Users can enter official race chip time, race name, date, and optional course notes. Official race PRs are tagged with a `verified_race` badge.
- **Current Fitness Anchor (`athlete_profiles`)**: Stored separately as `fitnessVdot` (or `thresholdPaceSecPerKm`) + `anchorSource` (`pr_derived` | `manual`).
- **PR Update Prompt Flow**: Whenever a new GPS or manual PR beats the current Fitness Anchor's equivalent VDOT, the app celebrates the PR on the PR Wall and shows a non-intrusive modal:
  > *"New 10K PR (41:15, VDOT 50.3 vs current 48.8). Update your Fitness Anchor and refresh upcoming plan target paces?"* `[Keep Current]` / `[Update Anchor]`

### 4.3 Structured Workout Execution & Anti-Spam Voice Coaching

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Warmup : Start Workout
    Warmup --> ActiveStep : Distance/Time Reached or Lap Press
    ActiveStep --> RecoveryStep : Work Interval Complete
    RecoveryStep --> ActiveStep : Next Repeat (i < N)
    RecoveryStep --> Cooldown : All Repeats Done
    ActiveStep --> Cooldown : Final Work Step Done
    Cooldown --> Summary : Cooldown Complete or Stop
    ActiveStep --> Paused : Auto-Pause / Manual Pause
    Paused --> ActiveStep : Resume
    Summary --> [*]
```

#### GPS Pace Smoothing, Auto-Pause, GAP & Anti-Spam Alert Rules
1. **Signal Filtering & Auto-Pause**:
   - Discard GPS samples with horizontal accuracy `> 25m` or physically impossible speed jumps (`> 11 m/s` / `1:30 /km` instantaneous spike).
   - **Auto-Pause**: Configurable speed threshold (default `< 0.7 m/s` sustained for `3s`) pauses `moving_sec` at traffic lights while keeping `elapsed_sec` ticking. Runners can toggle Auto-Pause off for races/time trials.
   - Compute three pace metrics simultaneously:
     - **Smoothed Current Pace**: 1D Kalman filter + 12-second exponentially weighted rolling velocity (responsive for intervals, immune to tree-cover jitter).
     - **Current Step / Lap Pace**: Cumulative distance divided by elapsed time inside the current step (exact for steady Tempo/Marathon blocks).
     - **Grade Adjusted Pace (GAP)**: Calculated via Minetti's metabolic cost polynomial from smoothed elevation grade (`%`), displayed in post-run splits/charts and optionally selectable as the live coaching pace metric on hilly routes so uphills do not trigger false "too slow" alerts.
2. **Hysteresis + Cooldown Pace Coaching**:
   - Trigger `"Too Fast"` / `"Too Slow"` voice cue **only** if smoothed pace (or GAP when enabled) stays outside `[targetMin - tolerance, targetMax + tolerance]` continuously for `outOfZoneDurationSec` (default `12s`; configurable `8–20s`).
   - After firing a cue, enforce a `cooldownSec` (default `45s`) before firing another pace correction.
   - Ignore pace deviation checks during the first `15s` of every new step (acceleration/deceleration grace window).
3. **Audio & Haptic Pipeline**:
   - Configure iOS `AVAudioSession` (`.playback` + `.duckOthers`) and Android `AudioFocusRequest` (`AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK`) so Spotify/Apple Music/Podcasts smoothly dip in volume during TTS cues and immediately recover afterward.
   - Pre-transition countdown tones (`3 - 2 - 1 - Go!`) before every interval switch.
   - **Indoor Treadmill Mode**: Disables GPS dependency, runs the exact same `workoutRunner.ts` state machine on timer/manual-lap triggers, and lets the runner enter final treadmill distance/pace on the post-run summary screen.

### 4.4 Strava-Parity Solo Runner Analytics, Gear & Share Cards
1. **CTL / ATL / TSB Fitness & Fatigue Curve (`fitnessCurve.ts`)**:
   - Daily exponential moving averages computed locally from `rTSS` (or `TRIMP` when HR is available):
     - **CTL (Fitness)**: 42-day time constant
     - **ATL (Fatigue)**: 7-day time constant
     - **TSB (Form)**: `CTL(yesterday) - ATL(yesterday)`
   - Rendered as an interactive chart and injected directly into the **AI Coach & Android Gemini context** so plan adjustments account for objective fatigue (e.g., triggering Plan B or a cutback week when `TSB < -25`).
2. **Running Shoe / Gear Mileage Tracker (`shoes`)**:
   - Track multiple pairs of running shoes with `retired_mileage_km` alerts (default 600 km) and **default shoe auto-assignment by `workout_type`** (e.g., daily trainer for `easy`/`long`, carbon racer for `interval`/`race`).
3. **One-Tap Strava Bulk Archive Importer (`stravaImport.ts`)**:
   - Parses Strava's official account export ZIP (`activities.csv` + `activities/*.gpx` / `*.fit.gz` / `*.tcx.gz`) directly on-device, populating historical mileage, shoe history, CTL/ATL baseline, and the 5K/10K/HM/FM PR Wall in one step.
4. **Local Shareable Run Cards & Transparent Route Stickers**:
   - Built with `react-native-skia` / SVG-to-PNG completely offline: generates either a full summary card (route map + distance + pace + GAP + HR + PR badge) or a **transparent PNG route & metrics sticker** ready to overlay on photos for social sharing.

### 4.5 Post-Run Smartwatch Data Import & Dual-Source Sensor Merge (Xiaomi Watch / Garmin / Apple Watch)
Many runners (including **Xiaomi Watch / Mi Fitness** users) run with their watch for optical heart rate & cadence while using `openRunner` on their phone for structured voice pacing—or run watch-only and want the completed workout synced back to their training plan. `openRunner` supports **two first-class import workflows**:

1. **Workflow A — Dual-Source Timestamp-Aligned Sensor Merge (`sensorMerge.ts`)**:
   - Runner records the structured session in `openRunner` (Phone GPS + exact step laps) while simultaneously recording on Xiaomi Watch.
   - Post-run, `openRunner` imports the Watch's heart rate & cadence stream and aligns timestamps (handling up to `±60s` clock drift) to backfill `hr_bpm` and `cadence_spm` onto every existing `activity_trackpoints` row, updates `avg_hr` / `max_hr` / `avg_cadence_spm`, and upgrades training load from pace-only `rTSS` to HR-informed `TRIMP`.
2. **Workflow B — Watch-Only Activity Import & Workout Matching**:
   - Runner leaves phone GPS off and records only on the watch. Post-run, importing the watch file/session creates an `activity`, runs GAP + Best Efforts PR detection, and automatically matches & links it to the day's `planned_workout` (with manual reassignment supported).

#### Supported Ingestion Paths for Xiaomi Watch (Mi Fitness) & Other Watches
| Ingestion Path | How it Works for Xiaomi Watch (Mi Fitness) | Availability |
| :--- | :--- | :--- |
| **1. Direct File Import (`.fit` / `.tcx` / `.gpx`)** | Import single run files exported from Mi Fitness (outdoor GPX), third-party converters, or downloaded from Strava via Android Share Sheet / File Picker (`openrunner://import`) | **Phase 1** |
| **2. Android Health Connect / Apple HealthKit Backfill** | Mi Fitness writes heart rate time-series (`HeartRateRecord`) & exercise sessions to Health Connect (Android) / Apple Health (iOS). Even when Mi Fitness omits full GPS routes in Health Connect, `openRunner` pulls the exact `[started_at, ended_at]` HR & cadence samples to merge cleanly into the phone's GPS run! | **Phase 2** |
| **3. Optional BYO Strava Single-Activity Pull** | Because Mi Fitness natively auto-pushes full GPS + HR + Cadence to Strava after every run, users who enable Mi Fitness → Strava can optionally authorize a read-only Strava token in `openRunner` to auto-fetch their latest run streams | **Phase 2** |
| **4. Live BLE Heart Rate Broadcast (`0x180D`)** | For watches/straps supporting standard BLE HR broadcast (Garmin/Coros/Polar/chest straps), stream live HR during the run directly into `openRunner` | **Phase 2** |

---

## 5. BYO AI Gateway & Two-Stage Plan Generation

### 5.1 Supported Connection Modes
| Mode | Protocol / Mechanism | Typical Targets |
| :--- | :--- | :--- |
| **OpenAI-Compatible API** | `POST {baseUrl}/chat/completions` (streaming + JSON mode) | OpenAI, OpenRouter, DeepSeek, **Ollama**, **LM Studio**, **vLLM**, **Dify**, **n8n**, custom local/cloud agents |
| **Anthropic Native** | Messages API (`/v1/messages`) | Claude models |
| **Gemini Native** | Generative Language API (`generateContent`) | Gemini models |
| **Zero-Config Prompt Export** | One-tap clipboard copy + JSON Import Validator | ChatGPT / Claude / Gemini Web UI, or any external CLI/Agent |

> [!TIP]
> **LAN Local LLM Support**: Because local endpoints (e.g., `http://192.168.1.50:11434/v1` for Ollama) use cleartext HTTP on private LAN IPs, the mobile app's Expo config plugin explicitly enables local-network HTTP access (`NSAllowsLocalNetworking` on iOS; Android Network Security Config allowing cleartext only for RFC1918 private subnets `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `localhost`).

### 5.2 Two-Stage Full-Plan Generation & Diff Proposal Flow
Generating a 16-week periodized plan with 80+ structured workouts in a single LLM turn frequently overflows output token limits or truncates JSON. `openRunner` uses a **two-stage architecture** for new plans and a **Patch Diff protocol** for day-to-day edits:

```mermaid
sequenceDiagram
    actor Runner
    participant App as openRunner App
    participant Core as @openrunner/core
    participant LLM as User's LLM / Local Ollama / Agent

    Runner->>App: "Build a 12-week sub-1:35 HM plan, 5 days/week"
    App->>Core: Pack Athlete Context (PRs, VDOT, Zones, Recent Runs)
    App->>LLM: Stage 1 Request (Macro Blueprint: Phases + Weekly Targets)
    LLM-->>App: Macro Outline JSON (Compact ~1.5k tokens)
    App->>Runner: Show Visual Macro Preview (Phases & Mileage Curve)
    Runner->>App: Approve Macro Outline
    loop For each 2-4 week batch
        App->>LLM: Stage 2 Request (Expand Weeks N..M with A/B & Steps)
        LLM-->>App: OpenRunnerPlanV1 Week Slice JSON
        App->>Core: Zod Validate (+ Auto-Repair Loop if malformed)
    end
    App->>Runner: Full Plan Preview Card (Calendar + Total Volume/TSS)
    Runner->>App: Tap "Apply Plan"
    App->>App: Commit atomically to SQLite
```

- **Conversational Micro-Adjustments**: When chatting with an active plan (e.g., *"I caught a cold, reduce this week by 30% and swap Thursday's intervals to the B-option"*), the AI outputs a compact `OpenRunnerPatchV1` JSON object instead of regenerating the full plan. The UI renders a visual **Diff Preview Card** (showing before/after per day) requiring explicit user confirmation before committing.
- **Validation & Auto-Repair**: Every imported or generated JSON passes through Zod (`OpenRunnerPlanV1` / `OpenRunnerPatchV1`). If validation fails:
  1. First run deterministic client-side repair (strip markdown fences, fix trailing commas, normalize `mm:ss` pace strings).
  2. If schema errors remain, offer **one-tap AI auto-fix** (sending only the exact Zod error paths back to the LLM) or show a clean line-highlighted error banner for external copy-paste users.

---

## 6. Android Gemini Invocation (`androidx.appfunctions`) & OS AI Integration

To allow users to invoke `openRunner` directly while chatting with **Google Gemini on Android** (e.g., *"Ask openRunner what my interval pace is today"*, *"Import this training plan into openRunner"*, *"Tell openRunner I'm tired today and switch to Plan B"*):

### 6.1 Architecture: Direct SQLite Bridge (No RN JS Runtime Boot Required)
When Gemini invokes an `@AppFunction` on Android 16+ (API 36+), Android calls the Kotlin `AppFunction` service in the background. Booting the entire React Native JS engine for a background query is slow and fragile. Instead:

1. **Shared SQLite Single Source of Truth**: Both React Native (`expo-sqlite`) and our local Expo native module (`modules/openrunner-appfunctions` in Kotlin) access the exact same `openrunner.db` file with SQLite **WAL mode** (`PRAGMA journal_mode=WAL`) enabled for safe concurrent reads/writes.
2. **Kotlin `@AppFunction` Exposure**: Annotate a clean set of high-value, well-documented Kotlin functions with `@AppFunction` and KSP (`androidx.appfunctions:appfunctions-compiler`), plus `res/xml/app_metadata.xml`.
3. **Safe Write Semantics via Proposal Queue**:
   - **Read tools** (`getAthleteContext`, `getTodayWorkout`, `getUpcomingWeek`, `getRecentRuns`) return structured data directly to Gemini in milliseconds.
   - **Low-risk mutations** (`swapToVariantB`, `rescheduleWorkout`) can apply immediately (and record an undoable entry in `ai_proposals`).
   - **High-impact writes** (`importTrainingPlanJson`, `applyPlanPatchJson`) validate structural integrity in Kotlin, insert into `ai_proposals` (status = `pending_confirmation` or `applied` depending on user setting `"Allow Gemini Direct Apply"`), and emit a local notification / deep link so the user can inspect the full visual workout calendar in `openRunner`.

### 6.2 Exposed Android AppFunctions Catalog (v1)

| Kotlin `@AppFunction` | Purpose when called by Gemini | Returns |
| :--- | :--- | :--- |
| `getAthleteProfileAndPRs()` | Lets Gemini read current 5K/10K/HM/FM PRs, VDOT, expanded E/M/T/I/R pace zones, and current CTL/ATL/TSB fatigue state before designing or adjusting a plan | `AthleteContextResult` |
| `getTodayWorkout()` | Answers *"What's my run today?"* with expanded paces + A/B options | `WorkoutSummaryResult` |
| `getWeekSchedule(weekOffset)` | Lets Gemini inspect this week's / next week's plan & completed status | `WeekScheduleResult` |
| `getRecentActivities(days)` | Gives Gemini recent run distance, pace, RPE, and compliance to adjust load | `ActivityListResult` |
| `importTrainingPlanJson(planJson, autoActivate)` | Lets Gemini generate an `OpenRunnerPlanV1` JSON in chat and push it directly into `openRunner` | `ImportProposalResult` |
| `applyPlanAdjustment(patchJson)` | Lets Gemini reschedule runs, swap A/B variants, or scale weekly mileage | `PatchProposalResult` |

### 6.3 Cross-Version & Cross-Platform Fallback
- **Android < 16 & Any External App**: Register `openrunner://import?payload=...` deep link + Android `ACTION_SEND` Share Sheet intent filter (`application/json`, `text/plain`), so users on any Android version can share a JSON block or `.json` file straight from Gemini/ChatGPT/Claude into `openRunner`.
- **iOS Symmetry (Phase 2/3)**: Expose the exact same 6 operations via Swift **App Intents** (`AppIntent` protocol) for Siri / Apple Intelligence / Shortcuts using the same SQLite WAL bridge.

---

## 7. Local SQLite Database Schema (`openrunner.db`)

> [!NOTE]
> All timestamps are stored as ISO-8601 UTC strings (`TEXT`), paces as integer seconds per kilometer (`INTEGER`), distances in meters (`REAL`), and durations in seconds (`INTEGER`). Unit conversion (`km` vs `mi`) happens strictly at the presentation layer.

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. Athlete Profile & Active Fitness Anchor
CREATE TABLE athlete_profiles (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  unit_system TEXT NOT NULL DEFAULT 'metric',        -- 'metric' | 'imperial'
  locale TEXT NOT NULL DEFAULT 'en',                 -- 'en' | 'zh-CN'
  fitness_vdot REAL,                                 -- Current training VDOT anchor
  threshold_pace_sec_per_km INTEGER,                 -- Optional explicit LT pace override
  max_hr INTEGER,                                    -- Phase 2 ready
  resting_hr INTEGER,                                -- Phase 2 ready
  custom_pace_zones_json TEXT,                       -- Optional custom zone overrides
  allow_os_ai_direct_write INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- 2. Personal Records Wall (5K / 10K / HM / FM)
CREATE TABLE personal_records (
  id TEXT PRIMARY KEY,
  distance_category TEXT NOT NULL,                   -- '5K' | '10K' | 'HM' | 'FM'
  distance_meters REAL NOT NULL,
  duration_sec INTEGER NOT NULL,
  avg_pace_sec_per_km INTEGER NOT NULL,
  estimated_vdot REAL NOT NULL,
  achieved_at TEXT NOT NULL,
  source TEXT NOT NULL,                              -- 'gps_auto' | 'manual_race' | 'imported_gpx'
  activity_id TEXT,                                  -- Nullable FK to activities.id
  race_name TEXT,
  is_all_time_best INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE SET NULL
);

-- 3. Training Plans (Periodized Root)
CREATE TABLE training_plans (
  id TEXT PRIMARY KEY,
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  title TEXT NOT NULL,
  goal_race_name TEXT,
  goal_race_date TEXT,
  goal_distance_meters REAL,
  goal_time_sec INTEGER,
  start_date TEXT NOT NULL,                          -- YYYY-MM-DD (Monday of Week 1)
  pace_policy TEXT NOT NULL DEFAULT 'dynamic',       -- 'dynamic' | 'locked'
  locked_vdot REAL,                                  -- Snapshot if pace_policy = 'locked'
  status TEXT NOT NULL DEFAULT 'active',             -- 'draft' | 'active' | 'completed' | 'archived'
  raw_source_json TEXT NOT NULL,                     -- Lossless original JSON
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 4. Periodization Phases (Base / Build / Peak / Taper)
CREATE TABLE plan_phases (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  phase_index INTEGER NOT NULL,
  name TEXT NOT NULL,
  phase_type TEXT NOT NULL,                          -- 'base' | 'build' | 'peak' | 'taper' | 'recovery'
  start_week INTEGER NOT NULL,
  end_week INTEGER NOT NULL,
  focus_notes TEXT,
  FOREIGN KEY (plan_id) REFERENCES training_plans(id) ON DELETE CASCADE
);

-- 5. Weekly Containers (Mileage Caps & Training Load Targets)
CREATE TABLE plan_weeks (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  phase_id TEXT,
  week_number INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  target_distance_meters REAL,
  max_distance_meters REAL,                          -- Weekly volume cap
  target_tss REAL,                                   -- Planned training load
  notes TEXT,
  FOREIGN KEY (plan_id) REFERENCES training_plans(id) ON DELETE CASCADE,
  FOREIGN KEY (phase_id) REFERENCES plan_phases(id) ON DELETE SET NULL
);

-- 6. Planned Workouts (With A/B Variant & Structured Steps JSON)
CREATE TABLE planned_workouts (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  week_id TEXT NOT NULL,
  scheduled_date TEXT NOT NULL,                      -- YYYY-MM-DD
  active_variant TEXT NOT NULL DEFAULT 'A',          -- 'A' | 'B'
  title TEXT NOT NULL,
  workout_type TEXT NOT NULL,                        -- 'easy' | 'long' | 'tempo' | 'threshold' | 'interval' | 'repetition' | 'fartlek' | 'progression' | 'marathon_pace' | 'strides' | 'race' | 'cross_training' | 'rest'
  estimated_distance_meters REAL,
  estimated_duration_sec INTEGER,
  estimated_tss REAL,
  variant_a_json TEXT NOT NULL,                      -- Structured WorkoutVariant JSON
  variant_b_json TEXT,                               -- Optional Alternate B WorkoutVariant JSON
  status TEXT NOT NULL DEFAULT 'planned',            -- 'planned' | 'completed' | 'skipped' | 'modified'
  linked_activity_id TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (plan_id) REFERENCES training_plans(id) ON DELETE CASCADE,
  FOREIGN KEY (week_id) REFERENCES plan_weeks(id) ON DELETE CASCADE,
  FOREIGN KEY (linked_activity_id) REFERENCES activities(id) ON DELETE SET NULL
);

-- 7. Running Shoes / Gear Mileage Tracker
CREATE TABLE shoes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,                                -- e.g. "Nike Vaporfly 3", "ASICS Novablast 4"
  brand TEXT,
  initial_distance_meters REAL NOT NULL DEFAULT 0,   -- Pre-existing mileage before tracking
  logged_distance_meters REAL NOT NULL DEFAULT 0,
  max_distance_meters REAL NOT NULL DEFAULT 600000,  -- Retirement alert threshold (default 600 km)
  default_for_types_json TEXT,                       -- e.g. '["interval","repetition","race"]'
  is_retired INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- 8. Recorded & Imported Running Activities
CREATE TABLE activities (
  id TEXT PRIMARY KEY,
  planned_workout_id TEXT,
  shoe_id TEXT,                                      -- Linked running shoe
  source TEXT NOT NULL,                              -- 'phone_gps' | 'treadmill' | 'gpx_import' | 'fit_import' | 'tcx_import' | 'strava_archive' | 'healthkit' | 'health_connect'
  hr_source TEXT,                                    -- Nullable: 'ble_hr' | 'health_connect_merge' | 'healthkit_merge' | 'fit_merge' | 'gpx_merge'
  external_id TEXT,                                  -- Dedup key for Strava/HealthKit/Health Connect/Sync
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  elapsed_sec INTEGER NOT NULL,                      -- Strict elapsed time (used for Best Efforts PRs)
  moving_sec INTEGER NOT NULL,                       -- Auto-pause adjusted moving time
  distance_meters REAL NOT NULL,
  avg_pace_sec_per_km INTEGER NOT NULL,
  avg_gap_sec_per_km INTEGER,                        -- Grade Adjusted Pace (Minetti model)
  elevation_gain_meters REAL DEFAULT 0,
  elevation_loss_meters REAL DEFAULT 0,
  avg_hr INTEGER,                                    -- Backfilled from Xiaomi Watch / BLE / FIT
  max_hr INTEGER,
  avg_cadence_spm INTEGER,
  rpe INTEGER,                                       -- 1..10 subjective effort
  computed_rtss REAL,
  computed_trimp REAL,
  laps_json TEXT,                                    -- Step/km split summaries (incl. GAP & HR per lap)
  notes TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (shoe_id) REFERENCES shoes(id) ON DELETE SET NULL
);

-- 9. High-Frequency GPS & Sensor Trackpoints
CREATE TABLE activity_trackpoints (
  activity_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  lat REAL,
  lon REAL,
  elevation_m REAL,
  accuracy_m REAL,
  cum_distance_m REAL NOT NULL,
  is_paused INTEGER NOT NULL DEFAULT 0,              -- Auto-pause flag
  smoothed_pace_sec_per_km INTEGER,
  gap_sec_per_km INTEGER,                            -- Instant Grade Adjusted Pace
  hr_bpm INTEGER,                                    -- Direct or Watch-merged HR
  cadence_spm INTEGER,                               -- Direct or Watch-merged Cadence
  step_index INTEGER,                                -- Which structured workout step was active
  PRIMARY KEY (activity_id, seq),
  FOREIGN KEY (activity_id) REFERENCES activities(id) ON DELETE CASCADE
);

-- 10. Daily Fitness / Fatigue / Form Cache (CTL / ATL / TSB)
CREATE TABLE daily_fitness_metrics (
  date TEXT PRIMARY KEY,                             -- YYYY-MM-DD
  total_distance_meters REAL NOT NULL DEFAULT 0,
  daily_load REAL NOT NULL DEFAULT 0,                -- Primary load (TRIMP or rTSS)
  ctl REAL NOT NULL DEFAULT 0,                       -- 42-day Fitness
  atl REAL NOT NULL DEFAULT 0,                       -- 7-day Fatigue
  tsb REAL NOT NULL DEFAULT 0                        -- Form = prev CTL - prev ATL
);

-- 11. BYO AI Provider Configurations (API keys stored in OS SecureStore, referenced by key_ref)
CREATE TABLE ai_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,                                -- e.g. "Home Ollama", "Claude API", "My Dify Agent"
  provider_type TEXT NOT NULL,                       -- 'openai_compat' | 'anthropic' | 'gemini'
  base_url TEXT NOT NULL,
  model_id TEXT NOT NULL,
  api_key_ref TEXT,                                  -- Keychain / Keystore alias (nullable for local Ollama)
  custom_headers_json TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- 12. Pending & Applied AI Proposals (In-App Chat + Android Gemini AppFunctions)
CREATE TABLE ai_proposals (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL,                              -- 'in_app_chat' | 'android_appfunction' | 'ios_app_intent' | 'manual_import'
  proposal_type TEXT NOT NULL,                       -- 'full_plan' | 'plan_patch'
  target_plan_id TEXT,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',            -- 'pending' | 'applied' | 'rejected' | 'reverted'
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

-- 13. Sync Changelog (Phase 1.5 Optional Self-Hosted Sync Server)
CREATE TABLE sync_changelog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL,                           -- 'upsert' | 'delete'
  payload_json TEXT,
  updated_at TEXT NOT NULL,
  synced_at TEXT
);
```

---

## 8. Phased Roadmap & Delivery Plan

| Phase | Scope | Key Deliverables |
| :--- | :--- | :--- |
| **Phase 1 (Core MVP)** | Local-first complete running loop + Strava solo parity | `@openrunner/core` (Zod v1 Schema, VDOT + GAP expander, strict elapsed-time PRs, CTL/ATL/TSB fitness curve, pace smoother + Auto-Pause, GPX/TCX/FIT parser + Watch HR sensor merge + Strava ZIP importer, tests); `apps/mobile` (SQLite, Calendar + A/B toggle, PR Wall, Shoe Mileage Tracker, CTL/ATL/TSB charts, BYO AI Gateway + Prompt Export + Two-Stage Chat + Diff Preview, Background GPS + Anti-Spam TTS Voice Coach + Treadmill Mode, Local Shareable Run Cards/Transparent Stickers, JSON/GPX Export) |
| **Phase 1.5 (Sync + OS AI)** | Self-hosted sync & Android Gemini | `apps/sync-server` (Docker + Hono + SQLite delta sync); `modules/openrunner-appfunctions` (Kotlin `androidx.appfunctions` for Android 16+ Gemini invocation) + Deep Link / Share Sheet import |
| **Phase 2 (HR & Watch Sync)** | Watch HR backfill, BLE HR & Health Hubs | Android Health Connect & Apple HealthKit sync (including automatic **Xiaomi Mi Fitness HR/Cadence backfill** into phone runs); optional BYO Strava read-only pull for Mi Fitness → Strava auto-sync; BLE Heart Rate Service (`0x180D` straps + Garmin/Coros HR broadcast) |
| **Phase 3 (Phone-Free Watch)** | Structured workouts on watch | Binary `.FIT` Workout file encoder (Garmin/Coros/Wahoo import); iOS Apple `WorkoutKit` direct push to Apple Watch; iOS App Intents |
