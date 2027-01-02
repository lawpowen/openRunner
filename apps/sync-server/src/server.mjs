import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const SERVICE_NAME = 'openrunner-hub';
const SERVICE_VERSION = '0.1.0';
const DEFAULT_HISTORY_LIMIT = 30;
const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_PORT = 8792;
const DEFAULT_DATA_DIR = '/data';
const DEFAULT_WEB_DIR = '/app/public';
const DEFAULT_DOWNLOADS_DIR = '/downloads';
const DEFAULT_LLM_UPSTREAM = 'http://host.docker.internal:11434';
const DEFAULT_GEMINI_UPSTREAM = 'https://generativelanguage.googleapis.com';
const DEFAULT_GEMINI_DEFAULT_MODEL = 'gemini-4-helium';
const DEFAULT_MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_LLM_BODY_BYTES = 16 * 1024 * 1024;
const DEFAULT_LLM_TIMEOUT_MS = 300_000;
const DEFAULT_BLOB_GC_GRACE_MS = 24 * 60 * 60 * 1000;
const MAX_FETCH_HASHES = 64;
const DEFAULT_HASH_PAGE_LIMIT = 5000;

const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, x-goog-api-key, X-OpenRunner-Device, X-Device-Id, X-OpenRunner-Expected-Revision, X-OpenRunner-Allow-Empty, X-OpenRunner-Force',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Expose-Headers':
    'X-OpenRunner-Revision, X-OpenRunner-Updated-At, X-OpenRunner-Sha256, X-OpenRunner-Stored-Sha256, X-OpenRunner-Canonical-Sha256, X-OpenRunner-Unchanged',
});

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.sha256': 'text/plain; charset=utf-8',
  '.asc': 'text/plain; charset=utf-8',
  '.sig': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive',
});

function parseInteger(value, fallback, { min = 0 } = {}) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < min) {
    return fallback;
  }
  return num;
}

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }
  return fallback;
}

function resolveConfig(overrides = {}) {
  const host = String(overrides.host ?? process.env.HOST ?? DEFAULT_HOST);
  const port = parseInteger(overrides.port ?? process.env.PORT, DEFAULT_PORT, { min: 0 });
  const dataDir = path.resolve(
    String(overrides.dataDir ?? process.env.DATA_DIR ?? DEFAULT_DATA_DIR),
  );
  const webDir = path.resolve(
    String(overrides.webDir ?? process.env.WEB_DIR ?? DEFAULT_WEB_DIR),
  );
  const downloadsDir = path.resolve(
    String(overrides.downloadsDir ?? process.env.DOWNLOADS_DIR ?? DEFAULT_DOWNLOADS_DIR),
  );
  const syncToken = String(
    overrides.syncToken ?? process.env.OPENRUNNER_SYNC_TOKEN ?? '',
  ).trim();
  const llmUpstreamRaw =
    overrides.llmUpstream !== undefined
      ? overrides.llmUpstream
      : (process.env.OPENRUNNER_LLM_UPSTREAM ?? DEFAULT_LLM_UPSTREAM);
  const llmUpstream = String(llmUpstreamRaw ?? '').trim().replace(/\/+$/, '');
  const llmApiKey = String(
    overrides.llmApiKey ?? process.env.OPENRUNNER_LLM_API_KEY ?? '',
  ).trim();
  const llmProxyPublic = parseBoolean(
    overrides.llmProxyPublic ?? process.env.OPENRUNNER_LLM_PUBLIC_PROXY,
    false,
  );
  const maxLlmBodyBytes = parseInteger(
    overrides.maxLlmBodyBytes ?? process.env.OPENRUNNER_LLM_MAX_BODY_BYTES,
    DEFAULT_MAX_LLM_BODY_BYTES,
    { min: 1 },
  );
  const geminiUpstreamRaw =
    overrides.geminiUpstream !== undefined
      ? overrides.geminiUpstream
      : (process.env.OPENRUNNER_GEMINI_UPSTREAM ?? DEFAULT_GEMINI_UPSTREAM);
  const geminiUpstream = String(geminiUpstreamRaw ?? '').trim().replace(/\/+$/, '');
  const geminiApiKey = String(
    overrides.geminiApiKey ?? process.env.OPENRUNNER_GEMINI_API_KEY ?? '',
  ).trim();
  const geminiProxyPublic = parseBoolean(
    overrides.geminiProxyPublic ?? process.env.OPENRUNNER_GEMINI_PUBLIC_PROXY,
    false,
  );
  const geminiDefaultModel =
    String(
      overrides.geminiDefaultModel ??
        process.env.OPENRUNNER_GEMINI_DEFAULT_MODEL ??
        DEFAULT_GEMINI_DEFAULT_MODEL,
    ).trim() || DEFAULT_GEMINI_DEFAULT_MODEL;
  const maxSnapshotBytes = parseInteger(
    overrides.maxSnapshotBytes ?? process.env.MAX_SNAPSHOT_BYTES,
    DEFAULT_MAX_SNAPSHOT_BYTES,
    { min: 1 },
  );
  const llmTimeoutMs = parseInteger(
    overrides.llmTimeoutMs ?? process.env.OPENRUNNER_LLM_TIMEOUT_MS,
    DEFAULT_LLM_TIMEOUT_MS,
    { min: 500 },
  );
  const historyLimit = parseInteger(
    overrides.historyLimit ?? process.env.SYNC_HISTORY_LIMIT,
    DEFAULT_HISTORY_LIMIT,
    { min: 5 },
  );
  const blobGcGraceMs = parseInteger(
    overrides.blobGcGraceMs ?? process.env.SYNC_BLOB_GC_GRACE_MS,
    DEFAULT_BLOB_GC_GRACE_MS,
    { min: 0 },
  );

  return {
    host,
    port,
    dataDir,
    webDir,
    downloadsDir,
    syncToken,
    llmUpstream,
    llmApiKey,
    llmProxyPublic,
    maxLlmBodyBytes,
    geminiUpstream,
    geminiApiKey,
    geminiProxyPublic,
    geminiDefaultModel,
    maxSnapshotBytes,
    llmTimeoutMs,
    historyLimit,
    blobGcGraceMs,
  };
}

function timingSafeTokenMatch(expected, provided) {
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
  return crypto.timingSafeEqual(expectedDigest, providedDigest);
}

function extractBearerToken(authorizationHeader) {
  if (typeof authorizationHeader !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  if (!match) {
    return null;
  }
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

function isAuthorized(req, expectedToken) {
  if (!expectedToken) {
    return true;
  }
  const provided = extractBearerToken(req.headers.authorization);
  if (!provided) {
    return false;
  }
  return timingSafeTokenMatch(expectedToken, provided);
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  if (res.req?.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(body);
}

function sendUnauthorized(res, realm = 'openRunner Hub') {
  sendJson(
    res,
    401,
    {
      ok: false,
      error: 'Unauthorized',
      message: 'Missing or invalid Bearer token',
    },
    {
      'WWW-Authenticate': `Bearer realm="${realm}"`,
    },
  );
}

function sendMethodNotAllowed(res, allowedMethods) {
  sendJson(
    res,
    405,
    {
      ok: false,
      error: 'Method Not Allowed',
      allowed: allowedMethods,
    },
    {
      Allow: allowedMethods.join(', '),
    },
  );
}

function splitRawUrl(rawUrl) {
  const input = typeof rawUrl === 'string' && rawUrl.length > 0 ? rawUrl : '/';
  const hashIndex = input.indexOf('#');
  const withoutHash = hashIndex >= 0 ? input.slice(0, hashIndex) : input;
  const queryIndex = withoutHash.indexOf('?');
  if (queryIndex >= 0) {
    return {
      rawPath: withoutHash.slice(0, queryIndex) || '/',
      rawSearch: withoutHash.slice(queryIndex),
    };
  }
  return {
    rawPath: withoutHash || '/',
    rawSearch: '',
  };
}

function inspectRawPath(rawPath) {
  if (rawPath.includes('\0') || rawPath.includes('\\')) {
    return { ok: false, status: 403, reason: 'Forbidden path characters' };
  }
  if (rawPath.split('/').some((seg) => seg === '..')) {
    return { ok: false, status: 403, reason: 'Path traversal blocked' };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return { ok: false, status: 400, reason: 'Malformed URL encoding' };
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    return { ok: false, status: 403, reason: 'Path traversal blocked' };
  }
  if (decoded.split('/').some((seg) => seg === '..')) {
    return { ok: false, status: 403, reason: 'Path traversal blocked' };
  }

  // Catch double-encoded traversal attempts like %252e%252e
  try {
    const decodedTwice = decodeURIComponent(decoded);
    if (
      decodedTwice.includes('\0') ||
      decodedTwice.includes('\\') ||
      decodedTwice.split('/').some((seg) => seg === '..')
    ) {
      return { ok: false, status: 403, reason: 'Path traversal blocked' };
    }
  } catch {
    // Valid literal '%' sequences in filenames are fine after the first decode.
  }

  return { ok: true, decodedPath: decoded };
}

function isInsideDir(baseDir, candidatePath) {
  const rel = path.relative(baseDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function getRealFileInsideDir(baseDir, relativePath) {
  const resolvedBase = path.resolve(baseDir);
  if (!fs.existsSync(resolvedBase)) {
    return null;
  }

  const candidate = path.resolve(resolvedBase, relativePath);
  if (!isInsideDir(resolvedBase, candidate)) {
    return { forbidden: true };
  }

  let stat;
  try {
    stat = fs.statSync(candidate);
  } catch {
    return null;
  }

  let realBase;
  let realCandidate;
  try {
    realBase = fs.realpathSync(resolvedBase);
    realCandidate = fs.realpathSync(candidate);
  } catch {
    return null;
  }

  if (!isInsideDir(realBase, realCandidate)) {
    return { forbidden: true };
  }

  return {
    forbidden: false,
    filePath: realCandidate,
    stat,
  };
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader !== undefined) {
      const declaredLength = Number(contentLengthHeader);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        const err = new Error(`Payload exceeds limit of ${maxBytes} bytes`);
        err.code = 'PAYLOAD_TOO_LARGE';
        req.resume();
        reject(err);
        return;
      }
    }

    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        const err = new Error(`Payload exceeds limit of ${maxBytes} bytes`);
        err.code = 'PAYLOAD_TOO_LARGE';
        req.pause();
        req.resume();
        fail(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, totalBytes));
    });

    req.on('error', (err) => fail(err));
    req.on('aborted', () => {
      const err = new Error('Client aborted request');
      err.code = 'REQUEST_ABORTED';
      fail(err);
    });
  });
}

function countPayloadEntities(parsed) {
  if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object') {
    return null;
  }
  const data = parsed.data;
  const hasAnyArray =
    Array.isArray(data.plans) ||
    Array.isArray(data.planRecords) ||
    Array.isArray(data.activities) ||
    Array.isArray(data.prs) ||
    Array.isArray(data.personalRecords) ||
    Array.isArray(data.shoes);
  if (!hasAnyArray) {
    return null;
  }
  const plans =
    (Array.isArray(data.plans) ? data.plans.length : 0) +
    (Array.isArray(data.planRecords) ? data.planRecords.length : 0);
  const activities = Array.isArray(data.activities) ? data.activities.length : 0;
  const prs =
    (Array.isArray(data.prs) ? data.prs.length : 0) +
    (Array.isArray(data.personalRecords) ? data.personalRecords.length : 0);
  const shoes = Array.isArray(data.shoes) ? data.shoes.length : 0;
  return plans + activities + prs + shoes;
}

function isValidSnapshotObject(parsed) {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return false;
  }
  const hasBackupVersion =
    Object.prototype.hasOwnProperty.call(parsed, 'backupVersion') &&
    parsed.backupVersion !== null &&
    parsed.backupVersion !== undefined;
  const hasData =
    Object.prototype.hasOwnProperty.call(parsed, 'data') &&
    typeof parsed.data === 'object' &&
    parsed.data !== null &&
    !Array.isArray(parsed.data);
  return hasBackupVersion || hasData;
}

const TP_HASH_BUF = new ArrayBuffer(8);
const TP_HASH_DV = new DataView(TP_HASH_BUF);
const TP_FNV_OFFSET_1 = 0x811c9dc5;
const TP_FNV_OFFSET_2 = 0x9e3779b9;
const TP_FNV_PRIME = 0x01000193;

/**
 * Computes the exact same deterministic 64-bit hex content hash as @openrunner/core
 * `computeTrackpointsHash(trackpoints)` (two FNV-1a 32-bit lanes over IEEE-754 LE bytes).
 * Rejects malformed non-object entries consistently with core.
 */
export function computeTrackpointsHash(trackpoints) {
  if (!Array.isArray(trackpoints) || trackpoints.length === 0) {
    return undefined;
  }
  let h1 = TP_FNV_OFFSET_1;
  let h2 = TP_FNV_OFFSET_2;

  const mixByte = (b) => {
    const byte = b & 0xff;
    h1 ^= byte;
    h1 = Math.imul(h1, TP_FNV_PRIME);
    h2 ^= (byte + 0x9e) & 0xff;
    h2 = Math.imul(h2, TP_FNV_PRIME);
  };

  const mixU32 = (v) => {
    mixByte(v);
    mixByte(v >>> 8);
    mixByte(v >>> 16);
    mixByte(v >>> 24);
  };

  const mixOptionalF64 = (v) => {
    if (v === undefined || typeof v !== 'number' || !Number.isFinite(v)) {
      mixByte(0);
      return;
    }
    mixByte(1);
    const normalized = v === 0 ? 0 : v;
    TP_HASH_DV.setFloat64(0, normalized, true);
    mixU32(TP_HASH_DV.getUint32(0, true));
    mixU32(TP_HASH_DV.getUint32(4, true));
  };

  mixU32(trackpoints.length);
  for (let i = 0; i < trackpoints.length; i += 1) {
    const tp = trackpoints[i];
    if (!tp || typeof tp !== 'object' || Array.isArray(tp)) {
      throw new TypeError(`Invalid trackpoint entry at index ${i}: expected non-null object`);
    }
    mixOptionalF64(tp.seq);
    mixOptionalF64(tp.timestampMs);
    mixOptionalF64(tp.lat);
    mixOptionalF64(tp.lon);
    mixOptionalF64(tp.elevationM);
    mixOptionalF64(tp.cumDistanceM);
    mixByte(Boolean(tp.isPaused) ? 2 : 1);
    mixOptionalF64(tp.hrBpm);
    mixOptionalF64(tp.cadenceSpm);
    mixOptionalF64(tp.stepIndex);
  }

  return (
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0')
  );
}

/**
 * Validates that `points` is a non-empty array of plain non-null objects
 * containing finite `timestampMs` and `cumDistanceM` numbers.
 */
export function validateTrackpointArray(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return {
      ok: false,
      error: 'InvalidTrackpoints',
      message: 'Trackpoints must be a non-empty array',
    };
  }
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (!pt || typeof pt !== 'object' || Array.isArray(pt)) {
      return {
        ok: false,
        error: 'InvalidTrackpoints',
        message: `Invalid trackpoint at index ${i}: expected non-null plain object`,
      };
    }
    const proto = Object.getPrototypeOf(pt);
    if (proto !== Object.prototype && proto !== null) {
      return {
        ok: false,
        error: 'InvalidTrackpoints',
        message: `Invalid trackpoint at index ${i}: expected plain object`,
      };
    }
    if (typeof pt.timestampMs !== 'number' || !Number.isFinite(pt.timestampMs)) {
      return {
        ok: false,
        error: 'InvalidTrackpoints',
        message: `Invalid trackpoint at index ${i}: finite timestampMs required`,
      };
    }
    if (typeof pt.cumDistanceM !== 'number' || !Number.isFinite(pt.cumDistanceM)) {
      return {
        ok: false,
        error: 'InvalidTrackpoints',
        message: `Invalid trackpoint at index ${i}: finite cumDistanceM required`,
      };
    }
  }
  const hash = computeTrackpointsHash(points);
  return {
    ok: true,
    hash,
    pointCount: points.length,
  };
}

const blobStmtCache = new WeakMap();

function getBlobStatements(db) {
  let stmts = blobStmtCache.get(db);
  if (!stmts) {
    stmts = {
      selectByHash: db.prepare(`
        SELECT hash, activity_id, point_count, payload_json
        FROM trackpoint_blobs
        WHERE hash = ?
        LIMIT 1
      `),
      insert: db.prepare(`
        INSERT INTO trackpoint_blobs (hash, activity_id, point_count, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?)
      `),
      update: db.prepare(`
        UPDATE trackpoint_blobs
        SET activity_id = ?, point_count = ?, payload_json = ?, created_at = ?
        WHERE hash = ?
      `),
    };
    blobStmtCache.set(db, stmts);
  }
  return stmts;
}

/**
 * Validates `points`, verifies `expectedHash` (if provided) against server-computed
 * `computeTrackpointsHash(points)`, and inserts into `trackpoint_blobs` — self-healing
 * any previously poisoned/corrupted row on conflict.
 */
export function storeValidatedBlob(
  db,
  points,
  expectedHash = undefined,
  activityId = null,
  createdAt = new Date().toISOString(),
) {
  const validation = validateTrackpointArray(points);
  if (!validation.ok) {
    return {
      ok: false,
      status: 400,
      error: validation.error,
      message: validation.message,
    };
  }

  const computedHash = validation.hash;
  if (expectedHash !== undefined && expectedHash !== null) {
    if (typeof expectedHash !== 'string' || expectedHash.trim().length === 0) {
      return {
        ok: false,
        status: 400,
        error: 'InvalidTrackpointHash',
        message: 'Expected trackpoints hash must be a non-empty string',
      };
    }
    const normalizedExpected = expectedHash.trim();
    if (normalizedExpected !== computedHash) {
      return {
        ok: false,
        status: 400,
        error: 'TrackpointHashMismatch',
        message: `Trackpoint hash mismatch: expected ${normalizedExpected}, computed ${computedHash}`,
        expectedHash: normalizedExpected,
        computedHash,
      };
    }
  }

  const stmts = getBlobStatements(db);
  const normalizedActivityId =
    typeof activityId === 'string' && activityId.trim().length > 0
      ? activityId.trim()
      : null;
  const payloadJson = JSON.stringify(points);

  const existing = stmts.selectByHash.get(computedHash);
  if (!existing) {
    stmts.insert.run(
      computedHash,
      normalizedActivityId,
      validation.pointCount,
      payloadJson,
      createdAt,
    );
    return {
      ok: true,
      hash: computedHash,
      stored: true,
      healed: false,
      pointCount: validation.pointCount,
    };
  }

  let existingValid = false;
  try {
    const existingPoints = JSON.parse(existing.payload_json);
    const existingCheck = validateTrackpointArray(existingPoints);
    existingValid = existingCheck.ok && existingCheck.hash === computedHash;
  } catch {
    existingValid = false;
  }

  if (!existingValid) {
    stmts.update.run(
      normalizedActivityId ?? existing.activity_id ?? null,
      validation.pointCount,
      payloadJson,
      createdAt,
      computedHash,
    );
    return {
      ok: true,
      hash: computedHash,
      stored: true,
      healed: true,
      pointCount: validation.pointCount,
    };
  }

  return {
    ok: true,
    hash: computedHash,
    stored: false,
    healed: false,
    pointCount: validation.pointCount,
  };
}

/**
 * Deletes trackpoint blobs not referenced by any retained snapshot in `sync_snapshots`
 * whose `created_at` is older than `graceMs`.
 */
export function pruneOrphanTrackpointBlobs(
  db,
  graceMs = DEFAULT_BLOB_GC_GRACE_MS,
  nowMs = Date.now(),
) {
  const effectiveGraceMs =
    typeof graceMs === 'number' && Number.isFinite(graceMs) && graceMs >= 0
      ? graceMs
      : DEFAULT_BLOB_GC_GRACE_MS;
  const cutoffMs = nowMs - effectiveGraceMs;

  const referencedHashes = new Set();
  for (const row of db.prepare('SELECT payload_json FROM sync_snapshots').iterate()) {
    try {
      const snap = JSON.parse(row.payload_json);
      const activities =
        snap &&
        typeof snap === 'object' &&
        snap.data &&
        typeof snap.data === 'object' &&
        Array.isArray(snap.data.activities)
          ? snap.data.activities
          : null;
      if (!activities) continue;
      for (const act of activities) {
        if (!act || typeof act !== 'object') continue;
        if (typeof act.trackpointsHash === 'string' && act.trackpointsHash.trim().length > 0) {
          referencedHashes.add(act.trackpointsHash.trim());
        } else if (Array.isArray(act.trackpoints) && act.trackpoints.length > 0) {
          try {
            const h = computeTrackpointsHash(act.trackpoints);
            if (h) referencedHashes.add(h);
          } catch {
            // Skip malformed legacy points
          }
        }
      }
    } catch {
      // Skip unparseable snapshot row
    }
  }

  const blobRows = db.prepare('SELECT hash, created_at FROM trackpoint_blobs').all();
  const deleteStmt = db.prepare('DELETE FROM trackpoint_blobs WHERE hash = ?');
  let pruned = 0;
  for (const blob of blobRows) {
    const hash = String(blob.hash);
    if (referencedHashes.has(hash)) continue;
    const createdMs = Date.parse(blob.created_at);
    if (!Number.isFinite(createdMs) || createdMs > cutoffMs) continue;
    const info = deleteStmt.run(hash);
    if (info && Number(info.changes) > 0) {
      pruned += 1;
    }
  }
  return pruned;
}

function canonicalizeForSnapshotHash(value, isRoot = false) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForSnapshotHash(item, false));
  }
  if (value && typeof value === 'object') {
    const trimmedHash =
      typeof value.trackpointsHash === 'string' ? value.trackpointsHash.trim() : '';
    const hasInlineTrackpoints =
      Array.isArray(value.trackpoints) && value.trackpoints.length > 0;
    let derivedTrackpointsHash = null;
    let derivedTrackpointCount;
    let omitTrackpoints = false;

    if (trimmedHash.length > 0) {
      omitTrackpoints = true;
      derivedTrackpointsHash = trimmedHash;
      derivedTrackpointCount =
        typeof value.trackpointCount === 'number' && Number.isFinite(value.trackpointCount)
          ? value.trackpointCount
          : hasInlineTrackpoints
            ? value.trackpoints.length
            : undefined;
    } else if (hasInlineTrackpoints) {
      const validation = validateTrackpointArray(value.trackpoints);
      if (validation.ok) {
        omitTrackpoints = true;
        derivedTrackpointsHash = validation.hash;
        derivedTrackpointCount = validation.pointCount;
      }
    }

    const sorted = {};
    const keys = new Set(Object.keys(value));
    if (omitTrackpoints) {
      keys.delete('trackpoints');
      keys.add('trackpointsHash');
      if (derivedTrackpointCount !== undefined) {
        keys.add('trackpointCount');
      }
    }

    for (const key of Array.from(keys).sort()) {
      if (isRoot && key === 'exportedAt') {
        continue;
      }
      if (omitTrackpoints && key === 'trackpointsHash') {
        sorted.trackpointsHash = derivedTrackpointsHash;
        continue;
      }
      if (omitTrackpoints && key === 'trackpointCount' && derivedTrackpointCount !== undefined) {
        sorted.trackpointCount = derivedTrackpointCount;
        continue;
      }
      const prop = value[key];
      if (prop === undefined) {
        continue;
      }
      sorted[key] = canonicalizeForSnapshotHash(prop, false);
    }
    return sorted;
  }
  return value;
}

/**
 * Computes a deterministic SHA-256 over the canonical snapshot content with
 * volatile top-level `exportedAt` excluded and object keys sorted.
 */
export function computeCanonicalSnapshotSha256(snapshot) {
  const canonicalJson = JSON.stringify(canonicalizeForSnapshotHash(snapshot, true));
  return crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

export { DEFAULT_BLOB_GC_GRACE_MS, MAX_FETCH_HASHES, DEFAULT_HASH_PAGE_LIMIT };

function extractDeviceId(req, parsedPayload) {
  const candidates = [
    req.headers['x-openrunner-device'],
    req.headers['x-device-id'],
    parsedPayload?.deviceId,
    parsedPayload?.device_id,
    parsedPayload?.meta?.deviceId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) {
        return trimmed.slice(0, 128);
      }
    }
  }
  return null;
}

function buildUpstreamUrl(upstreamBase, reqPath, rawSearch) {
  const baseUrl = new URL(upstreamBase);
  const basePathname = baseUrl.pathname.replace(/\/+$/, '');

  let combinedPath;
  if (!basePathname || basePathname === '/') {
    combinedPath = reqPath;
  } else if (basePathname.endsWith('/v1') && (reqPath === '/v1' || reqPath.startsWith('/v1/'))) {
    combinedPath = `${basePathname}${reqPath.slice(3)}`;
  } else {
    combinedPath = `${basePathname}${reqPath}`;
  }

  return new URL(`${combinedPath}${rawSearch}`, baseUrl.origin);
}

function streamStaticFile(req, res, filePath, stat, extraHeaders = {}) {
  const contentType = getMimeType(filePath);
  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const lastModified = stat.mtime.toUTCString();
  const baseHeaders = {
    ...CORS_HEADERS,
    'Content-Type': contentType,
    ETag: etag,
    'Last-Modified': lastModified,
    'Accept-Ranges': 'bytes',
    ...extraHeaders,
  };

  if (req.headers['if-none-match'] === etag && !req.headers.range) {
    res.writeHead(304, baseHeaders);
    res.end();
    return;
  }

  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match && stat.size > 0) {
      let start = match[1] === '' ? null : Number(match[1]);
      let end = match[2] === '' ? null : Number(match[2]);

      if (start === null && end !== null) {
        start = Math.max(0, stat.size - end);
        end = stat.size - 1;
      } else if (start !== null && end === null) {
        end = stat.size - 1;
      }

      if (
        start !== null &&
        end !== null &&
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 0 &&
        end >= start &&
        start < stat.size
      ) {
        end = Math.min(end, stat.size - 1);
        const chunkLength = end - start + 1;
        res.writeHead(206, {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Content-Length': chunkLength,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(filePath, { start, end });
        stream.on('error', () => {
          if (!res.headersSent) {
            sendJson(res, 500, { ok: false, error: 'Failed to read file' });
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
        return;
      }

      res.writeHead(416, {
        ...baseHeaders,
        'Content-Range': `bytes */${stat.size}`,
      });
      res.end();
      return;
    }
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': stat.size,
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: 'Failed to read file' });
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

function hashFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function parseApkSemver(filename) {
  const base = String(filename).replace(/\.apk$/i, '');
  const match = /v(\d+)\.(\d+)\.(\d+)/i.exec(base);
  if (!match) {
    return null;
  }
  const rest = base.slice(match.index + match[0].length);
  const preMatch = /^-(alpha|beta|rc|pre|dev)(?:[._-]?[0-9A-Za-z.]+)?/i.exec(rest);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: preMatch ? preMatch[0].slice(1).toLowerCase() : null,
  };
}

function compareSemverPartsDesc(sa, sb) {
  if (sa.major !== sb.major) return sb.major - sa.major;
  if (sa.minor !== sb.minor) return sb.minor - sa.minor;
  if (sa.patch !== sb.patch) return sb.patch - sa.patch;
  if (sa.prerelease === null && sb.prerelease !== null) return -1;
  if (sa.prerelease !== null && sb.prerelease === null) return 1;
  if (sa.prerelease !== null && sb.prerelease !== null) {
    return sb.prerelease.localeCompare(sa.prerelease, undefined, { numeric: true });
  }
  return 0;
}

function compareApkFilenamesDesc(a, b) {
  const sa = parseApkSemver(a);
  const sb = parseApkSemver(b);
  if (sa && sb) {
    const diff = compareSemverPartsDesc(sa, sb);
    if (diff !== 0) return diff;
  } else if (sa && !sb) {
    return -1;
  } else if (!sa && sb) {
    return 1;
  }
  return b.localeCompare(a, undefined, { numeric: true });
}

function renderDownloadsHtml(apkEntries, hasSha256Sums) {
  const rows =
    apkEntries.length === 0
      ? `<div class="empty">
          <p>No <code>.apk</code> builds found in <code>DOWNLOADS_DIR</code> yet.</p>
          <p class="muted">Drop signed Android release APKs into the mounted downloads folder to publish them here.</p>
        </div>`
      : `<ul class="list">
          ${apkEntries
            .map((entry, idx) => {
              const safeName = escapeHtml(entry.name);
              const href = `/downloads/${encodeURIComponent(entry.name)}`;
              const latestBadge =
                idx === 0 ? ' <span class="badge">Latest</span>' : '';
              return `<li class="card">
                <div class="row">
                  <div class="meta">
                    <div class="title-row">
                      <a class="file-link" href="${href}" download="${safeName}">${safeName}</a>${latestBadge}
                    </div>
                    <div class="sub">
                      <span title="${entry.size} bytes">${escapeHtml(formatBytes(entry.size))}</span>
                      <span>&middot;</span>
                      <span>${escapeHtml(entry.updatedAt)}</span>
                    </div>
                  </div>
                  <a class="btn" href="${href}" download="${safeName}">Download APK</a>
                </div>
                <div class="hash">
                  <span class="label">SHA-256</span>
                  <code>${escapeHtml(entry.sha256)}</code>
                </div>
              </li>`;
            })
            .join('\n')}
        </ul>`;

  const sumsBanner = hasSha256Sums
    ? `<p class="sums"><a href="/downloads/SHA256SUMS.txt">SHA256SUMS.txt</a></p>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>openRunner Downloads</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #0c0e12;
      --surface: #151922;
      --border: #252c3b;
      --text: #eef2f7;
      --muted: #9aa4b6;
      --accent: #ccff00;
      --accent-ink: #0b0e11;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f6f7f9;
        --surface: #ffffff;
        --border: #dfe4ec;
        --text: #11161f;
        --muted: #5a6578;
        --accent: #11161f;
        --accent-ink: #ffffff;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 32px 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    main { max-width: 720px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 1.5rem; letter-spacing: -0.02em; }
    .tag { font-size: 0.8rem; color: var(--muted); }
    .list { list-style: none; padding: 0; margin: 0; display: grid; gap: 14px; }
    .card, .empty {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
    }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    .title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .file-link { color: var(--text); font-weight: 600; text-decoration: none; word-break: break-all; }
    .file-link:hover { text-decoration: underline; }
    .badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 6px;
      background: var(--accent);
      color: var(--accent-ink);
      font-size: 11px;
      font-weight: 700;
      line-height: 1.4;
      white-space: nowrap;
    }
    .sub { font-size: 0.85rem; color: var(--muted); display: flex; gap: 8px; margin-top: 2px; }
    .btn {
      display: inline-block;
      padding: 8px 14px;
      border-radius: 8px;
      background: var(--accent);
      color: var(--accent-ink);
      font-weight: 600;
      font-size: 0.875rem;
      text-decoration: none;
      white-space: nowrap;
    }
    .hash {
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
      font-size: 0.8rem;
      color: var(--muted);
      display: flex;
      gap: 8px;
      align-items: baseline;
      flex-wrap: wrap;
    }
    .hash code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: var(--text);
      word-break: break-all;
    }
    .label { font-weight: 600; text-transform: uppercase; font-size: 0.72rem; letter-spacing: 0.04em; }
    .muted { color: var(--muted); }
    .sums { margin-top: 18px; font-size: 0.875rem; }
    .sums a { color: var(--muted); }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>openRunner Android Builds</h1>
      <span class="tag">${escapeHtml(SERVICE_NAME)} v${escapeHtml(SERVICE_VERSION)}</span>
    </header>
    ${rows}
    ${sumsBanner}
  </main>
</body>
</html>
`;
}

export function createOpenRunnerHubServer(overrides = {}) {
  const config = resolveConfig(overrides);

  fs.mkdirSync(config.dataDir, { recursive: true });
  const dbPath = path.join(config.dataDir, 'openrunner-sync.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_snapshots (
      revision INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      device_id TEXT,
      sha256 TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      payload_json TEXT NOT NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS trackpoint_blobs (
      hash TEXT PRIMARY KEY,
      activity_id TEXT,
      point_count INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const selectBlobHashesPageStmt = db.prepare(`
    SELECT hash FROM trackpoint_blobs ORDER BY hash ASC LIMIT ?
  `);

  const selectBlobHashesAfterCursorStmt = db.prepare(`
    SELECT hash FROM trackpoint_blobs WHERE hash > ? ORDER BY hash ASC LIMIT ?
  `);

  const selectBlobByHashStmt = db.prepare(`
    SELECT hash, activity_id, point_count, payload_json
    FROM trackpoint_blobs
    WHERE hash = ?
    LIMIT 1
  `);

  const hasBlobByHashStmt = db.prepare(`
    SELECT 1 FROM trackpoint_blobs WHERE hash = ? LIMIT 1
  `);

  const hasBlobOlderThanStmt = db.prepare(`
    SELECT 1 FROM trackpoint_blobs WHERE created_at <= ? LIMIT 1
  `);

  const selectLatestMetaStmt = db.prepare(`
    SELECT revision, created_at, device_id, sha256, size_bytes
    FROM sync_snapshots
    ORDER BY revision DESC
    LIMIT 1
  `);

  const selectLatestSnapshotStmt = db.prepare(`
    SELECT revision, created_at, device_id, sha256, size_bytes, payload_json
    FROM sync_snapshots
    ORDER BY revision DESC
    LIMIT 1
  `);

  const selectSnapshotByRevisionStmt = db.prepare(`
    SELECT revision, created_at, device_id, sha256, size_bytes, payload_json
    FROM sync_snapshots
    WHERE revision = ?
    LIMIT 1
  `);

  const selectHistoryStmt = db.prepare(`
    SELECT revision, created_at, device_id, sha256, size_bytes
    FROM sync_snapshots
    ORDER BY revision DESC
    LIMIT ?
  `);

  const insertSnapshotStmt = db.prepare(`
    INSERT INTO sync_snapshots (created_at, device_id, sha256, size_bytes, payload_json)
    VALUES (?, ?, ?, ?, ?)
  `);

  const trimSnapshotsStmt = db.prepare(`
    DELETE FROM sync_snapshots
    WHERE revision NOT IN (
      SELECT revision FROM sync_snapshots ORDER BY revision DESC LIMIT ?
    )
  `);

  const sha256Cache = new Map();

  function getCachedSha256(filePath, stat) {
    const cacheKey = `${filePath}:${stat.size}:${stat.mtimeMs}`;
    const existing = sha256Cache.get(cacheKey);
    if (existing) {
      return Promise.resolve(existing);
    }
    return hashFileSha256(filePath).then((digest) => {
      if (sha256Cache.size >= 100) {
        const oldestKey = sha256Cache.keys().next().value;
        if (oldestKey !== undefined) {
          sha256Cache.delete(oldestKey);
        }
      }
      sha256Cache.set(cacheKey, digest);
      return digest;
    });
  }

  function listApkFilenames() {
    try {
      const entries = fs.readdirSync(config.downloadsDir, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.apk'))
        .map((entry) => entry.name)
        .sort(compareApkFilenamesDesc);
    } catch {
      return [];
    }
  }

  function hasWebIndex() {
    const indexResult = getRealFileInsideDir(config.webDir, 'index.html');
    return Boolean(indexResult && !indexResult.forbidden && indexResult.stat.isFile());
  }

  function formatSyncMeta(row) {
    if (!row) {
      return {
        revision: 0,
        updatedAt: null,
        sizeBytes: 0,
        sha256: null,
        deviceId: null,
      };
    }
    return {
      revision: Number(row.revision),
      updatedAt: row.created_at,
      sizeBytes: Number(row.size_bytes),
      sha256: row.sha256,
      deviceId: row.device_id ?? null,
    };
  }

  function handleHealth(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'HEAD', 'OPTIONS']);
      return;
    }
    const latest = selectLatestMetaStmt.get();
    sendJson(res, 200, {
      ok: true,
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      syncProtocolVersion: 2,
      revision: latest ? Number(latest.revision) : 0,
      hasSyncToken: Boolean(config.syncToken),
      llmUpstreamConfigured: Boolean(config.llmUpstream),
      geminiProxyConfigured: Boolean(config.geminiApiKey),
      geminiProxyPublic: Boolean(config.geminiApiKey && config.geminiProxyPublic),
      geminiDefaultModel: config.geminiDefaultModel,
      hasWeb: hasWebIndex(),
      apkFiles: listApkFilenames(),
    });
  }

  function handleSyncTrackpointHashes(req, res, rawSearch = '') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'HEAD', 'OPTIONS']);
      return;
    }
    if (!isAuthorized(req, config.syncToken)) {
      sendUnauthorized(res, 'openRunner Sync');
      return;
    }
    const searchParams = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : '');
    const limitParam = searchParams.get('limit');
    let limit = DEFAULT_HASH_PAGE_LIMIT;
    if (limitParam !== null && limitParam !== '') {
      const parsedLimit = Number(limitParam);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
        sendJson(res, 400, {
          ok: false,
          error: 'Bad Request',
          message: 'limit query parameter must be a positive integer',
        });
        return;
      }
      limit = Math.min(parsedLimit, DEFAULT_HASH_PAGE_LIMIT);
    }

    const cursorParam = searchParams.get('cursor');
    const cursor = cursorParam !== null && cursorParam.length > 0 ? cursorParam : null;
    const rows = cursor
      ? selectBlobHashesAfterCursorStmt.all(cursor, limit + 1)
      : selectBlobHashesPageStmt.all(limit + 1);
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const hashes = pageRows.map((row) => String(row.hash));
    const response = {
      ok: true,
      hashes,
    };
    if (hasMore && hashes.length > 0) {
      response.nextCursor = hashes[hashes.length - 1];
    }
    sendJson(res, 200, response);
  }

  async function handleSyncTrackpointUpload(req, res) {
    if (req.method !== 'POST') {
      sendMethodNotAllowed(res, ['POST', 'OPTIONS']);
      return;
    }
    if (!isAuthorized(req, config.syncToken)) {
      sendUnauthorized(res, 'openRunner Sync');
      return;
    }

    let rawBuffer;
    try {
      rawBuffer = await readRequestBody(req, config.maxSnapshotBytes);
    } catch (err) {
      if (err?.code === 'PAYLOAD_TOO_LARGE') {
        sendJson(
          res,
          413,
          { ok: false, error: 'Payload Too Large', maxBytes: config.maxSnapshotBytes },
          { Connection: 'close' },
        );
        return;
      }
      if (err?.code === 'REQUEST_ABORTED') {
        return;
      }
      sendJson(res, 400, { ok: false, error: 'Bad Request', message: 'Failed to read request body' });
      return;
    }

    let parsed;
    try {
      const rawText = rawBuffer.toString('utf8').replace(/^\uFEFF/, '').trim();
      parsed = JSON.parse(rawText);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Bad Request', message: 'Body must be valid JSON' });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.blobs)) {
      sendJson(res, 400, {
        ok: false,
        error: 'Bad Request',
        message: 'Expected { blobs: Array<{ hash: string; activityId?: string; points: unknown[] }> }',
      });
      return;
    }

    const entries = [];
    for (let i = 0; i < parsed.blobs.length; i += 1) {
      const item = parsed.blobs[i];
      if (
        !item ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        typeof item.hash !== 'string' ||
        item.hash.trim().length === 0 ||
        !Array.isArray(item.points)
      ) {
        sendJson(res, 400, {
          ok: false,
          error: 'Bad Request',
          message: `Invalid blob entry at index ${i}: non-empty string hash and points array required`,
        });
        return;
      }
      const validation = validateTrackpointArray(item.points);
      if (!validation.ok) {
        sendJson(res, 400, {
          ok: false,
          error: validation.error,
          message: `Blob entry ${i}: ${validation.message}`,
        });
        return;
      }
      const expectedHash = item.hash.trim();
      if (expectedHash !== validation.hash) {
        sendJson(res, 400, {
          ok: false,
          error: 'TrackpointHashMismatch',
          message: `Blob entry ${i}: expected hash ${expectedHash} but computed ${validation.hash}`,
          expectedHash,
          computedHash: validation.hash,
        });
        return;
      }
      entries.push({
        hash: expectedHash,
        activityId:
          typeof item.activityId === 'string' && item.activityId.trim().length > 0
            ? item.activityId.trim()
            : null,
        points: item.points,
      });
    }

    const createdAt = new Date().toISOString();
    let stored = 0;
    let healed = 0;
    let uploadError = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const entry of entries) {
        const result = storeValidatedBlob(db, entry.points, entry.hash, entry.activityId, createdAt);
        if (!result.ok) {
          db.exec('ROLLBACK');
          uploadError = result;
          break;
        }
        if (result.stored) {
          stored += 1;
        }
        if (result.healed) {
          healed += 1;
        }
      }
      if (!uploadError) {
        db.exec('COMMIT');
      }
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    }

    if (uploadError) {
      sendJson(res, uploadError.status || 400, {
        ok: false,
        error: uploadError.error,
        message: uploadError.message,
      });
      return;
    }

    const response = {
      ok: true,
      stored,
      totalRequested: entries.length,
    };
    if (healed > 0) {
      response.healed = healed;
    }
    sendJson(res, 200, response);
  }

  async function handleSyncTrackpointFetch(req, res) {
    if (req.method !== 'POST') {
      sendMethodNotAllowed(res, ['POST', 'OPTIONS']);
      return;
    }
    if (!isAuthorized(req, config.syncToken)) {
      sendUnauthorized(res, 'openRunner Sync');
      return;
    }

    let rawBuffer;
    try {
      rawBuffer = await readRequestBody(req, config.maxSnapshotBytes);
    } catch (err) {
      if (err?.code === 'PAYLOAD_TOO_LARGE') {
        sendJson(
          res,
          413,
          { ok: false, error: 'Payload Too Large', maxBytes: config.maxSnapshotBytes },
          { Connection: 'close' },
        );
        return;
      }
      if (err?.code === 'REQUEST_ABORTED') {
        return;
      }
      sendJson(res, 400, { ok: false, error: 'Bad Request', message: 'Failed to read request body' });
      return;
    }

    let parsed;
    try {
      const rawText = rawBuffer.toString('utf8').replace(/^\uFEFF/, '').trim();
      parsed = JSON.parse(rawText);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Bad Request', message: 'Body must be valid JSON' });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.hashes)) {
      sendJson(res, 400, {
        ok: false,
        error: 'Bad Request',
        message: 'Expected { hashes: string[] }',
      });
      return;
    }

    if (parsed.hashes.length > MAX_FETCH_HASHES) {
      sendJson(res, 400, {
        ok: false,
        error: 'Bad Request',
        message: `Maximum ${MAX_FETCH_HASHES} hashes allowed per fetch request`,
        maxHashes: MAX_FETCH_HASHES,
      });
      return;
    }

    const uniqueHashes = [];
    const seen = new Set();
    for (const rawHash of parsed.hashes) {
      if (typeof rawHash !== 'string') continue;
      const trimmed = rawHash.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      uniqueHashes.push(trimmed);
    }

    const blobs = {};
    const missingHashes = [];
    let cumulativeBytes = Buffer.byteLength('{"ok":true,"blobs":{},"missingHashes":[]}', 'utf8');
    for (const hash of uniqueHashes) {
      const row = selectBlobByHashStmt.get(hash);
      if (!row) {
        const missingBytes = Buffer.byteLength(JSON.stringify(hash), 'utf8') + 1;
        if (cumulativeBytes + missingBytes > config.maxSnapshotBytes) {
          sendJson(res, 413, {
            ok: false,
            error: 'Payload Too Large',
            message: 'Fetched trackpoint blobs exceed maxSnapshotBytes',
            maxBytes: config.maxSnapshotBytes,
          });
          return;
        }
        cumulativeBytes += missingBytes;
        missingHashes.push(hash);
        continue;
      }

      const entryBytes =
        Buffer.byteLength(JSON.stringify(hash), 'utf8') +
        1 +
        Buffer.byteLength(row.payload_json, 'utf8') +
        1;
      if (cumulativeBytes + entryBytes > config.maxSnapshotBytes) {
        sendJson(res, 413, {
          ok: false,
          error: 'Payload Too Large',
          message: 'Fetched trackpoint blobs exceed maxSnapshotBytes',
          maxBytes: config.maxSnapshotBytes,
        });
        return;
      }

      let points;
      try {
        points = JSON.parse(row.payload_json);
      } catch {
        missingHashes.push(hash);
        continue;
      }
      const check = validateTrackpointArray(points);
      if (!check.ok || check.hash !== hash) {
        missingHashes.push(hash);
        continue;
      }

      cumulativeBytes += entryBytes;
      blobs[hash] = points;
    }

    const responsePayload = {
      ok: true,
      blobs,
      missingHashes,
    };
    const responseBody = JSON.stringify(responsePayload);
    if (Buffer.byteLength(responseBody, 'utf8') > config.maxSnapshotBytes) {
      sendJson(res, 413, {
        ok: false,
        error: 'Payload Too Large',
        message: 'Fetched trackpoint blobs exceed maxSnapshotBytes',
        maxBytes: config.maxSnapshotBytes,
      });
      return;
    }

    res.writeHead(200, {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(responseBody, 'utf8'),
      'Cache-Control': 'no-store',
    });
    res.end(responseBody);
  }

  function handleSyncStatus(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'HEAD', 'OPTIONS']);
      return;
    }
    if (!isAuthorized(req, config.syncToken)) {
      sendUnauthorized(res, 'openRunner Sync');
      return;
    }
    const latest = selectLatestMetaStmt.get();
    sendJson(res, 200, formatSyncMeta(latest));
  }

  function handleSyncHistory(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'HEAD', 'OPTIONS']);
      return;
    }
    if (!isAuthorized(req, config.syncToken)) {
      sendUnauthorized(res, 'openRunner Sync');
      return;
    }
    const rows = selectHistoryStmt.all(config.historyLimit);
    const revisions = rows.map(formatSyncMeta);
    sendJson(res, 200, {
      ok: true,
      count: revisions.length,
      revisions,
    });
  }

  async function handleSyncSnapshot(req, res, rawSearch) {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'PUT') {
      sendMethodNotAllowed(res, ['GET', 'HEAD', 'PUT', 'OPTIONS']);
      return;
    }
    if (!isAuthorized(req, config.syncToken)) {
      sendUnauthorized(res, 'openRunner Sync');
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      const searchParams = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : '');
      const revisionParam = searchParams.get('revision');
      let row;
      if (revisionParam !== null) {
        const revNum = Number(revisionParam);
        if (!Number.isInteger(revNum) || revNum <= 0) {
          sendJson(res, 400, {
            ok: false,
            error: 'Bad Request',
            message: 'Invalid revision query parameter',
          });
          return;
        }
        row = selectSnapshotByRevisionStmt.get(revNum);
      } else {
        row = selectLatestSnapshotStmt.get();
      }

      if (!row) {
        sendJson(res, 404, {
          ok: false,
          error: 'Not Found',
          message: 'No sync snapshot stored yet',
        });
        return;
      }

      const isSlim = searchParams.get('slim') === '1';
      let responseBuffer;
      let responseSha;

      if (isSlim) {
        let slimPayloadText = row.payload_json;
        let transformed = false;
        try {
          const parsedSnap = JSON.parse(row.payload_json);
          const activities =
            parsedSnap &&
            typeof parsedSnap === 'object' &&
            parsedSnap.data &&
            typeof parsedSnap.data === 'object' &&
            Array.isArray(parsedSnap.data.activities)
              ? parsedSnap.data.activities
              : null;
          if (activities) {
            const hasAnyInlineTrackpoints = activities.some(
              (act) =>
                act &&
                typeof act === 'object' &&
                Array.isArray(act.trackpoints) &&
                act.trackpoints.length > 0,
            );
            // Fast path: slim-at-rest snapshots need zero re-serialization or blob DB work.
            if (hasAnyInlineTrackpoints) {
              const nowIso = new Date().toISOString();
              const blobsToCache = [];
              for (const act of activities) {
                if (!act || typeof act !== 'object') continue;
                if (Array.isArray(act.trackpoints) && act.trackpoints.length > 0) {
                  const expectedHash =
                    typeof act.trackpointsHash === 'string' && act.trackpointsHash.trim().length > 0
                      ? act.trackpointsHash.trim()
                      : undefined;
                  if (expectedHash) {
                    const existingBlob = selectBlobByHashStmt.get(expectedHash);
                    if (existingBlob) {
                      let existingValid = false;
                      try {
                        const existingCheck = validateTrackpointArray(
                          JSON.parse(existingBlob.payload_json),
                        );
                        existingValid = existingCheck.ok && existingCheck.hash === expectedHash;
                      } catch {
                        existingValid = false;
                      }
                      if (existingValid) {
                        act.trackpointsHash = expectedHash;
                        act.trackpointCount = act.trackpoints.length;
                        delete act.trackpoints;
                        transformed = true;
                        continue;
                      }
                    }
                  }
                  const validation = validateTrackpointArray(act.trackpoints);
                  if (!validation.ok || (expectedHash !== undefined && expectedHash !== validation.hash)) {
                    // Do not cache or strip malformed/mismatched legacy inline trackpoints
                    continue;
                  }
                  const alreadyCached = hasBlobByHashStmt.get(validation.hash)
                    ? (() => {
                        const existingBlob = selectBlobByHashStmt.get(validation.hash);
                        if (!existingBlob) return false;
                        try {
                          const existingCheck = validateTrackpointArray(
                            JSON.parse(existingBlob.payload_json),
                          );
                          return existingCheck.ok && existingCheck.hash === validation.hash;
                        } catch {
                          return false;
                        }
                      })()
                    : false;
                  if (!alreadyCached) {
                    blobsToCache.push({
                      hash: validation.hash,
                      activityId: typeof act.id === 'string' ? act.id : null,
                      points: act.trackpoints,
                    });
                  }
                  act.trackpointsHash = validation.hash;
                  act.trackpointCount = act.trackpoints.length;
                  delete act.trackpoints;
                  transformed = true;
                }
              }
              if (blobsToCache.length > 0) {
                db.exec('BEGIN IMMEDIATE');
                try {
                  for (const blob of blobsToCache) {
                    storeValidatedBlob(db, blob.points, blob.hash, blob.activityId, nowIso);
                  }
                  db.exec('COMMIT');
                } catch (err) {
                  try {
                    db.exec('ROLLBACK');
                  } catch {
                    // Ignore rollback failure
                  }
                  throw err;
                }
              }
              if (transformed) {
                slimPayloadText = JSON.stringify(parsedSnap);
              }
            }
          }
        } catch {
          // If snapshot JSON cannot be transformed, fall back to stored payload
          slimPayloadText = row.payload_json;
          transformed = false;
        }
        responseBuffer = Buffer.from(slimPayloadText, 'utf8');
        responseSha = transformed
          ? crypto.createHash('sha256').update(responseBuffer).digest('hex')
          : row.sha256;
      } else {
        // Legacy non-slim GET: lazily hydrate slim-at-rest activities referencing trackpointsHash.
        let hydratedText = row.payload_json;
        let didHydrate = false;
        let hydrateTooLarge = null;
        let hydrateMissingBlobs = null;
        try {
          const parsedSnap = JSON.parse(row.payload_json);
          const activities =
            parsedSnap &&
            typeof parsedSnap === 'object' &&
            parsedSnap.data &&
            typeof parsedSnap.data === 'object' &&
            Array.isArray(parsedSnap.data.activities)
              ? parsedSnap.data.activities
              : null;
          if (activities) {
            let estimatedTotalBytes = Buffer.byteLength(row.payload_json, 'utf8');
            const missingSet = new Set();
            for (const act of activities) {
              if (!act || typeof act !== 'object') continue;
              if (Array.isArray(act.trackpoints) && act.trackpoints.length > 0) continue;
              const rawHash =
                typeof act.trackpointsHash === 'string' ? act.trackpointsHash.trim() : '';
              if (!rawHash) continue;

              const blobRow = selectBlobByHashStmt.get(rawHash);
              if (!blobRow) {
                missingSet.add(rawHash);
                continue;
              }
              estimatedTotalBytes += Buffer.byteLength(blobRow.payload_json, 'utf8') + 16;
              if (estimatedTotalBytes > config.maxSnapshotBytes) {
                hydrateTooLarge = {
                  maxBytes: config.maxSnapshotBytes,
                  estimatedBytes: estimatedTotalBytes,
                };
                break;
              }
              let pts;
              try {
                pts = JSON.parse(blobRow.payload_json);
              } catch {
                missingSet.add(rawHash);
                continue;
              }
              const blobCheck = validateTrackpointArray(pts);
              if (!blobCheck.ok || blobCheck.hash !== rawHash) {
                missingSet.add(rawHash);
                continue;
              }
              act.trackpoints = pts;
              act.trackpointCount = pts.length;
              didHydrate = true;
            }

            if (!hydrateTooLarge && missingSet.size > 0) {
              hydrateMissingBlobs = Array.from(missingSet);
            } else if (!hydrateTooLarge && didHydrate) {
              hydratedText = JSON.stringify(parsedSnap);
              const hydratedBytes = Buffer.byteLength(hydratedText, 'utf8');
              if (hydratedBytes > config.maxSnapshotBytes) {
                hydrateTooLarge = {
                  maxBytes: config.maxSnapshotBytes,
                  estimatedBytes: hydratedBytes,
                };
              }
            }
          }
        } catch {
          hydratedText = row.payload_json;
          didHydrate = false;
        }

        if (hydrateTooLarge) {
          sendJson(res, 413, {
            ok: false,
            error: 'Payload Too Large',
            message: 'Hydrated snapshot exceeds maxSnapshotBytes limit; use ?slim=1 with trackpoint blob fetch',
            ...hydrateTooLarge,
          });
          return;
        }
        if (hydrateMissingBlobs) {
          sendJson(res, 409, {
            ok: false,
            error: 'MissingTrackpointBlobs',
            message: 'Referenced trackpoint blobs are missing on server',
            missingHashes: hydrateMissingBlobs,
          });
          return;
        }

        responseBuffer = Buffer.from(hydratedText, 'utf8');
        responseSha = didHydrate
          ? crypto.createHash('sha256').update(responseBuffer).digest('hex')
          : row.sha256;
      }

      res.writeHead(200, {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': responseBuffer.length,
        'Cache-Control': 'no-store',
        'X-OpenRunner-Revision': String(row.revision),
        'X-OpenRunner-Updated-At': row.created_at,
        'X-OpenRunner-Sha256': responseSha,
        'X-OpenRunner-Stored-Sha256': row.sha256,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(responseBuffer);
      return;
    }

    // PUT /api/sync/snapshot
    let rawBuffer;
    try {
      rawBuffer = await readRequestBody(req, config.maxSnapshotBytes);
    } catch (err) {
      if (err?.code === 'PAYLOAD_TOO_LARGE') {
        sendJson(
          res,
          413,
          {
            ok: false,
            error: 'Payload Too Large',
            maxBytes: config.maxSnapshotBytes,
          },
          { Connection: 'close' },
        );
        return;
      }
      if (err?.code === 'REQUEST_ABORTED') {
        return;
      }
      sendJson(res, 400, {
        ok: false,
        error: 'Bad Request',
        message: 'Failed to read request body',
      });
      return;
    }

    const rawText = rawBuffer.toString('utf8').replace(/^\uFEFF/, '').trim();
    if (!rawText) {
      sendJson(res, 400, {
        ok: false,
        error: 'Bad Request',
        message: 'Snapshot body cannot be empty',
      });
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      sendJson(res, 400, {
        ok: false,
        error: 'Bad Request',
        message: 'Snapshot body must be valid JSON',
      });
      return;
    }

    if (!isValidSnapshotObject(parsed)) {
      sendJson(res, 400, {
        ok: false,
        error: 'Bad Request',
        message: 'Snapshot must be a JSON object containing "backupVersion" or "data"',
      });
      return;
    }

    const updatedAt = new Date().toISOString();
    const deviceId = extractDeviceId(req, parsed);
    const wireSizeBytes = Buffer.byteLength(rawText, 'utf8');
    const wireSha256 = crypto.createHash('sha256').update(rawText, 'utf8').digest('hex');

    const forceOverwrite = String(req.headers['x-openrunner-force'] ?? '') === '1';
    const allowEmpty = String(req.headers['x-openrunner-allow-empty'] ?? '') === '1';
    const expectedRevHeader = req.headers['x-openrunner-expected-revision'];
    const parsedExpectedRev =
      expectedRevHeader !== undefined && expectedRevHeader !== ''
        ? Number(expectedRevHeader)
        : null;
    const hasExpectedRev =
      !forceOverwrite &&
      parsedExpectedRev !== null &&
      Number.isInteger(parsedExpectedRev) &&
      parsedExpectedRev >= 0;

    let revision;
    let conflictMeta = null;
    let emptyWipeBlockedMeta = null;
    let validationError = null;
    let payloadTooLargeMeta = null;
    let missingBlobs = null;
    let unchangedMeta = null;
    let storedSizeBytes = wireSizeBytes;
    let storedSha256 = wireSha256;
    let canonicalSha256 = null;

    db.exec('BEGIN IMMEDIATE');
    try {
      const latest = selectLatestSnapshotStmt.get();
      const currentRev = latest ? Number(latest.revision) : 0;

      // 1. Optimistic Concurrency Control (prevents silent lost updates across devices)
      if (hasExpectedRev && parsedExpectedRev !== currentRev) {
        db.exec('ROLLBACK');
        conflictMeta = {
          currentRevision: currentRev,
          updatedAt: latest?.created_at ?? null,
          sha256: latest?.sha256 ?? null,
        };
      } else {
        // 2. Empty-Wipe Protection (refuses blank payload overwriting non-empty cloud snapshot)
        const incomingCount = countPayloadEntities(parsed);
        if (!allowEmpty && latest && incomingCount === 0) {
          let latestCount = null;
          try {
            latestCount = countPayloadEntities(JSON.parse(latest.payload_json));
          } catch {
            latestCount = null;
          }
          if (latestCount !== null && latestCount > 0) {
            db.exec('ROLLBACK');
            emptyWipeBlockedMeta = {
              currentRevision: currentRev,
              latestCount,
            };
          }
        }
      }

      if (!conflictMeta && !emptyWipeBlockedMeta) {
        // 3. Sync v2 Two-Pass Slim-at-Rest Trackpoint Blob Caching & Verification
        let storedText = rawText;
        let didMutateStoredSnapshot = false;
        const activities =
          parsed &&
          typeof parsed === 'object' &&
          parsed.data &&
          typeof parsed.data === 'object' &&
          Array.isArray(parsed.data.activities)
            ? parsed.data.activities
            : null;

        if (activities) {
          const missingSet = new Set();
          const verifiedHashesInTx = new Map();

          // Pass 1: Validate & store ALL inline activity trackpoints into trackpoint_blobs,
          // stamp trackpointsHash/trackpointCount, and strip inline trackpoints for slim-at-rest storage.
          for (const act of activities) {
            if (!act || typeof act !== 'object') continue;
            const activityId =
              typeof act.id === 'string' && act.id.trim().length > 0 ? act.id.trim() : null;
            const hasTrackpointsProp = act.trackpoints !== undefined && act.trackpoints !== null;
            if (hasTrackpointsProp && !Array.isArray(act.trackpoints)) {
              db.exec('ROLLBACK');
              validationError = {
                status: 400,
                error: 'InvalidTrackpoints',
                message: `Activity "${activityId ?? 'unknown'}" has non-array trackpoints field`,
                ...(activityId ? { activityId } : {}),
              };
              break;
            }

            const hasInlinePoints = Array.isArray(act.trackpoints) && act.trackpoints.length > 0;
            const rawHash =
              typeof act.trackpointsHash === 'string' ? act.trackpointsHash.trim() : '';
            const hasHash = rawHash.length > 0;
            const claimedCount =
              typeof act.trackpointCount === 'number' && Number.isFinite(act.trackpointCount)
                ? act.trackpointCount
                : 0;

            if (hasInlinePoints) {
              const storeRes = storeValidatedBlob(
                db,
                act.trackpoints,
                hasHash ? rawHash : undefined,
                activityId,
                updatedAt,
              );
              if (!storeRes.ok) {
                db.exec('ROLLBACK');
                validationError = {
                  status: storeRes.status,
                  error: storeRes.error,
                  message: storeRes.message,
                  ...(activityId ? { activityId } : {}),
                  ...(storeRes.expectedHash ? { expectedHash: storeRes.expectedHash } : {}),
                  ...(storeRes.computedHash ? { computedHash: storeRes.computedHash } : {}),
                };
                break;
              }
              act.trackpointsHash = storeRes.hash;
              act.trackpointCount = act.trackpoints.length;
              delete act.trackpoints;
              verifiedHashesInTx.set(storeRes.hash, storeRes.pointCount);
              didMutateStoredSnapshot = true;
            } else if (claimedCount > 0 && !hasHash) {
              db.exec('ROLLBACK');
              validationError = {
                status: 400,
                error: 'InconsistentTrackpointSummary',
                message: `Activity "${activityId ?? 'unknown'}" claims ${claimedCount} trackpoints without inline points or trackpointsHash`,
                ...(activityId ? { activityId } : {}),
              };
              break;
            }
          }

          // Pass 2: Verify every referenced trackpointsHash exists & passes integrity validation
          // (without copying points back onto act.trackpoints or rejecting valid slim pushes over cumulative history).
          if (!validationError) {
            for (const act of activities) {
              if (!act || typeof act !== 'object') continue;
              const rawHash =
                typeof act.trackpointsHash === 'string' ? act.trackpointsHash.trim() : '';
              if (!rawHash) continue;

              let verifiedPointCount = verifiedHashesInTx.get(rawHash);
              if (verifiedPointCount === undefined) {
                const blobRow = selectBlobByHashStmt.get(rawHash);
                if (!blobRow) {
                  missingSet.add(rawHash);
                  continue;
                }
                let pts;
                try {
                  pts = JSON.parse(blobRow.payload_json);
                } catch {
                  missingSet.add(rawHash);
                  continue;
                }
                const blobCheck = validateTrackpointArray(pts);
                if (!blobCheck.ok || blobCheck.hash !== rawHash) {
                  missingSet.add(rawHash);
                  continue;
                }
                verifiedPointCount = pts.length;
                verifiedHashesInTx.set(rawHash, verifiedPointCount);
              }

              if (act.trackpointCount !== verifiedPointCount) {
                act.trackpointCount = verifiedPointCount;
                didMutateStoredSnapshot = true;
              }
              if (act.trackpoints !== undefined) {
                delete act.trackpoints;
                didMutateStoredSnapshot = true;
              }
            }
          }

          if (!validationError) {
            if (missingSet.size > 0) {
              db.exec('ROLLBACK');
              missingBlobs = Array.from(missingSet);
            } else if (didMutateStoredSnapshot) {
              storedText = JSON.stringify(parsed);
              storedSizeBytes = Buffer.byteLength(storedText, 'utf8');
              if (storedSizeBytes > config.maxSnapshotBytes) {
                db.exec('ROLLBACK');
                payloadTooLargeMeta = {
                  maxBytes: config.maxSnapshotBytes,
                  estimatedBytes: storedSizeBytes,
                  message: 'Snapshot exceeds maxSnapshotBytes limit',
                };
              } else {
                storedSha256 = crypto.createHash('sha256').update(storedText, 'utf8').digest('hex');
              }
            }
          }
        }

        if (!validationError && !payloadTooLargeMeta && !missingBlobs) {
          canonicalSha256 = computeCanonicalSnapshotSha256(parsed);

          // 4. Canonical Payload Deduplication (ignores volatile top-level exportedAt)
          let isUnchanged = Boolean(latest && latest.sha256 === storedSha256);
          if (!isUnchanged && latest) {
            try {
              const latestParsed = JSON.parse(latest.payload_json);
              isUnchanged = computeCanonicalSnapshotSha256(latestParsed) === canonicalSha256;
            } catch {
              isUnchanged = false;
            }
          }

          if (isUnchanged && latest) {
            db.exec('COMMIT');
            unchangedMeta = {
              revision: Number(latest.revision),
              updatedAt: latest.created_at,
              sizeBytes: wireSizeBytes,
              sha256: wireSha256,
              wireSha256,
              storedSha256: latest.sha256,
              canonicalSha256,
            };
          } else {
            const info = insertSnapshotStmt.run(
              updatedAt,
              deviceId,
              storedSha256,
              storedSizeBytes,
              storedText,
            );
            const trimInfo = trimSnapshotsStmt.run(config.historyLimit);
            if (trimInfo && Number(trimInfo.changes) > 0) {
              const cutoffIso = new Date(Date.now() - config.blobGcGraceMs).toISOString();
              if (hasBlobOlderThanStmt.get(cutoffIso)) {
                pruneOrphanTrackpointBlobs(db, config.blobGcGraceMs);
              }
            }
            db.exec('COMMIT');
            revision = Number(info.lastInsertRowid);
          }
        }
      }
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    }

    if (conflictMeta) {
      sendJson(res, 409, {
        ok: false,
        error: 'Conflict',
        message: 'Remote revision changed',
        ...conflictMeta,
      });
      return;
    }

    if (validationError) {
      sendJson(res, validationError.status, {
        ok: false,
        error: validationError.error,
        message: validationError.message,
        ...(validationError.activityId ? { activityId: validationError.activityId } : {}),
        ...(validationError.expectedHash ? { expectedHash: validationError.expectedHash } : {}),
        ...(validationError.computedHash ? { computedHash: validationError.computedHash } : {}),
      });
      return;
    }

    if (payloadTooLargeMeta) {
      sendJson(res, 413, {
        ok: false,
        error: 'Payload Too Large',
        ...payloadTooLargeMeta,
      });
      return;
    }

    if (missingBlobs) {
      sendJson(res, 409, {
        ok: false,
        error: 'MissingTrackpointBlobs',
        message: 'Referenced trackpoint blobs are missing on server',
        missingHashes: missingBlobs,
      });
      return;
    }

    if (emptyWipeBlockedMeta) {
      sendJson(res, 422, {
        ok: false,
        error: 'EmptyWipeBlocked',
        message: 'Refused to overwrite non-empty cloud snapshot with empty data',
        currentRevision: emptyWipeBlockedMeta.currentRevision,
      });
      return;
    }

    if (unchangedMeta) {
      sendJson(
        res,
        200,
        {
          ok: true,
          ...unchangedMeta,
          unchanged: true,
        },
        {
          'X-OpenRunner-Revision': String(unchangedMeta.revision),
          'X-OpenRunner-Updated-At': unchangedMeta.updatedAt,
          'X-OpenRunner-Sha256': unchangedMeta.sha256,
          'X-OpenRunner-Stored-Sha256': unchangedMeta.storedSha256,
          'X-OpenRunner-Canonical-Sha256': unchangedMeta.canonicalSha256,
          'X-OpenRunner-Unchanged': '1',
        },
      );
      return;
    }

    sendJson(
      res,
      200,
      {
        ok: true,
        revision,
        updatedAt,
        sizeBytes: wireSizeBytes,
        sha256: wireSha256,
        wireSha256,
        storedSha256,
        canonicalSha256,
      },
      {
        'X-OpenRunner-Revision': String(revision),
        'X-OpenRunner-Updated-At': updatedAt,
        'X-OpenRunner-Sha256': wireSha256,
        'X-OpenRunner-Stored-Sha256': storedSha256,
        'X-OpenRunner-Canonical-Sha256': canonicalSha256,
      },
    );
  }

  function hasUnsupportedGetHeadBody(req) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return false;
    }
    const te = req.headers['transfer-encoding'];
    if (te !== undefined && String(te).trim().length > 0) {
      return true;
    }
    const cl = req.headers['content-length'];
    if (cl !== undefined) {
      const raw = String(cl).trim();
      if (raw.length > 0) {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed !== 0) {
          return true;
        }
      }
    }
    return false;
  }

  function pipeWithByteLimit(req, upstreamReq, res, maxBytes, onLimitExceeded) {
    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader !== undefined) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        onLimitExceeded();
        upstreamReq.destroy();
        req.resume();
        if (!res.headersSent) {
          sendJson(
            res,
            413,
            {
              ok: false,
              error: 'Payload Too Large',
              maxBytes,
            },
            { Connection: 'close' },
          );
        }
        return () => {};
      }
    }

    let received = 0;
    let aborted = false;
    let reqEnded = false;
    let waitingForDrain = false;

    const onDrain = () => {
      waitingForDrain = false;
      if (!aborted && !reqEnded && !req.destroyed) {
        req.resume();
      }
    };

    const cleanup = ({ destroyReq = false } = {}) => {
      if (aborted) return;
      aborted = true;
      if (waitingForDrain) {
        waitingForDrain = false;
        upstreamReq.removeListener('drain', onDrain);
      }
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      if (!reqEnded && !req.destroyed) {
        if (destroyReq || res.headersSent || res.destroyed) {
          req.destroy();
        } else {
          // Unpause so a pending 413/502 response can flush cleanly with Connection: close.
          req.resume();
        }
      }
    };

    const onData = (chunk) => {
      if (aborted) return;
      received += chunk.length;
      if (received > maxBytes) {
        cleanup({ destroyReq: false });
        onLimitExceeded();
        upstreamReq.destroy();
        if (!res.headersSent) {
          sendJson(
            res,
            413,
            {
              ok: false,
              error: 'Payload Too Large',
              maxBytes,
            },
            { Connection: 'close' },
          );
        }
        return;
      }
      if (!upstreamReq.destroyed && !upstreamReq.writableEnded) {
        const canContinue = upstreamReq.write(chunk);
        if (!canContinue && !aborted && !waitingForDrain) {
          waitingForDrain = true;
          req.pause();
          upstreamReq.once('drain', onDrain);
        }
      } else {
        cleanup({ destroyReq: true });
      }
    };

    const onEnd = () => {
      reqEnded = true;
      if (!aborted && !upstreamReq.destroyed && !upstreamReq.writableEnded) {
        upstreamReq.end();
      }
    };

    req.on('data', onData);
    req.once('end', onEnd);

    return cleanup;
  }

  function handleLlmProxy(req, res, decodedPath, rawSearch) {
    if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'POST', 'HEAD', 'OPTIONS']);
      return;
    }

    const expectedLlmToken =
      config.llmApiKey || (config.llmProxyPublic ? '' : config.syncToken);
    if (!isAuthorized(req, expectedLlmToken)) {
      sendUnauthorized(res, 'openRunner LLM Proxy');
      return;
    }

    if (hasUnsupportedGetHeadBody(req)) {
      req.resume();
      sendJson(
        res,
        400,
        {
          ok: false,
          error: 'Bad Request',
          message: `${req.method} requests must not include a request body`,
        },
        { Connection: 'close' },
      );
      return;
    }

    if (!config.llmUpstream) {
      sendJson(res, 502, {
        ok: false,
        error: 'Bad Gateway',
        message: 'LLM upstream is not configured',
      });
      return;
    }

    let targetUrl;
    try {
      targetUrl = buildUpstreamUrl(config.llmUpstream, decodedPath, rawSearch);
    } catch {
      sendJson(res, 502, {
        ok: false,
        error: 'Bad Gateway',
        message: 'Invalid OPENRUNNER_LLM_UPSTREAM URL',
      });
      return;
    }

    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      sendJson(res, 502, {
        ok: false,
        error: 'Bad Gateway',
        message: `Unsupported LLM upstream protocol: ${targetUrl.protocol}`,
      });
      return;
    }

    const forwardHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lowerKey = key.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lowerKey) || lowerKey === 'host' || lowerKey === 'origin' || lowerKey === 'referer') {
        continue;
      }
      // Strip incoming Authorization header whenever hub auth token was enforced
      if (lowerKey === 'authorization' && expectedLlmToken) {
        continue;
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && lowerKey === 'content-length') {
        continue;
      }
      forwardHeaders[key] = value;
    }
    forwardHeaders.host = targetUrl.host;

    let bodyLimitExceeded = false;
    const transport = targetUrl.protocol === 'https:' ? https : http;
    const upstreamReq = transport.request(
      targetUrl,
      {
        method: req.method,
        headers: forwardHeaders,
        timeout: config.llmTimeoutMs,
      },
      (upstreamRes) => {
        if (bodyLimitExceeded) {
          upstreamRes.resume();
          return;
        }
        const responseHeaders = { ...CORS_HEADERS };
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (value === undefined) continue;
          const lowerKey = key.toLowerCase();
          if (
            HOP_BY_HOP_HEADERS.has(lowerKey) ||
            lowerKey.startsWith('access-control-')
          ) {
            continue;
          }
          responseHeaders[key] = value;
        }

        const contentType = String(upstreamRes.headers['content-type'] ?? '').toLowerCase();
        const isStreaming =
          contentType.includes('text/event-stream') ||
          contentType.includes('application/x-ndjson') ||
          upstreamRes.headers['transfer-encoding'] === 'chunked';

        if (contentType.includes('text/event-stream')) {
          responseHeaders['Cache-Control'] = 'no-cache, no-transform';
          responseHeaders['X-Accel-Buffering'] = 'no';
        }

        res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
        if (isStreaming) {
          res.flushHeaders();
        }

        upstreamRes.on('error', () => {
          if (!res.writableEnded) {
            res.destroy();
          }
        });

        upstreamRes.pipe(res);
      },
    );

    let cleanupPipe = null;
    const handleUpstreamFailure = (message, detail) => {
      if (cleanupPipe) cleanupPipe({ destroyReq: res.headersSent || res.destroyed });
      if (bodyLimitExceeded || res.writableEnded) return;
      if (!res.headersSent) {
        sendJson(
          res,
          502,
          {
            ok: false,
            error: 'Bad Gateway',
            message,
            detail,
          },
          { Connection: 'close' },
        );
      } else {
        res.destroy();
      }
    };

    upstreamReq.on('timeout', () => {
      if (cleanupPipe) cleanupPipe({ destroyReq: res.headersSent || res.destroyed });
      upstreamReq.destroy(new Error('LLM upstream request timed out'));
    });

    upstreamReq.on('error', (err) => {
      handleUpstreamFailure('LLM upstream unreachable', err?.message || 'Connection failed');
    });

    upstreamReq.once('close', () => {
      if (cleanupPipe && !upstreamReq.writableEnded) {
        cleanupPipe({ destroyReq: res.headersSent || res.destroyed });
      }
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        if (cleanupPipe) cleanupPipe({ destroyReq: true });
        upstreamReq.destroy();
      }
    });

    req.on('error', () => {
      if (cleanupPipe) cleanupPipe({ destroyReq: true });
      upstreamReq.destroy();
    });

    if (req.method === 'GET' || req.method === 'HEAD') {
      upstreamReq.end();
    } else {
      cleanupPipe = pipeWithByteLimit(req, upstreamReq, res, config.maxLlmBodyBytes, () => {
        bodyLimitExceeded = true;
      });
    }
  }

  function handleGeminiProxy(req, res, decodedPath, rawSearch) {
    if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'POST', 'HEAD', 'OPTIONS']);
      return;
    }

    if (!config.geminiProxyPublic && !isAuthorized(req, config.syncToken)) {
      sendUnauthorized(res, 'openRunner Gemini Proxy');
      return;
    }

    if (hasUnsupportedGetHeadBody(req)) {
      req.resume();
      sendJson(
        res,
        400,
        {
          ok: false,
          error: 'Bad Request',
          message: `${req.method} requests must not include a request body`,
        },
        { Connection: 'close' },
      );
      return;
    }

    if (!config.geminiApiKey) {
      sendJson(res, 503, {
        ok: false,
        error: 'Service Unavailable',
        message: 'OPENRUNNER_GEMINI_API_KEY is not configured on hub',
      });
      return;
    }

    if (!config.geminiUpstream) {
      sendJson(res, 502, {
        ok: false,
        error: 'Bad Gateway',
        message: 'Gemini upstream is not configured',
      });
      return;
    }

    const strippedPath =
      decodedPath === '/gemini' ? '/' : decodedPath.slice('/gemini'.length) || '/';

    let sanitizedSearch = '';
    if (rawSearch && rawSearch.length > 1) {
      const params = new URLSearchParams(
        rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch,
      );
      params.delete('key');
      const serialized = params.toString();
      if (serialized) {
        sanitizedSearch = `?${serialized}`;
      }
    }

    let targetUrl;
    try {
      targetUrl = buildUpstreamUrl(config.geminiUpstream, strippedPath, sanitizedSearch);
    } catch {
      sendJson(res, 502, {
        ok: false,
        error: 'Bad Gateway',
        message: 'Invalid OPENRUNNER_GEMINI_UPSTREAM URL',
      });
      return;
    }

    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      sendJson(res, 502, {
        ok: false,
        error: 'Bad Gateway',
        message: `Unsupported Gemini upstream protocol: ${targetUrl.protocol}`,
      });
      return;
    }

    const forwardHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lowerKey = key.toLowerCase();
      if (
        HOP_BY_HOP_HEADERS.has(lowerKey) ||
        lowerKey === 'host' ||
        lowerKey === 'origin' ||
        lowerKey === 'referer' ||
        lowerKey === 'authorization' ||
        lowerKey === 'x-goog-api-key' ||
        ((req.method === 'GET' || req.method === 'HEAD') && lowerKey === 'content-length')
      ) {
        continue;
      }
      forwardHeaders[key] = value;
    }
    forwardHeaders['x-goog-api-key'] = config.geminiApiKey;
    forwardHeaders.host = targetUrl.host;

    let bodyLimitExceeded = false;
    const transport = targetUrl.protocol === 'https:' ? https : http;
    const upstreamReq = transport.request(
      targetUrl,
      {
        method: req.method,
        headers: forwardHeaders,
        timeout: config.llmTimeoutMs,
      },
      (upstreamRes) => {
        if (bodyLimitExceeded) {
          upstreamRes.resume();
          return;
        }
        const responseHeaders = { ...CORS_HEADERS };
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (value === undefined) continue;
          const lowerKey = key.toLowerCase();
          if (
            HOP_BY_HOP_HEADERS.has(lowerKey) ||
            lowerKey.startsWith('access-control-')
          ) {
            continue;
          }
          responseHeaders[key] = value;
        }

        const contentType = String(upstreamRes.headers['content-type'] ?? '').toLowerCase();
        const isStreaming =
          contentType.includes('text/event-stream') ||
          contentType.includes('application/x-ndjson') ||
          upstreamRes.headers['transfer-encoding'] === 'chunked';

        if (contentType.includes('text/event-stream')) {
          responseHeaders['Cache-Control'] = 'no-cache, no-transform';
          responseHeaders['X-Accel-Buffering'] = 'no';
        }

        res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
        if (isStreaming) {
          res.flushHeaders();
        }

        upstreamRes.on('error', () => {
          if (!res.writableEnded) {
            res.destroy();
          }
        });

        upstreamRes.pipe(res);
      },
    );

    let cleanupPipe = null;
    const handleUpstreamFailure = (message, detail) => {
      if (cleanupPipe) cleanupPipe({ destroyReq: res.headersSent || res.destroyed });
      if (bodyLimitExceeded || res.writableEnded) return;
      if (!res.headersSent) {
        sendJson(
          res,
          502,
          {
            ok: false,
            error: 'Bad Gateway',
            message,
            detail,
          },
          { Connection: 'close' },
        );
      } else {
        res.destroy();
      }
    };

    upstreamReq.on('timeout', () => {
      if (cleanupPipe) cleanupPipe({ destroyReq: res.headersSent || res.destroyed });
      upstreamReq.destroy(new Error('Gemini upstream request timed out'));
    });

    upstreamReq.on('error', (err) => {
      handleUpstreamFailure('Gemini upstream unreachable', err?.message || 'Connection failed');
    });

    upstreamReq.once('close', () => {
      if (cleanupPipe && !upstreamReq.writableEnded) {
        cleanupPipe({ destroyReq: res.headersSent || res.destroyed });
      }
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        if (cleanupPipe) cleanupPipe({ destroyReq: true });
        upstreamReq.destroy();
      }
    });

    req.on('error', () => {
      if (cleanupPipe) cleanupPipe({ destroyReq: true });
      upstreamReq.destroy();
    });

    if (req.method === 'GET' || req.method === 'HEAD') {
      upstreamReq.end();
    } else {
      cleanupPipe = pipeWithByteLimit(req, upstreamReq, res, config.maxLlmBodyBytes, () => {
        bodyLimitExceeded = true;
      });
    }
  }

  async function handleDownloads(req, res, decodedPath) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'HEAD', 'OPTIONS']);
      return;
    }

    if (decodedPath === '/downloads' || decodedPath === '/downloads/') {
      const apkNames = listApkFilenames();
      const entries = [];
      for (const name of apkNames) {
        const fileInfo = getRealFileInsideDir(config.downloadsDir, name);
        if (!fileInfo || fileInfo.forbidden || !fileInfo.stat.isFile()) {
          continue;
        }
        const sha256 = await getCachedSha256(fileInfo.filePath, fileInfo.stat);
        entries.push({
          name,
          size: fileInfo.stat.size,
          mtimeMs: fileInfo.stat.mtimeMs,
          updatedAt: fileInfo.stat.mtime.toISOString(),
          sha256,
        });
      }

      entries.sort((a, b) => {
        const sa = parseApkSemver(a.name);
        const sb = parseApkSemver(b.name);
        if (sa && sb) {
          const semverDiff = compareSemverPartsDesc(sa, sb);
          if (semverDiff !== 0) return semverDiff;
        } else if (sa && !sb) {
          return -1;
        } else if (!sa && sb) {
          return 1;
        }
        if (b.mtimeMs !== a.mtimeMs) {
          return b.mtimeMs - a.mtimeMs;
        }
        return compareApkFilenamesDesc(a.name, b.name);
      });

      const sumsFile = getRealFileInsideDir(config.downloadsDir, 'SHA256SUMS.txt');
      const hasSha256Sums = Boolean(sumsFile && !sumsFile.forbidden && sumsFile.stat.isFile());
      const html = renderDownloadsHtml(entries, hasSha256Sums);
      const buffer = Buffer.from(html, 'utf8');
      res.writeHead(200, {
        ...CORS_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': buffer.length,
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(buffer);
      return;
    }

    const relativePart = decodedPath.slice('/downloads/'.length);
    if (
      !relativePart ||
      relativePart.includes('/') ||
      relativePart.includes('\\') ||
      relativePart.startsWith('.')
    ) {
      sendJson(res, 403, {
        ok: false,
        error: 'Forbidden',
        message: 'Invalid download filename',
      });
      return;
    }

    const resolved = getRealFileInsideDir(config.downloadsDir, relativePart);
    if (resolved?.forbidden) {
      sendJson(res, 403, {
        ok: false,
        error: 'Forbidden',
        message: 'Path traversal blocked',
      });
      return;
    }

    if (!resolved || !resolved.stat.isFile()) {
      sendJson(res, 404, {
        ok: false,
        error: 'Not Found',
        message: 'Download file not found',
      });
      return;
    }

    const extraHeaders = {};
    if (path.extname(relativePart).toLowerCase() === '.apk') {
      const safeHeaderName = relativePart.replace(/["\\\r\n]/g, '_');
      extraHeaders['Content-Disposition'] = `attachment; filename="${safeHeaderName}"`;
    }

    streamStaticFile(req, res, resolved.filePath, resolved.stat, extraHeaders);
  }

  function handleWebStatic(req, res, decodedPath) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'HEAD', 'OPTIONS']);
      return;
    }

    const relPath = decodedPath.replace(/^\/+/, '');
    if (relPath) {
      const directFile = getRealFileInsideDir(config.webDir, relPath);
      if (directFile?.forbidden) {
        sendJson(res, 403, {
          ok: false,
          error: 'Forbidden',
          message: 'Path traversal blocked',
        });
        return;
      }
      if (directFile && directFile.stat.isFile()) {
        const isHtml = path.extname(directFile.filePath).toLowerCase() === '.html';
        streamStaticFile(req, res, directFile.filePath, directFile.stat, {
          'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=3600',
        });
        return;
      }
      if (directFile && directFile.stat.isDirectory()) {
        const nestedIndex = getRealFileInsideDir(config.webDir, path.join(relPath, 'index.html'));
        if (nestedIndex && !nestedIndex.forbidden && nestedIndex.stat.isFile()) {
          streamStaticFile(req, res, nestedIndex.filePath, nestedIndex.stat, {
            'Cache-Control': 'no-cache',
          });
          return;
        }
      }
    }

    const indexFile = getRealFileInsideDir(config.webDir, 'index.html');
    if (indexFile && !indexFile.forbidden && indexFile.stat.isFile()) {
      // Do not serve SPA HTML for missing static asset files (e.g. .js, .css, .png)
      if (relPath && path.extname(relPath)) {
        sendJson(res, 404, {
          ok: false,
          error: 'Not Found',
          message: 'Static asset not found',
        });
        return;
      }
      streamStaticFile(req, res, indexFile.filePath, indexFile.stat, {
        'Cache-Control': 'no-cache',
      });
      return;
    }

    // WEB_DIR has no built SPA yet — return clean status JSON
    const latest = selectLatestMetaStmt.get();
    sendJson(res, 200, {
      ok: true,
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      hasWeb: false,
      revision: latest ? Number(latest.revision) : 0,
      message:
        'openRunner Hub is running. Export the Expo web build into WEB_DIR to serve the web app here.',
      endpoints: {
        health: '/health',
        syncStatus: '/api/sync/status',
        syncSnapshot: '/api/sync/snapshot',
        syncHistory: '/api/sync/history',
        syncTrackpointHashes: '/api/sync/trackpoints/hashes',
        syncTrackpointUpload: '/api/sync/trackpoints/upload',
        syncTrackpointFetch: '/api/sync/trackpoints/fetch',
        llmProxy: '/v1/*',
        geminiProxy: '/gemini/*',
        downloads: '/downloads/',
      },
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...CORS_HEADERS,
          'Access-Control-Max-Age': '86400',
        });
        res.end();
        return;
      }

      const { rawPath, rawSearch } = splitRawUrl(req.url);
      const inspected = inspectRawPath(rawPath);
      if (!inspected.ok) {
        sendJson(res, inspected.status, {
          ok: false,
          error: inspected.status === 400 ? 'Bad Request' : 'Forbidden',
          message: inspected.reason,
        });
        return;
      }

      const { decodedPath } = inspected;

      if (decodedPath === '/health') {
        handleHealth(req, res);
        return;
      }

      if (decodedPath === '/api/sync/status') {
        handleSyncStatus(req, res);
        return;
      }

      if (decodedPath === '/api/sync/snapshot') {
        await handleSyncSnapshot(req, res, rawSearch);
        return;
      }

      if (decodedPath === '/api/sync/history') {
        handleSyncHistory(req, res);
        return;
      }

      if (decodedPath === '/api/sync/trackpoints/hashes') {
        handleSyncTrackpointHashes(req, res, rawSearch);
        return;
      }

      if (decodedPath === '/api/sync/trackpoints/upload') {
        await handleSyncTrackpointUpload(req, res);
        return;
      }

      if (decodedPath === '/api/sync/trackpoints/fetch') {
        await handleSyncTrackpointFetch(req, res);
        return;
      }

      if (decodedPath.startsWith('/api/')) {
        sendJson(res, 404, {
          ok: false,
          error: 'Not Found',
          message: 'Unknown API endpoint',
        });
        return;
      }

      if (decodedPath === '/v1' || decodedPath.startsWith('/v1/')) {
        handleLlmProxy(req, res, decodedPath, rawSearch);
        return;
      }

      if (decodedPath === '/gemini' || decodedPath.startsWith('/gemini/')) {
        handleGeminiProxy(req, res, decodedPath, rawSearch);
        return;
      }

      if (decodedPath === '/downloads' || decodedPath.startsWith('/downloads/')) {
        await handleDownloads(req, res, decodedPath);
        return;
      }

      handleWebStatic(req, res, decodedPath);
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: 'Internal Server Error',
          message: err instanceof Error ? err.message : 'Unexpected error',
        });
      } else if (!res.writableEnded) {
        res.destroy();
      }
    }
  });

  let dbClosed = false;
  const closeDb = () => {
    if (dbClosed) return;
    dbClosed = true;
    try {
      db.close();
    } catch {
      // Ignore already-closed database errors
    }
  };

  server.requestTimeout = Math.max(config.llmTimeoutMs + 30_000, 330_000);
  server.on('close', closeDb);

  function listen(listenPort = config.port, listenHost = config.host) {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : listenPort;
        const boundHost = typeof addr === 'object' && addr ? addr.address : listenHost;
        const displayHost =
          boundHost === '0.0.0.0' || boundHost === '::' ? '127.0.0.1' : boundHost;
        resolve({
          host: boundHost,
          port: boundPort,
          url: `http://${displayHost}:${boundPort}`,
        });
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(listenPort, listenHost);
    });
  }

  function close() {
    return new Promise((resolve, reject) => {
      if (!server.listening) {
        closeDb();
        resolve();
        return;
      }
      server.closeIdleConnections?.();
      server.close((err) => {
        closeDb();
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  return {
    server,
    db,
    dbPath,
    config,
    listen,
    close,
  };
}

function isExecutedDirectly() {
  if (!process.argv[1]) {
    return false;
  }
  return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
}

if (isExecutedDirectly()) {
  const hub = createOpenRunnerHubServer();
  hub
    .listen()
    .then(({ host, port }) => {
      console.log(
        `[${SERVICE_NAME}] listening on http://${host}:${port} (db=${hub.dbPath}, web=${hub.config.webDir}, downloads=${hub.config.downloadsDir})`,
      );
    })
    .catch((err) => {
      console.error(`[${SERVICE_NAME}] failed to start:`, err);
      process.exit(1);
    });

  const shutdown = (signal) => {
    console.log(`[${SERVICE_NAME}] received ${signal}, shutting down...`);
    hub
      .close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}
