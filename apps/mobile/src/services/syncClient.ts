import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { Locale } from '@openrunner/core';

export interface SyncConfig {
  serverUrl: string;
  token: string;
  lastSyncAt?: string;
  lastRevision?: number;
}

export interface SyncServerHealth {
  ok: boolean;
  latencyMs: number;
  message: string;
  service?: string;
  version?: string;
  revision?: number;
  hasSyncToken?: boolean;
  llmUpstreamConfigured?: boolean;
  hasWeb?: boolean;
  apkFiles?: string[];
  authChecked?: boolean;
  authOk?: boolean;
  statusCode?: number;
}

export interface SyncPushResult {
  ok: true;
  revision: number;
  updatedAt: string;
  sizeBytes: number;
  sha256: string;
}

export interface SyncPullResult {
  ok: true;
  snapshotJson: string;
  revision: number;
  updatedAt?: string;
  sha256?: string;
  sizeBytes: number;
}

interface StoredSyncMeta {
  serverUrl: string;
  lastSyncAt?: string;
  lastRevision?: number;
}

const SECURE_META_KEY = 'openrunner.sync.meta_v1';
const SECURE_TOKEN_KEY = 'openrunner.sync.token_v1';
const WEB_META_KEY = 'openrunner_sync_meta_v1';
const WEB_TOKEN_KEY = 'openrunner_sync_token_v1';

const DEFAULT_HEALTH_TIMEOUT_MS = 10_000;
const DEFAULT_TRANSFER_TIMEOUT_MS = 45_000;

let memoryConfigCache: SyncConfig | null = null;

function isPrivateOrLocalHost(host: string): boolean {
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

  // Strip trailing slashes and accidental /health or /api/sync/* suffixes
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
      try {
        if (value) {
          globalThis.localStorage.setItem(webKey, value);
        } else {
          globalThis.localStorage.removeItem(webKey);
        }
      } catch {
        // Fallback to in-memory cache
      }
    }
    return;
  }

  try {
    if (value) {
      await SecureStore.setItemAsync(secureKey, value, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      });
    } else {
      await SecureStore.deleteItemAsync(secureKey);
    }
  } catch {
    // Fallback to in-memory cache on unsupported simulators
  }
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
  if (rawMeta) {
    try {
      const parsed = JSON.parse(rawMeta) as Partial<StoredSyncMeta>;
      meta = {
        serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '',
        lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : undefined,
        lastRevision:
          typeof parsed.lastRevision === 'number' && Number.isFinite(parsed.lastRevision)
            ? parsed.lastRevision
            : undefined,
      };
    } catch {
      meta = { serverUrl: '' };
    }
  }

  const config: SyncConfig = {
    serverUrl: meta.serverUrl,
    token: rawToken?.trim() ?? '',
    lastSyncAt: meta.lastSyncAt,
    lastRevision: meta.lastRevision,
  };
  memoryConfigCache = config;
  return { ...config };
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

  const next: SyncConfig = {
    serverUrl: nextUrl,
    token: nextToken,
    lastSyncAt: patch.lastSyncAt !== undefined ? patch.lastSyncAt : existing.lastSyncAt,
    lastRevision:
      patch.lastRevision !== undefined ? patch.lastRevision : existing.lastRevision,
  };

  memoryConfigCache = next;

  const metaPayload: StoredSyncMeta = {
    serverUrl: next.serverUrl,
    ...(next.lastSyncAt ? { lastSyncAt: next.lastSyncAt } : {}),
    ...(next.lastRevision !== undefined ? { lastRevision: next.lastRevision } : {}),
  };

  await Promise.all([
    writeStorageValue(SECURE_META_KEY, WEB_META_KEY, JSON.stringify(metaPayload)),
    writeStorageValue(SECURE_TOKEN_KEY, WEB_TOKEN_KEY, next.token),
  ]);

  return { ...next };
}

async function resolveEffectiveConfig(
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
): Promise<{ baseUrl: string; token: string }> {
  const stored = await getSyncConfig();
  const rawUrl = overrideConfig?.serverUrl ?? stored.serverUrl;
  const token = (overrideConfig?.token ?? stored.token).trim();

  if (!rawUrl.trim()) {
    throw new Error('Configure a Self-Hosted Sync Server URL first.');
  }
  const baseUrl = normalizeSyncServerUrl(rawUrl);
  return { baseUrl, token };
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

    // Verify sync token against /api/sync/status when server enforces auth or client provided a token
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
          revision: payload.revision,
          hasSyncToken: payload.hasSyncToken,
          llmUpstreamConfigured: payload.llmUpstreamConfigured,
          hasWeb: payload.hasWeb,
          apkFiles: payload.apkFiles,
          authChecked: true,
          authOk: false,
          statusCode: 401,
          message: isZh
            ? '服务器已连通，但访问令牌 (Bearer Token) 校验未通过 (401)。'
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
): Promise<SyncPushResult> {
  const isZh = locale === 'zh-CN';
  const { baseUrl, token } = await resolveEffectiveConfig(overrideConfig);
  const trimmed = jsonBackup.trim();
  if (!trimmed) {
    throw new Error(isZh ? '备份数据为空。' : 'Backup JSON payload is empty.');
  }

  const res = await fetchWithTimeout(
    `${baseUrl}/api/sync/snapshot`,
    {
      method: 'PUT',
      headers: buildAuthHeaders(token, {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
        'X-OpenRunner-Device': `openrunner-${Platform.OS}`,
      }),
      body: trimmed,
    },
    DEFAULT_TRANSFER_TIMEOUT_MS,
  );

  if (res.status === 401) {
    throw new Error(
      isZh
        ? '鉴权失败 (401)：请检查访问令牌 (Bearer Token)。'
        : 'Unauthorized (401): check your Sync Bearer Token.',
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
  const revision = typeof json.revision === 'number' ? json.revision : 1;
  const updatedAt = typeof json.updatedAt === 'string' ? json.updatedAt : new Date().toISOString();
  const sizeBytes = typeof json.sizeBytes === 'number' ? json.sizeBytes : trimmed.length;
  const sha256 = typeof json.sha256 === 'string' ? json.sha256 : '';

  await saveSyncConfig({
    serverUrl: baseUrl,
    token,
    lastSyncAt: updatedAt,
    lastRevision: revision,
  });

  return {
    ok: true,
    revision,
    updatedAt,
    sizeBytes,
    sha256,
  };
}

export async function pullSyncSnapshot(
  overrideConfig?: Pick<SyncConfig, 'serverUrl' | 'token'>,
  locale: Locale = 'en',
): Promise<SyncPullResult> {
  const isZh = locale === 'zh-CN';
  const { baseUrl, token } = await resolveEffectiveConfig(overrideConfig);

  const res = await fetchWithTimeout(
    `${baseUrl}/api/sync/snapshot`,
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
        ? '鉴权失败 (401)：请检查访问令牌 (Bearer Token)。'
        : 'Unauthorized (401): check your Sync Bearer Token.',
    );
  }
  if (res.status === 404) {
    throw new Error(
      isZh
        ? '云端尚无同步备份，请先从任意设备推送一次备份。'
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

  // Verify JSON parses cleanly before touching local SQLite
  try {
    JSON.parse(snapshotJson);
  } catch {
    throw new Error(isZh ? '服务端返回的 JSON 快照格式损坏。' : 'Server returned malformed JSON snapshot data.');
  }

  const revHeader = res.headers.get('X-OpenRunner-Revision');
  const parsedRev = revHeader ? Number.parseInt(revHeader, 10) : NaN;
  const revision = Number.isFinite(parsedRev) && parsedRev > 0 ? parsedRev : 0;
  const updatedAt = res.headers.get('X-OpenRunner-Updated-At') ?? undefined;
  const sha256 = res.headers.get('X-OpenRunner-Sha256') ?? undefined;

  await saveSyncConfig({
    serverUrl: baseUrl,
    token,
    lastSyncAt: new Date().toISOString(),
    ...(revision > 0 ? { lastRevision: revision } : {}),
  });

  return {
    ok: true,
    snapshotJson,
    revision,
    updatedAt,
    sha256,
    sizeBytes: snapshotJson.length,
  };
}
