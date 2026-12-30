# openRunner — Agent Engineering Rules

Always follow `.agents/rules/bug-regression-test-gate.md` (loaded automatically via Antigravity workspace rules).

## Non-Negotiable Principles

1. **Every user-reported bug gets a regression test**: When fixing any reported bug, crash, data mismatch, or broken UX flow, add an automated regression test (`packages/core/test/`, `apps/sync-server/test/`, and/or `scripts/e2e-app-audit.mjs`) and record it in the Regression Registry inside `.agents/rules/bug-regression-test-gate.md`.
2. **Local-first & zero secrets in Git**: Never commit `docs/HOMELAB_LOCAL.md`, `.env`, `keystore.properties`, `*.keystore`, `release-artifacts/`, or build outputs. Never store Strava/AI API secrets in SQLite or cloud sync snapshots.
3. **Android IPC & platform safety**: Never pass arbitrarily large text (> 240 KB UTF-8) into Android `Clipboard.setStringAsync` — always route through `decideTextExportDelivery` / `isAndroidTransactionTooLargeError` from `@openrunner/core` and fall back to cache file export via `expo-sharing`.
4. **Visual craft**: Follow `interface-craft-25` across both dark (`volt`) and light (`ekiden`) themes on mobile (`390×844`) and desktop (`1280×800`).
5. **Verification before shipping**:
   - `npm.cmd test --workspace=@openrunner/core`
   - `node --test apps/sync-server/test/server.test.mjs`
   - `npm.cmd run typecheck`
   - `node scripts/e2e-app-audit.mjs` (for UI / export / flow changes)
6. **Codex CLI delegation preference**: Prefer delegating code implementation & test writing to `codex.cmd exec -m gpt-6-luna -c model_reasoning_effort="high" --sandbox workspace-write --skip-git-repo-check -` while Codex CLI quota is above 10%; once Codex quota drops to `<= 10%`, stop invoking Codex CLI and perform edits directly while keeping full review/test/E2E gates.
