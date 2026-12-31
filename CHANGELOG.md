# Changelog

All notable changes to **openRunner** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Bilingual Website & Localized Live Demo Content (`website/`, `apps/mobile/src/db/seedDataZh.ts`)**: Added an `EN | 中文` switcher to the landing page, Web URL launch parameters (`?demo=1&lang=en|zh-CN&skin=volt`), full Chinese localization for seeded demo training plans/workouts/activities/AI proposals, and refreshed 2x Retina `Volt` screenshots across all 5 tabs in both English and Chinese.

## [1.0.2] - 2026-12-31

### Added

- **Per-Kilometer Pace Splits with Horizontal Pace Bars (`ActivityDetailModal.tsx`, `gpx.ts`)**:
  - Activity detail now lists every single kilometer (`KM 1`, `KM 2`, ..., `KM N`, or `MI` in imperial mode) by default with proportional horizontal pace bars, fastest-split highlight, trailing partial-km distance sublabel, `GAP`, `HR`, and `TIME`.
  - Structured/manual runs show a compact segmented toggle (`每公里 (N)` | `课表分段 (M)`).

### Fixed (Codex `gpt-6.3-astra --effort high` Review P1-01..P1-06 & P2)

- **Watch HR Merge Default Zero Offset & Strict Bounds (`sensorMerge.ts`)**:
  - Defaulted `autoDetectOffset` to `false` so late-starting/late-stopping synced watches never shift the HR timeline (`[30, 601]` vs `[0, 600]` previously shifted `-15 s`).
  - Blocked single-sided backfill outside the watch's actual recorded `[minTs, maxTs]` per metric, switched lap slicing to half-open `[lo, hi)` excluding paused points, respected `overwriteExisting` in no-trackpoint fallback, and computed union coverage ratio.
- **Display-Only 400 m Oval Alignment (`trackOvalAligner.ts`, `RunScreen.tsx`, `ActivityDetailModal.tsx`, `ShareRunCardModal.tsx`)**:
  - Removed `alignTrackOvalTrajectory()` from `finalizeRun()` so saved/exported RTS coordinates stay pure and are never double-projected.
  - Skipped paused points during projection, added a `5%` perimeter-vs-`referenceLapMeters` guard, strictly capped fit sampling to `<= 400` evenly-spaced points, and skipped re-aligning legacy `v1.0.1` records tagged `track_oval_aligned`.
- **Accepted-Fix GPS Arbitrator & Altitude Datum Re-Anchor (`RunScreen.tsx`, `paceSmoother.ts`, `OpenRunnerTelemetryManager.kt`)**:
  - Tracked `native_gnss` freshness on monotonic clock ONLY after `update.accepted === true`, required 2 consecutive valid native fixes before reclaiming from `expo_fused`, and re-anchored the elevation LPF when switching `native_gnss ↔ expo_fused` (`0 m` fake jump across WGS84/geoid offsets).
  - Added 3 s startup accel warm-up grace and non-uniform `dt` guard to Kotlin parabolic peak interpolation.
- **Exact RTS Time-Boundary Laps, Independent Split/Step Stats & Serial TTS Queue (`workoutRunner.ts`, `RunScreen.tsx`, `audioCoach.ts`)**:
  - Recorded `startedAtMs`/`endedAtMs` on `LapSplit` and sliced RTS distance via `D_RTS(t_end) - D_RTS(t_start)` instead of global proportional scaling.
  - Separated `splitHrSamplesRef`/`splitCadenceSamplesRef` from `step*` refs, allowed final-km `km_split` alongside `workout_completed`, checked `canInterruptSpeech` before calling `PaceAlertPolicy.evaluate()` (so cooldown is never burned silently), and added a FIFO serial TTS queue so queued cues never cut each other off.
- **Exact 15 s Overlap Window & Dual-Window OLS GPS Grade (`paceSmoother.ts`)**:
  - Weighted `alertPaceSecPerKm` by exact overlap seconds inside `[timestampMs - 15s, timestampMs]` (requiring `>= 8 s` active coverage), froze GPS elevation LPF while paused, and added a `120 m` / `2.6 m` long OLS window so sustained `3%` gentle climbs are detected cleanly while flat `±2.5 m` jitter stays `>= 95%` exact `0%`.
- **Strict Evenly-Spaced `RouteSvg` Sampling (`RouteSvg.tsx`, `StatsScreen.tsx`, `WorkoutCard.tsx`)**:
  - Replaced `Math.floor(len / maxPoints)` with exact evenly-spaced index sampling (`1,799` points with `maxPoints = 900` strictly yields `900`), and passed `maxPoints={150}` in list thumbnails.

## [1.0.1] - 2026-12-31

### Fixed

- **Single Authoritative GPS & Accelerometer-Primary Cadence (`RunScreen.tsx`, `OpenRunnerTelemetryManager.kt`)**:
  - Dropped lagged `expo_fused` fixes while native 1 Hz `GPS_PROVIDER` is fresh (`<= 3500 ms`), eliminating dual-provider ellipsoid/geoid altitude bounce (`359 m` fake climb on a flat 400 m track) and distance/pace whipsaw.
  - Promoted the 50 Hz 3D Butterworth accelerometer (with parabolic sub-sample peak interpolation) to primary cadence source; `TYPE_STEP_DETECTOR` is fallback-only when the accelerometer is unavailable or quiet (`> 3000 ms`), preventing Xiaomi Sensor-Hub quantized `75/150 spm` hijacking.
  - Updated `finalizeRun()` to compute saved elevation gain/loss from `rts.smoothedElevationMeters` (`4 m` deadband without baro, `2 m` with baro) and proportionally reconcile `laps` to RTS reconstructed distance when diff `> 1%`.
- **Live Pace Stability, OLS GPS Grade & Alert Confidence Gate (`paceSmoother.ts`, `alertPolicy.ts`, `RunScreen.tsx`)**:
  - Added a calmer 15 s `alertPaceSecPerKm` dedicated to spoken pace alerts and tuned `balanced` display hysteresis to `2 s`.
  - Upgraded GPS-only live grade calculation to a `50 m` ordinary least-squares (OLS) linear slope with a `1.8 m` fitted-rise deadband (`97.7%` exact `0%` under `±2.5 m` flat jitter while preserving real 5% climbs).
  - Added `isLowConfidence` suppression and `8 s/km` outdoor GPS tolerance in `PaceAlertPolicy`, plus a `6 s` speech-interrupt guard so pace/HR alerts never cut off split or step announcements.
- **Per-Kilometer Voice Split Announcements (`AppContext.tsx`, `SettingsScreen.tsx`, `RunScreen.tsx`, `alertPolicy.ts`)**:
  - Added `announceKmSplits` toggle (default `true`) and improved bilingual split phrasing (`"已完成第2公里，上一公里配速6分29秒。"` / `"Kilometer 2 complete. Last kilometer pace 6 29."`).
  - Removed `!hasStepStarted` suppression so `km_split` cues at structured step boundaries (e.g. `2.00 km` warmup -> threshold) always announce before `step_completed` clears split biometric samples.

### Added

- **400 m Track Inner-Lane Alignment & High-Res Route Rendering (`trackOvalAligner.ts`, `RouteSvg.tsx`, `ActivityDetailModal.tsx`, `ShareRunCardModal.tsx`)**:
  - Raised `RouteSvg` default `maxPoints` from `140` to `900` (solid) / `360` (colored) to eliminate polygonal chord-cutting on multi-lap tracks.
  - Added zero-dependency `alignTrackOvalTrajectory()` gated by `detectAndCalibrateRepeatedLoops` (`topology === 'oval'`, `>= 3` healthy laps, confidence `>= 0.78`, perimeter `370–460 m`, radial quality gates). Verified on real 17-lap track data: fitted `399.38 m` oval (`median 0.72 -> 0.11 m`, `p90 1.90 -> 0.29 m`) with zero distortion on road runs or figure-8 loops.
- **Static Lint Guardrails (`scripts/lint-guardrails.mjs`)**: Added rules #13 (`android-single-gps-and-accel-cadence`) and #14 (`route-svg-resolution-and-km-split-voice`).

## [1.0.0] - 2026-12-31

First stable public-ready release of **openRunner**, unifying all workspace packages at `v1.0.0` (Android `versionCode 10000`).

### Added

- **Product Website & Interactive Web Demo (`website/`, `.github/workflows/pages.yml`)**: Static landing page showcasing features, 8-brand watch compatibility, self-hosting quickstart, and an automated GitHub Pages build bundling the live Expo Web Demo under `/demo/`.
- **README Visual Showcase (`assets/readme/`)**: Added five real app screenshots across Plan, Live GPS HUD, AI Coach Proposals, Offline Recap Studio, and Sensors/Export Settings.
- **Unified `v1.0.0` Version Alignment**: Aligned `package.json`, `@openrunner/core`, `@openrunner/mobile`, `@openrunner/sync-server`, and `apps/mobile/app.json` (`versionCode: 10000`) for clean in-place upgrades over all `0.1.x` builds.

## [0.1.35] - 2026-12-31

### Added

- **Explicit `CarryModePreference` (`auto | rear_pocket | armband | handheld`)**
  - Added `carryMode` (default `'auto'`, backward-compatible with existing backups & cloud sync) to `CoachingSettings` (`AppContext.tsx`), `SettingsScreen`, `RunScreen` pre-run card (with subtle auto-detected waist/hand-arm label when locked), Android native `OpenRunnerTelemetryManager.start(..., carryMode)` + live `setCarryModePreferenceAsync`, and AI Coach `update_app_settings` tool (`agentTools.ts` / `aiAgentTools.ts`).
- **Handling Transient Gate & Broadband Impact RMS (`@openrunner/core` & Android Native)**
  - Added `isHandlingTransient` (3.5 s gate triggered by `0.8 Hz` smoothed gravity-axis tilt `> 35°` or sustained non-yaw perpendicular gyro `> 4.5 rad/s` for `>= 150 ms` outside arm/armband carry, plus 6.5 s initial pocket-insertion settling window on native for `rear_pocket`/`auto`). Invalidates stale `pelvis_pocket` carry lock in `'auto'` mode, clears gyro accumulators on exit, and suppresses turn rotation / U-turn damping / stride training in `paceSmoother.ts` while continuing normal GNSS distance accumulation.
  - Added broadband `0.8–12 Hz` unconditionally stable 1st-order exponential `verticalImpactRmsG` (1.5 s window), preserving `204 spm` sprint harmonic energy (~90% theoretical RMS).

### Fixed

- **Rear-Pocket Red-Light ZUPT Anti-Leak (`resolveImuSteppingDecision`)**
  - Separated high-speed GNSS override (`>= 1.8 m/s`) from walking GNSS exemption: in `pelvis_pocket` mode, red-light `0.8–1.7 m/s` multipath drift no longer bypasses ZUPT lock; `handheld` and unlocked `'auto'` (with clean non-handling impact or high-confidence speed) still allow genuine walking without false auto-pause.
- **Cascaded Butterworth Step Filter & Single-Arm Half-Cadence Doubling Guard**
  - Upgraded both `imuKinematics.ts` and `OpenRunnerTelemetryManager.kt` to a rate-aware 2nd-order Butterworth HP (`1.25 Hz`) + 4th-order Butterworth LP (`4.3 Hz`) step cascade while keeping `v0.1.34`'s `resolveSensorEventElapsedMs` and `liveTelemetryOwnedByRunRef` intact.
  - Added explicitly parenthesized single-arm swing half-cadence doubling guard (`[70, 102] spm` with impact/high-band confirmation) so `170 spm` single-arm running (`85 rpm`) doubles cleanly without doubling `110 spm` brisk walking.

## [0.1.34] - 2026-12-31

### Added

- **Zero-Dependency Static Lint & Preflight Gate (`scripts/lint-guardrails.mjs`)**
  - Added `npm run lint` enforcing 12 static rules derived from real device/release bugs: `no-utf8-bom`, `no-sqlite-insert-or-replace`, `no-empty-on-error`, `no-rare-tofu-glyphs`, `android-manifest-guard`, `android-version-sync`, `android-sensor-batch-timestamp`, `react-native-telemetry-cleanup-guard`, `android-clipboard-parcel-guard`, `android-modal-safe-area`, `android-walking-cadence-guards`, and `no-secrets-tracked`.
  - Updated root `package.json` with unified `npm test` (`test:core` + `test:mobile` + `test:sync`) and `npm run check` (`lint` + `typecheck` + `test`).
  - Wired `lint-guardrails.mjs` as a mandatory preflight gate in `scripts/build-android-release.mjs` (bypassable only via `--skip-preflight`), and upgraded APK verification to pass `apksigner verify --min-sdk-version 24 --print-certs` plus `zipalign -c -P 16 4`.

### Fixed

- **Walking While Holding Phone False Auto-Pause (`@openrunner/core` & `@openrunner/mobile`)**
  - Replaced `hasTrustedHighSpeedGnss` (`>= 1.8 m/s`) with `hasTrustedMovingGnss` (`>= 0.75 m/s` at good GNSS accuracy) and lowered `bleSaysStepping` threshold from `>= 100` to `>= 75 spm` in `RunScreen.tsx`, while reading fresh `latestFusionFrameRef.current` stepping state directly in `handleGpsSample` and the 1 Hz bridge tick.
  - Tuned IMU vertical-acceleration bandpass in `imuKinematics.ts` and `OpenRunnerTelemetryManager.kt` from `1.8–4.2 Hz` to `1.3–3.8 Hz` (covering `78–228 spm` while preserving `7.5 Hz` zipper-bounce rejection), lowered peak floor from `0.9` to `0.55 m/s²` with zero-crossing re-arm (`pkArmed`), shortened `HW_STEP_QUIET_MS` to `1500 ms` with `3200 ms` timeout overlap, and widened cadence interval cap from `980 ms` to `1200 ms`.
- **Missing Cadence During Live Android Runs**
  - Fixed `pre_run` GNSS warmup `useEffect` cleanup race in `RunScreen.tsx` by guarding `startNativeTelemetrySensors` / `stopNativeTelemetrySensors` with `liveTelemetryOwnedByRunRef` so transitioning `pre_run → running` no longer stops `OpenRunnerTelemetryManager`.
  - Fixed Xiaomi/HyperOS batched `TYPE_STEP_DETECTOR` cadence collapse in `OpenRunnerTelemetryManager.kt` by recording hardware `event.timestamp` via `resolveSensorEventElapsedMs(event.timestamp, nowElapsed)` instead of callback arrival time `elapsedRealtime()`, and widened step ring/median windows to `12 s` / `8 s`.
  - Added `runCadenceSamplesRef` across GPS, 1 Hz bridge, and treadmill ticks and lowered `PostRunSummaryModal.tsx` cadence filter from `>= 90` to `60–240 spm` preferring `draft.avgCadenceSpm`.

## [0.1.33] - 2026-12-31

### Added

- **Rear-Waistband Orientation-Invariant 3D IMU Sensor Fusion (`@openrunner/core` & `@openrunner/mobile`)**
  - Added pure-TS `imuKinematics.ts` (`OrientationInvariantImuProcessor`, `quaternionToUpBody`, `rotateBodyVector`) mirroring the Android Kotlin 50 Hz -> 1 Hz pipeline for arbitrary-orientation testing.
  - Upgraded `OpenRunnerTelemetryManager.kt` onto a dedicated zero-allocation `HandlerThread("openrunner-imu")` with AOSP `TYPE_GAME_ROTATION_VECTOR` `upHatBody` projection (`TYPE_GRAVITY` / turn-frozen 0.25 Hz accel-LPF fallbacks), CCW ENU yaw integration (`omega_yaw = +dot(gyro, upHatBody)`), 1.8–4.2 Hz biquad bandpass stepping with `verticalOscillationRmsG` and `carryModeHint`, optional low-pass barometer relative altitude, and `(constellationType, svid)` deduplicated `top4AvgCn0DbHz` + `l5UsedCount`.
  - Added an independent 1 Hz monotonic scheduler emitting sequenced immutable fusion frames (`onNativeFusionFrame`) into a 600-slot non-destructive ring buffer (`readBufferedFramesAfterAsync`) so IMU/PDR keeps streaming in tunnels and replays cleanly after screen-off throttling (`RunScreen.tsx` & `nativeTelemetry.ts`).

- **Gen-2 `GpsPaceSmoother` & Post-Run Bidirectional Cholesky RTS Reconstruction**
  - Added coordinated-turn 2D ENU Kalman transition + covariance propagation, noise-shrunk chord-to-arc compensation applied exclusively to position chords, log-linear dynamic step-length calibration, U-turn satellite-switch damping, Top-4 CN0 proactive covariance adjustment, and surge-latched non-binary multipath discrimination (preserving full backward compatibility when Gen-2 fields are omitted).
  - Added zero-dep `trajectoryReconstructor.ts` (`reconstructTrajectoryRts`) with variable-`dt` `Q(dt)`, Joseph-form forward EKF, 4×4 Cholesky RTS backward smoother with scale-aware regularization, overshoot-guarded cubic Hermite 4-point Gauss-Legendre arc-length integration, and continuous 3D slope distance (~178 ms for 10,800 1 Hz marathon points). Wired into `RunScreen.tsx` `finalizeRun()` and `PostRunSummaryModal.tsx` with non-destructive `distanceAudit`.

- **Zero-Phase GAP Smoothing & Sub-Second Boundary Crossing Interpolation**
  - Added `smoothElevationByDistance` in `gap.ts` (local-linear Gaussian smoothing, ~32m FWHM GPS / ~12m barometric, segment-split across pauses/gaps) eliminating flat-ground Minetti convexity bias (`< 1.5 s/km` at ±1.2m GPS noise) while preserving true climbs.
  - Upgraded `WorkoutRunnerEngine.tick()` and `buildKmSplitsFromTrackpoints` to perform `while`-loop sub-second linear boundary interpolation carrying leftover meters and fractional time cleanly into the next split/step; hardened `bestEfforts.ts` against interpolating across pauses or post-spike recoveries.

- **Multi-Brand Watch Adapter, Figure-8 Loop Calibrator & Documentation**
  - Added `watchAdapter.ts` and `loopCalibrator.ts` supporting **Garmin, COROS, Apple Watch, Huawei, Xiaomi / Zepp (Amazfit), Suunto, Polar, and Stryd** with verified official FIT manufacturer IDs (`1`, `129/294`, `348`, `339`, `23`, `123`, `95`; `255` kept `unknown`), stream-level cadence unit normalization (no walking double-count), FIT `event` timer slicing (`0/1/4/8/9`), multi-`<trkseg>` and implicit stop-gap detection enforcing `0 <= movingSec <= elapsedSec`, 3-tier authoritative distance arbitration, and oval/figure-8 repeated-loop manifold self-healing audit (`distanceAudit`).
  - Published [WATCH_COMPATIBILITY_AND_GPS_ENGINE.md](docs/WATCH_COMPATIBILITY_AND_GPS_ENGINE.md) and updated `README.md` with the 8-brand compatibility matrix.
  - Added adversarial suites `gps-fusion-rts.test.ts`, `watch-compat-loop.test.ts`, and `watch-adapter-loops.test.ts` (**216/216** `@openrunner/core` tests passing, **8/8** mobile tests, **11/11** sync-server tests, **14/14** E2E journeys, and clean `:openrunner-run-service:compileReleaseKotlin`).

### Fixed

- Fixed real-time `paceSmoother.ts` baseline EMA catching up during 20s interval surges under tree cover and falsely triggering `flatSpike` damping (caught by adversarial interval-surge test).

## [0.1.32] - 2026-12-31

### Fixed

- Eliminated live outdoor GPS distance stalls/jumps (`1.3 -> 1.6 km`) and car-test dropouts (`5.2 km -> 2.98 km`, 6-min false pause): added native Android 1 Hz `LocationManager.GPS_PROVIDER` event stream, kept accelerometer fallback active alongside `TYPE_STEP_DETECTOR`, widened live GPS soft-accuracy damping (`softAccuracyM: 20`, `maxAccuracyM: 45`), added coherent high-speed GNSS continuity (up to 35 m/s while blocking isolated running spikes), introduced reconciled 1 Hz `advanceLiveBridgeTick` coasting with `distanceDebtM`, fixed signed GNSS-to-wall-clock offset and live resume clock sync, and lowered lock-screen notification throttle to `950 ms`.
- Added Android `useSafeAreaInsets` + `StatusBar.currentHeight` top/bottom padding to `PostRunSummaryModal` and `ActivityDetailModal` so headers never overlap the status bar.

## [0.1.31] - 2026-12-30

### Fixed

- Hardened AI Coach plan adjustments (`apply_plan_patch`): added explicit operation schema examples, fixed recursive uppercase `items.type` for Gemini, upgraded `parseAndRepairPatchJson` with `basePlan` hydration/aliases/fuzzy matching while rejecting unsafe `scaleFactor`, defaulted `applyImmediately` to `false` so edits land in Proposals (`提案`), and added agent-loop prose JSON fallback with self-correction hints.

## [0.1.30] - 2026-12-30

### Added

- Rendered unplanned/extra same-day runs as separate `FreeRunCard` entries tagged `自由跑` / `FREE RUN` on `PlanScreen` alongside planned workouts.
- Added pure-digit auto-formatted ISO date inputs (`YYYY-MM-DD`, `number-pad`) across Plan Builder, PR Wall, and Shoe Tracker forms.

## [0.1.29] - 2026-12-30

### Fixed

- Decluttered daily workout cards in `WorkoutCard.tsx`: collapsed cards hide prose summaries and rest-day tips, and expanded cards show the full description once without duplicating truncated lines.

## [0.1.28] - 2026-12-30

### Fixed

- Comprehensive codebase audit hardening: GPX `<totalDistance>` and jittered GPX+TCX companion track reconciliation, `activities.updated_at` timestamp conflict merge, `PlanScreen` `<WatchHrMergeModal>` wiring, retired shoe retention and TRIMP recalculation in detail/log modals, `ignoreFitCrc: true` in watch HR merge, `deleteActivity` workout status reset, `{ skipAutoSync: true }` on Force Pull/Restore, Health Connect `shoeId` auto-binding, and safe ephemeral port binding in `sync-server` tests.

## [0.1.27] - 2026-12-30

### Fixed

- Replaced `INSERT OR REPLACE` with `INSERT ... ON CONFLICT DO UPDATE` across SQLite upserts in `repository.ts` so `ON DELETE SET NULL`/`CASCADE` no longer wipes `activities.shoe_id` or child trackpoints/PRs under `PRAGMA foreign_keys = ON`.
- Reconciled noisy 1 Hz TCX Haversine zig-zag drift to authoritative `<Lap><DistanceMeters>` so summary distance, splits, GAP, and rTSS stay consistent.

### Earlier Unreleased (v0.1.1 – v0.1.26)

- **Core Running Engine (`@openrunner/core`)**
  - Periodized Open JSON plan & diff contracts (`OpenRunnerPlanV1` and `OpenRunnerPatchV1`, Draft 2020-12 JSON Schemas in `docs/schemas/`) with Zod validation and deterministic LLM JSON repair.
  - Dual-mode pace expansion: Jack Daniels **VDOT** (`E`/`M`/`T`/`I`/`R`) and threshold pace expansion, per-step absolute pace overrides, and HR/RPE secondary targets.
  - Minetti **Grade Adjusted Pace (GAP)** calculation and Metric (`min/km`) / Imperial (`min/mi`) unit conversion.
  - Separated **PR Wall** (`5K`, `10K`, `HM`, `FM` via strict elapsed-time two-pointer sliding window + manual verified race chip times) and **Current Fitness Anchor**.
  - Banister **CTL / ATL / TSB** (Fitness / Fatigue / Form) curve and `rTSS` / `TRIMP` training load math.
  - Live run engine primitives: 1D Kalman + 12s rolling pace smoother, Auto-Pause, structured workout step state machine (`Warmup` -> `Repeat` -> `Cooldown`), and hysteresis + cooldown anti-spam alert policy.
  - Activity & backup formats: GPX 1.1 parser/serializer, TCX & binary FIT parser, timestamp-aligned dual-source Watch HR/Cadence merge, one-tap Strava Archive (`.zip`) importer, and full JSON backup/restore.
  - 35B AI Coach anti-hallucination harness (`pmcDiagnostics`, `knowledgeRouter`, `planLoadSimulator`, `memoryFirewall`, `outputVerifier`), shoe mileage baseline lock, duplicate detection, and recap poster v2 templates.

- **Mobile & Web App (`@openrunner/mobile`, Expo SDK 58)**
  - Local-first SQLite persistence with pre-seeded sample training plan and history for instant exploration.
  - Five core tabs: **Plan** (phases, weekly volume/TSS, Plan A/B switching, JSON quick import), **Run** (live GPS HUD, pace gauge, 3-2-1 audio cues, Indoor Treadmill mode, GPS Simulator), **Stats** (CTL/ATL/TSB chart, PR Wall, Running Shoe mileage tracker, Watch HR merge, shareable run cards & transparent route stickers), **AI Coach** (BYO OpenAI-compatible / Anthropic / Gemini / LAN Ollama + Offline Demo Coach, zero-config Prompt Export, two-stage plan generation, visual diff proposals), and **Settings**.
  - English & Simplified Chinese (`i18n`), Metric/Imperial toggle, and 10 live athletic UI skins.
  - `openrunner://import` deep link proposal inbox ready for external AI and Android Gemini integration.

- **Open-Source Infrastructure & Android Release Pipeline**
  - Licensed under **GNU AGPL-3.0**.
  - GitHub Actions CI (`test` + `typecheck`), signed Android Release APK automation with SHA-256 checksums, and local Gradle release build scripts.
  - Repository templates (`BUG`, `FEATURE`, PR template), `SECURITY.md`, `CONTRIBUTING.md`, `ROADMAP.md`, and sponsorship config (GitHub Sponsors & Ko-fi).

## [0.1.0] - 2026-12-29

- Initial Phase 1 MVP monorepo scaffold (`@openrunner/core`, `@openrunner/mobile`, architecture & JSON Schema v1.0.0 specs).
