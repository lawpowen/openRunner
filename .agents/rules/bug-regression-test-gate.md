---
trigger: always_on
description: Mandatory regression test gate for every user-reported bug or issue in openRunner
---

# Bug Regression Test Gate (Mandatory)

Whenever the user reports a bug, crash, data error, UI flaw, or broken flow in `openRunner`:

1. **Always add a corresponding automated regression test** in the same change:
   - Pure logic / format / schema / sync / math / export guard bugs → unit test in `packages/core/test/*.test.ts` (Vitest).
   - Hub / proxy / snapshot API bugs → test in `apps/sync-server/test/server.test.mjs` (`node --test`).
   - UI / navigation / lifecycle / end-to-end flow bugs → assertion in `scripts/e2e-app-audit.mjs` (headless Chrome across mobile dark `volt 390×844` and desktop light `ekiden 1280×800`).
   - Name or comment each regression test with the exact symptom/error message so future failures immediately pinpoint the guarded behavior.
2. **Never mark a bug fixed without running the relevant test gates** and confirming green output:
   - `npm.cmd test --workspace=@openrunner/core`
   - `node --test apps/sync-server/test/server.test.mjs`
   - `npm.cmd run typecheck`
   - `node scripts/e2e-app-audit.mjs` (when UI, export, or user flows change)
3. **Update the Regression Registry below** in the same commit whenever a user-reported bug is fixed.

---

## Regression Registry

| Version | Reported Bug / Symptom | Root Cause | Automated Regression Test |
| --- | --- | --- | --- |
| `v0.1.28` | Comprehensive audit fixes: (1) GPX `<totalDistance>` ignored for trackpoints/laps/GAP; (2) Companion GPX+TCX merge left inflated GPX tracks/laps/GAP; (3) Branch B sync merge reverted downward distance/lap calibration & shoe edits/clears; (4) `PlanScreen` Watch HR Merge button only closed detail modal; (5) `ActivityDetailModal` & `WorkoutLogModal` hid retired shoe chips & left stale TRIMP; (6) `WatchHrMergeModal` failed third-party `.fit` CRC; (7) `deleteActivity` left deleted-only workouts stuck `completed`; (8) Force Pull & Restore Revision scheduled auto-sync back over pulled/rolled-back data; (9) Health Connect imports skipped `shoeId` auto-binding; (10) `server.test.mjs` occasionally hit WHATWG bad port on ephemeral port 0 | Missing `reconcileTrackpointsToDistance` in `parseGpxActivity`/`fuseCompanionIntoPrimary`, missing `updatedAt` & drift-aware conflict resolution in `syncMerge.ts`, no-op handler in `PlanScreen.tsx`, `activeShoes` filtering out currently attached retired shoe, `ignoreFitCrc: false`, `deleteActivity` not resetting status, `importFullJsonBackup` always scheduling auto-sync, Health Connect import saving before matching workout/shoe, unguarded `port: 0` in `server.test.mjs` | `packages/core/test/running-formats.test.ts` (GPX `<totalDistance>` + jittered GPX+TCX companion reconciliation); `packages/core/test/sync-merge.test.ts` (`updatedAt` & legacy drift-reconciled conflict merge); `apps/mobile/test/sqlite-fk-upserts.test.mjs` (`updated_at` column + static wiring checks); `apps/sync-server/test/server.test.mjs` (safe ephemeral port helper) |
| `v0.1.27` | (1) Selecting/saving a shoe (`361° 飞燃 5 Mix`) on an activity in Android leaves `activities.shoe_id` empty after save/sync; batch file import skips `shoeId` auto-assignment. (2) Xiaomi `12/20` TCX shows `10.64 km / 6:38 /km` in summary but `13.6 km`, `GAP 5:09 /km`, `14 splits`, `rTSS 130` | (1) All 7 SQLite upserts in `repository.ts` used `INSERT OR REPLACE`, firing `ON DELETE SET NULL`/`CASCADE` on FKs; `DataMigrationSection.tsx` lacked `resolveImportedActivityShoeId`. (2) `parseTcxActivity` / `parseFitActivity` / `ActivityDetailModal` never reconciled raw 1Hz Haversine `cumDistanceM` (`13,689.5 m`, `+28.6%` zig-zag drift) to authoritative `<Lap><DistanceMeters>` (`10,641 m`) | `apps/mobile/test/sqlite-fk-upserts.test.mjs`; `packages/core/test/running-formats.test.ts` (noisy 1Hz TCX drift reconciliation test) |
| `v0.1.26` | 35B AI Coach inverts TSB sign (`+5~+15` as build zone), triggers false ACWR alarms in cold-start/low-CTL base, contradicts ATL target vs scheduled workouts, fabricates citations (`Banister 1985`, `Ted Simola`), leaks `mem-...` IDs & stores universal formulas in Coach Memory | Missing deterministic PMC/small-denominator diagnostics, knowledge router/citation whitelist, forward week load simulator, memory firewall, and L4 output verifier/silent rewrite | `packages/core/test/agent-harness.test.ts`; `packages/core/test/agent-context.test.ts` (22 tools); `scripts/verify-coach-harness-live.mjs` |
| `v0.1.25` | Same-day `manual` check-in and watch `.tcx` run duplicated (e.g. Dec 22 `6 km` × 2 = `12 km`) with no in-app delete button or duplicate cleanup | `isSamePhysicalRun` only checked `±3 min`, missing same-day manual-vs-sensor runs; `ActivityDetailModal` had no delete UI | `packages/core/test/duplicate-detection.test.ts`; `scripts/e2e-app-audit.mjs` (Journey 6 inline guarded delete) |
| `v0.1.24` | Android export/copy full backup crashes with `ExpoClipboard.setStringAsync` `TransactionTooLargeException: data parcel size 4039780 bytes` | Android Binder IPC rejects large clipboard parcels (~1 MB limit), and `deliverExportedFile` called `Clipboard.setStringAsync` directly on 4 MB backups | `packages/core/test/export-guard.test.ts`; `scripts/e2e-app-audit.mjs` (Journey 7 Data Migration export controls) |
| `v0.1.23` | Stage 2 week expansion fails schema validation on rest/cross-training days (`duration.seconds >= 5`, `target: received null`) | LLMs emit `seconds: 0`, `target: null`, `alternative: null`, or empty `steps` on rest/cross-training workouts | `packages/core/test/schema-ai.test.ts` (Stage 2 rest-day & null-field repair tests); `scripts/e2e-app-audit.mjs` (Journey 4 dirty rest-day JSON import) |
| `v0.1.23` | "Create Plan with AI" hijacked into blind chat / fake `City Waterfront Half Marathon` title instead of parameter form -> In-App / Copy Prompt | Missing structured builder entry, over-eager regex intent routing, hardcoded fallback race title | `packages/core/test/schema-ai.test.ts`; `scripts/e2e-app-audit.mjs` (Journey 2 & Journey 3) |
| `v0.1.22` | Run HUD elapsed/moving timer only updates every ~5s on real outdoor GPS | `distanceIntervalM: 1` + MIUI/HyperOS batching background GPS fixes without a wall-clock HUD heartbeat | `scripts/e2e-app-audit.mjs` (Journey 5 Simulator live timer ticking) |
| `v0.1.21` | AI chat-generated plans and patches did not appear in Proposals Inbox | Chat generation saved locally in `aiChatStore` without persisting `ai_proposals` or syncing status | `scripts/e2e-app-audit.mjs` (Journey 2 & Journey 3 bidirectional proposal sync) |
| `v0.1.16` | Shoe mileage double-counted and reverted on Homelab sync; AI could silently overwrite shoe totals | Missing `mileageBaselineDate`/`mileageLocked`, `mergeShoes` used `Math.max(initialDistanceMeters)` | `packages/core/test/shoe-mileage-lock.test.ts`; `scripts/e2e-app-audit.mjs` (Journey 6 Shoe Lock modal) |
| `v0.1.16` | Completed workouts still showed `Start Workout` and could be re-started on `RunScreen` | Lifecycle guards missing on `WorkoutCard`, `WorkoutDetailModal`, `PlanScreen`, and `RunScreen` auto-loader | `scripts/e2e-app-audit.mjs` (Journey 4 & Journey 5) |
| `v0.1.15` | Multi-route recap posters lacked templates, shape stacking, and multi-country pins | Single-city heatmap only | `packages/core/test/recap-v2.test.ts`; `scripts/e2e-app-audit.mjs` (Journey 6 Recap Studio v2) |
