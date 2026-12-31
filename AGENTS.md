# openRunner — Agent Engineering Rules

Always follow `.agents/rules/bug-regression-test-gate.md` when working in this repository.

## Non-Negotiable Principles

1. **Every user-reported bug gets a regression test**: When fixing any reported bug, crash, data mismatch, or broken UX flow, add an automated regression test (`packages/core/test/`, `apps/mobile/test/`, `apps/sync-server/test/`, and/or `scripts/e2e-app-audit.mjs`) and codify statically detectable bug classes in `scripts/lint-guardrails.mjs`.
2. **Local-first & zero secrets in Git**: Never commit `.env`, `*.local.env`, `*.local.md`, `keystore.properties`, `*.keystore`, `*.jks`, `release-artifacts/`, or generated `apps/mobile/android/` / `ios/` directories. Never store Strava/AI API secrets in SQLite or cloud sync snapshots.
3. **Android IPC & platform safety**: Never pass arbitrarily large text (> 240 KB UTF-8) into Android `Clipboard.setStringAsync` — always route through `decideTextExportDelivery` / `isAndroidTransactionTooLargeError` from `@openrunner/core` and fall back to cache file export via `expo-sharing`.
4. **Canonical units & pure core**: Keep `@openrunner/core` free of React Native, Expo, and Node-only runtime imports. Store distances in meters, durations in seconds, and paces in `sec/km`.
5. **Verification gate before shipping**:
   - `npm run check` (runs `scripts/lint-guardrails.mjs`, TypeScript checks across `@openrunner/core` + `@openrunner/mobile`, and all `core` + `mobile` + `sync-server` test suites)
   - `node scripts/e2e-app-audit.mjs` (for UI / export / flow changes)
   - `npm run android:release` automatically runs `lint-guardrails.mjs` as a preflight check before packaging.

> Personal or machine-specific agent preferences belong in a gitignored `AGENTS.local.md` file (never in this tracked file).
