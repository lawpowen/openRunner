# openRunner Roadmap

This roadmap tracks planned milestones for **openRunner**, aligned with [docs/architecture_design.md](./docs/architecture_design.md). Priorities evolve with community feedback in GitHub Issues and Discussions.

---

## Phase 1 — Core Local-First MVP & v1.0 Public Launch *(Complete — Ready to Go Public)*

Goal: A complete, self-contained, local-first running trainer that runs entirely on your phone with zero cloud lock-in and zero telemetry.

- [x] `@openrunner/core`: `OpenRunnerPlanV1` & `OpenRunnerPatchV1` schemas, Zod validator, LLM JSON auto-repair
- [x] VDOT & Threshold dual-mode pace expansion, Minetti GAP, Metric/Imperial units
- [x] Strict elapsed-time PR Wall (`5K`, `10K`, `HM`, `FM`) + separate Current Fitness Anchor
- [x] Local CTL / ATL / TSB (Fitness / Fatigue / Form) curve & Shoe mileage tracker
- [x] Live GPS Run Engine, Kalman pace smoother, Auto-Pause, hysteresis anti-spam TTS voice coach, Indoor Treadmill mode, GPS Simulator
- [x] GPX 1.1 / TCX / binary FIT parser, Watch HR/Cadence dual-source merge, Strava Archive `.zip` importer, full JSON backup
- [x] BYO AI Gateway (OpenAI-compatible / LAN Ollama / Anthropic / Gemini / Offline Demo) + zero-config Prompt Export + two-stage plan generation + visual Diff Previews
- [x] Bilingual UI (English & Simplified Chinese) + 10 live themes + shareable run cards & transparent route stickers
- [x] Open-source governance (AGPL-3.0), GitHub Actions CI, and signed Android Release APK pipeline
- [ ] Outdoor Android real-device regression pass (locked-screen GPS, foreground service notification, audio ducking with music/podcasts, battery optimization checks)
- [x] Bilingual landing page (`website/` EN/中文) + in-browser Expo Web Live Demo (`?demo=1&lang=en|zh-CN&skin=volt`) + GitHub Pages workflow
- [x] First stable `v1.0.0` GitHub Release with signed Android APK (`versionCode 10000`) & `SHA256SUMS.txt`
- [ ] Switch GitHub repository from Private to Public & enable GitHub Pages (`Settings -> Pages -> GitHub Actions`)

---

## Phase 1.5 — Optional Self-Hosted Sync & Android System Gemini

Goal: Multi-device ownership on your own server and native OS AI invocation without compromising local-first privacy.

- [x] `apps/sync-server`: Lightweight self-hostable Docker sync & LLM proxy hub (`node:sqlite`, `docker compose up`)
- [ ] `modules/openrunner-appfunctions`: Native Kotlin `androidx.appfunctions` module for Android 16+ (API 36+) Gemini invocation over shared SQLite WAL
- [ ] Android `ACTION_SEND` Share Sheet handler for `.json`, `.gpx`, `.tcx`, and `.fit` files

---

## Phase 2 — Smartwatch HR Backfill, Health Hubs & BLE Sensors

Goal: Seamless heart-rate & cadence workflows for Xiaomi Watch (Mi Fitness), Garmin, Coros, Polar, Apple Watch, and chest straps.

- [x] Android **Health Connect** native module (`modules/openrunner-health-connect`) for watch HR/activity import & backfill *(Apple HealthKit planned)*
- [x] Live **BLE Heart Rate Service (`0x180D`)** native module (`modules/openrunner-ble-sensors`) for chest straps and broadcasting watches
- [x] Multi-brand watch import engine (`Garmin`, `COROS`, `Apple Watch`, `Huawei`, `Xiaomi / Zepp`, `Suunto`, `Polar`, `Stryd`)
- [ ] Optional BYO read-only Strava single-activity stream pull for Mi Fitness -> Strava users
- [ ] Heart-rate zone & RPE live voice coaching modes

---

## Phase 3 — Phone-Free Watch Execution & Community Ecosystem

Goal: Push structured workouts directly to wearables and expand global runner language support.

- [ ] Binary `.FIT` Workout file encoder for Garmin / Coros / Wahoo structured workout import
- [ ] iOS `WorkoutKit` structured workout push to Apple Watch & Swift `AppIntent` (Siri / Shortcuts)
- [ ] Community-contributed UI translations (additional locales beyond `en` and `zh-CN`)
- [ ] Optional local MCP server so desktop AI assistants can inspect local training logs and draft plans
