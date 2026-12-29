<div align="center">

<img src="apps/mobile/assets/icon.png" alt="openRunner" width="96" height="96" />

# openRunner

**Your runs. Your paces. Your data.**

*The free, open-source, local-first running training & GPS voice coaching app — no subscription, no forced account, no telemetry.*

<p>
  <a href="https://github.com/<YOUR_GITHUB_USERNAME>/openRunner/stargazers"><img src="https://img.shields.io/github/stars/<YOUR_GITHUB_USERNAME>/openRunner?logo=github&logoColor=white&label=stars&style=flat-square&labelColor=0c0e12&color=22c55e" alt="GitHub Stars"></a>
  <a href="https://github.com/<YOUR_GITHUB_USERNAME>/openRunner/releases"><img src="https://img.shields.io/github/v/release/<YOUR_GITHUB_USERNAME>/openRunner?label=release&style=flat-square&labelColor=0c0e12&color=22c55e" alt="Latest Release"></a>
  <a href="https://github.com/<YOUR_GITHUB_USERNAME>/openRunner/releases"><img src="https://img.shields.io/github/downloads/<YOUR_GITHUB_USERNAME>/openRunner/total?label=downloads&style=flat-square&labelColor=0c0e12&color=22c55e" alt="Total Downloads"></a>
  <a href="https://github.com/<YOUR_GITHUB_USERNAME>/openRunner/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/<YOUR_GITHUB_USERNAME>/openRunner/ci.yml?branch=main&label=CI&style=flat-square&labelColor=0c0e12&color=22c55e" alt="CI Status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-22c55e?style=flat-square&labelColor=0c0e12" alt="AGPL-3.0 License"></a>
</p>

<p>
  <a href="https://github.com/<YOUR_GITHUB_USERNAME>/openRunner/releases/latest"><img src="https://img.shields.io/badge/Download-Android%20APK-16a34a?style=for-the-badge&logo=android&logoColor=white" alt="Download Android APK"></a>
  <a href="https://github.com/sponsors/<YOUR_GITHUB_USERNAME>"><img src="https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub"></a>
  <a href="https://ko-fi.com/<YOUR_KOFI_HANDLE>"><img src="https://img.shields.io/badge/Support-Ko--fi-ff5e5b?style=for-the-badge&logo=ko-fi&logoColor=white" alt="Support on Ko-fi"></a>
</p>

[Features](#features) · [Install APK](#install-on-android) · [Quick Start](#quick-start) · [Architecture](docs/architecture_design.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

</div>

<!--
  Tip: When v1.0 screenshots and the public website/demo are ready, place your
  hero banner (light/dark <picture>) and Live Demo link directly here.
-->

---

## Why openRunner

Most running apps lock basic training tools behind recurring paywalls — fitness/fatigue curves, structured interval coaching, historical exports, or "AI coaches" that force your running logs onto someone else's server.

**openRunner** takes the opposite approach, inspired by `openGym`'s open-data philosophy:
- **Local-first by default**: Plans, PRs, shoes, and GPS/HR trackpoints live in SQLite right on your phone.
- **Open formats, zero lock-in**: Training plans use an open, versioned JSON Schema (`OpenRunnerPlanV1`), and every run exports cleanly to GPX / JSON.
- **Bring Your Own AI (or none at all)**: Plug in your own OpenAI-compatible key, Anthropic, Gemini, a local LAN **Ollama / LM Studio** server, or just copy/paste prompts for free.
- **Free forever under AGPL-3.0**: No ads, no subscription tiers, no telemetry, and no hidden commercial edition.

---

## Features

**Training Plans & Dual-Mode Pacing**

- **Periodized Open JSON Plans (`OpenRunnerPlanV1`)**: Base / Build / Peak / Taper phases, weekly mileage caps & TSS targets, **Plan A / Plan B** alternate workouts (e.g., track intervals vs. treadmill fallback), and arbitrarily nested structured steps (`Warmup` -> `Repeat N × [Work + Recovery]` -> `Cooldown`).
- **Dual-Mode Pace Expansion**: Automatically expands Jack Daniels **VDOT** (`E`/`M`/`T`/`I`/`R`) or threshold paces into concrete targets, while supporting per-step absolute pace overrides plus optional HR/RPE secondary targets.
- **Dynamic vs. Locked Pace Policies**: Update your Fitness Anchor as you get fitter to refresh future sessions automatically without altering completed workout history.

**Live GPS Run & Anti-Spam Voice Coaching**

- **Outdoor-Grade Signal Processing**: 1D Kalman filter + 12s rolling velocity smoother, configurable **Auto-Pause** (strict elapsed time vs. moving time), and Minetti **Grade Adjusted Pace (GAP)** for hilly routes.
- **Anti-Spam Voice Pacing**: Hysteresis + cooldown alert engine prevents noisy tree-cover alerts, paired with `3-2-1` step transition countdowns.
- **Indoor & Testing Ready**: Dedicated **Indoor Treadmill** timer mode and an interactive **GPS Simulator** for testing workouts indoors or in the browser.

**Analytics, PR Wall & Gear**

- **Separated PR Wall & Fitness Anchor**: Tracks `5K`, `10K`, `HM`, and `FM` best efforts via strict elapsed-time sliding window (plus manually verified official race chip times), prompting cleanly before updating your active training VDOT.
- **Local CTL / ATL / TSB Curve**: Banister Fitness / Fatigue / Form tracking computed locally on-device and fed into AI Coach context.
- **Running Shoe Mileage Tracker**: Auto-assigns default shoes by workout type (e.g., daily trainer vs. carbon racer) with customizable retirement alerts.
- **Offline Share Cards**: Generate run summary cards and transparent route overlay stickers locally with zero cloud upload.

**Watch & Strava Interoperability**

- **Universal Activity Imports**: Parse `.gpx` (1.1 with HR/cadence extensions), `.tcx`, and binary `.fit` files.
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

Every tagged release publishes a signed Android APK and SHA-256 checksums on the [GitHub Releases](https://github.com/<YOUR_GITHUB_USERNAME>/openRunner/releases) page (no Google Play or App Store required):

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
git clone https://github.com/<YOUR_GITHUB_USERNAME>/openRunner.git
cd openRunner
npm install

# Run all @openrunner/core unit tests
npm run test

# Typecheck both @openrunner/core and @openrunner/mobile
npm run typecheck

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

## Monorepo Structure

```text
openRunner/
├── packages/core/     # @openrunner/core — Pure TS schemas, VDOT, GAP, PRs, CTL/ATL/TSB, GPS engine, GPX/TCX/FIT/Strava
├── apps/mobile/       # @openrunner/mobile — React Native (Expo SDK 58) Android, iOS & Web app + CNG config plugins
├── docs/              # Architecture design, JSON Schema v1.0.0 specs, Android release guide, sample plans
├── scripts/           # Local keystore & Android release build helper scripts
└── .github/           # CI workflows, Android Release APK automation, issue/PR templates, funding config
```

## Specifications & Documentation

- [Architecture Design Document](docs/architecture_design.md)
- [JSON Schema v1.0.0 & Prompt Specification](docs/json_schema_v1.md)
- [Android Signed APK & Release Guide](docs/ANDROID_RELEASE.md)
- [OpenRunnerPlanV1 Schema](docs/schemas/plan.v1.json) & [OpenRunnerPatchV1 Schema](docs/schemas/patch.v1.json)
- [Sample Half Marathon Plan (Sub-1:35)](docs/examples/hm_sub135_sample.json)

---

## Support the Project

openRunner is free, open source, and built for the running community. If it saved you a subscription or helped you hit a PR, consider supporting ongoing development:

- [GitHub Sponsors](https://github.com/sponsors/<YOUR_GITHUB_USERNAME>)
- [Ko-fi](https://ko-fi.com/<YOUR_KOFI_HANDLE>)

## License

Licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE). Every fork and hosted derivative stays open to the community.
