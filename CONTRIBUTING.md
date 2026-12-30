# Contributing to openRunner

Thank you for helping make **openRunner** better for runners everywhere!

openRunner is licensed under **GNU AGPL-3.0**. By submitting a pull request, you agree that your contributions will be licensed under the same license.

> **Transparency & Sustainability:** The openRunner app and self-hosted sync server will always remain free and open source under AGPL-3.0 with no paywalls on core running features. In the future, the maintainer may offer an optional paid **official hosted cloud sync** service to cover ongoing infrastructure, storage, and maintenance costs — self-hosting remains free with full feature parity. The **openRunner** name and official app icon remain reserved trademarks of the project maintainer; forks and third-party store builds must use their own name and icon.

---

## Ways to Contribute

- **Report bugs** (especially outdoor GPS, audio ducking, watch `.gpx`/`.tcx`/`.fit` parsing, or Strava ZIP edge cases) using the Bug Report issue template.
- **Suggest features or improvements** in GitHub Issues / Discussions — ideally grounded in real training scenarios.
- **Improve translations** in `apps/mobile/src/i18n/` or contribute a new language pack.
- **Add sample training plans** conforming to `docs/schemas/plan.v1.json`.
- **Submit code & tests** to `@openrunner/core` or `@openrunner/mobile`.

---

## Repository Structure

```text
openRunner/
├── packages/core/     # @openrunner/core — Pure TypeScript domain math, Zod schemas, GPS & activity parsers
├── apps/mobile/       # @openrunner/mobile — Expo (React Native + Web) app, SQLite, UI, Expo config plugins
├── docs/              # Architecture design, JSON Schema v1.0.0 specs, Android release guide, sample plans
└── scripts/           # Build, release, and verification helper scripts
```

### Important Architecture Rules

1. **Keep `@openrunner/core` runtime-agnostic**: Do not import React Native, Expo, or Node-only APIs inside `packages/core/src`. Pure TypeScript math/parsers allow 100% unit testing and future reuse in sync servers or web tools.
2. **Never commit `apps/mobile/android/` or `apps/mobile/ios/`**: This repo uses Expo Continuous Native Generation (CNG). Make native changes via `apps/mobile/app.json` or config plugins in `apps/mobile/plugins/`.
3. **Never commit secrets or signing keys**: Keystores (`.keystore`, `.jks`), `keystore.properties`, and `.env*` files are gitignored and must never enter version control.
4. **Canonical internal units**: Store distances in meters, durations in seconds, and paces in seconds per kilometer (`sec/km`). Convert to Metric/Imperial strictly at the UI layer.
5. **No telemetry**: Never add analytics, crash trackers that phone home without consent, or mandatory cloud accounts.

---

## Local Development Setup

### Prerequisites

- **Node.js** `>= 20` (and `npm`)
- For native Android builds: **JDK 17** and **Android SDK** (`ANDROID_HOME` configured)

### Commands

```bash
# 1. Install all workspace dependencies
npm install

# 2. Run all @openrunner/core unit tests
npm run test

# 3. Typecheck both @openrunner/core and @openrunner/mobile
npm run typecheck

# 4. Launch the Web preview in your browser (includes GPS Simulator & Offline Demo Coach)
npm run mobile:web
```

---

## Pull Request Checklist

Before opening a PR, please verify:

- [ ] `npm run test` passes with zero failures (and new domain logic includes unit tests in `packages/core/test/`).
- [ ] `npm run typecheck` passes for both `@openrunner/core` and `@openrunner/mobile`.
- [ ] Any new UI strings are added to both `apps/mobile/src/i18n/en.ts` and `apps/mobile/src/i18n/zh-CN.ts`.
- [ ] If you modified `OpenRunnerPlanV1` or `OpenRunnerPatchV1`, schema docs in `docs/schemas/` and `docs/json_schema_v1.md` stay in sync.
- [ ] Your PR description clearly explains *why* the change is needed and includes screenshots/screen recordings for UI changes.
