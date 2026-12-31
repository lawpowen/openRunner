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

function extractInsertSql(src, fnName) {
  const fnIdx = src.indexOf(`function ${fnName}(`);
  assert.ok(fnIdx >= 0, `Function ${fnName} not found in repository.ts`);
  const snippet = src.slice(fnIdx, fnIdx + 2600);
  const match = snippet.match(/`(INSERT INTO[\s\S]*?)`/);
  assert.ok(match, `INSERT INTO SQL not found inside ${fnName}`);
  return match[1];
}

test('repository.ts contains zero INSERT OR REPLACE statements that trigger SQLite FK ON DELETE cascades', () => {
  const hits = repoSrc.match(/INSERT\s+OR\s+REPLACE/gi) ?? [];
  assert.equal(hits.length, 0, `Found forbidden INSERT OR REPLACE in repository.ts: ${hits.join(', ')}`);
});

test('upsertShoeSqlite and upsertActivitySqlite preserve foreign keys and trackpoints with PRAGMA foreign_keys = ON', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(extractSchemaSql(schemaSrc));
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

    // 5. Re-upsert activity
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
      '2026-12-30T14:00:00.000Z',
      '2026-12-20T17:14:32.000Z',
    );

    // Assert NO foreign key was wiped to NULL and NO trackpoint was cascaded away
    const act = db.prepare('SELECT shoe_id, notes, updated_at FROM activities WHERE id = ?').get('tcx_1797786872000');
    assert.equal(act.shoe_id, 'shoe-flamemix-5', 'activities.shoe_id must survive shoe re-upsert');
    assert.equal(act.notes, 'updated note');
    assert.equal(act.updated_at, '2026-12-30T14:00:00.000Z');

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
  const skipMatches = syncSectionSrc.match(/importFullJsonBackup\(pulled\.snapshotJson,\s*\{\s*skipAutoSync:\s*true\s*\}\)/g) ?? [];
  assert.equal(skipMatches.length, 2, 'Both Force Pull and Restore Revision must pass { skipAutoSync: true }');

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
  assert.ok(runSrc.includes('lastAcceptedNativeFixMonoMsRef'), 'RunScreen must track accepted native GPS freshness on monotonic clock');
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
