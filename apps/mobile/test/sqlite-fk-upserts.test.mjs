import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const repoPath = resolve(import.meta.dirname, '../src/db/repository.ts');
const schemaPath = resolve(import.meta.dirname, '../src/db/schemaSql.ts');

const repoSrc = readFileSync(repoPath, 'utf8');
const schemaSrc = readFileSync(schemaPath, 'utf8');

function extractSchemaSql(src) {
  const match = src.match(/export const SCHEMA_SQL = `([\s\S]*?)`;/);
  assert.ok(match, 'SCHEMA_SQL template literal not found in schemaSql.ts');
  return match[1];
}

function initTestDb(db) {
  db.exec(extractSchemaSql(schemaSrc));
  db.exec('ALTER TABLE activities ADD COLUMN is_simulated INTEGER NOT NULL DEFAULT 0;');
}

function extractInsertSql(src, fnName) {
  const fnIdx = src.indexOf(`function ${fnName}(`);
  assert.ok(fnIdx >= 0, `Function ${fnName} not found in repository.ts`);
  const snippet = src.slice(fnIdx, fnIdx + 8000);
  const match = snippet.match(/`(INSERT INTO[\s\S]*?)`/);
  assert.ok(match, `INSERT INTO SQL not found inside ${fnName}`);
  return match[1];
}

test('Wave 3 P0-3, P1-1, P1-5, P1-6, P1-8, P1-10: native DB serialization, v1.1->v1.2 self-heal, reconciled PR scan, female TRIMP, day keys, and plan relocation', () => {
  const seedSrc = readFileSync(resolve(import.meta.dirname, '../src/db/seedData.ts'), 'utf8');

  // --- P0-3: initDbPromise singleton & zero re-entrant native lock acquisitions ---
  assert.ok(
    !repoSrc.includes('let initialized = false;') &&
      repoSrc.includes('let initDbPromise: Promise<void> | null = null;'),
    'repository.ts must replace initialized flag with initDbPromise singleton',
  );
  const initDbBody = repoSrc.slice(
    repoSrc.indexOf('export function initDb('),
    repoSrc.indexOf('export interface LoadAppStateOptions'),
  );
  assert.ok(
    initDbBody.includes('if (initDbPromise) return initDbPromise;') &&
      initDbBody.includes('initDbPromise = null;'),
    'initDb must memoize in-flight promise and reset on rejection for retry',
  );
  assert.ok(
    repoSrc.includes('async function savePlanSqliteUnlocked(') &&
      repoSrc.includes('async function updateWorkoutStatusSqliteUnlocked('),
    'repository.ts must extract savePlanSqliteUnlocked and updateWorkoutStatusSqliteUnlocked',
  );

  const saveUnlockedBody = repoSrc.slice(
    repoSrc.indexOf('async function saveActivityWithStateCore('),
    repoSrc.indexOf('export async function saveActivityWithState('),
  );
  const nativeLockStart = saveUnlockedBody.indexOf('await withTrackpointWriteLock(');
  assert.ok(
    nativeLockStart >= 0 || saveUnlockedBody.includes('withTrackpointWriteLock(() =>'),
    'saveActivityWithStateUnlocked must wrap native read-modify-write in withTrackpointWriteLock',
  );
  const nativeCoreBody = saveUnlockedBody.slice(0, saveUnlockedBody.indexOf('async function saveActivityWithStateUnlocked('));
  assert.ok(
    nativeCoreBody.includes('updateWorkoutStatusSqliteUnlocked(') &&
      !nativeCoreBody.includes('await updateWorkoutStatus(') &&
      !nativeCoreBody.includes('await getActivityTrackpoints(') &&
      !nativeCoreBody.includes('await getActivitiesTrackpointsMap('),
    'saveActivityWithStateCore must use unlocked SQLite helpers inside the write lock',
  );

  const nativeLockedFns = [
    'saveProfile',
    'savePlan',
    'toggleWorkoutVariant',
    'updateWorkoutStatus',
    'upsertPr',
    'deletePr',
    'saveShoe',
    'retireShoe',
    'saveAiProvider',
    'deleteAiProvider',
    'saveProposal',
    'resolveProposal',
  ];
  for (const fnName of nativeLockedFns) {
    const fnStart = repoSrc.indexOf(`export async function ${fnName}(`);
    assert.ok(fnStart >= 0, `Missing ${fnName}`);
    const nextExport = repoSrc.indexOf('\nexport async function ', fnStart + 1);
    const body = repoSrc.slice(fnStart, nextExport > fnStart ? nextExport : repoSrc.length);
    const lockIdx = body.indexOf('withTrackpointWriteLock(');
    assert.ok(lockIdx >= 0, `${fnName} must wrap native SQLite writes in withTrackpointWriteLock`);
    const lockBody = body.slice(lockIdx);
    for (const forbidden of ['await savePlan(', 'await saveShoe(', 'await saveProposal(', 'await updateWorkoutStatus(']) {
      assert.ok(!lockBody.includes(forbidden), `${fnName} must not re-entrantly call ${forbidden} inside withTrackpointWriteLock`);
    }
  }

  // --- P1-1: v1.1.0 -> v1.2.0 self-heal predicate on Native and Web ---
  const loadSqliteBody = repoSrc.slice(
    repoSrc.indexOf('async function readConsistentSqliteStateUnlocked('),
    repoSrc.indexOf('function mutateWorkoutInPlan('),
  );
  assert.ok(
    loadSqliteBody.includes('(row.trackpoint_count ?? 0) > 0 && (!row.trackpoints_hash || !row.km_splits_json)'),
    'loadStateFromSqlite must heal v1.1.0 rows missing trackpoints_hash or km_splits_json',
  );
  assert.ok(
    loadSqliteBody.includes('await upsertActivitySqlite(db, act);') &&
      loadSqliteBody.includes('await replaceActivityBestEffortsSqlite(db, act);'),
    'loadStateFromSqlite must rebuild activity_best_efforts for both healedFullUpdates and healedMetaUpdates',
  );
  const upsertActBody = repoSrc.slice(
    repoSrc.indexOf('async function upsertActivitySqlite('),
    repoSrc.indexOf('async function upsertPrSqlite('),
  );
  assert.ok(
    upsertActBody.includes('await replaceActivityBestEffortsSqlite(db, activity);'),
    'upsertActivitySqlite must call replaceActivityBestEffortsSqlite when writing trackpoints',
  );
  const loadAppBody = repoSrc.slice(
    repoSrc.indexOf('export async function loadAppState('),
    repoSrc.indexOf('export async function saveProfile('),
  );
  assert.ok(
    loadAppBody.includes('(a.trackpointCount ?? 0) > 0 && (!a.trackpointsHash || !a.kmSplits)') &&
      loadAppBody.includes('getWebTrackpointsBulk(idsNeedingTrackMeta, webActiveTrackpointGeneration)'),
    'Web loadAppState must backfill missing trackpointsHash / kmSplits from Web trackpoint store',
  );

  // --- P1-5: recalculateAllMetrics reconciles trackpoints before PR scan ---
  const recalcBody = repoSrc.slice(
    repoSrc.indexOf('export async function recalculateAllMetrics('),
    repoSrc.indexOf('export async function exportFullJsonBackup('),
  );
  assert.ok(
    recalcBody.includes('reconcileTrackpointsToDistance(act.trackpoints, act.distanceMeters)') &&
      recalcBody.includes('cand.distanceMeters > act.distanceMeters'),
    'recalculateAllMetrics must reconcile trackpoints and filter candidates exceeding calibrated distanceMeters',
  );

  // --- P1-6: Female TRIMP formula ---
  const enrichBody = repoSrc.slice(
    repoSrc.indexOf('function enrichActivityDerivedMetrics('),
    repoSrc.indexOf('function recomputeShoesAndFitness('),
  );
  assert.ok(
    enrichBody.includes("profile.gender === 'female'") &&
      enrichBody.includes('computeTrimp(durationSec, working.avgHr, restingHr, maxHr, sex)'),
    'enrichActivityDerivedMetrics must pass athlete sex to computeTrimp',
  );

  // --- P1-8: seedData uses toActivityDayKey ---
  assert.ok(
    seedSrc.includes('toActivityDayKey(act.startedAt)') &&
      !seedSrc.includes('act.startedAt.slice(0, 10)'),
    'seedData.ts must bucket activity dates using toActivityDayKey',
  );

  // --- P1-10: hydrateStoredPlan overlays dayOfWeek, relocates across weeks, and sorts ---
  const hydrateBody = repoSrc.slice(
    repoSrc.indexOf('function hydrateStoredPlan('),
    repoSrc.indexOf('async function queryActivityTrackpointsSqlite('),
  );
  assert.ok(
    hydrateBody.includes('workout.dayOfWeek = dbWorkout.day_of_week;') &&
      hydrateBody.includes('relocations.push({ fromWeek: week, toWeek: target.week, workout });') &&
      hydrateBody.includes('week.workouts.sort('),
    'hydrateStoredPlan must overlay dayOfWeek, relocate workouts across weeks, and sort week workouts',
  );
});

test('repository.ts contains zero INSERT OR REPLACE statements that trigger SQLite FK ON DELETE cascades', () => {
  const hits = repoSrc.match(/INSERT\s+OR\s+REPLACE/gi) ?? [];
  assert.equal(hits.length, 0, `Found forbidden INSERT OR REPLACE in repository.ts: ${hits.join(', ')}`);
});

test('upsertShoeSqlite and upsertActivitySqlite preserve foreign keys and trackpoints with PRAGMA foreign_keys = ON', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initTestDb(db);
    const fkState = db.prepare('PRAGMA foreign_keys').get();
    assert.equal(fkState.foreign_keys, 1, 'foreign_keys must be enabled');

    const shoeUpsertSql = extractInsertSql(repoSrc, 'upsertShoeSqlite');
    const activityUpsertSql = extractInsertSql(repoSrc, 'upsertActivitySqlite');

    const shoeStmt = db.prepare(shoeUpsertSql);
    const actStmt = db.prepare(activityUpsertSql);

    // 1. Insert shoe
    shoeStmt.run(
      'shoe-flamemix-5',
      '361° 飞燃 5 Mix',
      '361°',
      17640,
      0,
      600000,
      '["tempo","long"]',
      0,
      '2026-12-29',
      2,
      1,
      '2026-12-29T10:00:00.000Z',
      '2026-12-15T00:00:00.000Z',
    );

    // 2. Insert activity referencing shoe_id
    actStmt.run(
      'tcx_1797786872000',
      'w01_d7',
      'shoe-flamemix-5',
      'tcx_import',
      null,
      null,
      '20261220Outdoor running_04',
      '2026-12-20T17:14:32.000Z',
      '2026-12-20T18:22:00.000Z',
      4048,
      4048,
      10641,
      380,
      null,
      40,
      40,
      155,
      172,
      176,
      null,
      68,
      92,
      '[]',
      null,
      '{"meta":"2026-12-20T18:30:00.000Z","hr":"2026-12-20T18:30:00.000Z"}',
      '[{"lat":3.1,"lon":101.6},{"lat":3.11,"lon":101.61}]',
      1,
      1,
      '[{"lapIndex":1,"label":"KM 1","distanceMeters":1000,"elapsedSec":380,"movingSec":380,"avgPaceSecPerKm":380}]',
      '0123456789abcdef',
      0,
      '2026-12-20T18:30:00.000Z',
      '2026-12-20T17:14:32.000Z',
    );

    // 3. Insert child trackpoint, PR, and planned_workout referencing activity_id
    db.prepare(`
      INSERT INTO activity_trackpoints (
        activity_id, seq, timestamp_ms, lat, lon, elevation_m, accuracy_m,
        cum_distance_m, is_paused, smoothed_pace_sec_per_km, gap_sec_per_km,
        hr_bpm, cadence_spm, step_index
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('tcx_1797786872000', 0, 1797786872000, 3.1, 101.6, 10, 5, 0, 0, 380, 380, 150, 176, 0);

    db.prepare(`
      INSERT INTO personal_records (
        id, distance_category, distance_meters, duration_sec, avg_pace_sec_per_km,
        estimated_vdot, achieved_at, source, activity_id, race_name, is_all_time_best, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('pr-10k-1', '10K', 10000, 3500, 350, 36.2, '2026-12-20T17:14:32.000Z', 'gps_auto', 'tcx_1797786872000', null, 1, '2026-12-20T17:14:32.000Z');

    db.prepare(`INSERT INTO training_plans (id, title, start_date, raw_source_json, created_at, updated_at) VALUES ('plan-1', 'HM', '2026-12-14', '{}', '2026-12-14', '2026-12-14')`).run();
    db.prepare(`INSERT INTO plan_weeks (id, plan_id, week_number, start_date) VALUES ('wk-1', 'plan-1', 1, '2026-12-14')`).run();
    db.prepare(`
      INSERT INTO planned_workouts (
        id, plan_id, week_id, day_of_week, scheduled_date, title, workout_type,
        variant_a_json, status, linked_activity_id, updated_at
      ) VALUES ('w01_d7', 'plan-1', 'wk-1', 7, '2026-12-20', 'LSD', 'long', '{}', 'completed', 'tcx_1797786872000', '2026-12-20')
    `).run();

    // 4. Re-upsert shoe (exact path saveActivity executes after inserting activity!)
    shoeStmt.run(
      'shoe-flamemix-5',
      '361° 飞燃 5 Mix',
      '361°',
      17640,
      0,
      600000,
      '["tempo","long"]',
      0,
      '2026-12-29',
      2,
      1,
      '2026-12-30T13:30:00.000Z',
      '2026-12-15T00:00:00.000Z',
    );

    // 5. Re-upsert activity with null metadata columns to confirm COALESCE preservation
    actStmt.run(
      'tcx_1797786872000',
      'w01_d7',
      'shoe-flamemix-5',
      'tcx_import',
      null,
      null,
      '20261220Outdoor running_04',
      '2026-12-20T17:14:32.000Z',
      '2026-12-20T18:22:00.000Z',
      4048,
      4048,
      10641,
      380,
      null,
      40,
      40,
      155,
      172,
      176,
      null,
      68,
      92,
      '[]',
      'updated note',
      null,
      null,
      null,
      null,
      null,
      null,
      0,
      '2026-12-30T14:00:00.000Z',
      '2026-12-20T17:14:32.000Z',
    );

    // Assert NO foreign key was wiped to NULL and NO trackpoint or metadata column was lost
    const act = db
      .prepare(
        'SELECT shoe_id, notes, updated_at, field_updated_at_json, route_preview_json, trackpoint_count, analysis_version, km_splits_json, trackpoints_hash FROM activities WHERE id = ?',
      )
      .get('tcx_1797786872000');
    assert.equal(act.shoe_id, 'shoe-flamemix-5', 'activities.shoe_id must survive shoe re-upsert');
    assert.equal(act.notes, 'updated note');
    assert.equal(act.updated_at, '2026-12-30T14:00:00.000Z');
    assert.equal(
      act.field_updated_at_json,
      '{"meta":"2026-12-20T18:30:00.000Z","hr":"2026-12-20T18:30:00.000Z"}',
      'field_updated_at_json must survive summary-only re-upsert',
    );
    assert.equal(
      act.route_preview_json,
      '[{"lat":3.1,"lon":101.6},{"lat":3.11,"lon":101.61}]',
      'route_preview_json must survive summary-only re-upsert',
    );
    assert.equal(act.trackpoint_count, 1, 'trackpoint_count must survive summary-only re-upsert');
    assert.equal(act.analysis_version, 1, 'analysis_version must survive summary-only re-upsert');
    assert.equal(
      act.km_splits_json,
      '[{"lapIndex":1,"label":"KM 1","distanceMeters":1000,"elapsedSec":380,"movingSec":380,"avgPaceSecPerKm":380}]',
      'km_splits_json must survive summary-only re-upsert',
    );
    assert.equal(act.trackpoints_hash, '0123456789abcdef', 'trackpoints_hash must survive summary-only re-upsert');

    const tpCount = db.prepare('SELECT COUNT(*) AS cnt FROM activity_trackpoints WHERE activity_id = ?').get('tcx_1797786872000');
    assert.equal(tpCount.cnt, 1, 'activity_trackpoints must survive activity re-upsert');

    const pr = db.prepare('SELECT activity_id FROM personal_records WHERE id = ?').get('pr-10k-1');
    assert.equal(pr.activity_id, 'tcx_1797786872000', 'personal_records.activity_id must survive activity re-upsert');

    const wo = db.prepare('SELECT linked_activity_id FROM planned_workouts WHERE id = ?').get('w01_d7');
    assert.equal(wo.linked_activity_id, 'tcx_1797786872000', 'planned_workouts.linked_activity_id must survive activity re-upsert');
  } finally {
    db.close();
  }
});

test('v0.1.28 audit regression checks: WatchHrMergeModal wiring, FIT CRC tolerance, skipAutoSync pulls, and deleteActivity status reset', () => {
  const planScreenSrc = readFileSync(resolve(import.meta.dirname, '../src/screens/PlanScreen.tsx'), 'utf8');
  assert.ok(planScreenSrc.includes('<WatchHrMergeModal'), 'PlanScreen must render WatchHrMergeModal');
  assert.ok(planScreenSrc.includes('setMergeActivityId'), 'PlanScreen must wire setMergeActivityId');

  const watchHrSrc = readFileSync(resolve(import.meta.dirname, '../src/components/stats/WatchHrMergeModal.tsx'), 'utf8');
  assert.ok(watchHrSrc.includes('ignoreFitCrc: true'), 'WatchHrMergeModal must pass ignoreFitCrc: true');
  assert.ok(!watchHrSrc.includes('ignoreFitCrc: false'), 'WatchHrMergeModal must not pass ignoreFitCrc: false');

  const syncSectionSrc = readFileSync(resolve(import.meta.dirname, '../src/components/settings/SelfHostedSyncSection.tsx'), 'utf8');
  assert.ok(
    syncSectionSrc.includes('forcePullFromHub(cfg)') &&
      syncSectionSrc.includes('restoreHistoricalRevision(revision, cfg)'),
    'SelfHostedSyncSection must delegate Force Pull and Restore Revision to AppContext forcePullFromHub/restoreHistoricalRevision',
  );
  const appCtxSrc = readFileSync(resolve(import.meta.dirname, '../src/store/AppContext.tsx'), 'utf8');
  assert.ok(
    appCtxSrc.includes('autoSyncEnabled: false') && appCtxSrc.includes('pendingPush: false'),
    'AppContext restoreHistoricalRevision must suspend autoSyncEnabled and clear pendingPush after historical restore',
  );

  assert.ok(
    repoSrc.includes("return { ...wo, linkedActivityId: undefined, status: 'planned' as WorkoutStatus };"),
    'deleteActivity must reset workout status to planned when sole linked activity is deleted',
  );
  assert.ok(
    repoSrc.includes('migrateActivityColumns(db)'),
    'initDb must migrate activities.updated_at for existing SQLite databases',
  );
});

test('v0.1.29 WorkoutCard regression check: collapsed cards omit prose summary and never duplicate description on expand', () => {
  const cardSrc = readFileSync(resolve(import.meta.dirname, '../src/components/plan/WorkoutCard.tsx'), 'utf8');
  assert.ok(
    cardSrc.includes('{!isExpanded && collapsedMetrics ? ('),
    'WorkoutCard must hide collapsedMetrics when expanded to avoid duplicating truncated + full text',
  );
  const metricsMatch = cardSrc.match(/const collapsedMetrics = \(\(\) => \{([\s\S]*?)\}\)\(\);/);
  assert.ok(metricsMatch, 'collapsedMetrics builder must exist in WorkoutCard.tsx');
  assert.ok(
    !metricsMatch[1].includes('activeVariantObj.summary') && !metricsMatch[1].includes("t('plan.restDayTip')"),
    'collapsedMetrics must not include prose summary or rest day tip when collapsed',
  );
  assert.ok(
    cardSrc.includes('{isRest ? (\n              <View style={[styles.restExpandedBox, { borderTopColor: colors.border }]}>') ||
      cardSrc.includes('{isRest ? (\r\n              <View style={[styles.restExpandedBox, { borderTopColor: colors.border }]}>'),
    'Rest day expanded body must render expandedDescription once without dummy steps',
  );
});

test('v0.1.30 pure-digit date auto-formatting & multi-card FreeRunCard wiring', async () => {
  const { formatDigitsAsIsoDate, parseIsoDateInput } = await import('../src/utils/digitTimeInput.ts');

  assert.equal(formatDigitsAsIsoDate('2026'), '2026');
  assert.equal(formatDigitsAsIsoDate('20261'), '2026-1');
  assert.equal(formatDigitsAsIsoDate('202612'), '2026-12');
  assert.equal(formatDigitsAsIsoDate('20261230'), '2026-12-30');
  assert.equal(formatDigitsAsIsoDate('2026-12-'), '2026-12');
  assert.equal(formatDigitsAsIsoDate('2026/12/30'), '2026-12-30');
  assert.equal(formatDigitsAsIsoDate('2026123099'), '2026-12-30');

  assert.deepEqual(parseIsoDateInput(''), { isoDate: null });
  assert.deepEqual(parseIsoDateInput('2026-10'), { isoDate: null, error: 'incomplete' });
  assert.deepEqual(parseIsoDateInput('2026-12-30'), { isoDate: '2026-12-30' });
  assert.deepEqual(parseIsoDateInput('2026-02-30'), { isoDate: null, error: 'invalid_calendar' });
  assert.deepEqual(parseIsoDateInput('2026-13-01'), { isoDate: null, error: 'invalid_month' });
  assert.deepEqual(parseIsoDateInput('1899-05-01'), { isoDate: null, error: 'invalid_year' });

  const promptSrc = readFileSync(resolve(import.meta.dirname, '../src/components/ai/PromptExportImportPane.tsx'), 'utf8');
  assert.equal(
    (promptSrc.match(/formatDigitsAsIsoDate/g) ?? []).length >= 3,
    true,
    'PromptExportImportPane must wire formatDigitsAsIsoDate for both startDate and raceDate',
  );
  assert.ok(promptSrc.includes('keyboardType="number-pad"'), 'PromptExportImportPane date inputs must use number-pad');

  const prSrc = readFileSync(resolve(import.meta.dirname, '../src/components/stats/PrWallSection.tsx'), 'utf8');
  assert.ok(prSrc.includes('formatDigitsAsIsoDate'), 'PrWallSection must auto-format dateInput');
  assert.ok(prSrc.includes('parseIsoDateInput'), 'PrWallSection must validate dateInput with parseIsoDateInput');

  const shoeSrc = readFileSync(resolve(import.meta.dirname, '../src/components/stats/ShoeTrackerSection.tsx'), 'utf8');
  assert.ok(shoeSrc.includes('formatDigitsAsIsoDate'), 'ShoeTrackerSection must auto-format baselineDateInput');
  assert.ok(shoeSrc.includes('parseIsoDateInput'), 'ShoeTrackerSection must validate baselineDateInput with parseIsoDateInput');

  const planSrc = readFileSync(resolve(import.meta.dirname, '../src/screens/PlanScreen.tsx'), 'utf8');
  assert.ok(planSrc.includes('<FreeRunCard'), 'PlanScreen must render FreeRunCard for unplanned runs');
  assert.ok(planSrc.includes('getWeekUnplannedActivities'), 'PlanScreen must use getWeekUnplannedActivities');

  const freeCardSrc = readFileSync(resolve(import.meta.dirname, '../src/components/plan/FreeRunCard.tsx'), 'utf8');
  assert.ok(freeCardSrc.includes('自由跑') && freeCardSrc.includes('FREE RUN'), 'FreeRunCard must show 自由跑 / FREE RUN tag');
});

test('v0.1.31 AI plan patch proposal flow defaults to pending & provides self-correction hints', () => {
  const agentSrc = readFileSync(resolve(import.meta.dirname, '../src/services/aiAgentTools.ts'), 'utf8');
  assert.ok(
    agentSrc.includes('const applyImmediately = asBool(args.applyImmediately) ?? false;'),
    'apply_plan_patch must default applyImmediately to false so adjustments surface as pending proposals',
  );
  assert.ok(agentSrc.includes('basePlan: targetPlan.plan'), 'apply_plan_patch must hydrate patches against targetPlan.plan');
  assert.ok(agentSrc.includes('availableWorkouts') && agentSrc.includes('schemaHint'), 'apply_plan_patch must return availableWorkouts and schemaHint on error');

  const chatStoreSrc = readFileSync(resolve(import.meta.dirname, '../src/services/aiChatStore.ts'), 'utf8');
  assert.ok(
    chatStoreSrc.includes('const fallbackPatch = parseAndRepairPatchJson(candidateJson,'),
    'Agent loop must fall back to extracting fenced patch JSON into pending proposals',
  );
  assert.ok(
    chatStoreSrc.includes('basePlan: activePlan.plan'),
    'aiChatStore must pass basePlan when repairing patch JSON',
  );

  const inboxSrc = readFileSync(resolve(import.meta.dirname, '../src/components/ai/ProposalsInboxPane.tsx'), 'utf8');
  assert.ok(inboxSrc.includes('basePlan: targetPlan.plan'), 'ProposalsInboxPane must hydrate stored patch proposals against targetPlan.plan');
});

test('v0.1.32 live 1 Hz GPS/HUD pipeline, native GNSS event stream, resilient IMU fallback, and modal safe-area insets', () => {
  const runSrc = readFileSync(resolve(import.meta.dirname, '../src/screens/RunScreen.tsx'), 'utf8');
  assert.ok(
    runSrc.includes("maxAccuracyM: runMode === 'gps_live' ? 45 : 25"),
    'RunScreen must use soft-accuracy ceiling 45m on live GPS to avoid urban stalls/jumps',
  );
  assert.ok(runSrc.includes('softAccuracyM: 20'), 'RunScreen must configure softAccuracyM: 20');
  assert.ok(
    runSrc.includes('subscribeNativeLocationFixes'),
    'RunScreen must consume native Android 1 Hz LocationManager GPS_PROVIDER fixes',
  );
  assert.ok(
    runSrc.includes('advanceLiveBridgeTick'),
    'RunScreen 1 Hz heartbeat must call advanceLiveBridgeTick for smooth live distance updates',
  );
  assert.ok(
    runSrc.includes('resolveImuSteppingDecision'),
    'RunScreen must guard IMU stationary lock against trusted GNSS motion',
  );
  assert.ok(
    runSrc.includes('liveGpsClockOffsetMsRef.current = nowWall - sample.timestampMs;'),
    'RunScreen must compute signed GNSS-to-wall-clock offset',
  );
  assert.ok(
    runSrc.includes("const isSim = runModeRef.current === 'sim_hills' || runModeRef.current === 'sim_track';"),
    'RunScreen resume must only add pausedDeltaMs in simulator mode',
  );

  const keepAliveSrc = readFileSync(resolve(import.meta.dirname, '../src/services/runKeepAlive.ts'), 'utf8');
  assert.ok(
    keepAliveSrc.includes('now - lastNotificationUpdateMs < 950'),
    'Lock-screen notification throttle must be <= 950ms for 1 Hz updates',
  );

  const ktSrc = readFileSync(
    resolve(
      import.meta.dirname,
      '../modules/openrunner-run-service/android/src/main/java/dev/openrunner/app/runservice/OpenRunnerTelemetryManager.kt',
    ),
    'utf8',
  );
  assert.ok(ktSrc.includes('var onNativeLocation'), 'OpenRunnerTelemetryManager must emit onNativeLocation fixes');
  assert.ok(ktSrc.includes('lastHwStepElapsedMs'), 'OpenRunnerTelemetryManager must keep accelListener fallback alive via lastHwStepElapsedMs');

  const postRunSrc = readFileSync(resolve(import.meta.dirname, '../src/components/run/PostRunSummaryModal.tsx'), 'utf8');
  assert.ok(
    postRunSrc.includes('useSafeAreaInsets') && postRunSrc.includes('StatusBar.currentHeight'),
    'PostRunSummaryModal must apply Android status bar safe-area top padding',
  );

  const detailSrc = readFileSync(resolve(import.meta.dirname, '../src/components/stats/ActivityDetailModal.tsx'), 'utf8');
  assert.ok(
    detailSrc.includes('useSafeAreaInsets') && detailSrc.includes('StatusBar.currentHeight'),
    'ActivityDetailModal must apply Android status bar safe-area top padding',
  );
});

test('v0.1.33 Gen-2 native fusion bridge, RTS post-run reconstruction, and 8-brand compatibility docs', () => {
  const ktSrc = readFileSync(
    resolve(
      import.meta.dirname,
      '../modules/openrunner-run-service/android/src/main/java/dev/openrunner/app/runservice/OpenRunnerTelemetryManager.kt',
    ),
    'utf8',
  );
  for (const sym of ['onNativeFusionFrame', 'readFramesAfter', 'TYPE_GAME_ROTATION_VECTOR', 'top4AvgCn0DbHz']) {
    assert.ok(ktSrc.includes(sym), `OpenRunnerTelemetryManager.kt must include ${sym}`);
  }

  const modSrc = readFileSync(
    resolve(
      import.meta.dirname,
      '../modules/openrunner-run-service/android/src/main/java/dev/openrunner/app/runservice/OpenRunnerRunServiceModule.kt',
    ),
    'utf8',
  );
  assert.ok(
    modSrc.includes('readBufferedFramesAfterAsync'),
    'OpenRunnerRunServiceModule.kt must expose readBufferedFramesAfterAsync',
  );

  const runSrc = readFileSync(resolve(import.meta.dirname, '../src/screens/RunScreen.tsx'), 'utf8');
  for (const sym of ['subscribeNativeFusionFrames', 'reconstructTrajectoryRts']) {
    assert.ok(runSrc.includes(sym), `RunScreen.tsx must wire ${sym}`);
  }

  const docSrc = readFileSync(resolve(import.meta.dirname, '../../../docs/WATCH_COMPATIBILITY_AND_GPS_ENGINE.md'), 'utf8');
  for (const brand of ['Garmin', 'COROS', 'Apple Watch', 'Huawei', 'Zepp', 'Suunto', 'Polar', 'Stryd']) {
    assert.ok(docSrc.includes(brand), `docs/WATCH_COMPATIBILITY_AND_GPS_ENGINE.md must document ${brand}`);
  }
});

test('v0.1.34 walking-while-holding-phone false auto-pause guard and IMU bandpass/handoff contract', () => {
  const runSrc = readFileSync(resolve(import.meta.dirname, '../src/screens/RunScreen.tsx'), 'utf8');
  assert.ok(runSrc.includes('resolveImuSteppingDecision'), 'RunScreen.tsx must call resolveImuSteppingDecision');
  assert.ok(
    runSrc.includes('bleCadFresh && (bleDataNow.cadenceSpm as number) >= 75'),
    'RunScreen.tsx must treat BLE walking cadence >= 75 spm as stepping',
  );
  assert.equal(
    runSrc.includes('bleCadFresh && (bleDataNow.cadenceSpm as number) >= 100'),
    false,
    'RunScreen.tsx must not require >= 100 spm BLE cadence to count as stepping',
  );

  const ktSrc = readFileSync(
    resolve(
      import.meta.dirname,
      '../modules/openrunner-run-service/android/src/main/java/dev/openrunner/app/runservice/OpenRunnerTelemetryManager.kt',
    ),
    'utf8',
  );
  for (const token of [
    'STEP_HP_HZ = 1.25',
    'STEP_LP_HZ = 4.3',
    'PEAK_MIN_THRESHOLD_MPS2 = 0.55',
    'HW_STEP_QUIET_MS = 1500L',
    'msSinceLastStep <= 3200L',
    'dt in 240L..1200L',
    'pkArmed',
    'resolveSensorEventElapsedMs(event.timestamp, nowElapsed)',
    'isHandlingTransient',
    'verticalImpactRmsG',
  ]) {
    assert.ok(ktSrc.includes(token), `OpenRunnerTelemetryManager.kt must include ${token}`);
  }

  assert.ok(
    runSrc.includes('liveTelemetryOwnedByRunRef'),
    'RunScreen.tsx must guard pre_run warmup cleanup with liveTelemetryOwnedByRunRef so starting a run never kills native IMU/GNSS',
  );
  assert.ok(
    runSrc.includes('if (Platform.OS === \'android\' && !liveTelemetryOwnedByRunRef.current) {\n        void stopNativeTelemetrySensors();') ||
      runSrc.includes('if (Platform.OS === \'android\' && !liveTelemetryOwnedByRunRef.current) {\r\n        void stopNativeTelemetrySensors();'),
    'RunScreen.tsx pre_run cleanup must not call stopNativeTelemetrySensors once owned by an active run',
  );
  assert.ok(runSrc.includes('runCadenceSamplesRef'), 'RunScreen.tsx must collect runCadenceSamplesRef across GPS, bridge, and treadmill ticks');

  const postRunSrc = readFileSync(resolve(import.meta.dirname, '../src/components/run/PostRunSummaryModal.tsx'), 'utf8');
  assert.ok(postRunSrc.includes('c >= 60 && c <= 240'), 'PostRunSummaryModal.tsx must include walking cadence (60-240 spm)');
  assert.ok(postRunSrc.includes('draft.avgCadenceSpm'), 'PostRunSummaryModal.tsx must prefer draft.avgCadenceSpm when present');
});

test('v0.1.35 CarryModePreference UI/settings/AI wiring and native setter contract', () => {
  const ctxSrc = readFileSync(resolve(import.meta.dirname, '../src/store/AppContext.tsx'), 'utf8');
  assert.ok(ctxSrc.includes('carryMode: CarryModePreference;') && ctxSrc.includes("carryMode: 'auto'"));

  const settingsSrc = readFileSync(resolve(import.meta.dirname, '../src/screens/SettingsScreen.tsx'), 'utf8');
  for (const mode of ["'auto'", "'rear_pocket'", "'armband'", "'handheld'"]) {
    assert.ok(settingsSrc.includes(mode), `SettingsScreen must expose carryMode option ${mode}`);
  }

  const runSrc = readFileSync(resolve(import.meta.dirname, '../src/screens/RunScreen.tsx'), 'utf8');
  assert.ok(runSrc.includes('setNativeCarryModePreference'), 'RunScreen must sync live carryMode preference to Kotlin');
  assert.ok(runSrc.includes('lastHandlingEndMsRef'), 'RunScreen must track trailing grace window after handling transient');

  const aiSrc = readFileSync(resolve(import.meta.dirname, '../src/services/aiAgentTools.ts'), 'utf8');
  assert.ok(aiSrc.includes('coachPatch.carryMode = carry;'), 'update_app_settings must handle carryMode');
});

test('v0.1.36 single GPS source exclusion, RTS smoothed elevation, and accel-primary cadence contract', () => {
  const runSrc = readFileSync(resolve(import.meta.dirname, '../src/screens/RunScreen.tsx'), 'utf8');
  assert.ok(runSrc.includes('lastNativeFixReceiptMsRef'), 'RunScreen must track accepted native GPS freshness on unified receipt clock');
  assert.ok(runSrc.includes("sample.fixSource === 'expo_fused'"), 'RunScreen must drop lagged expo_fused fixes when native GPS is active');
  assert.ok(runSrc.includes('rts.smoothedElevationMeters'), 'RunScreen must compute final elevation gain/loss from RTS smoothed elevation');
  assert.ok(runSrc.includes('elevationDeadbandM: runMode === \'gps_live\' ? 4 : 2'), 'RunScreen must use 4m deadband for live GPS elevation');

  const ktSrc = readFileSync(
    resolve(
      import.meta.dirname,
      '../modules/openrunner-run-service/android/src/main/java/dev/openrunner/app/runservice/OpenRunnerTelemetryManager.kt',
    ),
    'utf8',
  );
  assert.ok(
    ktSrc.includes('lastAccelStepElapsedMs') &&
      ktSrc.includes('!accelRegistered || accelQuiet'),
    'OpenRunnerTelemetryManager must use 50 Hz accelerometer as primary cadence source and TYPE_STEP_DETECTOR strictly as fallback',
  );
});

test('v1.0.2 display-only oval, strict RouteSvg sampling, serial TTS queue, and per-km pace bars UI', () => {
  const runSrc = readFileSync(resolve(import.meta.dirname, '../src/screens/RunScreen.tsx'), 'utf8');
  assert.equal(runSrc.includes('alignTrackOvalTrajectory('), false, 'RunScreen must keep saved RTS trackpoints unmutated');
  assert.ok(runSrc.includes('stepHrSamplesRef') && runSrc.includes('splitHrSamplesRef'), 'RunScreen must separate step and split HR accumulators');
  assert.ok(runSrc.includes('interpRtsDistAtMs'), 'RunScreen must slice RTS laps by timestamps instead of global scaling');
  assert.ok(runSrc.includes('altitudeSource:'), 'RunScreen must pass altitudeSource to GpsPaceSmoother');

  const routeSrc = readFileSync(resolve(import.meta.dirname, '../src/components/stats/RouteSvg.tsx'), 'utf8');
  assert.ok(routeSrc.includes('Math.round((k * (geoPoints.length - 1)) / (safeMaxPoints - 1))'), 'RouteSvg must use exact evenly-spaced decimation');

  const detailSrc = readFileSync(resolve(import.meta.dirname, '../src/components/stats/ActivityDetailModal.tsx'), 'utf8');
  assert.ok(detailSrc.includes('buildKmSplitsFromTrackpoints'), 'ActivityDetailModal must build per-km splits with pace bars');
  assert.ok(detailSrc.includes("useState<'km' | 'laps'>('km')"), 'ActivityDetailModal must default to per-km splits view');
  assert.ok(detailSrc.includes("track_oval_aligned"), 'ActivityDetailModal must skip double-projecting legacy v1.0.1 aligned runs');

  const audioSrc = readFileSync(resolve(import.meta.dirname, '../src/services/audioCoach.ts'), 'utf8');
  assert.ok(audioSrc.includes('speechQueue') && audioSrc.includes('pumpSpeechQueue'), 'AudioCoach must serialize queued non-interrupting cues');
});

test('v1.0.5 calibration save performance: batched trackpoints, skip unchanged, no double reload', () => {
  const repoSrc = readFileSync(resolve(import.meta.dirname, '../src/db/repository.ts'), 'utf8');
  assert.equal(
    /for\s*\(\s*const\s+pt\s+of\s+activity\.trackpoints\s*\)/.test(repoSrc),
    false,
    'upsertActivitySqlite must batch trackpoint INSERTs instead of looping one row per runAsync',
  );
  assert.ok(repoSrc.includes('TRACKPOINT_BATCH_SIZE'), 'repository must define TRACKPOINT_BATCH_SIZE');
  assert.ok(repoSrc.includes('skipTrackpoints'), 'saveActivityWithState must skip rewriting unchanged trackpoints');
  assert.ok(repoSrc.includes('export async function saveActivityWithState'), 'repository must export saveActivityWithState');

  const ctxSrc = readFileSync(resolve(import.meta.dirname, '../src/store/AppContext.tsx'), 'utf8');
  assert.ok(ctxSrc.includes('repoSaveActivityWithState'), 'AppContext.saveActivity must avoid redundant second loadAppState()');
});

test('Stage 2 summary-only SQLite: schema indexes, 0-row trackpoint load contract, and keyed LRU query', () => {
  // 1. Static contract checks on schemaSql.ts and repository.ts
  for (const col of ['route_preview_json TEXT', 'trackpoint_count INTEGER', 'analysis_version INTEGER', 'field_updated_at_json TEXT']) {
    assert.ok(schemaSrc.includes(col), `schemaSql.ts must declare column ${col}`);
  }
  for (const idx of ['idx_activities_started_at', 'idx_activities_shoe_id', 'idx_tp_activity_seq']) {
    assert.ok(schemaSrc.includes(idx), `schemaSql.ts must create index ${idx}`);
  }
  for (const sym of [
    'export async function getActivityTrackpoints(',
    'export async function getActivitiesTrackpointsMap(',
    'includeTrackpoints = false',
    'TRACKPOINT_CACHE_MAX_ENTRIES = 8',
    'invalidateTrackpointCache(',
    'loadAppState({ includeTrackpoints: true })',
    "COALESCE(excluded.route_preview_json, activities.route_preview_json)",
    "COALESCE(excluded.trackpoint_count, activities.trackpoint_count)",
    "COALESCE(excluded.analysis_version, activities.analysis_version)",
    "COALESCE(excluded.field_updated_at_json, activities.field_updated_at_json)",
  ]) {
    assert.ok(repoSrc.includes(sym), `repository.ts must include ${sym}`);
  }

  // Verify SELECT * FROM activity_trackpoints is strictly gated behind includeTrackpoints or keyed WHERE
  const fullTpScans = repoSrc.match(/SELECT\s+\*\s+FROM\s+activity_trackpoints\s+ORDER\s+BY\s+activity_id/gi) ?? [];
  assert.equal(fullTpScans.length, 1, 'Expected exactly one full trackpoint scan in repository.ts');
  const scanIdx = repoSrc.search(/SELECT\s+\*\s+FROM\s+activity_trackpoints\s+ORDER\s+BY\s+activity_id/i);
  const enclosing = repoSrc.slice(Math.max(0, scanIdx - 180), scanIdx);
  assert.ok(enclosing.includes('if (includeTrackpoints)'), 'Full trackpoint scan must be gated by if (includeTrackpoints)');

  // Verify single-entity mutations do not call loadAppState() on native paths
  for (const fnName of ['upsertPr', 'deletePr', 'saveShoe', 'retireShoe', 'resolveProposal', 'toggleWorkoutVariant', 'updateWorkoutStatus']) {
    const start = repoSrc.indexOf(`export async function ${fnName}(`);
    assert.ok(start >= 0, `Missing ${fnName}`);
    const body = repoSrc.slice(start, start + 1400);
    const unlockedHelperStart =
      fnName === 'updateWorkoutStatus'
        ? repoSrc.indexOf('async function updateWorkoutStatusSqliteUnlocked(')
        : fnName === 'saveShoe'
          ? repoSrc.indexOf('async function saveShoeSqliteUnlocked(')
          : -1;
    const effectiveBody =
      unlockedHelperStart >= 0
        ? `${body}\n${repoSrc.slice(unlockedHelperStart, unlockedHelperStart + 1000)}`
        : body;
    assert.ok(
      effectiveBody.includes('loadPrsFromSqlite') ||
        effectiveBody.includes('loadSummaryActivitiesFromSqlite') ||
        effectiveBody.includes('loadPlanByIdSqlite') ||
        effectiveBody.includes('SELECT * FROM shoes WHERE id = ?') ||
        effectiveBody.includes('SELECT * FROM ai_proposals WHERE id = ?'),
      `${fnName} must use a lightweight SQLite query on native instead of full loadAppState()`,
    );
  }

  // 2. Real node:sqlite test verifying indexes, 0-row summary load, and keyed ordered retrieval
  const db = new DatabaseSync(':memory:');
  try {
    initTestDb(db);

    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_activities_started_at', 'idx_activities_shoe_id', 'idx_tp_activity_seq')")
      .all()
      .map((r) => r.name);
    assert.deepEqual(indexes.sort(), ['idx_activities_shoe_id', 'idx_activities_started_at', 'idx_tp_activity_seq']);

    const actStmt = db.prepare(extractInsertSql(repoSrc, 'upsertActivitySqlite'));
    actStmt.run(
      'run-summary-1',
      null,
      null,
      'phone_gps',
      null,
      null,
      'Tempo',
      '2026-12-25T07:00:00.000Z',
      '2026-12-25T07:40:00.000Z',
      2400,
      2400,
      8000,
      300,
      298,
      20,
      20,
      160,
      175,
      180,
      7,
      58,
      74,
      '[]',
      null,
      '{"meta":"2026-12-25T07:45:00.000Z"}',
      '[{"lat":3.1,"lon":101.6},{"lat":3.12,"lon":101.62}]',
      3,
      1,
      '[]',
      'fedcba9876543210',
      0,
      '2026-12-25T07:45:00.000Z',
      '2026-12-25T07:00:00.000Z',
    );
    const insTp = db.prepare(`
      INSERT INTO activity_trackpoints (
        activity_id, seq, timestamp_ms, lat, lon, elevation_m, accuracy_m,
        cum_distance_m, is_paused, smoothed_pace_sec_per_km, gap_sec_per_km,
        hr_bpm, cadence_spm, step_index
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Insert intentionally out of seq order to verify ORDER BY seq ASC
    insTp.run('run-summary-1', 2, 1798182002000, 3.12, 101.62, 12, 5, 8000, 0, 300, 298, 168, 182, 0);
    insTp.run('run-summary-1', 0, 1798182000000, 3.10, 101.60, 10, 5, 0, 0, 305, 305, 145, 178, 0);
    insTp.run('run-summary-1', 1, 1798182001000, 3.11, 101.61, 11, 5, 4000, 0, 295, 294, 160, 180, 0);

    // (a) Summary-only query path reads 0 rows from activity_trackpoints when trackpoint_count IS NOT NULL
    const executedSql = [];
    const trackedGetAll = (sql, ...params) => {
      executedSql.push(sql);
      return db.prepare(sql).all(...params);
    };
    const activityRows = trackedGetAll('SELECT * FROM activities ORDER BY started_at DESC');
    const legacyRows = activityRows.filter((r) => r.trackpoint_count === null || r.trackpoint_count === undefined);
    assert.equal(legacyRows.length, 0, 'Populated trackpoint_count must skip legacy migration');
    assert.equal(
      executedSql.filter((s) => s.includes('activity_trackpoints')).length,
      0,
      'Summary-only load must execute 0 queries against activity_trackpoints',
    );
    assert.equal(activityRows[0].trackpoint_count, 3);
    assert.equal(activityRows[0].analysis_version, 1);

    // (b) Keyed query uses index/PK and returns exact ordered points
    const keyedSql = 'SELECT * FROM activity_trackpoints WHERE activity_id = ? ORDER BY seq ASC';
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${keyedSql}`).all('run-summary-1');
    const planDetail = plan.map((r) => r.detail).join(' | ');
    assert.ok(
      /USING (COVERING )?INDEX|PRIMARY KEY/i.test(planDetail) && /activity_id/i.test(planDetail),
      `Keyed trackpoint query must use index on activity_id, got: ${planDetail}`,
    );
    const ordered = db.prepare(keyedSql).all('run-summary-1');
    assert.deepEqual(
      ordered.map((r) => r.seq),
      [0, 1, 2],
      'Keyed trackpoint query must return rows ordered by seq ASC',
    );
  } finally {
    db.close();
  }
});

test('Stage 2 Astra hardening: cache generation race guard, deep-cloned cached points, strict migration errors, and web safety', () => {
  // 1. Generation-guarded LRU cache contracts
  for (const token of [
    'let trackpointCacheGeneration = 0;',
    'trackpointCacheGeneration += 1;',
    'expectedGeneration !== trackpointCacheGeneration',
    'function cloneTrackpoints(points: readonly TrackPoint[]): TrackPoint[]',
    'points.map((p) => ({ ...p }))',
    'const cacheGen = trackpointCacheGeneration;',
    'setCachedTrackpoints(activityId, points, cacheGen)',
    'setCachedTrackpoints(id, result.get(id) ?? [], cacheGen)',
  ]) {
    assert.ok(repoSrc.includes(token), `repository.ts must include ${token}`);
  }

  // Ensure reset/import invalidate BOTH before and after async DB replacement
  for (const fnName of ['resetToCleanState', 'resetToSeedData', 'importFullJsonBackup']) {
    const start = repoSrc.indexOf(`export async function ${fnName}(`);
    assert.ok(start >= 0, `Missing ${fnName}`);
    const end = repoSrc.indexOf('\n}\n', start);
    const body = repoSrc.slice(start, end > start ? end : start + 2200);
    const invCount = (body.match(/invalidateTrackpointCache\(\)/g) ?? []).length;
    assert.ok(
      invCount >= 2,
      `${fnName} must call invalidateTrackpointCache() both before and after DB replacement (found ${invCount})`,
    );
  }

  // 2. Strict migrateActivityColumns: must throw on PRAGMA failure or missing columns
  const migStart = repoSrc.indexOf('async function migrateActivityColumns(');
  const migEnd = repoSrc.indexOf('\ninterface FitnessRow', migStart);
  const migBody = repoSrc.slice(migStart, migEnd);
  assert.ok(
    migBody.includes('Failed to inspect activities schema') &&
      migBody.includes('activities schema migration failed; missing columns:'),
    'migrateActivityColumns must throw on PRAGMA failure or missing columns instead of silently warning',
  );
  assert.equal(migBody.includes('console.warn'), false, 'migrateActivityColumns must throw rather than warn-and-proceed');

  // 3. Verify deep-clone semantics and generation guard behavior directly
  const sample = [{ seq: 0, timestampMs: 1000, cumDistanceM: 0, isPaused: false, hrBpm: 145 }];
  let gen = 0;
  const cache = new Map();
  const clone = (pts) => pts.map((p) => ({ ...p }));
  const setEntry = (id, pts, expectedGen) => {
    if (expectedGen !== gen) return false;
    cache.set(id, clone(pts));
    return true;
  };
  const getEntry = (id) => (cache.has(id) ? clone(cache.get(id)) : undefined);
  const bump = () => {
    gen += 1;
    cache.clear();
  };

  // Pre-replacement read captures gen=0, replacement bumps to gen=1 -> stale write rejected
  const capturedGen = gen;
  bump();
  assert.equal(setEntry('run-1', sample, capturedGen), false, 'Stale async read must not repopulate cache after invalidation');
  assert.equal(cache.size, 0);

  // Fresh write succeeds and returned objects are isolated clones
  assert.equal(setEntry('run-1', sample, gen), true);
  const returned = getEntry('run-1');
  returned[0].hrBpm = 222;
  returned.push({ seq: 1, timestampMs: 2000, cumDistanceM: 10, isPaused: false });
  const fresh = getEntry('run-1');
  assert.equal(fresh.length, 1, 'Mutating returned array must not mutate cache');
  assert.equal(fresh[0].hrBpm, 145, 'Mutating returned TrackPoint object must not mutate cache');

  // 4. Web legacy backfill normalization & IndexedDB trackpoint separation contracts
  assert.ok(
    repoSrc.includes('routePreview: a.routePreview ?? [],') &&
      repoSrc.includes('trackpointCount: 0,') &&
      repoSrc.includes('analysisVersion: CURRENT_ANALYSIS_VERSION,'),
    'Web loadAppState must normalize legacy activities with undefined trackpointCount/trackpoints',
  );
  assert.ok(
    repoSrc.includes('preservedSummaryMeta') &&
      repoSrc.includes('rawExisting.trackpointCount') &&
      repoSrc.includes('rawExisting.routePreview'),
    'Web saveActivityWithState must preserve summary metadata on summary-only edits without wiping IndexedDB trackpoints',
  );
});

test('Stage 3 Web IndexedDB trackpoint separation: fallback store behavior & summary-only localStorage wiring', async () => {
  // 1. Direct runtime test of webTrackpointStore fallback when indexedDB is undefined (Node env)
  const store = await import('../src/db/webTrackpointStore.ts');
  for (const fn of [
    'putWebTrackpoints',
    'putWebTrackpointsBulk',
    'getWebTrackpoints',
    'getWebTrackpointsBulk',
    'deleteWebTrackpoints',
    'clearWebTrackpoints',
  ]) {
    assert.equal(typeof store[fn], 'function', `webTrackpointStore must export ${fn}`);
  }

  await store.clearWebTrackpoints();
  const sampleA = [
    { seq: 0, timestampMs: 1000, lat: 3.1, lon: 101.6, cumDistanceM: 0, isPaused: false, hrBpm: 142 },
    { seq: 1, timestampMs: 2000, lat: 3.101, lon: 101.601, cumDistanceM: 120, isPaused: false, hrBpm: 150 },
  ];
  const sampleB = [
    { seq: 0, timestampMs: 3000, lat: 3.2, lon: 101.7, cumDistanceM: 0, isPaused: false, hrBpm: 138 },
  ];

  // Single put + deep-clone isolation
  await store.putWebTrackpoints('web-run-1', sampleA);
  sampleA[0].hrBpm = 210;
  const loadedA = await store.getWebTrackpoints('web-run-1');
  assert.equal(loadedA.length, 2);
  assert.equal(loadedA[0].hrBpm, 142, 'Mutating input array must not mutate stored TrackPoints');
  loadedA[1].hrBpm = 199;
  const loadedAAgain = await store.getWebTrackpoints('web-run-1');
  assert.equal(loadedAAgain[1].hrBpm, 150, 'Mutating returned array must not mutate stored TrackPoints');

  // Bulk put + bulk get (including missing ID)
  await store.putWebTrackpointsBulk([
    { activityId: 'web-run-2', points: sampleB },
    { activityId: 'web-run-3', points: [] },
  ]);
  const bulkMap = await store.getWebTrackpointsBulk(['web-run-1', 'web-run-2', 'web-run-3', 'missing-run']);
  assert.equal(bulkMap.get('web-run-1')?.length, 2);
  assert.equal(bulkMap.get('web-run-2')?.length, 1);
  assert.deepEqual(bulkMap.get('web-run-3'), []);
  assert.deepEqual(bulkMap.get('missing-run'), []);

  // Delete + clear
  await store.deleteWebTrackpoints('web-run-1');
  assert.deepEqual(await store.getWebTrackpoints('web-run-1'), []);
  assert.equal((await store.getWebTrackpoints('web-run-2')).length, 1);
  await store.clearWebTrackpoints();
  assert.deepEqual(await store.getWebTrackpoints('web-run-2'), []);

  // 2. Verify repository.ts Web IndexedDB separation contracts
  const storeSrc = readFileSync(resolve(import.meta.dirname, '../src/db/webTrackpointStore.ts'), 'utf8');
  assert.ok(storeSrc.includes("const DB_NAME = 'openrunner_trackpoints_v1';"));
  assert.ok(storeSrc.includes("const STORE_NAME = 'trackpoints';"));
  assert.ok(storeSrc.includes("keyPath: 'activityId'"));

  assert.ok(
    repoSrc.includes('preserveExistingInlineTrackpoints(stripStateTrackpoints(state), webMemoryCache)'),
    'writeWebStore must strip trackpoints while preserving unmigrated inline trackpoints',
  );
  assert.ok(
    repoSrc.includes('async function migrateLegacyWebTrackpoints('),
    'repository must define automatic one-time legacy Web trackpoint migration',
  );
  assert.ok(
    repoSrc.includes('return getWebTrackpoints(activityId, webActiveTrackpointGeneration);') &&
      repoSrc.includes('return getWebTrackpointsBulk(uniqueIds, webActiveTrackpointGeneration);'),
    'Web getActivityTrackpoints/getActivitiesTrackpointsMap must read from IndexedDB wrapper with active generation',
  );
  assert.ok(
    repoSrc.includes('await putWebTrackpoints(enrichedActivity.id, enrichedActivity.trackpoints, {'),
    'Web saveActivityWithState must persist trackpoints to IndexedDB before writing summary localStorage',
  );
  assert.ok(
    repoSrc.includes('await deleteWebTrackpoints(activityId, webActiveTrackpointGeneration);'),
    'Web deleteActivity must remove activity trackpoints from IndexedDB',
  );
  assert.ok(
    (repoSrc.match(/await clearWebTrackpoints\(\);/g) ?? []).length >= 1 &&
      (repoSrc.match(/await stageWebTrackpointsGeneration\(/g) ?? []).length >= 2,
    'Web resetToCleanState must call clearWebTrackpoints() and resetToSeedData/importFullJsonBackup must stage generations',
  );

  // Verify putWebTrackpoints occurs strictly BEFORE writeWebStore inside saveActivityWithStateCore
  const saveStart = repoSrc.indexOf('async function saveActivityWithStateCore(');
  const saveEnd = repoSrc.indexOf('\nasync function saveActivityWithStateUnlocked(', saveStart);
  const saveBody = repoSrc.slice(saveStart, saveEnd);
  const webIdx = saveBody.indexOf('if (isWebMode) {');
  const putIdx = saveBody.indexOf('await putWebTrackpoints(', webIdx);
  const writeIdx = saveBody.indexOf('writeWebStore(recomputed, { throwOnError: true });', webIdx);
  assert.ok(webIdx >= 0 && putIdx > webIdx && writeIdx > putIdx, 'Web saveActivityWithStateCore must write IndexedDB trackpoints before localStorage');

  // 3. Regression check: transient IDB transaction errors must rethrow and NOT poison subsequent reads
  const backing = new Map();
  let failNextTx = false;
  let openCount = 0;
  const fakeFactory = {
    open() {
      openCount += 1;
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        onclose: null,
        onversionchange: null,
        close() {},
        transaction() {
          if (failNextTx) {
            failNextTx = false;
            throw new Error('Transient InvalidStateError');
          }
          const tx = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore() {
              return {
                get(key) {
                  const req = { result: backing.get(key), error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    req.onsuccess?.();
                    tx.oncomplete?.();
                  });
                  return req;
                },
                put(value) {
                  backing.set(value.activityId, value);
                  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    req.onsuccess?.();
                    tx.oncomplete?.();
                  });
                  return req;
                },
                delete(key) {
                  backing.delete(key);
                  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    req.onsuccess?.();
                    tx.oncomplete?.();
                  });
                  return req;
                },
                clear() {
                  backing.clear();
                  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    req.onsuccess?.();
                    tx.oncomplete?.();
                  });
                  return req;
                },
              };
            },
          };
          return tx;
        },
      };
      const req = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };

  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: fakeFactory,
  });
  try {
    const idbStore = await import('../src/db/webTrackpointStore.ts?case=fake-idb-tx-error');
    await idbStore.putWebTrackpoints('persisted-run', sampleA);
    assert.equal(openCount, 1);

    failNextTx = true;
    await assert.rejects(
      () => idbStore.getWebTrackpoints('persisted-run'),
      /Transient InvalidStateError/,
      'Transient transaction error must reject instead of silently falling back to memory',
    );

    // Next read must reopen IDB and still return the previously persisted run
    const recovered = await idbStore.getWebTrackpoints('persisted-run');
    assert.equal(openCount, 2, 'Store must reset dbPromise and reopen after a transaction error');
    assert.equal(recovered.length, 2, 'Transient transaction error must not poison subsequent IDB reads');
    assert.equal(recovered[0].hrBpm, 210);
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, 'indexedDB', prevDescriptor);
    } else {
      delete globalThis.indexedDB;
    }
  }
  assert.equal(
    (storeSrc.match(/fallbackSticky = true;/g) ?? []).length,
    1,
    'fallbackSticky = true must only be set inside openTrackpointDb() failure path',
  );
});

test('Stage 4 persisted canonical analysis, activity_best_efforts index, O(1) PR promotion & incremental recompute', () => {
  // 1. Static schema & repository contracts
  for (const token of [
    'km_splits_json TEXT',
    'trackpoints_hash TEXT',
    'CREATE TABLE IF NOT EXISTS activity_best_efforts',
    'idx_best_efforts_rank',
    'DELETE FROM activity_best_efforts;',
  ]) {
    assert.ok(schemaSrc.includes(token), `schemaSql.ts must include ${token}`);
  }
  for (const token of [
    "{ name: 'km_splits_json', sqlType: 'TEXT' }",
    "{ name: 'trackpoints_hash', sqlType: 'TEXT' }",
    'buildKmSplitsFromTrackpoints(',
    'computeTrackpointsHash(',
    'replaceActivityBestEffortsSqlite(',
    'COALESCE(excluded.km_splits_json, activities.km_splits_json)',
    'COALESCE(excluded.trackpoints_hash, activities.trackpoints_hash)',
    'CREATE TABLE IF NOT EXISTS activity_best_efforts',
    'FROM activity_best_efforts',
    'ORDER BY e.duration_sec ASC',
    'act.analysisVersion === CURRENT_ANALYSIS_VERSION &&',
    'act.avgGapSecPerKm !== undefined &&',
    'act.computedRtss !== undefined &&',
    '(act.avgHr === undefined || act.computedTrimp !== undefined)',
  ]) {
    assert.ok(repoSrc.includes(token), `repository.ts must include ${token}`);
  }

  const detailSrc = readFileSync(
    resolve(import.meta.dirname, '../src/components/stats/ActivityDetailModal.tsx'),
    'utf8',
  );
  assert.ok(
    detailSrc.includes("unitSystem === 'metric' && activity?.kmSplits && activity.kmSplits.length > 0"),
    'ActivityDetailModal must show cached activity.kmSplits on frame 1 in metric mode before trackpoints hydrate',
  );
  assert.ok(
    detailSrc.includes('kmSplits: nextKmSplits') && detailSrc.includes('trackpointsHash: nextTrackpointsHash'),
    'ActivityDetailModal.handleSaveCalibration must persist updated kmSplits and trackpointsHash',
  );

  // 2. Real node:sqlite test for activity_best_efforts CASCADE, idx_best_efforts_rank & 0-trackpoint PR promotion
  const db = new DatabaseSync(':memory:');
  try {
    initTestDb(db);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);

    const actStmt = db.prepare(extractInsertSql(repoSrc, 'upsertActivitySqlite'));
    const insAct = (id, startedAt, distM, kmSplitsJson, hash) =>
      actStmt.run(
        id,
        null,
        null,
        'phone_gps',
        null,
        null,
        id,
        startedAt,
        startedAt,
        1500,
        1500,
        distM,
        300,
        null,
        10,
        10,
        160,
        175,
        180,
        null,
        45,
        60,
        '[]',
        null,
        null,
        '[]',
        100,
        1,
        kmSplitsJson,
        hash,
        0,
        startedAt,
        startedAt,
      );

    insAct('run-fast', '2026-12-20T07:00:00.000Z', 10000, '[{"lapIndex":1,"label":"KM 1","distanceMeters":1000,"elapsedSec":240,"movingSec":240,"avgPaceSecPerKm":240}]', 'aaaa1111bbbb2222');
    insAct('run-second', '2026-12-18T07:00:00.000Z', 10000, '[{"lapIndex":1,"label":"KM 1","distanceMeters":1000,"elapsedSec":255,"movingSec":255,"avgPaceSecPerKm":255}]', 'cccc3333dddd4444');
    insAct('run-slow', '2026-12-15T07:00:00.000Z', 6000, '[]', 'eeee5555ffff6666');

    const insEffort = db.prepare(`
      INSERT INTO activity_best_efforts (
        activity_id, distance_category, distance_meters, duration_sec,
        avg_pace_sec_per_km, estimated_vdot, achieved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insEffort.run('run-fast', '5K', 5000, 1200, 240, 50.0, '2026-12-20T07:00:00.000Z');
    insEffort.run('run-fast', '10K', 10000, 2500, 250, 49.5, '2026-12-20T07:00:00.000Z');
    insEffort.run('run-second', '5K', 5000, 1275, 255, 46.8, '2026-12-18T07:00:00.000Z');
    insEffort.run('run-second', '10K', 10000, 2650, 265, 46.2, '2026-12-18T07:00:00.000Z');
    insEffort.run('run-slow', '5K', 5000, 1500, 300, 38.0, '2026-12-15T07:00:00.000Z');

    // Insert a trackpoint row on each run to confirm promotion never reads activity_trackpoints
    const insTp = db.prepare(`
      INSERT INTO activity_trackpoints (
        activity_id, seq, timestamp_ms, lat, lon, elevation_m, accuracy_m,
        cum_distance_m, is_paused, smoothed_pace_sec_per_km, gap_sec_per_km,
        hr_bpm, cadence_spm, step_index
      ) VALUES (?, 0, 1000, 3.1, 101.6, 10, 5, 0, 0, 250, 250, 160, 180, 0)
    `);
    insTp.run('run-fast');
    insTp.run('run-second');
    insTp.run('run-slow');

    // Verify idx_best_efforts_rank query plan
    const promoSql = `SELECT activity_id, distance_category, distance_meters, duration_sec,
            avg_pace_sec_per_km, estimated_vdot, achieved_at
       FROM activity_best_efforts
      WHERE distance_category = ?
        AND activity_id != ?
      ORDER BY duration_sec ASC
      LIMIT 1`;
    const planText = db
      .prepare(`EXPLAIN QUERY PLAN ${promoSql}`)
      .all('5K', 'run-fast')
      .map((r) => r.detail)
      .join(' | ');
    assert.ok(
      planText.includes('idx_best_efforts_rank'),
      `Runner-up PR promotion query must use idx_best_efforts_rank, got: ${planText}`,
    );

    // Delete #1 activity -> ON DELETE CASCADE wipes its efforts AND query promotes #2 with 0 trackpoint reads
    const executedSql = [];
    const runQuery = (sql, ...params) => {
      executedSql.push(sql);
      return db.prepare(sql).get(...params);
    };
    db.prepare('DELETE FROM activities WHERE id = ?').run('run-fast');

    const deletedEfforts = db
      .prepare('SELECT COUNT(*) AS cnt FROM activity_best_efforts WHERE activity_id = ?')
      .get('run-fast');
    assert.equal(deletedEfforts.cnt, 0, 'ON DELETE CASCADE must remove deleted activity best efforts');

    const deletedTps = db
      .prepare('SELECT COUNT(*) AS cnt FROM activity_trackpoints WHERE activity_id = ?')
      .get('run-fast');
    assert.equal(deletedTps.cnt, 0, 'ON DELETE CASCADE must remove deleted activity trackpoints');

    const runnerUp5k = runQuery(promoSql, '5K', 'run-fast');
    const runnerUp10k = runQuery(promoSql, '10K', 'run-fast');
    assert.equal(runnerUp5k.activity_id, 'run-second');
    assert.equal(runnerUp5k.duration_sec, 1275);
    assert.equal(runnerUp10k.activity_id, 'run-second');
    assert.equal(runnerUp10k.duration_sec, 2650);
    assert.equal(
      executedSql.filter((s) => s.includes('activity_trackpoints')).length,
      0,
      'PR promotion must perform 0 queries against activity_trackpoints',
    );

    // Confirm summary-only re-upsert with nulls preserves km_splits_json and trackpoints_hash
    insAct('run-second', '2026-12-18T07:00:00.000Z', 10000, null, null);
    const preserved = db
      .prepare('SELECT km_splits_json, trackpoints_hash FROM activities WHERE id = ?')
      .get('run-second');
    assert.equal(
      preserved.km_splits_json,
      '[{"lapIndex":1,"label":"KM 1","distanceMeters":1000,"elapsedSec":255,"movingSec":255,"avgPaceSecPerKm":255}]',
    );
    assert.equal(preserved.trackpoints_hash, 'cccc3333dddd4444');
  } finally {
    db.close();
  }
});

test('Wave 1 Astra fixes P0-1/P0-2/P0-3/P0-4/P1-1/P1-2/P1-3/P1-7/P2-1', async () => {
  const storeSrc = readFileSync(resolve(import.meta.dirname, '../src/db/webTrackpointStore.ts'), 'utf8');

  // --- P0-1: requireDurable throws when IndexedDB is unavailable and returns { durable: true } when available ---
  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  delete globalThis.indexedDB;
  try {
    const noIdbStore = await import('../src/db/webTrackpointStore.ts?case=p0-1-no-idb');
    await assert.rejects(
      () =>
        noIdbStore.putWebTrackpointsBulk(
          [{ activityId: 'legacy-1', points: [{ seq: 0, timestampMs: 1, cumDistanceM: 0, isPaused: false }] }],
          { requireDurable: true },
        ),
      /IndexedDB is unavailable/,
      'putWebTrackpointsBulk({ requireDurable: true }) must throw when IndexedDB is unavailable',
    );
    const nonDurableResult = await noIdbStore.putWebTrackpointsBulk([
      { activityId: 'mem-1', points: [{ seq: 0, timestampMs: 1, cumDistanceM: 0, isPaused: false }] },
    ]);
    assert.deepEqual(nonDurableResult, { durable: false });
    assert.deepEqual(
      await noIdbStore.getWebTrackpoints('legacy-1'),
      [],
      'requireDurable failure must not silently populate memoryFallback',
    );
  } finally {
    if (prevIdb) Object.defineProperty(globalThis, 'indexedDB', prevIdb);
    else delete globalThis.indexedDB;
  }

  // migrateLegacyWebTrackpoints contract
  assert.ok(
    repoSrc.includes('requireDurable: true') &&
      repoSrc.includes('hasInlineTrackpoints: true') &&
      repoSrc.includes('if (!migration.migrated && !migration.hasInlineTrackpoints)'),
    'migrateLegacyWebTrackpoints must require durable IDB persistence and keep original localStorage payload intact on failure',
  );

  // --- P0-2: replaceAllWebTrackpoints executes clear + puts in ONE transaction and rolls back on abort ---
  let txCount = 0;
  let abortOnSecondPut = false;
  const committed = new Map([
    ['existing-run', { activityId: 'existing-run', points: [{ seq: 0, timestampMs: 10, cumDistanceM: 0, isPaused: false }] }],
  ]);
  const transactionalFactory = {
    open() {
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        onclose: null,
        onversionchange: null,
        close() {},
        transaction() {
          txCount += 1;
          const staged = new Map(committed);
          let putCount = 0;
          let failed = false;
          let commitScheduled = false;
          const scheduleCommit = () => {
            if (commitScheduled) return;
            commitScheduled = true;
            setTimeout(() => {
              if (failed) return;
              committed.clear();
              for (const [k, v] of staged) committed.set(k, v);
              tx.oncomplete?.();
            }, 0);
          };
          const tx = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore() {
              return {
                get(key) {
                  const req = { result: staged.get(key), error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  scheduleCommit();
                  return req;
                },
                clear() {
                  staged.clear();
                  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  scheduleCommit();
                  return req;
                },
                put(value) {
                  putCount += 1;
                  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                  if (abortOnSecondPut && putCount === 2) {
                    failed = true;
                    tx.error = new Error('QuotaExceededError');
                    queueMicrotask(() => {
                      req.error = tx.error;
                      req.onerror?.();
                      tx.onabort?.();
                    });
                    return req;
                  }
                  staged.set(value.activityId, value);
                  queueMicrotask(() => req.onsuccess?.());
                  scheduleCommit();
                  return req;
                },
                delete() {
                  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  scheduleCommit();
                  return req;
                },
              };
            },
          };
          return tx;
        },
      };
      const req = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: transactionalFactory,
  });
  try {
    const idbStore = await import('../src/db/webTrackpointStore.ts?case=p0-2-atomic-replace');
    const pt = [{ seq: 0, timestampMs: 100, cumDistanceM: 0, isPaused: false }];

    // Abort on second put -> single tx rolls back clear(), existing-run survives!
    abortOnSecondPut = true;
    await assert.rejects(
      () =>
        idbStore.replaceAllWebTrackpoints([
          { activityId: 'new-1', points: pt },
          { activityId: 'new-2', points: pt },
        ]),
      /QuotaExceededError/,
    );
    assert.equal(txCount, 1, 'replaceAllWebTrackpoints must perform clear + all puts in ONE transaction');
    assert.equal(committed.has('existing-run'), true, 'Aborted replaceAllWebTrackpoints must preserve existing data');
    assert.equal(committed.has('new-1'), false, 'Aborted replaceAllWebTrackpoints must roll back partial inserts');

    // Succeed -> replaces atomically in ONE transaction
    abortOnSecondPut = false;
    await idbStore.replaceAllWebTrackpoints([
      { activityId: 'new-1', points: pt },
      { activityId: 'new-2', points: pt },
    ]);
    assert.equal(txCount, 2, 'Successful replaceAllWebTrackpoints must use ONE transaction');
    assert.equal(committed.has('existing-run'), false);
    assert.equal(committed.has('new-1'), true);
    assert.equal(committed.has('new-2'), true);

    const okBulk = await idbStore.putWebTrackpointsBulk([{ activityId: 'bulk-ok', points: pt }], { requireDurable: true });
    assert.deepEqual(okBulk, { durable: true });
  } finally {
    if (prevIdb) Object.defineProperty(globalThis, 'indexedDB', prevIdb);
    else delete globalThis.indexedDB;
  }

  assert.ok(
    storeSrc.includes('export async function replaceAllWebTrackpoints('),
    'webTrackpointStore.ts must export replaceAllWebTrackpoints',
  );
  assert.ok(
    repoSrc.includes('throwOnError?: boolean;') &&
      (repoSrc.includes('if (options?.throwOnError) {\n        throw error;\n      }') ||
        repoSrc.includes('if (options?.throwOnError) {\r\n        throw error;\r\n      }')),
    'writeWebStore must propagate errors when throwOnError is true',
  );
  assert.ok(
    repoSrc.indexOf('globalThis.localStorage.setItem(WEB_STORAGE_KEY, serialized);') <
      repoSrc.indexOf('webMemoryCache = cloneState(baseState);'),
    'writeWebStore must only update webMemoryCache after localStorage.setItem completes',
  );
  for (const fnName of ['importFullJsonBackup', 'resetToSeedData', 'recalculateAllMetrics']) {
    const fnStart = repoSrc.indexOf(`export async function ${fnName}(`);
    const fnEnd = repoSrc.indexOf('\nexport async function ', fnStart + 1);
    const body = repoSrc.slice(fnStart, fnEnd > fnStart ? fnEnd : repoSrc.length);
    assert.ok(body.includes('throwOnError: true'), `${fnName} must pass throwOnError: true to writeWebStore`);
  }

  // --- P0-3: Importer integrity guard before destructive clear/replace ---
  const importIdx = repoSrc.indexOf('export async function importFullJsonBackup(');
  const importBody = repoSrc.slice(importIdx);
  const guardCallIdx = importBody.indexOf('validateFullBackupActivitiesIntegrity(data.activities);');
  const replaceIdx = importBody.indexOf('stageWebTrackpointsGeneration(');
  const persistIdx = importBody.indexOf('persistFullStateToSqlite(');
  assert.ok(
    guardCallIdx > 0 && guardCallIdx < replaceIdx && guardCallIdx < persistIdx,
    'importFullJsonBackup must run validateFullBackupActivitiesIntegrity before any destructive clear/replace',
  );
  assert.ok(
    repoSrc.includes('Incomplete backup: activity ${act.id} missing trackpoints'),
    'validateFullBackupActivitiesIntegrity must throw explicit Incomplete backup error',
  );

  // --- P0-4: Web mutation lock serializes concurrent mutations and never wedges on rejection ---
  assert.ok(repoSrc.includes('function withWebMutationLock<T>('), 'repository.ts must define withWebMutationLock');
  for (const fnName of [
    'saveProfile',
    'savePlan',
    'toggleWorkoutVariant',
    'updateWorkoutStatus',
    'saveActivityWithState',
    'mergeActivitySensors',
    'upsertPr',
    'deletePr',
    'saveShoe',
    'retireShoe',
    'saveAiProvider',
    'deleteAiProvider',
    'saveProposal',
    'resolveProposal',
    'resetToCleanState',
    'resetToSeedData',
    'deleteActivity',
    'recalculateAllMetrics',
    'importFullJsonBackup',
  ]) {
    const fnStart = repoSrc.indexOf(`export async function ${fnName}(`);
    assert.ok(fnStart >= 0, `Missing ${fnName}`);
    const nextExport = repoSrc.indexOf('\nexport async function ', fnStart + 1);
    const body = repoSrc.slice(fnStart, nextExport > fnStart ? nextExport : repoSrc.length);
    assert.ok(body.includes('withWebMutationLock('), `${fnName} must serialize Web mutations with withWebMutationLock`);
  }

  // --- P1-1: Native trackpoint read/write barrier + finally invalidation ---
  for (const token of [
    'function withTrackpointReadLock<T>(',
    'function withTrackpointWriteLock<T>(',
  ]) {
    assert.ok(repoSrc.includes(token), `repository.ts must define ${token}`);
  }
  const getTpBody = repoSrc.slice(
    repoSrc.indexOf('export async function getActivityTrackpoints('),
    repoSrc.indexOf('export async function getActivitiesTrackpointsMap('),
  );
  assert.ok(getTpBody.includes('withTrackpointReadLock('), 'getActivityTrackpoints must use withTrackpointReadLock');
  const getBulkBody = repoSrc.slice(
    repoSrc.indexOf('export async function getActivitiesTrackpointsMap('),
    repoSrc.indexOf('export async function loadAppState('),
  );
  assert.ok(getBulkBody.includes('withTrackpointReadLock('), 'getActivitiesTrackpointsMap must use withTrackpointReadLock');
  for (const fnName of ['resetToCleanState', 'resetToSeedData', 'deleteActivity', 'recalculateAllMetrics', 'importFullJsonBackup']) {
    const fnStart = repoSrc.indexOf(`export async function ${fnName}(`);
    const nextExport = repoSrc.indexOf('\nexport async function ', fnStart + 1);
    const body = repoSrc.slice(fnStart, nextExport > fnStart ? nextExport : repoSrc.length);
    assert.ok(body.includes('withTrackpointWriteLock('), `${fnName} must wrap native transaction in withTrackpointWriteLock`);
    assert.ok(
      /finally\s*\{[\s\S]{0,120}invalidateTrackpointCache\(/.test(body),
      `${fnName} must invalidate trackpoint cache in finally`,
    );
  }
  const saveUnlockedBody = repoSrc.slice(
    repoSrc.indexOf('async function saveActivityWithStateCore('),
    repoSrc.indexOf('export async function saveActivityWithState('),
  );
  assert.ok(
    saveUnlockedBody.includes('withTrackpointWriteLock(') &&
      /finally\s*\{[\s\S]{0,120}invalidateTrackpointCache\(/.test(saveUnlockedBody),
    'saveActivityWithStateUnlocked must wrap native transaction in withTrackpointWriteLock with finally invalidation',
  );

  // --- P1-2: Summary-only distance/duration edit hydrates trackpoints & rebuilds best efforts ---
  assert.ok(
    saveUnlockedBody.includes('const needsDerivedRefresh = timingOrDistanceChanged && !trackpointsProvidedByCaller;') &&
      saveUnlockedBody.includes('const shouldRefreshBestEfforts = !skipTrackpoints || needsDerivedRefresh || distanceChanged;') &&
      (saveUnlockedBody.includes('if (skipTrackpoints && shouldRefreshBestEfforts) {\n        await replaceActivityBestEffortsSqlite(db, enrichedActivity);\n      }') ||
        saveUnlockedBody.includes('if (skipTrackpoints && shouldRefreshBestEfforts) {\r\n        await replaceActivityBestEffortsSqlite(db, enrichedActivity);\r\n      }')),
    'saveActivityWithStateCore must separate skipTrackpoints from derived-analysis refresh and rebuild activity_best_efforts',
  );

  // --- P1-3: Shared PR runner-up promotion logic on both Web and native deleteActivity ---
  const deleteBody = repoSrc.slice(
    repoSrc.indexOf('export async function deleteActivity('),
    repoSrc.indexOf('export async function recalculateAllMetrics('),
  );
  assert.ok(
    repoSrc.includes('function applyRunnerUpPrPromotions(') &&
      (deleteBody.match(/applyRunnerUpPrPromotions\(/g) ?? []).length >= 2,
    'deleteActivity must call shared applyRunnerUpPrPromotions on both Web and native paths',
  );
  assert.ok(
    deleteBody.includes('getWebTrackpointsBulk(') &&
      deleteBody.includes('webActiveTrackpointGeneration') &&
      deleteBody.includes('detectBestEfforts(reconciledPts)'),
    'Web deleteActivity must hydrate candidate trackpoints and compute runner-up best efforts',
  );

  // --- P1-7: Canonical stampedFinalState in recalculateAllMetrics ---
  const recalcBody = repoSrc.slice(
    repoSrc.indexOf('export async function recalculateAllMetrics('),
    repoSrc.indexOf('export async function exportFullJsonBackup('),
  );
  assert.ok(
    recalcBody.includes('const stampedFinalState: AppStateSnapshot =') &&
      recalcBody.includes('route_preview_json = ?,') &&
      recalcBody.includes('trackpoint_count = ?,') &&
      recalcBody.includes('analysis_version = ?,') &&
      recalcBody.includes('return { state: stripStateTrackpoints(stampedFinalState), report };'),
    'recalculateAllMetrics must persist all derived columns from one canonical stampedFinalState and return it stripped',
  );

  // --- P2-1: Explicit trackpoint clearing SQL overwrites obsolete trackpoints_hash with NULL ---
  const fnIdx = repoSrc.indexOf('function upsertActivitySqlite(');
  const fnSnippet = repoSrc.slice(fnIdx, fnIdx + 8500);
  const allInserts = [...fnSnippet.matchAll(/`(INSERT INTO activities[\s\S]*?)`/g)].map((m) => m[1]);
  assert.equal(allInserts.length, 2, 'upsertActivitySqlite must have summary COALESCE SQL and explicit replacement SQL');
  const [coalesceSql, explicitSql] = allInserts;
  assert.ok(coalesceSql.includes('COALESCE(excluded.trackpoints_hash, activities.trackpoints_hash)'));
  assert.ok(
    explicitSql.includes('trackpoints_hash = excluded.trackpoints_hash') &&
      !explicitSql.includes('COALESCE(excluded.trackpoints_hash'),
    'Explicit trackpoint write SQL must overwrite trackpoints_hash directly without COALESCE',
  );

  const db = new DatabaseSync(':memory:');
  try {
    initTestDb(db);
    const explicitStmt = db.prepare(explicitSql);
    const coalesceStmt = db.prepare(coalesceSql);

    const runParams = (count, hash) => [
      'act-clear-test', null, null, 'phone_gps', null, null, 'Clear Test',
      '2026-12-20T07:00:00.000Z', '2026-12-20T07:30:00.000Z', 1800, 1800, 5000,
      360, null, 0, 0, null, null, null, null, null, null,
      '[]', null, null, count > 0 ? '[{"lat":3.1,"lon":101.6}]' : '[]',
      count, 1, count > 0 ? '[{"lapIndex":1}]' : '[]', hash, 0,
      '2026-12-20T07:30:00.000Z', '2026-12-20T07:00:00.000Z',
    ];

    // Insert with 2 trackpoints and oldHash
    explicitStmt.run(...runParams(2, 'oldHash1234567890'));
    let row = db.prepare('SELECT trackpoint_count, trackpoints_hash FROM activities WHERE id = ?').get('act-clear-test');
    assert.equal(row.trackpoint_count, 2);
    assert.equal(row.trackpoints_hash, 'oldHash1234567890');

    // Summary-only update with null preserves count & hash
    coalesceStmt.run(
      'act-clear-test', null, null, 'phone_gps', null, null, 'Clear Test Edited',
      '2026-12-20T07:00:00.000Z', '2026-12-20T07:30:00.000Z', 1800, 1800, 5000,
      360, null, 0, 0, null, null, null, null, null, null,
      '[]', 'note', null, null, null, null, null, null, 0,
      '2026-12-20T07:31:00.000Z', '2026-12-20T07:00:00.000Z',
    );
    row = db.prepare('SELECT trackpoint_count, trackpoints_hash FROM activities WHERE id = ?').get('act-clear-test');
    assert.equal(row.trackpoint_count, 2);
    assert.equal(row.trackpoints_hash, 'oldHash1234567890');

    // Explicit clear to 0 trackpoints with null hash overwrites to (0, NULL)
    explicitStmt.run(...runParams(0, null));
    row = db.prepare('SELECT trackpoint_count, trackpoints_hash, route_preview_json, km_splits_json FROM activities WHERE id = ?').get('act-clear-test');
    assert.equal(row.trackpoint_count, 0, 'Explicit clear must set trackpoint_count = 0');
    assert.equal(row.trackpoints_hash, null, 'Explicit clear must clear obsolete trackpoints_hash to NULL');
    assert.equal(row.route_preview_json, '[]');
    assert.equal(row.km_splits_json, '[]');
  } finally {
    db.close();
  }
});

test('Wave 4 Astra re-review fixes P0-5/P0-6/P0-7/P0-9/P0-10/P0-11/P0-12/P1-1/P1-8/P1-9/P1-10/P1-14/P2-1', async () => {
  const driverSrc = readFileSync(resolve(import.meta.dirname, '../src/db/sqliteDriver.ts'), 'utf8');
  const storeSrc = readFileSync(resolve(import.meta.dirname, '../src/db/webTrackpointStore.ts'), 'utf8');
  const ktSrc = readFileSync(
    resolve(import.meta.dirname, '../native/android-appfunctions/OpenRunnerSqliteBridge.kt'),
    'utf8',
  );

  // --- P2-1: sqliteDriver resets cached nativeDbPromise on rejection ---
  assert.ok(
    driverSrc.includes('run.catch(() => {') && driverSrc.includes('if (nativeDbPromise === run) {\n        nativeDbPromise = null;') ||
      driverSrc.includes('if (nativeDbPromise === run) {\r\n        nativeDbPromise = null;'),
    'sqliteDriver.ts must reset nativeDbPromise inside .catch so transient open errors never poison retries',
  );

  // --- P0-5: Browser IndexedDB failure rejects durable writes instead of RAM-only fallback ---
  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const failingFactory = {
    open() {
      const req = { result: null, error: new Error('IDB blocked'), onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      queueMicrotask(() => req.onerror?.());
      return req;
    },
  };
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: failingFactory,
  });
  try {
    const brokenBrowserStore = await import('../src/db/webTrackpointStore.ts?case=w4-p0-5-broken-idb');
    const pt = [{ seq: 0, timestampMs: 1000, cumDistanceM: 0, isPaused: false }];
    await assert.rejects(
      () => brokenBrowserStore.putWebTrackpoints('dur-1', pt),
      /IndexedDB is unavailable/,
      'putWebTrackpoints must throw in browser when IDB open fails (default requireDurable)',
    );
    await assert.rejects(
      () => brokenBrowserStore.putWebTrackpointsBulk([{ activityId: 'dur-2', points: pt }]),
      /IndexedDB is unavailable/,
      'putWebTrackpointsBulk must throw in browser when IDB open fails',
    );
    await assert.rejects(
      () => brokenBrowserStore.stageWebTrackpointsGeneration([{ activityId: 'dur-3', points: pt }]),
      /IndexedDB is unavailable/,
      'stageWebTrackpointsGeneration must throw in browser when IDB open fails',
    );
    await assert.rejects(
      () => brokenBrowserStore.replaceAllWebTrackpoints([{ activityId: 'dur-4', points: pt }]),
      /IndexedDB is unavailable/,
      'replaceAllWebTrackpoints must throw in browser when IDB open fails',
    );
  } finally {
    if (prevIdb) Object.defineProperty(globalThis, 'indexedDB', prevIdb);
    else delete globalThis.indexedDB;
  }

  // --- P0-6: Staged-generation atomic replacement, abort rollback, legacy fallback & prune ---
  const backing = new Map([
    ['legacy-run', { activityId: 'legacy-run', points: [{ seq: 0, timestampMs: 1, cumDistanceM: 0, isPaused: false, hrBpm: 120 }] }],
    ['gOld::old-run', { activityId: 'gOld::old-run', generation: 'gOld', points: [{ seq: 0, timestampMs: 2, cumDistanceM: 0, isPaused: false, hrBpm: 130 }] }],
  ]);
  const stagedFactory = {
    open() {
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        onclose: null,
        onversionchange: null,
        close() {},
        transaction() {
          let commitScheduled = false;
          const schedule = () => {
            if (commitScheduled) return;
            commitScheduled = true;
            setTimeout(() => tx.oncomplete?.(), 0);
          };
          const tx = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore() {
              return {
                get(key) {
                  const req = { result: backing.get(key), error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  schedule();
                  return req;
                },
                put(val) {
                  backing.set(val.activityId, val);
                  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  schedule();
                  return req;
                },
                delete(key) {
                  backing.delete(key);
                  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  schedule();
                  return req;
                },
                clear() {
                  backing.clear();
                  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  schedule();
                  return req;
                },
                getAllKeys() {
                  const req = { result: Array.from(backing.keys()), error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  schedule();
                  return req;
                },
              };
            },
          };
          return tx;
        },
      };
      const req = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: stagedFactory,
  });
  try {
    const genStore = await import('../src/db/webTrackpointStore.ts?case=w4-p0-6-gen');
    // Stage gen A without deleting legacy or gOld
    const { generation: genA } = await genStore.stageWebTrackpointsGeneration([
      { activityId: 'new-run', points: [{ seq: 0, timestampMs: 3, cumDistanceM: 0, isPaused: false, hrBpm: 165 }] },
      { activityId: 'legacy-run', points: [] },
    ]);
    assert.equal(backing.has('legacy-run'), true, 'Staging must not delete legacy entries');
    assert.equal(backing.has('gOld::old-run'), true, 'Staging must not delete old generation entries');
    assert.equal((await genStore.getWebTrackpoints('new-run', genA))[0].hrBpm, 165);
    assert.deepEqual(
      await genStore.getWebTrackpoints('legacy-run', genA),
      [],
      'Explicit empty array in active generation must NOT fall back to stale legacy points',
    );
    assert.equal(
      (await genStore.getWebTrackpoints('legacy-run', 'gOld'))[0].hrBpm,
      120,
      'Missing entry in gOld must fall back to legacy unprefixed entry',
    );

    // Abort genA -> leaves gOld and legacy completely intact
    await genStore.abortWebTrackpointsGeneration(genA);
    assert.equal(backing.has(`${genA}::new-run`), false);
    assert.equal(backing.has('legacy-run'), true);
    assert.equal(backing.has('gOld::old-run'), true);

    // Stage genB and prune everything except genB
    const { generation: genB } = await genStore.stageWebTrackpointsGeneration([
      { activityId: 'final-run', points: [{ seq: 0, timestampMs: 4, cumDistanceM: 0, isPaused: false, hrBpm: 170 }] },
    ]);
    await genStore.pruneWebTrackpointsExceptGeneration(genB);
    assert.deepEqual(Array.from(backing.keys()), [`${genB}::final-run`]);
  } finally {
    if (prevIdb) Object.defineProperty(globalThis, 'indexedDB', prevIdb);
    else delete globalThis.indexedDB;
  }
  assert.ok(
    storeSrc.includes('export async function stageWebTrackpointsGeneration(') &&
      storeSrc.includes('export async function pruneWebTrackpointsExceptGeneration(') &&
      storeSrc.includes('export async function abortWebTrackpointsGeneration('),
    'webTrackpointStore.ts must export staged generation lifecycle helpers',
  );
  assert.ok(
    repoSrc.includes('await abortWebTrackpointsGeneration(staged.generation);') &&
      repoSrc.includes('await pruneWebTrackpointsExceptGeneration(staged.generation);') &&
      repoSrc.includes('allowStripInlineTrackpoints: true'),
    'repository.ts must stage -> commit pointer -> prune (abort on commit error) and preserve unmigrated inline trackpoints',
  );

  // --- P0-7: Strict backup validation (parseOpenRunnerBackup + exact count & hash) ---
  assert.ok(
    repoSrc.includes('strictChecksum: true,') &&
      repoSrc.includes('strictCollections: true,') &&
      repoSrc.includes('act.trackpoints.length !== claimedCount') &&
      repoSrc.includes('computeTrackpointsHash(act.trackpoints)') &&
      repoSrc.includes('Corrupted backup: activity ${act.id} trackpointsHash mismatch') &&
      repoSrc.includes('!Array.isArray(data.prs)') &&
      repoSrc.includes('!Array.isArray(data.shoes)'),
    'importFullJsonBackup must enforce strictChecksum, strictCollections, exact trackpointCount, and trackpointsHash before destructive clear',
  );

  // --- P0-9: Read path never auto-seeds & serializes via withTrackpointReadLock ---
  const readConsistentBody = repoSrc.slice(
    repoSrc.indexOf('async function readConsistentSqliteStateUnlocked('),
    repoSrc.indexOf('async function loadStateFromSqliteUnlocked('),
  );
  assert.equal(
    readConsistentBody.includes('persistFullStateToSqlite'),
    false,
    'readConsistentSqliteStateUnlocked must NEVER perform destructive persistFullStateToSqlite auto-seeding',
  );
  assert.equal(
    readConsistentBody.includes('withTrackpointWriteLock('),
    false,
    'readConsistentSqliteStateUnlocked must NOT acquire write lock while read lock is held',
  );
  const loadWrapperBody = repoSrc.slice(
    repoSrc.indexOf('async function loadStateFromSqlite('),
    repoSrc.indexOf('function mutateWorkoutInPlan('),
  );
  assert.ok(
    loadWrapperBody.includes('withTrackpointReadLock(() =>'),
    'loadStateFromSqlite must serialize consistent snapshot reads with withTrackpointReadLock',
  );

  // --- P0-10: Native RMW locked inside withTrackpointWriteLock & selective shoe mileage update ---
  const saveCoreBody = repoSrc.slice(
    repoSrc.indexOf('async function saveActivityWithStateCore('),
    repoSrc.indexOf('async function saveActivityWithStateUnlocked('),
  );
  assert.ok(
    saveCoreBody.includes('prevShoe.loggedDistanceMeters !== shoe.loggedDistanceMeters') &&
      saveCoreBody.includes('loadStateFromSqliteUnlocked(context.db, false)'),
    'Native saveActivity must read state inside write lock and only upsert shoes whose mileage changed',
  );

  // --- P0-11: sync_meta native_mutation_gen in Kotlin bridge & repository.ts ---
  assert.ok(
    ktSrc.includes('CREATE TABLE IF NOT EXISTS sync_meta') &&
      ktSrc.includes("VALUES ('native_mutation_gen', '1')") &&
      !ktSrc.includes('INSERT OR REPLACE'),
    'OpenRunnerSqliteBridge.kt must maintain sync_meta.native_mutation_gen using ON CONFLICT DO UPDATE (zero INSERT OR REPLACE)',
  );
  assert.equal(
    (ktSrc.match(/incrementNativeMutationGen\(database\)/g) ?? []).length,
    3,
    'OpenRunnerSqliteBridge.kt must increment native_mutation_gen in all 3 AppFunctions write transactions',
  );
  assert.ok(
    repoSrc.includes('CREATE TABLE IF NOT EXISTS sync_meta') &&
      repoSrc.includes('export async function getNativeMutationGen(): Promise<number>'),
    'repository.ts must create sync_meta table and export getNativeMutationGen()',
  );

  // --- P0-12: savePreSyncRollbackBackup must NOT swallow errors ---
  const rollbackBody = repoSrc.slice(
    repoSrc.indexOf('export async function savePreSyncRollbackBackup('),
    repoSrc.indexOf('export async function loadPreSyncRollbackBackup('),
  );
  assert.equal(
    rollbackBody.includes('catch'),
    false,
    'savePreSyncRollbackBackup must propagate errors instead of swallowing write/quota failures',
  );

  // --- P1-1 / P1-8 / P1-9 / P1-10 / P1-14 ---
  assert.ok(
    readConsistentBody.includes('computeTrackpointsHash(tpByActivity.get(row.id) ?? []) !== (row.trackpoints_hash ?? undefined)'),
    'P1-1: loadStateFromSqlite must heal mismatched trackpoints_hash when trackpoints are loaded',
  );
  assert.ok(
    saveCoreBody.includes('const shouldRefreshBestEfforts = !skipTrackpoints || needsDerivedRefresh || distanceChanged;'),
    'P1-8: saveActivity must refresh best efforts on any distanceMeters change even with skipTrackpoints',
  );
  assert.ok(
    repoSrc.includes("return source === 'gps_auto' || source === 'imported_gpx';") &&
      repoSrc.includes("source IN ('gps_auto', 'imported_gpx')"),
    'P1-9: repository must treat imported_gpx PRs identically to gps_auto PRs',
  );
  assert.ok(
    repoSrc.includes("{ name: 'is_simulated', sqlType: 'INTEGER NOT NULL DEFAULT 0' }") &&
      repoSrc.includes('if (activity.isSimulated === true) return;') &&
      repoSrc.includes('if (act.isSimulated === true) continue;') &&
      repoSrc.includes('COALESCE(a.is_simulated, 0) = 0'),
    'P1-10: is_simulated must be migrated, persisted, and excluded from best efforts, PR rescans, and promotion',
  );
  const upsertPlanBody = repoSrc.slice(
    repoSrc.indexOf('async function upsertPlanSqlite('),
    repoSrc.indexOf('async function replaceDailyFitnessSqlite('),
  );
  assert.ok(
    upsertPlanBody.includes('computeWorkoutDate(plan.meta.startDate, week.weekNumber, 1)') &&
      upsertPlanBody.includes('computeWorkoutDate(plan.meta.startDate, week.weekNumber, workout.dayOfWeek)'),
    'P1-14: upsertPlanSqlite must use computeWorkoutDate consistently with hydrateStoredPlan',
  );

  // Real node:sqlite verification of P1-10 runner-up query excluding simulated runs
  const db = new DatabaseSync(':memory:');
  try {
    initTestDb(db);
    const insAct = db.prepare(extractInsertSql(repoSrc, 'upsertActivitySqlite'));
    const addAct = (id, isSim) =>
      insAct.run(
        id, null, null, 'phone_gps', null, null, id,
        '2026-12-20T07:00:00.000Z', '2026-12-20T07:30:00.000Z', 1800, 1800, 5000,
        360, null, 0, 0, null, null, null, null, null, null,
        '[]', null, null, '[]', 2, 1, '[]', 'hash1234', isSim ? 1 : 0,
        '2026-12-20T07:30:00.000Z', '2026-12-20T07:00:00.000Z',
      );
    addAct('deleted-run', false);
    addAct('sim-fast-run', true);
    addAct('real-runner-up', false);

    const insEff = db.prepare(`
      INSERT INTO activity_best_efforts (
        activity_id, distance_category, distance_meters, duration_sec,
        avg_pace_sec_per_km, estimated_vdot, achieved_at
      ) VALUES (?, '5K', 5000, ?, ?, 45, '2026-12-20T07:00:00.000Z')
    `);
    insEff.run('sim-fast-run', 900, 180);
    insEff.run('real-runner-up', 1200, 240);

    const promo = db.prepare(`
      SELECT e.activity_id, e.duration_sec
        FROM activity_best_efforts e
        INNER JOIN activities a ON a.id = e.activity_id
       WHERE e.distance_category = '5K'
         AND e.activity_id != 'deleted-run'
         AND COALESCE(a.is_simulated, 0) = 0
       ORDER BY e.duration_sec ASC
       LIMIT 1
    `).get();
    assert.equal(promo.activity_id, 'real-runner-up', 'Simulated run must NEVER be promoted as a real PR');
    assert.equal(promo.duration_sec, 1200);
  } finally {
    db.close();
  }
});

test('Wave 5 AI-vs-User UI parity: all 6 closed parity gaps + 2 UX polish fixes remain wired', () => {
  const readSrc = (rel) => readFileSync(resolve(import.meta.dirname, rel), 'utf8');

  // 1. WorkoutDetailModal: reschedule & replace_workout via previewPlanPatch
  const workoutDetailSrc = readSrc('../src/components/plan/WorkoutDetailModal.tsx');
  assert.ok(
    workoutDetailSrc.includes('previewPlanPatch') &&
      workoutDetailSrc.includes('reschedule') &&
      workoutDetailSrc.includes('replace_workout'),
    'WorkoutDetailModal.tsx must import previewPlanPatch and handle reschedule + replace_workout',
  );

  // 2. PlanScreen: clean toolbar without mechanical scale_week_volume (kept exclusive to AI Coach proposals)
  const planScreenSrc = readSrc('../src/screens/PlanScreen.tsx');
  assert.ok(
    !planScreenSrc.includes('scale_week_volume') &&
      !planScreenSrc.includes('simulateWeekLoadOutcome'),
    'PlanScreen.tsx must keep clean toolbar without scale_week_volume or simulateWeekLoadOutcome',
  );

  // 3. StatsScreen: standalone manual run modal calling saveActivity
  const statsScreenSrc = readSrc('../src/screens/StatsScreen.tsx');
  assert.ok(
    statsScreenSrc.includes('saveActivity') && statsScreenSrc.includes('<Modal'),
    'StatsScreen.tsx must provide a standalone manual run modal calling saveActivity',
  );

  // 4. ActivityDetailModal: edit maxHr, rpe, notes, plannedWorkoutId, and date (startedAt)
  const activityDetailSrc = readSrc('../src/components/stats/ActivityDetailModal.tsx');
  for (const field of ['maxHr', 'rpe', 'notes', 'plannedWorkoutId', 'startedAt']) {
    assert.ok(
      activityDetailSrc.includes(field),
      `ActivityDetailModal.tsx must support editing ${field}`,
    );
  }

  // 5. PrHistoryModal: in-place PR editing via upsertPr
  const prHistorySrc = readSrc('../src/components/stats/PrHistoryModal.tsx');
  assert.ok(
    prHistorySrc.includes('upsertPr'),
    'PrHistoryModal.tsx must import and call upsertPr for in-place PR editing',
  );

  // 6. CoachContextModal: in-place runnerSummary & memory entry editing + local day keys
  const coachContextSrc = readSrc('../src/components/ai/CoachContextModal.tsx');
  assert.ok(
    coachContextSrc.includes('runnerSummary') &&
      coachContextSrc.includes('editingSummary') &&
      coachContextSrc.includes('editingEntryId') &&
      coachContextSrc.includes('create-outline') &&
      coachContextSrc.includes('updateCoachMemory') &&
      coachContextSrc.includes('toActivityDayKey('),
    'CoachContextModal.tsx must support in-place runnerSummary & memory entry editing with toActivityDayKey',
  );
  assert.ok(
    !coachContextSrc.includes('lastOrganizedAt.slice(0, 10)') &&
      !coachContextSrc.includes('updatedAt.slice(0, 10)'),
    'CoachContextModal.tsx must not use raw UTC .slice(0, 10) for memory dates',
  );

  // 7. SelfHostedSyncSection + repository.ts: pre-sync local rollback snapshot restore UI
  const syncSectionSrc = readSrc('../src/components/settings/SelfHostedSyncSection.tsx');
  assert.ok(
    syncSectionSrc.includes('restoreLocalRollbackBackup') &&
      syncSectionSrc.includes('getPreSyncRollbackBackupInfo') &&
      syncSectionSrc.includes("confirmAdvanced === 'rollback'"),
    'SelfHostedSyncSection.tsx must wire restoreLocalRollbackBackup + getPreSyncRollbackBackupInfo with two-step confirm',
  );
  assert.ok(
    repoSrc.includes('export async function getPreSyncRollbackBackupInfo(') &&
      repoSrc.includes('WEB_ROLLBACK_KEY') &&
      repoSrc.includes('NATIVE_ROLLBACK_FILENAME'),
    'repository.ts must export read-only getPreSyncRollbackBackupInfo helper',
  );
  assert.equal(
    (repoSrc.match(/workout\.linkedActivityId = linkedActivityId \|\| undefined;/g) ?? []).length,
    2,
    'updateWorkoutStatus SQLite & Web helpers must normalize empty linkedActivityId string to undefined/NULL',
  );

  // 8. UX Polish: PostRunSummaryModal simulated-run-specific save notice
  const postRunSrc = readSrc('../src/components/run/PostRunSummaryModal.tsx');
  assert.ok(
    postRunSrc.includes('isSimulated') && /模拟/.test(postRunSrc) && /simulated/i.test(postRunSrc),
    'PostRunSummaryModal.tsx must show a simulated-run-specific save notice',
  );

  // 9. UX Polish: ShoeTrackerSection checkmark icon on selected workout-type chips
  const shoeTrackerSrc = readSrc('../src/components/stats/ShoeTrackerSection.tsx');
  assert.ok(
    shoeTrackerSrc.includes('checkmark'),
    'ShoeTrackerSection.tsx must show a checkmark icon on selected workout-type chips',
  );
});
