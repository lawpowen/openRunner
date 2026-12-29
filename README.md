# openRunner

> **The open-source, local-first running training & GPS coaching platform** — inspired by `openGym`'s open JSON philosophy, built for runners who want periodized plans, BYO AI / Local LLM coaching, Strava-grade local analytics, and full data ownership.

## Core Capabilities (Phase 1 MVP)

- **Periodized Open JSON Plans (`OpenRunnerPlanV1`)**: Base / Build / Peak / Taper phases, weekly volume caps & TSS targets, **Plan A / Plan B** alternate workouts (e.g., track intervals vs. treadmill fallback), and arbitrarily nested structured workout steps (`Warmup` → `Repeat N × [Work + Recovery]` → `Cooldown`).
- **Dual-Mode Pace Expansion & PR Wall**:
  - Automatic Jack Daniels **VDOT** (`E`/`M`/`T`/`I`/`R`) and Threshold pace expansion, plus per-step absolute pace overrides and HR/RPE secondary targets.
  - Separated **PR Wall** (`5K`, `10K`, `HM`, `FM` via strict elapsed-time sliding window + manual verified race chip times) and **Current Fitness Anchor** with non-intrusive VDOT update prompts.
- **BYO AI / Custom Agent / LAN Local LLM**:
  - Unified gateway supporting **OpenAI-compatible** endpoints (OpenAI, OpenRouter, **Ollama**, **LM Studio**, **vLLM**, **Dify**, **n8n**), **Anthropic**, and **Google Gemini** — plus an interactive Offline Demo Coach.
  - **Zero-config Prompt Export** (English-first System Prompt carrying your PRs, VDOT zones, CTL/ATL/TSB, and compact JSON Schema) + bulk JSON paste/import with deterministic repair (`"mm:ss"` paces, markdown fences).
  - **Two-Stage Full-Plan Generation** (Macro Outline → Weekly Expansion) and **Conversational Diff Previews** (`OpenRunnerPatchV1`).
- **Live GPS Run & Anti-Spam Voice Coaching**:
  - 1D Kalman + 12s rolling pace smoother, Auto-Pause (strict elapsed vs. moving time), Minetti **Grade Adjusted Pace (GAP)**, 3-2-1 step countdown cues, hysteresis + cooldown voice alerts, **Indoor Treadmill** timer mode, and an interactive **GPS Simulator** for indoor/web testing.
- **Strava-Parity Solo Analytics & Watch Integration**:
  - Local **CTL / ATL / TSB** (Fitness / Fatigue / Form) curve fed directly into AI Coach context.
  - **Running Shoe Mileage Tracker** with default shoe auto-assignment per workout type and retirement alerts.
  - **Watch HR / Cadence Dual-Source Merge** (Xiaomi Watch / Mi Fitness / Garmin `.gpx`, `.tcx`, `.fit` timestamp-aligned HR backfill into phone GPS runs) + one-tap **Strava Archive (`.zip`) Importer**.
  - **Local Shareable Run Cards** & **Transparent Route Overlay Stickers** (zero cloud required).
- **Bilingual & Global Units**: English-first codebase/Schema/Prompts, **English + 简体中文** UI (`i18n`), **Metric (`min/km`) / Imperial (`min/mi`)** toggle, Dark & Light athletic themes.
- **Android Gemini Readiness**: Proposal queue + `openrunner://import` deep link ready for Phase 1.5 `androidx.appfunctions` Kotlin integration.

## Monorepo Structure

```text
openRunner/
├── packages/core/     # @openrunner/core — Pure TS schemas, VDOT, GAP, PRs, CTL/ATL/TSB, GPS engine, GPX/TCX/FIT/Strava
├── apps/mobile/       # @openrunner/mobile — React Native (Expo SDK 58) iOS, Android & Web preview app
└── docs/              # Architecture design doc, Draft 2020-12 JSON Schemas (v1.0.0), and sample plans
```

## Quick Start

```bash
# Install workspace dependencies
npm install

# Run all 64 @openrunner/core unit tests
npm run test

# Typecheck both @openrunner/core and @openrunner/mobile
npm run typecheck

# Launch Expo Mobile / Web preview
npm run mobile:web
```

## Specifications & Examples

- [Architecture Design Document](./docs/architecture_design.md)
- [JSON Schema v1.0.0 & Prompt Spec](./docs/json_schema_v1.md)
- [OpenRunnerPlanV1 Schema](./docs/schemas/plan.v1.json)
- [OpenRunnerPatchV1 Schema](./docs/schemas/patch.v1.json)
- [Sample Half Marathon Plan](./docs/examples/hm_sub135_sample.json)
