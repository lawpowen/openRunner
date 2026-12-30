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
6. **Codex CLI delegation preference**: Prefer delegating code implementation & test writing to the remote Codex CLI via SSH alias `ssh laptop` (resolving the latest `C:\Program Files\WindowsApps\OpenAI.Codex_*\app\resources\codex.exe`, `0.180.0+`, passing prompt via stdin ending with `-`), using `-m gpt-6.2-sol --effort medium` as default for coding (`-m gpt-6.1-terra --effort medium` for UI/visual tasks), while laptop Codex quota is above 10%. For cross-machine edits: sync the repo snapshot/branch to a scratch workdir on `laptop`, run `codex.exe exec --sandbox workspace-write --skip-git-repo-check --color never -`, pull the resulting `git diff` patch back to Desktop, review it, strip any UTF-8 BOM from `build.gradle` if touched, apply locally, and run all local verification gates. If `laptop` is offline/unreachable, fall back to local Desktop Codex `gpt-6-luna --effort medium` (if quota > 10%) or edit directly. Once Codex quota drops to `<= 10%`, stop invoking Codex CLI and perform edits directly while keeping full review/test/E2E gates.
