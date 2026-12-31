<div align="center">

<img src="apps/mobile/assets/icon.png" alt="openRunner" width="96" height="96" />

# openRunner

**Your runs. Your paces. Your data.**

*The free, open-source, local-first running training & GPS voice coaching app — no subscription, no forced account, no telemetry.*

<p>
  <a href="https://github.com/lawpowen/openRunner/stargazers"><img src="https://img.shields.io/github/stars/lawpowen/openRunner?logo=github&logoColor=white&label=stars&style=flat-square&labelColor=0c0e12&color=22c55e" alt="GitHub Stars"></a>
  <a href="https://github.com/lawpowen/openRunner/releases"><img src="https://img.shields.io/github/v/release/lawpowen/openRunner?label=release&style=flat-square&labelColor=0c0e12&color=22c55e" alt="Latest Release"></a>
  <a href="https://github.com/lawpowen/openRunner/releases"><img src="https://img.shields.io/github/downloads/lawpowen/openRunner/total?label=downloads&style=flat-square&labelColor=0c0e12&color=22c55e" alt="Total Downloads"></a>
  <a href="https://github.com/lawpowen/openRunner/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lawpowen/openRunner/ci.yml?branch=main&label=CI&style=flat-square&labelColor=0c0e12&color=22c55e" alt="CI Status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-22c55e?style=flat-square&labelColor=0c0e12" alt="AGPL-3.0 License"></a>
</p>

<p>
  <a href="https://github.com/lawpowen/openRunner/releases/latest"><img src="https://img.shields.io/badge/Download-Android%20APK-16a34a?style=for-the-badge&logo=android&logoColor=white" alt="Download Android APK"></a>
  <a href="https://lawpowen.github.io/openRunner/demo/?demo=1&amp;lang=en&amp;skin=volt"><img src="https://img.shields.io/badge/Demo-English-c8f135?style=for-the-badge&logoColor=08090b" alt="English Live Demo"></a>
  <a href="https://lawpowen.github.io/openRunner/demo/?demo=1&amp;lang=zh-CN&amp;skin=volt"><img src="https://img.shields.io/badge/Demo-%E4%B8%AD%E6%96%87-22c55e?style=for-the-badge&logoColor=white" alt="Chinese Live Demo"></a>
  <a href="https://github.com/sponsors/lawpowen"><img src="https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub"></a>
  <!-- Uncomment once Ko-fi is configured:
  <a href="https://ko-fi.com/your-kofi-handle"><img src="https://img.shields.io/badge/Support-Ko--fi-ff5e5b?style=for-the-badge&logo=ko-fi&logoColor=white" alt="Support on Ko-fi"></a>
  -->
</p>

[Website](https://lawpowen.github.io/openRunner/) · [English Demo](https://lawpowen.github.io/openRunner/demo/?demo=1&lang=en&skin=volt) · [中文 Demo](https://lawpowen.github.io/openRunner/demo/?demo=1&lang=zh-CN&skin=volt) · [Features](#features) · [Install APK](#install-on-android) · [Quick Start](#quick-start) · [Architecture](docs/architecture_design.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md)

</div>

<p align="center">
  <img src="assets/readme/plan-volt.png" alt="Training Plan (Volt)" width="18%" />
  <img src="assets/readme/run-volt.png" alt="Live GPS Run HUD (Volt)" width="18%" />
  <img src="assets/readme/stats-volt.png" alt="PR Wall & Race Forecast (Volt)" width="18%" />
  <img src="assets/readme/ai-volt.png" alt="AI Coach Proposals (Volt)" width="18%" />
  <img src="assets/readme/settings-volt.png" alt="10 Skins & Sensors (Volt)" width="18%" />
</p>

## Video Walkthrough

<p align="center">
  <a href="https://lawpowen.github.io/openRunner/#video">
    <img src="assets/readme/video-poster-en.png" alt="Watch openRunner 42s Product Walkthrough" width="84%" />
  </a>
</p>

<p align="center">
  <a href="https://lawpowen.github.io/openRunner/media/overview-en.mp4">Watch English Video (MP4)</a> ·
  <a href="https://lawpowen.github.io/openRunner/media/overview-zh.mp4">观看中文演示视频 (MP4)</a> ·
  <a href="https://lawpowen.github.io/openRunner/#video">Open on Website</a>
</p>

---

## Why openRunner

Most running apps lock basic training tools behind recurring paywalls — fitness/fatigue curves, structured interval coaching, historical exports, or "AI coaches" that force your running logs onto someone else's server.

**openRunner** takes the opposite approach, inspired by `openGym`'s open-data philosophy:
- **Local-first by default**: Plans, PRs, shoes, and GPS/HR trackpoints live in SQLite right on your phone.
- **Open formats, zero lock-in**: Training plans use an open, versioned JSON Schema (`OpenRunnerPlanV1`), and every run exports cleanly to GPX / JSON.
- **Bring Your Own AI (or none at all)**: Plug in your own OpenAI-compatible key, Anthropic, Gemini, a local LAN **Ollama / LM Studio** server, or just copy/paste prompts for free.
- **Free forever under AGPL-3.0**: No ads, no core feature paywalls, no telemetry, and full self-hosting freedom.

---

## Features

**Training Plans & Dual-Mode Pacing**

- **Periodized Open JSON Plans (`OpenRunnerPlanV1`)**: Base / Build / Peak / Taper phases, weekly mileage caps & TSS targets, **Plan A / Plan B** alternate workouts (e.g., track intervals vs. treadmill fallback), and arbitrarily nested structured steps (`Warmup` -> `Repeat N × [Work + Recovery]` -> `Cooldown`).
- **Dual-Mode Pace Expansion**: Automatically expands Jack Daniels **VDOT** (`E`/`M`/`T`/`I`/`R`) or threshold paces into concrete targets, while supporting per-step absolute pace overrides plus optional HR/RPE secondary targets.
- **Dynamic vs. Locked Pace Policies**: Update your Fitness Anchor as you get fitter to refresh future sessions automatically without altering completed workout history.

**Live GPS Run & Anti-Spam Voice Coaching**

- **Gen-2 Outdoor Signal Processing**: 3D orientation-invariant IMU kinematics (`TYPE_GAME_ROTATION_VECTOR` / gravity / accel fallback for rear-waistband or pocket carry), coordinated-turn Kalman + gyro chord-to-arc smoother, dynamic stride & U-turn satellite-switch damping, zero-phase distance-domain **Minetti GAP**, configurable **Auto-Pause**, and post-run bidirectional **RTS trajectory reconstruction** (see [Watch Compatibility & GPS Engine](docs/WATCH_COMPATIBILITY_AND_GPS_ENGINE.md)).
- **Anti-Spam Voice Pacing**: Hysteresis + cooldown alert engine prevents noisy tree-cover alerts, paired with `3-2-1` step transition countdowns.
- **Indoor & Testing Ready**: Dedicated **Indoor Treadmill** timer mode and an interactive **GPS Simulator** for testing workouts indoors or in the browser.

**Analytics, PR Wall & Gear**

- **Separated PR Wall & Fitness Anchor**: Tracks `5K`, `10K`, `HM`, and `FM` best efforts via strict elapsed-time sliding window (plus manually verified official race chip times), prompting cleanly before updating your active training VDOT.
- **Local CTL / ATL / TSB Curve**: Banister Fitness / Fatigue / Form tracking computed locally on-device and fed into AI Coach context.
- **Running Shoe Mileage Tracker**: Auto-assigns default shoes by workout type (e.g., daily trainer vs. carbon racer) with customizable retirement alerts.
- **Offline Share Cards**: Generate run summary cards and transparent route overlay stickers locally with zero cloud upload.

**Watch & Strava Interoperability**

- **Universal 8-Brand Activity Imports**: Parse `.gpx`, `.tcx`, and binary `.fit` files across **Garmin, COROS, Apple Watch, Huawei, Xiaomi / Zepp (Amazfit), Suunto, Polar, and Stryd** — with FIT manufacturer ID detection, single-decision cadence normalization, Smart Recording handling, unified pause slicing, figure-8 loop audit, and authoritative distance protection (see [Watch Compatibility & GPS Engine](docs/WATCH_COMPATIBILITY_AND_GPS_ENGINE.md)).
- **Dual-Source Watch HR Merge**: Record structured voice workouts on your phone and merge timestamp-aligned heart rate & cadence streams from Xiaomi Watch (Mi Fitness), Garmin, or other watches post-run.
- **One-Tap Strava Archive Import**: Import your official Strava bulk export `.zip` directly on-device to populate history, CTL/ATL baseline, and PR Wall.

**BYO AI Coach & Local LLM (Optional)**

- **Unified AI Gateway**: Connect OpenAI, OpenRouter, DeepSeek, **Ollama**, **LM Studio**, **vLLM**, **Dify**, **n8n**, Anthropic, or Google Gemini — or explore right away with the built-in **Offline Demo Coach**.
- **Zero-Config Prompt Export**: Copy an English-first System Prompt pre-packed with your PRs, VDOT zones, and CTL/ATL/TSB into any external chat UI, then paste back the JSON with automatic repair.
- **Two-Stage Plan Generation & Visual Diffs**: Draft a macro phase blueprint before expanding weekly workouts, and approve day-to-day adjustments through visual `OpenRunnerPatchV1` diff cards before anything touches your calendar.
- **OS AI Readiness**: Proposal inbox + `openrunner://import` deep link ready for Android Gemini integration.

**Themes, Languages & Data Ownership**

- **10 Live Athletic UI Skins** (dark & light palettes), **English & Simplified Chinese** UI (`i18n`), and **Metric (`min/km`) / Imperial (`min/mi`)** toggle.
- **One-Tap Backup & Restore**: Export your full local training database as JSON + GPX at any time.

---

## Install on Android

Every tagged release publishes a signed Android APK and SHA-256 checksums on the [GitHub Releases](https://github.com/lawpowen/openRunner/releases) page (no Google Play or App Store required):

1. Download `openRunner-vX.Y.Z-release.apk` and `SHA256SUMS.txt` from the latest release.
2. *(Optional but recommended)* Verify the APK checksum:
   ```bash
   sha256sum -c SHA256SUMS.txt
   ```
3. Install the APK on your Android device (allow installing from your browser/files app when prompted).

> **Building your own signed APK?** See the step-by-step guide in [docs/ANDROID_RELEASE.md](docs/ANDROID_RELEASE.md).

---

## Quick Start

Requires **Node.js `>= 20`**.

```bash
# Clone and install workspace dependencies
git clone https://github.com/lawpowen/openRunner.git
cd openRunner
npm install

# Run static guardrails, typecheck & all workspace test suites
npm run check

# Or run individual commands:
npm run lint         # Zero-dependency static guardrail checks
npm run test         # core + mobile + sync-server tests
npm run typecheck    # TypeScript checks for core & mobile

# Launch the Web preview in your browser (includes GPS Simulator & Offline Demo Coach)
npm run mobile:web
```

To compile a signed Android Release APK locally (requires JDK 17 + Android SDK):

```bash
# 1. Generate a one-time release keystore (gitignored)
npm run android:keystore:init

# 2. Prebuild and assemble the signed release APK + SHA-256 checksum
npm run android:release
```

---

To self-host the optional sync hub (`apps/sync-server`) with Docker:

```bash
cd apps/sync-server
cp .env.example .env
docker compose up -d --build
```

See [apps/sync-server/README.md](apps/sync-server/README.md) for environment variables and reverse proxy setup.

---

## Monorepo Structure

```text
openRunner/
├── packages/core/     # @openrunner/core — Pure TS schemas, VDOT, GAP, PRs, CTL/ATL/TSB, GPS/RTS engine, 8-brand watch parsers
├── apps/mobile/       # @openrunner/mobile — React Native (Expo SDK 58) app, native Android modules & CNG config plugins
├── apps/sync-server/  # @openrunner/sync-server — Lightweight self-hosted Docker Hub (SQLite sync, LLM proxy, web/APK hosting)
├── docs/              # Architecture design, JSON Schema v1.0.0 specs, watch/GPS engine docs, Android release guide
├── scripts/           # Static guardrail linter, keystore init, Android release builder & verification scripts
└── .github/           # CI workflows, Android Release APK automation, issue/PR templates, funding config
```

## Specifications & Documentation

- [Architecture Design Document](docs/architecture_design.md)
- [JSON Schema v1.0.0 & Prompt Specification](docs/json_schema_v1.md)
- [Android Signed APK & Release Guide](docs/ANDROID_RELEASE.md)
- [Watch Compatibility & Gen-2 GPS Fusion Engine](docs/WATCH_COMPATIBILITY_AND_GPS_ENGINE.md)
- [Self-Hosted Sync Hub Guide](apps/sync-server/README.md)
- [OpenRunnerPlanV1 Schema](docs/schemas/plan.v1.json) & [OpenRunnerPatchV1 Schema](docs/schemas/patch.v1.json)
- [Sample Half Marathon Plan (Sub-1:35)](docs/examples/hm_sub135_sample.json)

---

## Support the Project

openRunner is free, open source, and built for the running community. If it saved you a subscription or helped you hit a PR, consider supporting ongoing development:

- [GitHub Sponsors](https://github.com/sponsors/lawpowen)
<!-- Uncomment once Ko-fi is configured:
- [Ko-fi](https://ko-fi.com/your-kofi-handle)
-->

## Sustainability & Brand

- **Core app & self-hosting are forever free**: The openRunner app, all local training/GPS/analytics features, and the self-hosted sync server (`apps/sync-server`) remain open source under **AGPL-3.0**. Running it locally or on your own server will always be free.
- **Optional hosted sync (future)**: To cover ongoing server, backup, bandwidth, and maintenance costs for runners who do not want to manage their own server, we may offer an optional paid **official hosted cloud sync** service (e.g., via our website or Google Play Billing). Core running features will never be locked behind this subscription, and self-hosted instances retain feature parity.
- **Trademarks**: While the source code is licensed under AGPL-3.0, the **openRunner** name and official app icons are reserved by the project maintainer. You are welcome to fork and redistribute the code under AGPL-3.0, but modified or unofficial distributions (including app store listings) must use a distinct name and icon so users are not confused.

## License

Licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE). Every fork and hosted derivative stays open to the community.
