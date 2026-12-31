#!/usr/bin/env node
/**
 * openRunner persistence/serialization perf benchmark (zero external deps).
 *
 * Uses Node's built-in `node:sqlite` with the REAL table layout extracted from
 * `apps/mobile/src/db/schemaSql.ts` (SCHEMA_SQL: shoes, activities, activity_trackpoints, ...).
 *
 * Datasets (fully deterministic, seeded PRNG):
 *   Dataset S : 25 runs x 1,000 trackpoints  =     25,000 pts
 *   Dataset L : --scale full  : 500 runs x 2,000 trackpoints = 1,000,000 pts (default)
 *               --scale small : 100 runs x 1,000 trackpoints =   100,000 pts (CI, < 3 s)
 *
 * Benchmarks (each reported for S and L):
 *   (a) full `SELECT * FROM activity_trackpoints`  vs keyed `WHERE activity_id = ?`
 *   (b) summary-only `SELECT * FROM activities`     vs full activity + trackpoint hydration
 *   (c) per-row INSERT                              vs 60-row batched INSERT (one run's trackpoints)
 *   (d) full-history JSON.stringify backup          vs single-activity metadata patch JSON.stringify
 *
 * Usage:  node scripts/benchmark-perf.mjs [--scale small|full] [--json-only] [--repeats N]
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = resolve(HERE, '..', 'apps', 'mobile', 'src', 'db', 'schemaSql.ts');

const BATCH_ROWS = 60;
const INSERT_BENCH_POINTS = 2000; // 1 run = 2,000 pts for the insert benchmark
const TP_COLUMNS = [
  'activity_id',
  'seq',
  'timestamp_ms',
  'lat',
  'lon',
  'elevation_m',
  'accuracy_m',
  'cum_distance_m',
  'is_paused',
  'smoothed_pace_sec_per_km',
  'gap_sec_per_km',
  'hr_bpm',
  'cadence_spm',
  'step_index',
];

function parseArgs(argv) {
  const out = { scale: 'full', jsonOnly: false, repeats: undefined, assertScaling: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--scale') {
      out.scale = argv[++i];
    } else if (a.startsWith('--scale=')) {
      out.scale = a.slice('--scale='.length);
    } else if (a === '--json-only') {
      out.jsonOnly = true;
    } else if (a === '--assert-scaling') {
      out.assertScaling = true;
    } else if (a === '--repeats') {
      out.repeats = Number(argv[++i]);
    } else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/benchmark-perf.mjs [--scale small|full] [--json-only] [--assert-scaling] [--repeats N]');
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${a}`);
      process.exit(2);
    }
  }
  if (out.scale !== 'small' && out.scale !== 'full') {
    console.error(`--scale must be "small" or "full" (got ${out.scale})`);
    process.exit(2);
  }
  if (out.repeats !== undefined && !(out.repeats >= 1)) {
    console.error('--repeats must be >= 1');
    process.exit(2);
  }
  return out;
}

/** mulberry32 deterministic PRNG. */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadSchemaSql() {
  const src = readFileSync(SCHEMA_PATH, 'utf8');
  const m = /export const SCHEMA_SQL = `([\s\S]*?)`;/.exec(src);
  if (!m || !m[1]) {
    throw new Error(`Could not extract SCHEMA_SQL from ${SCHEMA_PATH}`);
  }
  return m[1];
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Time `fn` `repeats` times; returns { ms: median, runs: [...] , result: last result }. */
function time(fn, repeats) {
  const runs = [];
  let result;
  for (let i = 0; i < repeats; i++) {
    const t0 = performance.now();
    result = fn(i);
    runs.push(performance.now() - t0);
  }
  return { ms: median(runs), runs, result };
}

function buildRun(runIdx, ptsPerRun, rng) {
  const id = `run-${String(runIdx).padStart(5, '0')}`;
  const startMs = Date.UTC(2025, 0, 1, 7, 0, 0) + runIdx * 86_400_000;
  const stepSec = 3;
  const lat0 = 31.2 + rng() * 0.01;
  const lon0 = 121.4 + rng() * 0.01;
  const points = new Array(ptsPerRun);
  let cum = 0;
  let ele = 20 + rng() * 10;
  for (let i = 0; i < ptsPerRun; i++) {
    const speed = 3.0 + rng() * 0.6; // 3.0-3.6 m/s (4:38-5:33 /km)
    if (i > 0) cum += speed * stepSec;
    ele += (rng() - 0.5) * 0.4;
    points[i] = {
      seq: i,
      timestampMs: startMs + i * stepSec * 1000,
      lat: lat0 + (cum / 111_320) * 0.7,
      lon: lon0 + (cum / 111_320) * 0.7,
      elevationM: Math.round(ele * 10) / 10,
      accuracyM: 3 + Math.round(rng() * 40) / 10,
      cumDistanceM: Math.round(cum * 100) / 100,
      isPaused: 0,
      smoothedPaceSecPerKm: Math.round(1000 / speed),
      gapSecPerKm: Math.round(1000 / speed),
      hrBpm: 140 + Math.round(rng() * 20),
      cadenceSpm: 168 + Math.round(rng() * 8),
      stepIndex: null,
    };
  }
  const elapsedSec = (ptsPerRun - 1) * stepSec;
  const distanceMeters = points[ptsPerRun - 1].cumDistanceM;
  const laps = [];
  for (let k = 0; k * 1000 < distanceMeters; k++) {
    laps.push({
      lapIndex: k + 1,
      label: `${k + 1} KM`,
      distanceMeters: Math.min(1000, distanceMeters - k * 1000),
      elapsedSec: 300,
      movingSec: 300,
      avgPaceSecPerKm: 300,
      avgHr: 150,
    });
  }
  const activity = {
    id,
    source: 'gpx_import',
    title: `Benchmark Run ${runIdx}`,
    startedAt: new Date(startMs).toISOString(),
    endedAt: new Date(startMs + elapsedSec * 1000).toISOString(),
    elapsedSec,
    movingSec: elapsedSec,
    distanceMeters,
    avgPaceSecPerKm: Math.round((elapsedSec / distanceMeters) * 1000),
    elevationGainMeters: 12.5,
    elevationLossMeters: 11.0,
    avgHr: 150,
    maxHr: 160,
    avgCadenceSpm: 172,
    computedRtss: 55.5,
    laps,
    notes: 'bench',
    createdAt: new Date(startMs).toISOString(),
  };
  return { activity, points };
}

function insertActivitySql() {
  return `INSERT INTO activities (id, source, title, started_at, ended_at, elapsed_sec, moving_sec,
    distance_meters, avg_pace_sec_per_km, elevation_gain_meters, elevation_loss_meters, avg_hr, max_hr,
    avg_cadence_spm, computed_rtss, laps_json, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
}

function tpRowValues(activityId, p) {
  return [
    activityId,
    p.seq,
    p.timestampMs,
    p.lat,
    p.lon,
    p.elevationM,
    p.accuracyM,
    p.cumDistanceM,
    p.isPaused,
    p.smoothedPaceSecPerKm,
    p.gapSecPerKm,
    p.hrBpm,
    p.cadenceSpm,
    p.stepIndex,
  ];
}

function batchedInsertSql(rows) {
  const ph = `(${TP_COLUMNS.map(() => '?').join(', ')})`;
  return `INSERT INTO activity_trackpoints (${TP_COLUMNS.join(', ')}) VALUES ${new Array(rows).fill(ph).join(', ')}`;
}

function perRowInsertSql() {
  return `INSERT INTO activity_trackpoints (${TP_COLUMNS.join(', ')}) VALUES (${TP_COLUMNS.map(() => '?').join(', ')})`;
}

/** Create a fresh in-memory DB with the real schema and populate `runs` x `ptsPerRun` rows. */
function buildDataset(label, runs, ptsPerRun, seed, schemaSql) {
  const db = new DatabaseSync(':memory:');
  db.exec(schemaSql);
  const rng = makeRng(seed);
  const insAct = db.prepare(insertActivitySql());
  const insTp = db.prepare(batchedInsertSql(BATCH_ROWS));
  const insTpOne = db.prepare(perRowInsertSql());
  const t0 = performance.now();
  db.exec('BEGIN');
  let totalPts = 0;
  for (let r = 0; r < runs; r++) {
    const { activity: a, points } = buildRun(r, ptsPerRun, rng);
    insAct.run(
      a.id, a.source, a.title, a.startedAt, a.endedAt, a.elapsedSec, a.movingSec,
      a.distanceMeters, a.avgPaceSecPerKm, a.elevationGainMeters, a.elevationLossMeters,
      a.avgHr, a.maxHr, a.avgCadenceSpm, a.computedRtss, JSON.stringify(a.laps), a.notes, a.createdAt,
    );
    let i = 0;
    for (; i + BATCH_ROWS <= points.length; i += BATCH_ROWS) {
      const args = [];
      for (let k = i; k < i + BATCH_ROWS; k++) args.push(...tpRowValues(a.id, points[k]));
      insTp.run(...args);
    }
    for (; i < points.length; i++) insTpOne.run(...tpRowValues(a.id, points[i]));
    totalPts += points.length;
  }
  db.exec('COMMIT');
  const buildMs = performance.now() - t0;
  return { label, db, runs, ptsPerRun, totalPts, buildMs };
}

function hydrateTrackpoint(row) {
  return {
    seq: row.seq,
    timestampMs: row.timestamp_ms,
    lat: row.lat,
    lon: row.lon,
    elevationM: row.elevation_m,
    accuracyM: row.accuracy_m,
    cumDistanceM: row.cum_distance_m,
    isPaused: row.is_paused === 1,
    smoothedPaceSecPerKm: row.smoothed_pace_sec_per_km,
    gapSecPerKm: row.gap_sec_per_km,
    hrBpm: row.hr_bpm,
    cadenceSpm: row.cadence_spm,
    stepIndex: row.step_index,
  };
}

function hydrateActivitySummary(row) {
  return {
    id: row.id,
    source: row.source,
    title: row.title,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    elapsedSec: row.elapsed_sec,
    movingSec: row.moving_sec,
    distanceMeters: row.distance_meters,
    avgPaceSecPerKm: row.avg_pace_sec_per_km,
    elevationGainMeters: row.elevation_gain_meters,
    elevationLossMeters: row.elevation_loss_meters,
    avgHr: row.avg_hr,
    maxHr: row.max_hr,
    avgCadenceSpm: row.avg_cadence_spm,
    computedRtss: row.computed_rtss,
    laps: row.laps_json ? JSON.parse(row.laps_json) : [],
    notes: row.notes,
  };
}

function hydrateAll(db) {
  const acts = db.prepare('SELECT * FROM activities ORDER BY started_at DESC').all();
  const stmt = db.prepare('SELECT * FROM activity_trackpoints WHERE activity_id = ? ORDER BY seq');
  return acts.map((row) => ({
    ...hydrateActivitySummary(row),
    trackpoints: stmt.all(row.id).map(hydrateTrackpoint),
  }));
}

function benchDataset(ds, repeats) {
  const { db } = ds;
  const midId = `run-${String(Math.floor(ds.runs / 2)).padStart(5, '0')}`;
  const res = {};

  // (a) full table scan vs keyed lookup of one run
  const fullTp = time(() => db.prepare('SELECT * FROM activity_trackpoints').all().length, Math.min(repeats, 2));
  const keyedStmt = db.prepare('SELECT * FROM activity_trackpoints WHERE activity_id = ? ORDER BY seq');
  const keyedRepeats = Math.max(repeats, 5);
  const keyedTp = time(() => keyedStmt.all(midId).length, keyedRepeats);
  res.a = {
    fullScanMs: fullTp.ms,
    fullScanRows: fullTp.result,
    keyedMs: keyedTp.ms,
    keyedRows: keyedTp.result,
    speedup: fullTp.ms / Math.max(keyedTp.ms, 1e-6),
  };

  // (b) summary-only vs full hydration
  const summary = time(
    () => db.prepare('SELECT * FROM activities').all().map(hydrateActivitySummary).length,
    repeats,
  );
  const hydrate = time(() => hydrateAll(db).length, Math.min(repeats, 2));
  res.b = {
    summaryMs: summary.ms,
    summaryRows: summary.result,
    fullHydrationMs: hydrate.ms,
    fullHydrationActivities: hydrate.result,
    speedup: hydrate.ms / Math.max(summary.ms, 1e-6),
  };

  // (c) per-row vs 60-row batched INSERT of one run's trackpoints (separate scratch DB, same schema)
  const rng = makeRng(0xc0ffee);
  const { activity, points } = buildRun(0, INSERT_BENCH_POINTS, rng);
  const schemaSql = loadSchemaSql();
  const insertRun = (mode) => {
    const scratch = new DatabaseSync(':memory:');
    scratch.exec(schemaSql);
    const a = activity;
    scratch.prepare(insertActivitySql()).run(
      a.id, a.source, a.title, a.startedAt, a.endedAt, a.elapsedSec, a.movingSec,
      a.distanceMeters, a.avgPaceSecPerKm, a.elevationGainMeters, a.elevationLossMeters,
      a.avgHr, a.maxHr, a.avgCadenceSpm, a.computedRtss, JSON.stringify(a.laps), a.notes, a.createdAt,
    );
    const one = scratch.prepare(perRowInsertSql());
    const batch = scratch.prepare(batchedInsertSql(BATCH_ROWS));
    const t0 = performance.now();
    scratch.exec('BEGIN');
    if (mode === 'perRow') {
      for (const p of points) one.run(...tpRowValues(a.id, p));
    } else {
      let i = 0;
      for (; i + BATCH_ROWS <= points.length; i += BATCH_ROWS) {
        const args = [];
        for (let k = i; k < i + BATCH_ROWS; k++) args.push(...tpRowValues(a.id, points[k]));
        batch.run(...args);
      }
      for (; i < points.length; i++) one.run(...tpRowValues(a.id, points[i]));
    }
    scratch.exec('COMMIT');
    const ms = performance.now() - t0;
    const count = scratch.prepare('SELECT COUNT(*) AS c FROM activity_trackpoints').get().c;
    scratch.close();
    if (count !== points.length) {
      throw new Error(`insert ${mode} wrote ${count} rows, expected ${points.length}`);
    }
    return ms;
  };
  const perRowRuns = [];
  const batchedRuns = [];
  const insertRepeats = Math.max(repeats, 3);
  for (let i = 0; i < insertRepeats; i++) {
    perRowRuns.push(insertRun('perRow'));
    batchedRuns.push(insertRun('batched'));
  }
  res.c = {
    rowsPerRun: points.length,
    batchRows: BATCH_ROWS,
    perRowMs: median(perRowRuns),
    batchedMs: median(batchedRuns),
    speedup: median(perRowRuns) / Math.max(median(batchedRuns), 1e-6),
  };

  // (d) full-history JSON backup vs single-activity metadata patch
  const history = hydrateAll(db);
  const fullJson = time(() => JSON.stringify({ format: 'openrunner-backup', activities: history }).length, Math.min(repeats, 2));
  const target = history[Math.floor(history.length / 2)];
  const patchJson = time(() => {
    const { trackpoints: _omit, ...meta } = target;
    return JSON.stringify({ id: meta.id, patch: { title: 'renamed', notes: 'edited', shoeId: 'shoe-1', updatedAt: '2026-01-01T00:00:00.000Z' } }).length;
  }, Math.max(repeats, 20));
  res.d = {
    fullBackupMs: fullJson.ms,
    fullBackupBytes: fullJson.result,
    patchMs: patchJson.ms,
    patchBytes: patchJson.result,
    speedup: fullJson.ms / Math.max(patchJson.ms, 1e-6),
    byteRatio: fullJson.result / Math.max(patchJson.result, 1),
  };
  return res;
}

function fmtMs(ms) {
  if (ms >= 100) return `${ms.toFixed(0)} ms`;
  if (ms >= 1) return `${ms.toFixed(2)} ms`;
  return `${(ms * 1000).toFixed(1)} us`;
}

function fmtX(x) {
  return x >= 100 ? `${x.toFixed(0)}x` : `${x.toFixed(1)}x`;
}

function fmtBytes(b) {
  if (b >= 1 << 20) return `${(b / (1 << 20)).toFixed(2)} MiB`;
  if (b >= 1 << 10) return `${(b / (1 << 10)).toFixed(1)} KiB`;
  return `${b} B`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const small = args.scale === 'small';
  const repeats = args.repeats ?? (small ? 3 : 2);
  const wallStart = performance.now();
  const schemaSql = loadSchemaSql();

  const specs = [
    { label: 'S', runs: 25, ptsPerRun: 1000, seed: 0x5eed01 },
    small
      ? { label: 'L', runs: 100, ptsPerRun: 1000, seed: 0x5eed02 }
      : { label: 'L', runs: 500, ptsPerRun: 2000, seed: 0x5eed02 },
  ];

  const results = [];
  for (const spec of specs) {
    const ds = buildDataset(spec.label, spec.runs, spec.ptsPerRun, spec.seed, schemaSql);
    const bench = benchDataset(ds, repeats);
    results.push({
      dataset: spec.label,
      runs: ds.runs,
      pointsPerRun: ds.ptsPerRun,
      totalTrackpoints: ds.totalPts,
      buildMs: ds.buildMs,
      ...bench,
    });
    ds.db.close();
  }

  const summary = {
    tool: 'openrunner-benchmark-perf',
    scale: args.scale,
    node: process.version,
    repeats,
    totalWallMs: performance.now() - wallStart,
    datasets: results,
  };

  if (!args.jsonOnly) {
    const lines = [];
    lines.push(`# openRunner perf benchmark (scale=${args.scale}, node ${process.version}, repeats=${repeats})`);
    lines.push('');
    lines.push('| Dataset | Runs | Trackpoints | Pts/run | Build time |');
    lines.push('|---|---:|---:|---:|---:|');
    for (const r of results) {
      lines.push(`| ${r.dataset} | ${r.runs} | ${r.totalTrackpoints.toLocaleString('en-US')} | ${r.pointsPerRun} | ${fmtMs(r.buildMs)} |`);
    }
    lines.push('');
    lines.push('| Benchmark | Dataset | Baseline | Optimized | Speedup |');
    lines.push('|---|---|---:|---:|---:|');
    for (const r of results) {
      lines.push(`| (a) full \`SELECT * FROM activity_trackpoints\` vs keyed \`WHERE activity_id = ?\` (${r.a.keyedRows} rows) | ${r.dataset} | ${fmtMs(r.a.fullScanMs)} | ${fmtMs(r.a.keyedMs)} | ${fmtX(r.a.speedup)} |`);
    }
    for (const r of results) {
      lines.push(`| (b) full activity+trackpoint hydration vs summary-only \`SELECT * FROM activities\` | ${r.dataset} | ${fmtMs(r.b.fullHydrationMs)} | ${fmtMs(r.b.summaryMs)} | ${fmtX(r.b.speedup)} |`);
    }
    for (const r of results) {
      lines.push(`| (c) per-row INSERT vs ${r.c.batchRows}-row batched INSERT (${r.c.rowsPerRun} pts) | ${r.dataset} | ${fmtMs(r.c.perRowMs)} | ${fmtMs(r.c.batchedMs)} | ${fmtX(r.c.speedup)} |`);
    }
    for (const r of results) {
      lines.push(`| (d) full-history JSON backup (${fmtBytes(r.d.fullBackupBytes)}) vs single-activity patch (${fmtBytes(r.d.patchBytes)}) | ${r.dataset} | ${fmtMs(r.d.fullBackupMs)} | ${fmtMs(r.d.patchMs)} | ${fmtX(r.d.speedup)} |`);
    }
    lines.push('');
    lines.push(`Total wall time: ${fmtMs(summary.totalWallMs)}`);
    lines.push('');
    console.log(lines.join('\n'));
  }
  console.log('```json');
  console.log(JSON.stringify(summary, null, 2));
  console.log('```');

  if (args.assertScaling) {
    const target = results.find((r) => r.dataset === 'L') ?? results[results.length - 1];
    const failures = [];
    if (!target) {
      failures.push('No benchmark dataset results produced.');
    } else {
      const keyedMs = target.a.keyedMs;
      const summaryMs = target.b.summaryMs;
      const keyedSpeedup = target.a.speedup;
      const summaryVsFullScanSpeedup = target.a.fullScanMs / Math.max(summaryMs, 1e-6);

      if (!(keyedMs <= 25)) {
        failures.push(`keyed single-activity read (${fmtMs(keyedMs)}) exceeded 25 ms`);
      }
      if (!(summaryMs <= 25)) {
        failures.push(`summary-only load (${fmtMs(summaryMs)}) exceeded 25 ms`);
      }
      if (!(keyedSpeedup >= 20)) {
        failures.push(`keyed read speedup (${fmtX(keyedSpeedup)}) below 20x vs full trackpoint scan`);
      }
      if (!(summaryVsFullScanSpeedup >= 20)) {
        failures.push(`summary-only load speedup (${fmtX(summaryVsFullScanSpeedup)}) below 20x vs full trackpoint scan`);
      }
    }
    if (failures.length > 0) {
      console.error(`\n[assert-scaling] FAILED on dataset ${target?.dataset ?? 'unknown'}:`);
      for (const f of failures) {
        console.error(`  - ${f}`);
      }
      process.exit(1);
    }
    if (!args.jsonOnly) {
      const summaryVsFullScan = target.a.fullScanMs / Math.max(target.b.summaryMs, 1e-6);
      console.log(
        `\n[assert-scaling] PASSED (dataset ${target.dataset}): keyed=${fmtMs(target.a.keyedMs)} (${fmtX(target.a.speedup)}), summary=${fmtMs(target.b.summaryMs)} (${fmtX(summaryVsFullScan)} vs full scan).`,
      );
    }
  }
}

main();
