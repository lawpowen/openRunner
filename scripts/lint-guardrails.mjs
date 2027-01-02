#!/usr/bin/env node
/**
 * Zero-dependency static lint & preflight guardrails for openRunner.
 * Encodes real device, release, and packaging failures as failing rules.
 *
 * Usage:
 *   npm run lint
 *   node scripts/lint-guardrails.mjs
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', '.cxx', '.expo', 'release-artifacts']);

const results = [];

function recordRule(id, ok, detail) {
  results.push({ id, ok, detail });
  const tag = ok ? '[PASS]' : '[FAIL]';
  console.log(`${tag} ${id}${detail ? ` — ${detail}` : ''}`);
}

function rel(filePath) {
  return path.relative(repoRoot, filePath).replace(/\\/g, '/');
}

function readUtf8(relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

function walkFiles(targetRel, predicate) {
  const start = path.join(repoRoot, targetRel);
  if (!fs.existsSync(start)) return [];
  const stat = fs.statSync(start);
  if (stat.isFile()) return predicate(start) ? [start] : [];

  const found = [];
  const stack = [start];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && predicate(full)) {
        found.push(full);
      }
    }
  }
  return found.sort();
}

function isTextExt(filePath) {
  return /\.(ts|tsx|js|jsx|mjs|cjs|json|kt|java|gradle|xml|md)$/i.test(filePath);
}

// 1. no-utf8-bom
{
  const targets = [
    'packages',
    'apps/mobile/src',
    'apps/mobile/modules',
    'apps/mobile/android/app/build.gradle',
    'apps/mobile/app.json',
    'apps/mobile/package.json',
    'apps/sync-server',
    'scripts',
    'package.json',
    '.agents',
  ];
  const bad = [];
  for (const t of targets) {
    for (const file of walkFiles(t, isTextExt)) {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(3);
      const bytesRead = fs.readSync(fd, buf, 0, 3, 0);
      fs.closeSync(fd);
      if (bytesRead === 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
        bad.push(rel(file));
      }
    }
  }
  recordRule(
    'no-utf8-bom',
    bad.length === 0,
    bad.length === 0 ? 'no UTF-8 BOM detected' : `BOM found in: ${bad.join(', ')}`,
  );
}

// 2. no-sqlite-insert-or-replace
{
  const dbFiles = walkFiles('apps/mobile/src/db', (f) => /\.ts$/i.test(f));
  const hits = [];
  for (const file of dbFiles) {
    const src = fs.readFileSync(file, 'utf8');
    if (/INSERT\s+OR\s+REPLACE/i.test(src)) {
      hits.push(rel(file));
    }
  }
  recordRule(
    'no-sqlite-insert-or-replace',
    hits.length === 0,
    hits.length === 0
      ? `checked ${dbFiles.length} db files`
      : `forbidden INSERT OR REPLACE in: ${hits.join(', ')}`,
  );
}

// 3. no-empty-on-error
{
  const files = [
    ...walkFiles('apps/mobile/src', (f) => /\.(ts|tsx)$/i.test(f)),
    ...walkFiles('packages/core/src', (f) => /\.(ts|tsx)$/i.test(f)),
  ];
  const emptyArrowRe = /\bonError\s*:\s*\([^)]*\)\s*=>\s*\{\s*\}/g;
  const emptyFnRe = /\bonError\s*:\s*function\s*\([^)]*\)\s*\{\s*\}/g;
  const hits = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    if (emptyArrowRe.test(src) || emptyFnRe.test(src)) {
      hits.push(rel(file));
    }
    emptyArrowRe.lastIndex = 0;
    emptyFnRe.lastIndex = 0;
  }
  recordRule(
    'no-empty-on-error',
    hits.length === 0,
    hits.length === 0 ? `checked ${files.length} source files` : `empty onError in: ${hits.join(', ')}`,
  );
}

// 4. no-rare-tofu-glyphs
{
  const files = walkFiles('apps/mobile/src', (f) => /\.(ts|tsx)$/i.test(f));
  const hits = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    if (src.includes('\u21b3')) {
      hits.push(rel(file));
    }
  }
  recordRule(
    'no-rare-tofu-glyphs',
    hits.length === 0,
    hits.length === 0 ? 'no U+21B3 glyph found' : `rare glyph ↳ (U+21B3) in: ${hits.join(', ')}`,
  );
}

// 5. android-manifest-guard
{
  const requiredPerms = [
    'INTERNET',
    'ACCESS_FINE_LOCATION',
    'ACCESS_COARSE_LOCATION',
    'ACCESS_BACKGROUND_LOCATION',
    'FOREGROUND_SERVICE',
    'FOREGROUND_SERVICE_LOCATION',
    'FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    'POST_NOTIFICATIONS',
    'WAKE_LOCK',
    'ACTIVITY_RECOGNITION',
  ];
  const mainPath = 'apps/mobile/android/app/src/main/AndroidManifest.xml';
  const mainFullPath = path.join(repoRoot, mainPath);
  if (!fs.existsSync(mainFullPath)) {
    recordRule(
      'android-manifest-guard',
      true,
      'skipped (apps/mobile/android not generated yet — run expo prebuild to check)',
    );
  } else {
    const mainXml = readUtf8(mainPath);
    const missing = requiredPerms.filter(
      (p) => !new RegExp(`android:name="android\\.permission\\.${p}"`).test(mainXml),
    );
    const removed = [];
    const relManifestPath = path.join(repoRoot, 'apps/mobile/android/app/src/release/AndroidManifest.xml');
    if (fs.existsSync(relManifestPath)) {
      const relXml = fs.readFileSync(relManifestPath, 'utf8');
      for (const p of requiredPerms) {
        const re = new RegExp(
          `<uses-permission[^>]*android:name="android\\.permission\\.${p}"[^>]*tools:node="remove"`,
          'i',
        );
        const reRev = new RegExp(
          `<uses-permission[^>]*tools:node="remove"[^>]*android:name="android\\.permission\\.${p}"`,
          'i',
        );
        if (re.test(relXml) || reRev.test(relXml)) {
          removed.push(p);
        }
      }
    }
    const ok = missing.length === 0 && removed.length === 0;
    const parts = [];
    if (missing.length) parts.push(`missing in main: ${missing.join(', ')}`);
    if (removed.length) parts.push(`removed in release: ${removed.join(', ')}`);
    recordRule(
      'android-manifest-guard',
      ok,
      ok ? `${requiredPerms.length} required permissions present` : parts.join('; '),
    );
  }
}

// 6. android-version-sync
{
  const appJson = JSON.parse(readUtf8('apps/mobile/app.json'));
  const mobilePkg = JSON.parse(readUtf8('apps/mobile/package.json'));
  const gradlePath = path.join(repoRoot, 'apps/mobile/android/app/build.gradle');
  const hasGradle = fs.existsSync(gradlePath);

  const appVer = appJson.expo?.version;
  const appCode = appJson.expo?.android?.versionCode;
  const pkgVer = mobilePkg.version;

  let gradleVer;
  let gradleCode;
  if (hasGradle) {
    const gradle = fs.readFileSync(gradlePath, 'utf8');
    const vcMatch = gradle.match(/^\s*versionCode\s+(\d+)\b/m);
    const vnMatch = gradle.match(/^\s*versionName\s+"([^"]+)"/m);
    gradleVer = vnMatch?.[1];
    gradleCode = vcMatch ? Number(vcMatch[1]) : undefined;
  }

  const ok =
    Boolean(appVer) &&
    appVer === pkgVer &&
    Number.isInteger(appCode) &&
    (!hasGradle || (appVer === gradleVer && appCode === gradleCode));
  const detail = hasGradle
    ? `app.json=${appVer}(${appCode}), mobile/package.json=${pkgVer}, build.gradle=${gradleVer}(${gradleCode})`
    : `app.json=${appVer}(${appCode}), mobile/package.json=${pkgVer} (build.gradle not generated yet)`;
  recordRule('android-version-sync', ok, detail);
}

// 7. android-sensor-batch-timestamp
{
  const ktPath =
    'apps/mobile/modules/openrunner-run-service/android/src/main/java/dev/openrunner/app/runservice/OpenRunnerTelemetryManager.kt';
  const kt = readUtf8(ktPath);
  const usesEventTs = kt.includes('resolveSensorEventElapsedMs(event.timestamp, nowElapsed)');
  const badCall = /recordStepLocked\(\s*nowElapsed\s*\)/.test(kt);
  const ok = usesEventTs && !badCall;
  const parts = [];
  if (!usesEventTs) parts.push('missing resolveSensorEventElapsedMs(event.timestamp, nowElapsed)');
  if (badCall) parts.push('found forbidden recordStepLocked(nowElapsed)');
  recordRule(
    'android-sensor-batch-timestamp',
    ok,
    ok ? 'hardware event.timestamp enforced' : parts.join('; '),
  );
}

// 8. react-native-telemetry-cleanup-guard
{
  const runSrc = readUtf8('apps/mobile/src/screens/RunScreen.tsx');
  const hasOwnerGuard =
    /if\s*\(\s*Platform\.OS\s*===\s*'android'\s*&&\s*!liveTelemetryOwnedByRunRef\.current\s*\)\s*\{\s*void\s+stopNativeTelemetrySensors\(\)/m.test(
      runSrc,
    );
  const hasOldBug =
    /if\s*\(\s*Platform\.OS\s*===\s*'android'\s*&&\s*phase\s*===\s*'pre_run'\s*\)\s*\{\s*void\s+stopNativeTelemetrySensors\(\)/m.test(
      runSrc,
    );
  const ok = hasOwnerGuard && !hasOldBug;
  recordRule(
    'react-native-telemetry-cleanup-guard',
    ok,
    ok
      ? 'pre_run cleanup guarded by liveTelemetryOwnedByRunRef'
      : `hasOwnerGuard=${hasOwnerGuard}, hasOldBug=${hasOldBug}`,
  );
}

// 9. android-clipboard-parcel-guard
{
  const files = walkFiles('apps/mobile/src', (f) => /\.(ts|tsx)$/i.test(f));
  const backupLike = /DataMigrationSection\.tsx$|statsHelpers\.ts$/i;
  const unguarded = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    if (!src.includes('Clipboard.setStringAsync')) continue;
    if (backupLike.test(file)) {
      const guarded =
        src.includes('decideTextExportDelivery') && src.includes('isAndroidTransactionTooLargeError');
      if (!guarded) {
        unguarded.push(rel(file));
      }
    }
  }
  recordRule(
    'android-clipboard-parcel-guard',
    unguarded.length === 0,
    unguarded.length === 0
      ? 'backup/export clipboard paths guarded against TransactionTooLargeException'
      : `unguarded clipboard backup/export caller(s): ${unguarded.join(', ')}`,
  );
}

// 10. android-modal-safe-area
{
  const modals = [
    'apps/mobile/src/components/run/PostRunSummaryModal.tsx',
    'apps/mobile/src/components/stats/ActivityDetailModal.tsx',
  ];
  const bad = [];
  for (const m of modals) {
    const src = readUtf8(m);
    if (!src.includes('useSafeAreaInsets') || !src.includes('StatusBar.currentHeight')) {
      bad.push(m);
    }
  }
  recordRule(
    'android-modal-safe-area',
    bad.length === 0,
    bad.length === 0 ? 'checked PostRunSummaryModal & ActivityDetailModal' : `missing safe-area insets in: ${bad.join(', ')}`,
  );
}

// 11. android-walking-cadence-guards
{
  const runSrc = readUtf8('apps/mobile/src/screens/RunScreen.tsx');
  const postRunSrc = readUtf8('apps/mobile/src/components/run/PostRunSummaryModal.tsx');
  const ktSrc = readUtf8(
    'apps/mobile/modules/openrunner-run-service/android/src/main/java/dev/openrunner/app/runservice/OpenRunnerTelemetryManager.kt',
  );
  const imuSrc = readUtf8('packages/core/src/running/imuKinematics.ts');
  const issues = [];
  if (!runSrc.includes('resolveImuSteppingDecision')) issues.push('RunScreen missing resolveImuSteppingDecision');
  if (runSrc.includes('hasTrustedHighSpeedGnss')) issues.push('RunScreen still references hasTrustedHighSpeedGnss');
  if (!imuSrc.includes('spd >= 0.75')) issues.push('imuKinematics missing walking threshold >= 0.75');
  if (!/bleCadFresh\s*&&\s*\(bleDataNow\.cadenceSpm as number\)\s*>=\s*75/.test(runSrc)) {
    issues.push('RunScreen missing BLE walking threshold >= 75');
  }
  if (/bleCadFresh\s*&&\s*\(bleDataNow\.cadenceSpm as number\)\s*>=\s*100/.test(runSrc)) {
    issues.push('RunScreen still checks BLE cadence >= 100');
  }
  if (!postRunSrc.includes('c >= 60 && c <= 240')) issues.push('PostRunSummaryModal missing c >= 60 && c <= 240');
  if (/c\s*>=\s*90/.test(postRunSrc)) issues.push('PostRunSummaryModal still filters c >= 90');
  if (!ktSrc.includes('STEP_HP_HZ = 1.25') || !ktSrc.includes('STEP_LP_HZ = 4.3')) {
    issues.push('OpenRunnerTelemetryManager missing Butterworth 1.25/4.3 Hz step cascade');
  }
  if (!ktSrc.includes('isHandlingTransient') || !ktSrc.includes('verticalImpactRmsG')) {
    issues.push('OpenRunnerTelemetryManager missing isHandlingTransient or verticalImpactRmsG');
  }
  recordRule(
    'android-walking-cadence-guards',
    issues.length === 0,
    issues.length === 0 ? 'ZUPT anti-leak, handling gate, Butterworth & 60-240 spm guards intact' : issues.join('; '),
  );
}

// 12. no-secrets-tracked
{
  let tracked = [];
  let gitErr = null;
  try {
    const out = execSync('git ls-files', { cwd: repoRoot, encoding: 'utf8' });
    tracked = out.split(/\r?\n/).filter(Boolean);
  } catch (err) {
    gitErr = err instanceof Error ? err.message : String(err);
  }
  if (gitErr) {
    recordRule('no-secrets-tracked', false, `git ls-files failed: ${gitErr}`);
  } else {
    const forbidden = tracked.filter((f) => {
      const norm = f.replace(/\\/g, '/');
      const base = path.posix.basename(norm);
      if (norm === 'docs/HOMELAB_LOCAL.md') return true;
      if (/\.local\.md$/i.test(base)) return true;
      if (/\.local\.env$/i.test(base)) return true;
      if (/\.keystore$/i.test(base)) return true;
      if (base === 'keystore.properties') return true;
      if (base === '.env' && base !== '.env.example') return true;
      return false;
    });
    recordRule(
      'no-secrets-tracked',
      forbidden.length === 0,
      forbidden.length === 0
        ? `checked ${tracked.length} tracked files`
        : `tracked secret file(s): ${forbidden.join(', ')}`,
    );
  }
}

// 13. android-single-gps-and-accel-cadence
{
  const runSrc = readUtf8('apps/mobile/src/screens/RunScreen.tsx');
  const ktPath =
    'apps/mobile/modules/openrunner-run-service/android/src/main/java/dev/openrunner/app/runservice/OpenRunnerTelemetryManager.kt';
  const ktSrc = readUtf8(ktPath);
  const issues = [];
  if (
    (!runSrc.includes('lastNativeFixReceiptMsRef') &&
      !runSrc.includes('lastAcceptedNativeFixMonoMsRef')) ||
    !runSrc.includes("sample.fixSource === 'expo_fused'")
  ) {
    issues.push('RunScreen missing single authoritative GPS exclusion for expo_fused');
  }
  if (!runSrc.includes('rts.smoothedElevationMeters')) {
    issues.push('RunScreen finalizeRun must compute elevation gain/loss from rts.smoothedElevationMeters');
  }
  if (
    !ktSrc.includes('lastAccelStepElapsedMs') ||
    !ktSrc.includes('!accelRegistered || accelQuiet')
  ) {
    issues.push('OpenRunnerTelemetryManager must keep 50 Hz accelerometer primary over TYPE_STEP_DETECTOR');
  }
  recordRule(
    'android-single-gps-and-accel-cadence',
    issues.length === 0,
    issues.length === 0
      ? 'single GPS source, RTS smoothed elevation & accel-primary cadence enforced'
      : issues.join('; '),
  );
}

// 14. route-svg-resolution-and-km-split-voice
{
  const routeSvgSrc = readUtf8('apps/mobile/src/components/stats/RouteSvg.tsx');
  const runSrc = readUtf8('apps/mobile/src/screens/RunScreen.tsx');
  const issues = [];
  const maxPtsMatch = routeSvgSrc.match(/maxPoints\s*=\s*(\d+)/);
  if (!maxPtsMatch || Number(maxPtsMatch[1]) < 400) {
    issues.push(`RouteSvg default maxPoints must be >= 400 (got ${maxPtsMatch?.[1] ?? 'missing'})`);
  }
  if (/evt\.type\s*===\s*'km_split'\s*&&\s*!hasStepStarted/.test(runSrc)) {
    issues.push('RunScreen must not suppress km_split voice announcements with !hasStepStarted');
  }
  if (runSrc.includes('alignTrackOvalTrajectory(')) {
    issues.push('RunScreen finalizeRun must not permanently mutate saved RTS trackpoints via alignTrackOvalTrajectory');
  }
  recordRule(
    'route-svg-resolution-and-km-split-voice',
    issues.length === 0,
    issues.length === 0
      ? 'RouteSvg high-res track decimation, display-only oval & unconditional km_split announcements enforced'
      : issues.join('; '),
  );
}

// 15. activity-splits-and-laps-reconciled
{
  const detailSrc = readUtf8('apps/mobile/src/components/stats/ActivityDetailModal.tsx');
  const summarySrc = readUtf8('apps/mobile/src/components/run/PostRunSummaryModal.tsx');
  const issues = [];
  if (
    !detailSrc.includes('reconcileTrackpointsToDistance(resolvedTrackpoints, activity.distanceMeters)') &&
    !detailSrc.includes('reconcileTrackpointsToDistance(activity.trackpoints, activity.distanceMeters)')
  ) {
    issues.push('ActivityDetailModal must reconcile resolvedTrackpoints to activity.distanceMeters before building km splits');
  }
  if (!/buildKmSplitsFromTrackpoints\(\s*reconciledTrackpoints/.test(detailSrc)) {
    issues.push('ActivityDetailModal must pass reconciledTrackpoints to buildKmSplitsFromTrackpoints');
  }
  if (!detailSrc.includes('reconcileLapsWithActivity(')) {
    issues.push('ActivityDetailModal must reconcile saved laps via reconcileLapsWithActivity');
  }
  if (!summarySrc.includes('reconcileLapsWithActivity(')) {
    issues.push('PostRunSummaryModal must reconcile laps via reconcileLapsWithActivity before saving');
  }
  recordRule(
    'activity-splits-and-laps-reconciled',
    issues.length === 0,
    issues.length === 0
      ? 'km splits & saved laps reconciled to authoritative distance and trackpoints'
      : issues.join('; '),
  );
}

// 16. auto-elevation-sanitization
{
  const repoSrc = readUtf8('apps/mobile/src/db/repository.ts');
  const issues = [];
  if (!repoSrc.includes('sanitizeActivityElevation(')) {
    issues.push('repository.ts must call sanitizeActivityElevation() automatically');
  }
  const occurrences = (repoSrc.match(/sanitizeActivityElevation\(/g) || []).length;
  if (occurrences < 3) {
    issues.push(`repository.ts must invoke sanitizeActivityElevation in enrich + sqlite/web startup backfill (found ${occurrences})`);
  }
  if (!repoSrc.includes('if (elevationUpdatedIds.has(act.id))')) {
    issues.push('recalculateAllMetrics must persist sanitized elevation/trackpoints/laps via upsertActivitySqlite');
  }
  recordRule(
    'auto-elevation-sanitization',
    issues.length === 0,
    issues.length === 0
      ? 'automatic idempotent elevation sanitization wired into enrich, startup backfill & recalculateAllMetrics'
      : issues.join('; '),
  );
}

// 17. sqlite-trackpoints-batched-upsert
{
  const repoSrc = readUtf8('apps/mobile/src/db/repository.ts');
  const ctxSrc = readUtf8('apps/mobile/src/store/AppContext.tsx');
  const issues = [];
  if (/for\s*\(\s*const\s+pt\s+of\s+activity\.trackpoints\s*\)/.test(repoSrc)) {
    issues.push('upsertActivitySqlite must not run per-row INSERT INTO activity_trackpoints loops');
  }
  if (!repoSrc.includes('skipTrackpoints') || !repoSrc.includes('TRACKPOINT_BATCH_SIZE')) {
    issues.push('repository.ts must batch trackpoint inserts and skip unchanged trackpoints on save');
  }
  if (!ctxSrc.includes('repoSaveActivityWithState')) {
    issues.push('AppContext.saveActivity must use saveActivityWithState to avoid redundant reload');
  }
  recordRule(
    'sqlite-trackpoints-batched-upsert',
    issues.length === 0,
    issues.length === 0
      ? 'batched trackpoint INSERTs, skipTrackpoints & single-pass saveActivityWithState enforced'
      : issues.join('; '),
  );
}

// 18. summary-only-lazy-trackpoints
{
  const repoSrc = readUtf8('apps/mobile/src/db/repository.ts');
  const ctxSrc = readUtf8('apps/mobile/src/store/AppContext.tsx');
  const routeSvgSrc = readUtf8('apps/mobile/src/components/stats/RouteSvg.tsx');
  const issues = [];
  if (!/export\s+async\s+function\s+getActivityTrackpoints\b/.test(repoSrc)) {
    issues.push('repository.ts must export getActivityTrackpoints');
  }
  if (!/if\s*\(\s*includeTrackpoints\s*\)\s*\{[\s\S]{0,240}SELECT\s+\*\s+FROM\s+activity_trackpoints\s+ORDER\s+BY/.test(repoSrc)) {
    issues.push('repository.ts must gate SELECT * FROM activity_trackpoints behind includeTrackpoints');
  }
  if (!ctxSrc.includes('loadActivityTrackpoints')) {
    issues.push('AppContext.tsx must expose loadActivityTrackpoints');
  }
  if (!routeSvgSrc.includes('routePreview')) {
    issues.push('RouteSvg.tsx must support L0 routePreview rendering');
  }
  recordRule(
    'summary-only-lazy-trackpoints',
    issues.length === 0,
    issues.length === 0
      ? 'summary-only loadAppState, lazy getActivityTrackpoints/loadActivityTrackpoints & RouteSvg routePreview enforced'
      : issues.join('; '),
  );
}

// 19. web-idb-and-sync-efficiency
{
  const issues = [];
  const webStorePath = path.join(repoRoot, 'apps/mobile/src/db/webTrackpointStore.ts');
  if (!fs.existsSync(webStorePath)) {
    issues.push('missing apps/mobile/src/db/webTrackpointStore.ts');
  }
  const repoSrc = readUtf8('apps/mobile/src/db/repository.ts');
  if (!repoSrc.includes('putWebTrackpoints')) {
    issues.push('repository.ts must wire putWebTrackpoints from webTrackpointStore.ts');
  }
  if (!repoSrc.includes('getWebTrackpoints')) {
    issues.push('repository.ts must wire getWebTrackpoints from webTrackpointStore.ts');
  }
  const ctxSrc = readUtf8('apps/mobile/src/store/AppContext.tsx');
  if (!/export\s+function\s+useSyncStatus\b/.test(ctxSrc)) {
    issues.push('AppContext.tsx must export useSyncStatus');
  }
  const exportBackupCalls = (ctxSrc.match(/\brepoExportFullJsonBackup\s*\(/g) || []).length;
  if (exportBackupCalls > 3) {
    issues.push(`AppContext.tsx calls repoExportFullJsonBackup() ${exportBackupCalls} times (max 3)`);
  }
  recordRule(
    'web-idb-and-sync-efficiency',
    issues.length === 0,
    issues.length === 0
      ? `webTrackpointStore wired, useSyncStatus exported, repoExportFullJsonBackup calls=${exportBackupCalls} (<=3)`
      : issues.join('; '),
  );
}

// 20. sync-v2-and-best-efforts-index
{
  const issues = [];
  const serverSrc = readUtf8('apps/sync-server/src/server.mjs');
  if (!serverSrc.includes('trackpoint_blobs')) {
    issues.push('apps/sync-server/src/server.mjs missing trackpoint_blobs table');
  }
  if (!/syncProtocolVersion\s*:\s*2\b/.test(serverSrc)) {
    issues.push('apps/sync-server/src/server.mjs must advertise syncProtocolVersion: 2');
  }
  const schemaSrc = readUtf8('apps/mobile/src/db/schemaSql.ts');
  if (!schemaSrc.includes('activity_best_efforts')) {
    issues.push('apps/mobile/src/db/schemaSql.ts missing activity_best_efforts table');
  }
  if (!schemaSrc.includes('idx_best_efforts_rank')) {
    issues.push('apps/mobile/src/db/schemaSql.ts missing idx_best_efforts_rank index');
  }
  const syncClientSrc = readUtf8('apps/mobile/src/services/syncClient.ts');
  if (!syncClientSrc.includes('uploadTrackpointBlobs')) {
    issues.push('apps/mobile/src/services/syncClient.ts missing uploadTrackpointBlobs');
  }
  recordRule(
    'sync-v2-and-best-efforts-index',
    issues.length === 0,
    issues.length === 0
      ? 'Sync v2 trackpoint_blobs/protocolVersion/uploadTrackpointBlobs and activity_best_efforts index enforced'
      : issues.join('; '),
  );
}

// 21. no-raw-startedat-utc-slice
{
  const issues = [];
  const scanRoots = ['packages/core/src', 'apps/mobile/src'];
  const sliceRe = /\.(?:startedAt|achievedAt)\.slice\(\s*0\s*,\s*(?:10|7)\s*\)/;
  const allowSet = new Set([
    'packages/core/src/utils/localDate.ts',
    'packages/core/src/formats/syncMerge.ts',
  ]);
  for (const relRoot of scanRoots) {
    for (const absPath of walkFiles(relRoot, (rel) => /\.(ts|tsx)$/.test(rel))) {
      const rel = path.relative(repoRoot, absPath).replace(/\\/g, '/');
      if (allowSet.has(rel)) continue;
      const lines = readUtf8(rel).split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
        if (sliceRe.test(line)) {
          issues.push(`${rel}:${i + 1}: ${trimmed}`);
        }
      }
    }
  }
  recordRule(
    'no-raw-startedat-utc-slice',
    issues.length === 0,
    issues.length === 0
      ? 'All startedAt/achievedAt day/month bucketing uses toActivityDayKey()'
      : `${issues.length} raw UTC slice(s): ${issues.slice(0, 6).join('; ')}${issues.length > 6 ? ` (+${issues.length - 6} more)` : ''}`,
  );
}

// 22. no-nonsync-useapp
{
  const issues = [];
  const allowSet = new Set([
    'apps/mobile/src/store/AppContext.tsx',
    'apps/mobile/src/components/settings/SelfHostedSyncSection.tsx',
  ]);
  const useAppRe = /\buseApp\s*\(/;
  for (const absPath of walkFiles('apps/mobile/src', (rel) => /\.(ts|tsx)$/.test(rel))) {
    const rel = path.relative(repoRoot, absPath).replace(/\\/g, '/');
    if (allowSet.has(rel)) continue;
    const lines = readUtf8(rel).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
      if (useAppRe.test(line)) {
        issues.push(`${rel}:${i + 1}`);
      }
    }
  }
  recordRule(
    'no-nonsync-useapp',
    issues.length === 0,
    issues.length === 0
      ? 'Only SelfHostedSyncSection.tsx calls useApp(); all other modules use useCoreApp()/useTheme()'
      : `${issues.length} non-sync useApp() call(s): ${issues.slice(0, 8).join(', ')}${issues.length > 8 ? ` (+${issues.length - 8} more)` : ''}`,
  );
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\nLint guardrails summary: ${passed}/${results.length} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
