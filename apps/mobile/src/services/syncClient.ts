import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { computeTrackpointsHash, sha256Hex, type Locale, type TrackPoint } from '@openrunner/core';

export interface SyncConfig {
  serverUrl: string;
  token: string;
  autoSyncEnabled: boolean;
  deviceId: string;
  lastSyncAt?: string;
  lastRevision?: number;
  lastSyncedSha256?: string;
  lastSyncedServerUrl?: string;
  lastSyncedNativeMutationGen?: number;
  pendingPush?: boolean;
}

export interface SyncServerHealth {
  ok: boolean;
  latencyMs: number;
  message: string;
  service?: string;
  version?: string;
  syncProtocolVersion?: number;
  revision?: number;
  hasSyncToken?: boolean;
  llmUpstreamConfigured?: boolean;
  hasWeb?: boolean;
  apkFiles?: string[];
  authChecked?: boolean;
  authOk?: boolean;
  statusCode?: number;
}

export interface SyncStatusResponse {
  revision: number;
  updatedAt: string | null;
  sizeBytes: number;
  sha256: string | null;
  deviceId: string | null;
}

export interface SyncHistoryEntry {
  revision: number;
  updatedAt: string | null;
  sizeBytes: number;
  sha256: string | null;
  deviceId: string | null;
}

export interface SyncPushResult {
  ok: true;
  revision: number;
  updatedAt: string;
  sizeBytes: number;
  sha256: string;
  unchanged?: boolean;
}

export interface SyncPullResult {
  ok: true;
  snapshotJson: string;
  revision: number;
  updatedAt?: string;
  sha256?: string;
  sizeBytes: number;
}

export interface PushSyncOptions {
  expectedRevision?: number;
  force?: boolean;
  allowEmpty?: boolean;
}

export interface PullSyncOptions {
  revision?: number;
  slim?: boolean;
  persistMeta?: boolean;
}

export interface TrackpointBlobUploadEntry {
  hash: string;
  activityId?: string;
  points: TrackPoint[];
}

export interface TrackpointBlobUploadResult {
  ok: true;
  stored: number;
  totalRequested: number;
}

export interface TrackpointBlobFetchResult {
  ok: true;
  blobs: Record<string, TrackPoint[]>;
  missingHashes: string[];
}

export class SyncPayloadTooLargeError extends Error {
  public readonly statusCode = 413;

  constructor(message: string) {
    super(message);
    this.name = 'SyncPayloadTooLargeError';
  }
}

export const MAX_TRACKPOINT_UPLOAD_BATCH_BYTES = 1.5 * 1024 * 1024;
export const MAX_TRACKPOINT_UPLOAD_BATCH_BLOBS = 16;
export const MAX_TRACKPOINT_FETCH_BATCH_HASHES = 32;

function estimateUtf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function verifyFetchedTrackpointBlob(
  hash: string,
  points: unknown,
  isZh: boolean,
): TrackPoint[] {
  if (!Array.isArray(points) || points.length === 0) {
    throw new Error(
      isZh
        ? `轨迹数据块完整性校验失败：${hash} 为空或格式无效。`
        : `Trackpoint blob integrity check failed: "${hash}" is empty or invalid.`,
    );
  }
  let computed: string | undefined;
  try {
    computed = computeTrackpointsHash(points as TrackPoint[]);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      isZh
        ? `轨迹数据块完整性校验失败：${hash} 含非法点 (${detail})。`
        : `Trackpoint blob integrity check failed for "${hash}": malformed point (${detail}).`,
    );
  }
  if (!computed || computed !== hash) {
    throw new Error(
      isZh
        ? `轨迹数据块哈希不匹配：期望 ${hash}，实际 ${computed ?? 'undefined'}。`
        : `Trackpoint blob hash mismatch: expected "${hash}", got "${computed ?? 'undefined'}".`,
    );
  }
  return points as TrackPoint[];
}

export class SyncMissingBlobsError extends Error {
  public readonly missingHashes: string[];

  constructor(message: string, missingHashes: string[]) {
    super(message);
    this.name = 'SyncMissingBlobsError';
    this.missingHashes = missingHashes;
  }
}

export class SyncConflictError extends Error {
  public readonly currentRevision: number;
  public readonly remoteUpdatedAt?: string | null;
  public readonly remoteSha256?: string | null;

  constructor(
    message: string,
    params: { currentRevision: number; remoteUpdatedAt?: string | null; remoteSha256?: string | null },
  ) {
    super(message);
    this.name = 'SyncConflictError';
    this.currentRevision = params.currentRevision;
    this.remoteUpdatedAt = params.remoteUpdatedAt;
    this.remoteSha256 = params.remoteSha256;
  }
}

export class SyncEmptyWipeError extends Error {
  public readonly currentRevision: number;

  constructor(message: string, currentRevision: number) {
    super(message);
    this.name = 'SyncEmptyWipeError';
    this.currentRevision = currentRevision;
  }
}

interface StoredSyncMeta {
  serverUrl: string;
  autoSyncEnabled?: boolean;
  deviceId?: string;
  lastSyncAt?: string;
  lastRevision?: number;
  lastSyncedSha256?: string;
  lastSyncedServerUrl?: string;
  lastSyncedNativeMutationGen?: number;
  pendingPush?: boolean;
}

const SECURE_META_KEY = 'openrunner.sync.meta_v1';
const SECURE_TOKEN_KEY = 'openrunner.sync.token_v1';
const WEB_META_KEY = 'openrunner_sync_meta_v1';
const WEB_TOKEN_KEY = 'openrunner_sync_token_v1';

const DEFAULT_HEALTH_TIMEOUT_MS = 10_000;
const DEFAULT_TRANSFER_TIMEOUT_MS = 45_000;

let memoryConfigCache: SyncConfig | null = null;

function generateDeviceId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const stamp = Date.now().toString(36).slice(-4);
  return `${Platform.OS}-${rand}${stamp}`;
}

export function isPrivateOrLocalHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.lan') ||
    lower.endsWith('.home.arpa') ||
    lower.endsWith('.ts.net')
  ) {
    return true;
  }
  if (/^10\.\d+\.\d+\.\d+$/.test(lower)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(lower)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(lower)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\.\d+\.\d+$/.test(lower)) return true;
  return false;
}

export function isInsecurePublicHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const normalized = normalizeSyncServerUrl(trimmed);
    const parsed = new URL(normalized);
    return parsed.protocol === 'http:' && !isPrivateOrLocalHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function normalizeSyncServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    const bareHost = candidate.split('/')[0]?.split(':')[0] ?? '';
    const scheme = isPrivateOrLocalHost(bareHost) ? 'http://' : 'https://';
    candidate = `${scheme}${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid sync server URL: "${trimmed}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Sync server URL must use http:// or https://');
  }

  let cleanPath = parsed.pathname.replace(/\/+$/, '');
  cleanPath = cleanPath
    .replace(/\/api\/sync(?:\/(?:snapshot|status|history))?$/i, '')
    .replace(/\/health$/i, '');

  return `${parsed.origin}${cleanPath}`;
}

async function readStorageValue(secureKey: string, webKey: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        return globalThis.localStorage.getItem(webKey);
      } catch {
        return null;
      }
    }
    return null;
  }

  try {
    return await SecureStore.getItemAsync(secureKey);
  } catch {
    return null;
  }
}

async function writeStorageValue(
  secureKey: string,
  webKey: string,
  value: string,
): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      if (value) {
        globalThis.localStorage.setItem(webKey, value);
      } else {
        globalThis.localStorage.removeItem(webKey);
      }
      return;
    }
    throw new Error(`localStorage is unavailable; failed to persist ${webKey}`);
  }

  if (value) {
    await SecureStore.setItemAsync(secureKey, value, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  } else {
    await SecureStore.deleteItemAsync(secureKey);
  }
}

async function persistConfig(next: SyncConfig): Promise<SyncConfig> {
  const metaPayload: StoredSyncMeta = {
    serverUrl: next.serverUrl,
    autoSyncEnabled: next.autoSyncEnabled,
    deviceId: next.deviceId,
    ...(next.lastSyncAt ? { lastSyncAt: next.lastSyncAt } : {}),
    ...(next.lastRevision !== undefined ? { lastRevision: next.lastRevision } : {}),
    ...(next.lastSyncedSha256 ? { lastSyncedSha256: next.lastSyncedSha256 } : {}),
    ...(next.lastSyncedServerUrl ? { lastSyncedServerUrl: next.lastSyncedServerUrl } : {}),
    ...(next.lastSyncedNativeMutationGen !== undefined
      ? { lastSyncedNativeMutationGen: next.lastSyncedNativeMutationGen }
      : {}),
    ...(next.pendingPush !== undefined ? { pendingPush: next.pendingPush } : {}),
  };

  await Promise.all([
    writeStorageValue(SECURE_META_KEY, WEB_META_KEY, JSON.stringify(metaPayload)),
    writeStorageValue(SECURE_TOKEN_KEY, WEB_TOKEN_KEY, next.token),
  ]);

  memoryConfigCache = next;
  return { ...next };
}

export async function getSyncConfig(): Promise<SyncConfig> {
  if (memoryConfigCache) {
    return { ...memoryConfigCache };
  }

  const [rawMeta, rawToken] = await Promise.all([
    readStorageValue(SECURE_META_KEY, WEB_META_KEY),
    readStorageValue(SECURE_TOKEN_KEY, WEB_TOKEN_KEY),
  ]);

  let meta: StoredSyncMeta = { serverUrl: '' };
  let generatedDevice = false;
  if (rawMeta) {
    try {
      const parsed = JSON.parse(rawMeta) as Partial<StoredSyncMeta>;
      meta = {
        serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '',
        autoSyncEnabled: typeof parsed.autoSyncEnabled === 'boolean' ? parsed.autoSyncEnabled : true,
        deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId.trim() ? parsed.deviceId : undefined,
        lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : undefined,
        lastRevision:
          typeof parsed.lastRevision === 'number' && Number.isFinite(parsed.lastRevision)
            ? parsed.lastRevision
            : undefined,
        lastSyncedSha256:
          typeof parsed.lastSyncedSha256 === 'string' ? parsed.lastSyncedSha256 : undefined,
        lastSyncedServerUrl:
          typeof parsed.lastSyncedServerUrl === 'string' && parsed.lastSyncedServerUrl.trim()
            ? parsed.lastSyncedServerUrl.trim()
            : undefined,
        lastSyncedNativeMutationGen:
          typeof parsed.lastSyncedNativeMutationGen === 'number' &&
          Number.isFinite(parsed.lastSyncedNativeMutationGen) &&
          parsed.lastSyncedNativeMutationGen >= 0
            ? Math.floor(parsed.lastSyncedNativeMutationGen)
            : undefined,
        pendingPush: typeof parsed.pendingPush === 'boolean' ? parsed.pendingPush : false,
      };
    } catch {
      meta = { serverUrl: '' };
    }
  }

  if (!meta.deviceId) {
    meta.deviceId = generateDeviceId();
    generatedDevice = true;
  }

  const config: SyncConfig = {
    serverUrl: meta.serverUrl,
    token: rawToken?.trim() ?? '',
    autoSyncEnabled: meta.autoSyncEnabled ?? true,
    deviceId: meta.deviceId,
    lastSyncAt: meta.lastSyncAt,
    lastRevision: meta.lastRevision,
    lastSyncedSha256: meta.lastSyncedSha256,
    lastSyncedServerUrl: meta.lastSyncedServerUrl,
    lastSyncedNativeMutationGen: meta.lastSyncedNativeMutationGen,
    pendingPush: meta.pendingPush ?? false,
  };
  memoryConfigCache = config;

  if (generatedDevice && rawMeta) {
    void persistConfig(config).catch(() => {
      // Best-effort device ID backfill on initial read
    });
  }
  return { ...config };
}

function safeNormalizeSyncEndpoint(rawUrl?: string): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return '';
  try {
    return normalizeSyncServerUrl(trimmed);
  } catch {
    return trimmed;
  }
}

export async function saveSyncConfig(patch: Partial<SyncConfig>): Promise<SyncConfig> {
  const existing = await getSyncConfig();
  const nextUrl =
    patch.serverUrl !== undefined
      ? patch.serverUrl.trim()
        ? normalizeSyncServerUrl(patch.serverUrl)
        : ''
      : existing.serverUrl;
  const nextToken = patch.token !== undefined ? patch.token.trim() : existing.token;

  const prevSyncedEndpoint = safeNormalizeSyncEndpoint(
    existing.lastSyncedServerUrl ?? existing.serverUrl,
  );
  const nextEndpoint = safeNormalizeSyncEndpoint(nextUrl);
  const patchSyncedEndpoint =
    patch.lastSyncedServerUrl !== undefined
      ? safeNormalizeSyncEndpoint(patch.lastSyncedServerUrl)
      : undefined;
  const endpointChanged =
    patch.serverUrl !== undefined &&
    Boolean(prevSyncedEndpoint || nextEndpoint) &&
    nextEndpoint !== prevSyncedEndpoint;
  const hasMatchingPatchSyncedEndpoint =
    patchSyncedEndpoint !== undefined &&
    patchSyncedEndpoint.length > 0 &&
    patchSyncedEndpoint === nextEndpoint;

  const hasOwn = (key: keyof SyncConfig) => Object.prototype.hasOwnProperty.call(patch, key);

  const shouldResetEndpointMeta = endpointChanged && !hasMatchingPatchSyncedEndpoint;

  const next: SyncConfig = {
    serverUrl: nextUrl,
    token: nextToken,
    autoSyncEnabled:
      patch.autoSyncEnabled !== undefined ? patch.autoSyncEnabled : existing.autoSyncEnabled,
    deviceId: patch.deviceId?.trim() || existing.deviceId || generateDeviceId(),
    lastSyncAt: shouldResetEndpointMeta
      ? undefined
      : hasOwn('lastSyncAt')
        ? patch.lastSyncAt
        : existing.lastSyncAt,
    lastRevision: shouldResetEndpointMeta
      ? undefined
      : hasOwn('lastRevision')
        ? patch.lastRevision
        : existing.lastRevision,
    lastSyncedSha256: shouldResetEndpointMeta
      ? undefined
      : hasOwn('lastSyncedSha256')
        ? patch.lastSyncedSha256
        : existing.lastSyncedSha256,
    lastSyncedServerUrl: shouldResetEndpointMeta
      ? undefined
      : hasOwn('lastSyncedServerUrl')
        ? patch.lastSyncedServerUrl
        : existing.lastSyncedServerUrl,
    lastSyncedNativeMutationGen: shouldResetEndpointMeta
      ? undefined
      : hasOwn('lastSyncedNativeMutationGen')
        ? patch.lastSyncedNativeMutationGen
        : existing.lastSyncedNativeMutationGen,
    pendingPush:
      patch.pendingPush !== undefined ? patch.pendingPush : existing.pendingPush,
  };

  return persistConfig(next);
}

async function resolveEffectiveConfig(
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
): Promise<{ baseUrl: string; token: string; deviceId: string }> {
  const stored = await getSyncConfig();
  const rawUrl = overrideConfig?.serverUrl ?? stored.serverUrl;
  const token = (overrideConfig?.token ?? stored.token).trim();

  if (!rawUrl.trim()) {
    throw new Error('Configure a Self-Hosted Sync Server URL first.');
  }
  const baseUrl = normalizeSyncServerUrl(rawUrl);
  return { baseUrl, token, deviceId: stored.deviceId };
}

function buildAuthHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function readErrorSummary(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { message?: string; error?: string };
      return parsed.message || parsed.error || `HTTP ${res.status}`;
    } catch {
      return text.slice(0, 180);
    }
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function getSyncStatus(
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
  locale: Locale = 'en',
): Promise<SyncStatusResponse> {
  const isZh = locale === 'zh-CN';
  const { baseUrl, token } = await resolveEffectiveConfig(overrideConfig);
  const res = await fetchWithTimeout(
    `${baseUrl}/api/sync/status`,
    {
      method: 'GET',
      headers: buildAuthHeaders(token, { Accept: 'application/json' }),
    },
    DEFAULT_HEALTH_TIMEOUT_MS,
  );
  if (res.status === 401) {
    throw new Error(
      isZh
        ? '鉴权失败 (401)：请检查访问令牌。'
        : 'Unauthorized (401): check your Bearer Token.',
    );
  }
  if (!res.ok) {
    const detail = await readErrorSummary(res);
    throw new Error(isZh ? `状态检查失败 (${res.status})：${detail}` : detail);
  }
  const json = (await res.json()) as Partial<SyncStatusResponse>;
  return {
    revision: typeof json.revision === 'number' ? json.revision : 0,
    updatedAt: typeof json.updatedAt === 'string' ? json.updatedAt : null,
    sizeBytes: typeof json.sizeBytes === 'number' ? json.sizeBytes : 0,
    sha256: typeof json.sha256 === 'string' ? json.sha256 : null,
    deviceId: typeof json.deviceId === 'string' ? json.deviceId : null,
  };
}

export async function getSyncHistory(
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
  locale: Locale = 'en',
): Promise<SyncHistoryEntry[]> {
  const isZh = locale === 'zh-CN';
  const { baseUrl, token } = await resolveEffectiveConfig(overrideConfig);
  const res = await fetchWithTimeout(
    `${baseUrl}/api/sync/history`,
    {
      method: 'GET',
      headers: buildAuthHeaders(token, { Accept: 'application/json' }),
    },
    DEFAULT_HEALTH_TIMEOUT_MS,
  );
  if (res.status === 401) {
    throw new Error(
      isZh
        ? '鉴权失败 (401)：请检查访问令牌。'
        : 'Unauthorized (401): check your Bearer Token.',
    );
  }
  if (!res.ok) {
    const detail = await readErrorSummary(res);
    throw new Error(isZh ? `拉取历史失败 (${res.status})：${detail}` : detail);
  }
  const json = (await res.json()) as { revisions?: SyncHistoryEntry[] };
  return Array.isArray(json.revisions) ? json.revisions : [];
}

export async function checkSyncServerHealth(
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
  locale: Locale = 'en',
): Promise<SyncServerHealth> {
  const isZh = locale === 'zh-CN';
  const startedAt = Date.now();
  let baseUrl: string;
  let token: string;
  try {
    const resolved = await resolveEffectiveConfig(overrideConfig);
    baseUrl = resolved.baseUrl;
    token = resolved.token;
  } catch (err) {
    return {
      ok: false,
      latencyMs: 0,
      message: isZh
        ? '请先填写自托管同步服务器地址。'
        : err instanceof Error
          ? err.message
          : String(err),
    };
  }

  try {
    const healthRes = await fetchWithTimeout(
      `${baseUrl}/health`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      DEFAULT_HEALTH_TIMEOUT_MS,
    );
    const latencyMs = Math.max(1, Date.now() - startedAt);

    if (!healthRes.ok) {
      const detail = await readErrorSummary(healthRes);
      return {
        ok: false,
        latencyMs,
        statusCode: healthRes.status,
        message: isZh
          ? `健康检查失败 (${healthRes.status})：${detail}`
          : `Health check failed (${healthRes.status}): ${detail}`,
      };
    }

    const payload = (await healthRes.json()) as {
      ok?: boolean;
      service?: string;
      version?: string;
      syncProtocolVersion?: number;
      revision?: number;
      hasSyncToken?: boolean;
      llmUpstreamConfigured?: boolean;
      hasWeb?: boolean;
      apkFiles?: string[];
    };

    if (!payload || payload.ok !== true) {
      return {
        ok: false,
        latencyMs,
        statusCode: healthRes.status,
        message: isZh
          ? '服务器有响应，但不是有效的 openRunner 同步中心。'
          : 'Endpoint responded but is not a valid openRunner Sync Hub.',
      };
    }

    let authChecked = false;
    let authOk = true;
    let statusRevision = payload.revision;
    if (payload.hasSyncToken || token) {
      authChecked = true;
      const statusRes = await fetchWithTimeout(
        `${baseUrl}/api/sync/status`,
        {
          method: 'GET',
          headers: buildAuthHeaders(token, { Accept: 'application/json' }),
        },
        DEFAULT_HEALTH_TIMEOUT_MS,
      );
      if (statusRes.status === 401) {
        authOk = false;
        return {
          ok: false,
          latencyMs: Math.max(1, Date.now() - startedAt),
          service: payload.service,
          version: payload.version,
          syncProtocolVersion:
            typeof payload.syncProtocolVersion === 'number' ? payload.syncProtocolVersion : 1,
          revision: payload.revision,
          hasSyncToken: payload.hasSyncToken,
          llmUpstreamConfigured: payload.llmUpstreamConfigured,
          hasWeb: payload.hasWeb,
          apkFiles: payload.apkFiles,
          authChecked: true,
          authOk: false,
          statusCode: 401,
          message: isZh
            ? '服务器已连通，但访问令牌校验未通过 (401)。'
            : 'Server reachable, but Bearer Token was rejected (401 Unauthorized).',
        };
      }
      if (statusRes.ok) {
        const statusJson = (await statusRes.json()) as { revision?: number };
        if (typeof statusJson.revision === 'number') {
          statusRevision = statusJson.revision;
        }
      }
    }

    const totalMs = Math.max(1, Date.now() - startedAt);
    const serviceLabel = payload.service ?? 'openrunner-hub';
    const verLabel = payload.version ? ` v${payload.version}` : '';
    const revLabel =
      typeof statusRevision === 'number' && statusRevision > 0
        ? isZh
          ? ` · 版本 #${statusRevision}`
          : ` · Rev #${statusRevision}`
        : isZh
          ? ' · 尚无备份'
          : ' · No backup yet';

    return {
      ok: true,
      latencyMs: totalMs,
      service: payload.service,
      version: payload.version,
      syncProtocolVersion:
        typeof payload.syncProtocolVersion === 'number' ? payload.syncProtocolVersion : 1,
      revision: statusRevision,
      hasSyncToken: payload.hasSyncToken,
      llmUpstreamConfigured: payload.llmUpstreamConfigured,
      hasWeb: payload.hasWeb,
      apkFiles: payload.apkFiles,
      authChecked,
      authOk,
      statusCode: 200,
      message: `${serviceLabel}${verLabel} (${totalMs}ms)${revLabel}`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.max(1, Date.now() - startedAt),
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function pushSyncSnapshot(
  jsonBackup: string,
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
  locale: Locale = 'en',
  options: PushSyncOptions = {},
): Promise<SyncPushResult> {
  const isZh = locale === 'zh-CN';
  const { baseUrl, token, deviceId } = await resolveEffectiveConfig(overrideConfig);
  const trimmed = jsonBackup.trim();
  if (!trimmed) {
    throw new Error(isZh ? '备份数据为空。' : 'Backup payload is empty.');
  }

  const localSha = sha256Hex(trimmed);
  const extraHeaders: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    Accept: 'application/json',
    'X-OpenRunner-Device': deviceId,
  };
  if (options.force) {
    extraHeaders['X-OpenRunner-Force'] = '1';
  } else if (
    typeof options.expectedRevision === 'number' &&
    Number.isInteger(options.expectedRevision) &&
    options.expectedRevision >= 0
  ) {
    extraHeaders['X-OpenRunner-Expected-Revision'] = String(options.expectedRevision);
  }
  if (options.allowEmpty) {
    extraHeaders['X-OpenRunner-Allow-Empty'] = '1';
  }

  const res = await fetchWithTimeout(
    `${baseUrl}/api/sync/snapshot`,
    {
      method: 'PUT',
      headers: buildAuthHeaders(token, extraHeaders),
      body: trimmed,
    },
    DEFAULT_TRANSFER_TIMEOUT_MS,
  );

  if (res.status === 401) {
    throw new Error(
      isZh
        ? '鉴权失败 (401)：请检查访问令牌。'
        : 'Unauthorized (401): check your Sync Bearer Token.',
    );
  }
  if (res.status === 409) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      missingHashes?: unknown;
      currentRevision?: number;
      updatedAt?: string | null;
      sha256?: string | null;
    };
    if (body.error === 'MissingTrackpointBlobs' && Array.isArray(body.missingHashes)) {
      const missingHashes = body.missingHashes.filter(
        (h): h is string => typeof h === 'string' && h.length > 0,
      );
      throw new SyncMissingBlobsError(
        isZh
          ? `云端缺少 ${missingHashes.length} 个轨迹数据块。`
          : `Server is missing ${missingHashes.length} trackpoint blob(s).`,
        missingHashes,
      );
    }
    throw new SyncConflictError(
      isZh ? '云端已有更新版本，正在合并。' : 'Remote revision changed (409 Conflict).',
      {
        currentRevision: typeof body.currentRevision === 'number' ? body.currentRevision : 0,
        remoteUpdatedAt: body.updatedAt ?? null,
        remoteSha256: body.sha256 ?? null,
      },
    );
  }
  if (res.status === 422) {
    const body = (await res.json().catch(() => ({}))) as { currentRevision?: number };
    throw new SyncEmptyWipeError(
      isZh
        ? '已拦截：拒绝用空白数据覆盖云端现有记录。'
        : 'Blocked: refused to overwrite non-empty cloud snapshot with empty data.',
      typeof body.currentRevision === 'number' ? body.currentRevision : 0,
    );
  }
  if (res.status === 413) {
    throw new Error(
      isZh
        ? '备份体积超出服务端上限 (413)。'
        : 'Backup exceeds the server MAX_SNAPSHOT_BYTES limit (413).',
    );
  }
  if (!res.ok) {
    const detail = await readErrorSummary(res);
    throw new Error(
      isZh ? `推送失败 (${res.status})：${detail}` : `Push failed (${res.status}): ${detail}`,
    );
  }

  const json = (await res.json()) as Partial<SyncPushResult>;
  if (json.sha256 && json.sha256.toLowerCase() !== localSha.toLowerCase()) {
    throw new Error(
      isZh
        ? '传输校验失败：云端 SHA-256 与本地不一致。'
        : 'Integrity check failed: server SHA-256 mismatch.',
    );
  }

  const revision = typeof json.revision === 'number' ? json.revision : 1;
  const updatedAt = typeof json.updatedAt === 'string' ? json.updatedAt : new Date().toISOString();
  const sizeBytes = typeof json.sizeBytes === 'number' ? json.sizeBytes : trimmed.length;
  const sha256 = typeof json.sha256 === 'string' ? json.sha256 : localSha;
  const unchanged = Boolean(json.unchanged);

  await saveSyncConfig({
    serverUrl: baseUrl,
    token,
    lastSyncAt: updatedAt,
    lastRevision: revision,
    lastSyncedSha256: sha256,
    lastSyncedServerUrl: baseUrl,
    pendingPush: false,
  });

  return {
    ok: true,
    revision,
    updatedAt,
    sizeBytes,
    sha256,
    unchanged,
  };
}

export async function pullSyncSnapshot(
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
  locale: Locale = 'en',
  options: PullSyncOptions = {},
): Promise<SyncPullResult> {
  const isZh = locale === 'zh-CN';
  const { baseUrl, token } = await resolveEffectiveConfig(overrideConfig);

  const params = new URLSearchParams();
  if (typeof options.revision === 'number' && Number.isInteger(options.revision) && options.revision > 0) {
    params.set('revision', String(options.revision));
  }
  if (options.slim) {
    params.set('slim', '1');
  }
  const qs = params.toString();
  const query = qs ? `?${qs}` : '';

  const res = await fetchWithTimeout(
    `${baseUrl}/api/sync/snapshot${query}`,
    {
      method: 'GET',
      headers: buildAuthHeaders(token, {
        Accept: 'application/json',
      }),
    },
    DEFAULT_TRANSFER_TIMEOUT_MS,
  );

  if (res.status === 401) {
    throw new Error(
      isZh
        ? '鉴权失败 (401)：请检查访问令牌。'
        : 'Unauthorized (401): check your Sync Bearer Token.',
    );
  }
  if (res.status === 404) {
    throw new Error(
      isZh
        ? '云端尚无同步备份，请先从任意设备推送一次。'
        : 'No sync snapshot stored on server yet. Push a backup first.',
    );
  }
  if (!res.ok) {
    const detail = await readErrorSummary(res);
    throw new Error(
      isZh ? `拉取失败 (${res.status})：${detail}` : `Pull failed (${res.status}): ${detail}`,
    );
  }

  const snapshotJson = await res.text();
  if (!snapshotJson.trim()) {
    throw new Error(isZh ? '服务端返回的备份内容为空。' : 'Server returned an empty snapshot payload.');
  }

  const shaHeader = res.headers.get('X-OpenRunner-Sha256');
  const computedSha = sha256Hex(snapshotJson.trim());
  if (shaHeader && computedSha.toLowerCase() !== shaHeader.toLowerCase()) {
    throw new Error(
      isZh
        ? '完整性校验失败：下载的数据哈希不一致，已中止恢复。'
        : 'Integrity check failed: SHA-256 mismatch on downloaded snapshot.',
    );
  }

  // Verify JSON parses cleanly & has expected openRunner structure before touching local SQLite
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(snapshotJson) as Record<string, unknown>;
  } catch {
    throw new Error(
      isZh ? '服务端返回的备份格式损坏。' : 'Server returned malformed snapshot data.',
    );
  }
  const inner = (parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed) as Record<
    string,
    unknown
  >;
  if (!inner || !inner.profile || !Array.isArray(inner.plans) || !Array.isArray(inner.activities)) {
    throw new Error(
      isZh
        ? '服务端返回的备份缺少核心字段，已中止恢复。'
        : 'Server snapshot is missing required fields.',
    );
  }

  const revHeader = res.headers.get('X-OpenRunner-Revision');
  const parsedRev = revHeader ? Number.parseInt(revHeader, 10) : NaN;
  const revision = Number.isFinite(parsedRev) && parsedRev > 0 ? parsedRev : 0;
  const updatedAt = res.headers.get('X-OpenRunner-Updated-At') ?? undefined;
  const sha256 = shaHeader ?? computedSha;

  if (!options.revision && options.persistMeta !== false) {
    await saveSyncConfig({
      serverUrl: baseUrl,
      token,
      lastSyncAt: new Date().toISOString(),
      ...(revision > 0 ? { lastRevision: revision } : {}),
      lastSyncedSha256: sha256,
      lastSyncedServerUrl: baseUrl,
      pendingPush: false,
    });
  }

  return {
    ok: true,
    snapshotJson,
    revision,
    updatedAt,
    sha256,
    sizeBytes: snapshotJson.length,
  };
}

/**
 * Probes `/health` to detect whether the configured hub supports Sync Protocol v2
 * (content-addressed trackpoint blobs & `?slim=1` snapshots). Falls back to `1`.
 */
export async function detectSyncProtocolVersion(
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
): Promise<number> {
  try {
    const { baseUrl } = await resolveEffectiveConfig(overrideConfig);
    const res = await fetchWithTimeout(
      `${baseUrl}/health`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      DEFAULT_HEALTH_TIMEOUT_MS,
    );
    if (!res.ok) return 1;
    const payload = (await res.json()) as { ok?: boolean; syncProtocolVersion?: number };
    if (payload?.ok === true && typeof payload.syncProtocolVersion === 'number') {
      return payload.syncProtocolVersion >= 2 ? payload.syncProtocolVersion : 1;
    }
    return 1;
  } catch {
    return 1;
  }
}

export async function fetchRemoteTrackpointHashes(
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
  locale: Locale = 'en',
): Promise<string[]> {
  const isZh = locale === 'zh-CN';
  const { baseUrl, token } = await resolveEffectiveConfig(overrideConfig);
  const collected = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < 20; page += 1) {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const res = await fetchWithTimeout(
      `${baseUrl}/api/sync/trackpoints/hashes${qs}`,
      {
        method: 'GET',
        headers: buildAuthHeaders(token, { Accept: 'application/json' }),
      },
      DEFAULT_HEALTH_TIMEOUT_MS,
    );
    if (res.status === 401) {
      throw new Error(
        isZh
          ? '鉴权失败 (401)：请检查访问令牌。'
          : 'Unauthorized (401): check your Sync Bearer Token.',
      );
    }
    if (!res.ok) {
      const detail = await readErrorSummary(res);
      throw new Error(
        isZh ? `拉取轨迹索引失败 (${res.status})：${detail}` : `Fetch hashes failed (${res.status}): ${detail}`,
      );
    }
    const json = (await res.json()) as { hashes?: unknown; nextCursor?: unknown };
    if (Array.isArray(json.hashes)) {
      for (const h of json.hashes) {
        if (typeof h === 'string' && h.length > 0) {
          collected.add(h);
        }
      }
    }
    const nextCursor =
      typeof json.nextCursor === 'string' && json.nextCursor.length > 0
        ? json.nextCursor
        : undefined;
    if (!nextCursor || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return Array.from(collected);
}

async function postTrackpointBlobBatch(
  batch: TrackpointBlobUploadEntry[],
  body: string,
  baseUrl: string,
  token: string,
  isZh: boolean,
): Promise<{ stored: number; totalRequested: number }> {
  const res = await fetchWithTimeout(
    `${baseUrl}/api/sync/trackpoints/upload`,
    {
      method: 'POST',
      headers: buildAuthHeaders(token, {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
      }),
      body,
    },
    DEFAULT_TRANSFER_TIMEOUT_MS,
  );
  if (res.status === 401) {
    throw new Error(
      isZh
        ? '鉴权失败 (401)：请检查访问令牌。'
        : 'Unauthorized (401): check your Sync Bearer Token.',
    );
  }
  if (res.status === 413) {
    throw new SyncPayloadTooLargeError(
      isZh
        ? '轨迹数据块超出服务端体积上限 (413)。'
        : 'Trackpoint blob batch exceeds server size limit (413).',
    );
  }
  if (!res.ok) {
    const detail = await readErrorSummary(res);
    throw new Error(
      isZh ? `上传轨迹块失败 (${res.status})：${detail}` : `Upload blobs failed (${res.status}): ${detail}`,
    );
  }
  const json = (await res.json()) as Partial<TrackpointBlobUploadResult>;
  return {
    stored: typeof json.stored === 'number' ? json.stored : 0,
    totalRequested: typeof json.totalRequested === 'number' ? json.totalRequested : batch.length,
  };
}

export async function uploadTrackpointBlobs(
  blobs: TrackpointBlobUploadEntry[],
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
  locale: Locale = 'en',
): Promise<TrackpointBlobUploadResult> {
  if (blobs.length === 0) {
    return { ok: true, stored: 0, totalRequested: 0 };
  }
  const isZh = locale === 'zh-CN';
  const { baseUrl, token } = await resolveEffectiveConfig(overrideConfig);

  // Deduplicate input by hash and pack into bounded byte/count batches.
  const uniqueBlobs: TrackpointBlobUploadEntry[] = [];
  const seenInputHashes = new Set<string>();
  for (const entry of blobs) {
    if (!entry.hash || seenInputHashes.has(entry.hash)) continue;
    seenInputHashes.add(entry.hash);
    uniqueBlobs.push(entry);
  }

  const queue: TrackpointBlobUploadEntry[][] = [];
  let currentBatch: TrackpointBlobUploadEntry[] = [];
  let currentBytes = 12; // '{"blobs":[]}'.length
  for (const entry of uniqueBlobs) {
    const entryBytes = estimateUtf8ByteLength(JSON.stringify(entry)) + 1;
    const singleRequestBytes = 12 + entryBytes;
    if (singleRequestBytes > MAX_TRACKPOINT_UPLOAD_BATCH_BYTES) {
      throw new SyncPayloadTooLargeError(
        isZh
          ? `单个轨迹数据块（${entry.hash}，${entry.points.length} 点，约 ${Math.round(singleRequestBytes / 1024)} KB）超出单批上传体积上限 (${Math.round(MAX_TRACKPOINT_UPLOAD_BATCH_BYTES / 1024)} KB)。`
          : `Single trackpoint blob "${entry.hash}" (${entry.points.length} pts, ~${Math.round(singleRequestBytes / 1024)} KB) exceeds the ${Math.round(MAX_TRACKPOINT_UPLOAD_BATCH_BYTES / 1024)} KB upload batch budget.`,
      );
    }
    if (
      currentBatch.length > 0 &&
      (currentBatch.length >= MAX_TRACKPOINT_UPLOAD_BATCH_BLOBS ||
        currentBytes + entryBytes > MAX_TRACKPOINT_UPLOAD_BATCH_BYTES)
    ) {
      queue.push(currentBatch);
      currentBatch = [];
      currentBytes = 12;
    }
    currentBatch.push(entry);
    currentBytes += entryBytes;
  }
  if (currentBatch.length > 0) {
    queue.push(currentBatch);
  }

  const uploadedHashes = new Set<string>();
  let totalStored = 0;
  let totalRequested = 0;

  while (queue.length > 0) {
    const rawBatch = queue.shift()!;
    const batch = rawBatch.filter((item) => !uploadedHashes.has(item.hash));
    if (batch.length === 0) continue;

    const body = JSON.stringify({ blobs: batch });
    try {
      const result = await postTrackpointBlobBatch(batch, body, baseUrl, token, isZh);
      for (const item of batch) {
        uploadedHashes.add(item.hash);
      }
      totalStored += result.stored;
      totalRequested += result.totalRequested;
    } catch (err) {
      if (err instanceof SyncPayloadTooLargeError) {
        if (batch.length <= 1) {
          const single = batch[0]!;
          const sizeBytes = estimateUtf8ByteLength(body);
          throw new SyncPayloadTooLargeError(
            isZh
              ? `单个轨迹数据块（${single.hash}，${single.points.length} 点，约 ${Math.round(sizeBytes / 1024)} KB）超出服务端体积上限 (413)。`
              : `Single trackpoint blob "${single.hash}" (${single.points.length} pts, ~${Math.round(sizeBytes / 1024)} KB) exceeds the server size limit (413).`,
          );
        }
        const mid = Math.ceil(batch.length / 2);
        const firstHalf = batch.slice(0, mid);
        const secondHalf = batch.slice(mid);
        queue.unshift(secondHalf);
        queue.unshift(firstHalf);
        continue;
      }
      throw err;
    }
  }

  return {
    ok: true,
    stored: totalStored,
    totalRequested,
  };
}

export async function fetchTrackpointBlobs(
  hashes: string[],
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
  locale: Locale = 'en',
): Promise<TrackpointBlobFetchResult> {
  if (hashes.length === 0) {
    return { ok: true, blobs: {}, missingHashes: [] };
  }
  const isZh = locale === 'zh-CN';
  const { baseUrl, token } = await resolveEffectiveConfig(overrideConfig);

  const uniqueHashes = Array.from(new Set(hashes.filter((h) => typeof h === 'string' && h.length > 0)));
  const mergedBlobs: Record<string, TrackPoint[]> = {};
  const missingSet = new Set<string>();

  const fetchChunkWithBisect = async (chunk: string[]): Promise<void> => {
    const res = await fetchWithTimeout(
      `${baseUrl}/api/sync/trackpoints/fetch`,
      {
        method: 'POST',
        headers: buildAuthHeaders(token, {
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
        }),
        body: JSON.stringify({ hashes: chunk }),
      },
      DEFAULT_TRANSFER_TIMEOUT_MS,
    );
    if (res.status === 401) {
      throw new Error(
        isZh
          ? '鉴权失败 (401)：请检查访问令牌。'
          : 'Unauthorized (401): check your Sync Bearer Token.',
      );
    }
    if (res.status === 413) {
      if (chunk.length <= 1) {
        const singleHash = chunk[0] ?? '';
        throw new SyncPayloadTooLargeError(
          isZh
            ? `单个轨迹数据块（${singleHash}）超出服务端拉取体积上限 (413)。`
            : `Single trackpoint blob "${singleHash}" exceeds server fetch size limit (413).`,
        );
      }
      const mid = Math.floor(chunk.length / 2);
      await fetchChunkWithBisect(chunk.slice(0, mid));
      await fetchChunkWithBisect(chunk.slice(mid));
      return;
    }
    if (!res.ok) {
      const detail = await readErrorSummary(res);
      throw new Error(
        isZh ? `拉取轨迹块失败 (${res.status})：${detail}` : `Fetch blobs failed (${res.status}): ${detail}`,
      );
    }
    const json = (await res.json()) as {
      blobs?: Record<string, unknown>;
      missingHashes?: unknown;
    };
    const chunkMissing = new Set<string>();
    if (Array.isArray(json.missingHashes)) {
      for (const h of json.missingHashes) {
        if (typeof h === 'string' && h.length > 0) {
          chunkMissing.add(h);
          missingSet.add(h);
        }
      }
    }
    const rawBlobs = json.blobs && typeof json.blobs === 'object' ? json.blobs : {};
    for (const [hash, rawPts] of Object.entries(rawBlobs)) {
      mergedBlobs[hash] = verifyFetchedTrackpointBlob(hash, rawPts, isZh);
    }
    for (const requestedHash of chunk) {
      if (!mergedBlobs[requestedHash] && !chunkMissing.has(requestedHash)) {
        missingSet.add(requestedHash);
      }
    }
  };

  for (let i = 0; i < uniqueHashes.length; i += MAX_TRACKPOINT_FETCH_BATCH_HASHES) {
    const chunk = uniqueHashes.slice(i, i + MAX_TRACKPOINT_FETCH_BATCH_HASHES);
    await fetchChunkWithBisect(chunk);
  }

  return {
    ok: true,
    blobs: mergedBlobs,
    missingHashes: Array.from(missingSet),
  };
}
