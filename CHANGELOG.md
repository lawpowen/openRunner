# Changelog

All notable changes to **openRunner** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Core Running Engine (`@openrunner/core`)**
  - Periodized Open JSON plan & diff contracts (`OpenRunnerPlanV1` and `OpenRunnerPatchV1`, Draft 2020-12 JSON Schemas in `docs/schemas/`) with Zod validation and deterministic LLM JSON repair.
  - Dual-mode pace expansion: Jack Daniels **VDOT** (`E`/`M`/`T`/`I`/`R`) and threshold pace expansion, per-step absolute pace overrides, and HR/RPE secondary targets.
  - Minetti **Grade Adjusted Pace (GAP)** calculation and Metric (`min/km`) / Imperial (`min/mi`) unit conversion.
  - Separated **PR Wall** (`5K`, `10K`, `HM`, `FM` via strict elapsed-time two-pointer sliding window + manual verified race chip times) and **Current Fitness Anchor**.
  - Banister **CTL / ATL / TSB** (Fitness / Fatigue / Form) curve and `rTSS` / `TRIMP` training load math.
  - Live run engine primitives: 1D Kalman + 12s rolling pace smoother, Auto-Pause, structured workout step state machine (`Warmup` -> `Repeat` -> `Cooldown`), and hysteresis + cooldown anti-spam alert policy.
  - Activity & backup formats: GPX 1.1 parser/serializer, TCX & binary FIT parser, timestamp-aligned dual-source Watch HR/Cadence merge, one-tap Strava Archive (`.zip`) importer, and full JSON backup/restore.
  - 64 Vitest unit tests covering physiology, schemas/AI repair, and activity formats.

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
