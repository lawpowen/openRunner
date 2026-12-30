import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  convertStravaStreamsToActivity,
  isStravaRunningActivity,
  planStravaPullBatch,
  type ActivityRecord,
  type AthleteProfile,
  type Locale,
  type StravaApiActivitySummary,
  type StravaApiStreamsResponse,
} from '@openrunner/core';

export type StravaAuthMode = 'oauth' | 'token';

export interface StravaConfig {
  mode: StravaAuthMode;
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  accessToken?: string;
  /** Unix epoch seconds when accessToken expires */
  expiresAt?: number;
  athleteId?: number;
  athleteName?: string;
  autoPullEnabled: boolean;
  lastSyncAt?: string;
  lastSummary?: string;
}

export interface StravaConnectionResult {
  ok: boolean;
  athleteName?: string;
  athleteId?: number;
  message: string;
  corsBlocked?: boolean;
  tokenExpired?: boolean;
}

export interface RunStravaAutoPullParams {
  existingActivities: ReadonlyArray<ActivityRecord>;
  athleteProfile?: AthleteProfile;
  daysBack?: number;
  locale?: Locale;
  silent?: boolean;
  onImportActivities: (items: ActivityRecord[]) => Promise<void> | void;
  onUpdateActivity: (updated: ActivityRecord) => Promise<void> | void;
}

export interface StravaPullResult {
  ok: boolean;
  skipped?: boolean;
  reason?:
    | 'unconfigured'
    | 'already_running'
    | 'token_expired'
    | 'rate_limited'
    | 'cors_blocked'
    | 'error';
  importedCount: number;
  mergedCount: number;
  skippedCount: number;
  summary: string;
  syncedAt?: string;
  corsBlocked?: boolean;
}

interface StravaOAuthTokenResponse {
  token_type?: string;
  access_token?: string;
  refresh_token?: string;
  expires_at?: number;
  expires_in?: number;
  athlete?: {
    id?: number;
    firstname?: string;
    lastname?: string;
    username?: string;
  };
  message?: string;
}

interface StravaAthleteResponse {
  id?: number;
  firstname?: string;
  lastname?: string;
  username?: string;
}

const STRAVA_SECURE_KEY = 'openrunner.strava.byo_v1';
const STRAVA_WEB_KEY = 'openrunner_strava_byo_v1';

const STRAVA_OAUTH_TOKEN_URL = 'https://www.strava.com/oauth/token';
const STRAVA_API_BASE_URL = 'https://www.strava.com/api/v3';
const TOKEN_REFRESH_MARGIN_SEC = 5 * 60;
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_DAYS_BACK = 14;
const PER_PAGE = 30;

const DEFAULT_CONFIG: StravaConfig = {
  mode: 'oauth',
  autoPullEnabled: true,
};

let configCache: StravaConfig | null = null;
let pullInFlight: Promise<StravaPullResult> | null = null;

function trimOptional(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeConfig(raw: Partial<StravaConfig> | null | undefined): StravaConfig {
  const clientId = trimOptional(raw?.clientId);
  const clientSecret = trimOptional(raw?.clientSecret);
  const refreshToken = trimOptional(raw?.refreshToken);
  const accessToken = trimOptional(raw?.accessToken);
  const hasOAuth = Boolean(clientId || clientSecret || refreshToken);
  const mode: StravaAuthMode =
    raw?.mode === 'oauth' || raw?.mode === 'token'
      ? raw.mode
      : !hasOAuth && accessToken
        ? 'token'
        : 'oauth';

  return {
    mode,
    clientId,
    clientSecret,
    refreshToken,
    accessToken,
    expiresAt:
      typeof raw?.expiresAt === 'number' && Number.isFinite(raw.expiresAt)
        ? Math.floor(raw.expiresAt)
        : undefined,
    athleteId:
      typeof raw?.athleteId === 'number' && Number.isFinite(raw.athleteId)
        ? raw.athleteId
        : undefined,
    athleteName: trimOptional(raw?.athleteName),
    autoPullEnabled:
      typeof raw?.autoPullEnabled === 'boolean' ? raw.autoPullEnabled : true,
    lastSyncAt: trimOptional(raw?.lastSyncAt),
    lastSummary: trimOptional(raw?.lastSummary),
  };
}

async function readRawStorage(): Promise<string | null> {
  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        return globalThis.localStorage.getItem(STRAVA_WEB_KEY);
      } catch {
        return null;
      }
    }
    return null;
  }

  try {
    return await SecureStore.getItemAsync(STRAVA_SECURE_KEY);
  } catch {
    return null;
  }
}

async function writeRawStorage(serialized: string | null): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        if (serialized) {
          globalThis.localStorage.setItem(STRAVA_WEB_KEY, serialized);
        } else {
          globalThis.localStorage.removeItem(STRAVA_WEB_KEY);
        }
      } catch {
        // Ignore storage write errors on restricted web contexts
      }
    }
    return;
  }

  try {
    if (serialized) {
      await SecureStore.setItemAsync(STRAVA_SECURE_KEY, serialized, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      });
    } else {
      await SecureStore.deleteItemAsync(STRAVA_SECURE_KEY);
    }
  } catch {
    // Fallback to memory cache on unsupported simulators
  }
}

/**
 * Loads BYO Strava credentials strictly from expo-secure-store (native)
 * or local-only localStorage (web). Never touches SQLite or sync snapshots.
 */
export async function loadStravaConfig(): Promise<StravaConfig> {
  if (configCache) return { ...configCache };
  const raw = await readRawStorage();
  if (!raw) {
    const fallback = { ...DEFAULT_CONFIG };
    configCache = fallback;
    return { ...fallback };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StravaConfig>;
    const normalized = normalizeConfig(parsed);
    configCache = normalized;
    return { ...normalized };
  } catch {
    const fallback = { ...DEFAULT_CONFIG };
    configCache = fallback;
    return { ...fallback };
  }
}

/**
 * Persists BYO Strava credentials strictly to expo-secure-store (native)
 * or local-only localStorage (web).
 */
export async function saveStravaConfig(
  patch: Partial<StravaConfig>,
): Promise<StravaConfig> {
  const current = await loadStravaConfig();
  const next = normalizeConfig({
    ...current,
    ...patch,
  });
  configCache = next;
  await writeRawStorage(JSON.stringify(next));
  return { ...next };
}

/**
 * Clears all stored BYO Strava secrets while resetting connection metadata.
 */
export async function clearStravaCredentials(): Promise<StravaConfig> {
  const cleared: StravaConfig = {
    mode: 'oauth',
    autoPullEnabled: false,
  };
  configCache = cleared;
  await writeRawStorage(null);
  return { ...cleared };
}

export function hasOAuthRefreshCredentials(config: StravaConfig): boolean {
  return Boolean(
    config.clientId?.trim() &&
      config.clientSecret?.trim() &&
      config.refreshToken?.trim(),
  );
}

export function hasStravaCredentials(config: StravaConfig): boolean {
  return hasOAuthRefreshCredentials(config) || Boolean(config.accessToken?.trim());
}

export function isStravaAccessTokenExpired(
  config: StravaConfig,
  marginSec = TOKEN_REFRESH_MARGIN_SEC,
): boolean {
  if (!config.accessToken) return true;
  if (!config.expiresAt) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  return nowSec + marginSec >= config.expiresAt;
}

function formatAthleteDisplayName(
  athlete?: StravaAthleteResponse | StravaOAuthTokenResponse['athlete'],
): string | undefined {
  if (!athlete) return undefined;
  const full = [athlete.firstname, athlete.lastname]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .map((part) => part.trim())
    .join(' ');
  if (full) return full;
  return trimOptional(athlete.username);
}

function isLikelyWebCorsError(err: unknown): boolean {
  if (Platform.OS !== 'web') return false;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('cors') ||
    msg.includes('load failed')
  );
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

class StravaRequestError extends Error {
  public readonly status?: number;
  public readonly corsBlocked: boolean;
  public readonly tokenExpired: boolean;
  public readonly rateLimited: boolean;

  constructor(
    message: string,
    opts?: {
      status?: number;
      corsBlocked?: boolean;
      tokenExpired?: boolean;
      rateLimited?: boolean;
    },
  ) {
    super(message);
    this.name = 'StravaRequestError';
    this.status = opts?.status;
    this.corsBlocked = Boolean(opts?.corsBlocked);
    this.tokenExpired = Boolean(opts?.tokenExpired);
    this.rateLimited = Boolean(opts?.rateLimited);
  }
}

function corsMessage(isZh: boolean): string {
  return isZh
    ? '浏览器 CORS 限制阻止了直连 Strava，请改用 Android APK（可直连自动续期）或在网页端使用临时 Access Token。'
    : 'Browser CORS blocked direct Strava token exchange. Use the Android APK for direct auto-refresh, or try a temporary Access Token.';
}

function expiredTokenMessage(isZh: boolean, canRefresh: boolean): string {
  if (canRefresh) {
    return isZh
      ? 'Strava 凭据无效或已过期，请确认 Client ID / Secret / Refresh Token 且包含 activity:read_all 权限。'
      : 'Strava credentials are invalid or expired. Verify Client ID, Secret, and Refresh Token (activity:read_all).';
  }
  return isZh
    ? '临时 Access Token 已过期或无效（401），请重新粘贴或切换到「自动续期」。'
    : 'Access Token expired or invalid (401). Paste a fresh token or switch to Auto-Refresh.';
}

function rateLimitMessage(isZh: boolean): string {
  return isZh
    ? '已触发 Strava API 速率限制（429），请稍后再试。'
    : 'Strava API rate limit reached (429). Please retry later.';
}

/**
 * Resolves a valid Strava access token.
 * In Auto-Refresh mode (clientId + clientSecret + refreshToken), rotates the token
 * via POST https://www.strava.com/oauth/token when missing or within 5 minutes of expiry.
 * In Quick Token mode, returns the pasted accessToken directly.
 */
export async function ensureFreshStravaAccessToken(
  overrideConfig?: StravaConfig,
  locale: Locale = 'zh-CN',
): Promise<{
  accessToken: string;
  config: StravaConfig;
  refreshed: boolean;
}> {
  const isZh = locale === 'zh-CN';
  const usingStored = !overrideConfig;
  const cfg = normalizeConfig(overrideConfig ?? (await loadStravaConfig()));
  const canRefresh = hasOAuthRefreshCredentials(cfg);

  // Use existing access token if still valid (or in quick token mode with no expiry metadata)
  if (cfg.accessToken) {
    if (cfg.mode === 'token' || !canRefresh) {
      if (cfg.expiresAt && isStravaAccessTokenExpired(cfg, 0)) {
        throw new StravaRequestError(expiredTokenMessage(isZh, false), {
          status: 401,
          tokenExpired: true,
        });
      }
      return { accessToken: cfg.accessToken, config: cfg, refreshed: false };
    }
    if (!cfg.expiresAt) {
      // Token has no expiry metadata (e.g. came from Quick Token mode); mint a fresh OAuth token
    } else if (!isStravaAccessTokenExpired(cfg, TOKEN_REFRESH_MARGIN_SEC)) {
      return { accessToken: cfg.accessToken, config: cfg, refreshed: false };
    }
  }

  if (!canRefresh) {
    throw new StravaRequestError(
      isZh
        ? '尚未配置完整的 Strava 凭据（需要 Client ID、Client Secret 与 Refresh Token，或直接填写 Access Token）。'
        : 'Strava credentials are incomplete. Provide Client ID, Secret & Refresh Token, or paste an Access Token.',
    );
  }

  const body = new URLSearchParams({
    client_id: cfg.clientId!,
    client_secret: cfg.clientSecret!,
    grant_type: 'refresh_token',
    refresh_token: cfg.refreshToken!,
  });

  let response: Response;
  try {
    response = await fetchWithTimeout(STRAVA_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });
  } catch (err) {
    if (isLikelyWebCorsError(err)) {
      throw new StravaRequestError(corsMessage(isZh), { corsBlocked: true });
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new StravaRequestError(
      isZh ? `无法连接 Strava 授权服务：${detail}` : `Failed to reach Strava OAuth: ${detail}`,
    );
  }

  if (!response.ok) {
    if (response.status === 429) {
      throw new StravaRequestError(rateLimitMessage(isZh), {
        status: 429,
        rateLimited: true,
      });
    }
    if (response.status === 400 || response.status === 401) {
      throw new StravaRequestError(expiredTokenMessage(isZh, true), {
        status: response.status,
        tokenExpired: true,
      });
    }
    throw new StravaRequestError(
      isZh
        ? `Strava 令牌续期失败（HTTP ${response.status}）`
        : `Strava token refresh failed (HTTP ${response.status})`,
      { status: response.status },
    );
  }

  const data = (await response.json()) as StravaOAuthTokenResponse;
  const nextAccess = trimOptional(data.access_token);
  if (!nextAccess) {
    throw new StravaRequestError(
      isZh
        ? 'Strava 响应缺少 access_token，请检查凭据。'
        : 'Strava response did not include access_token.',
      { tokenExpired: true },
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const nextExpiresAt =
    typeof data.expires_at === 'number' && Number.isFinite(data.expires_at)
      ? Math.floor(data.expires_at)
      : typeof data.expires_in === 'number' && Number.isFinite(data.expires_in)
        ? nowSec + Math.floor(data.expires_in)
        : undefined;
  const nextRefresh = trimOptional(data.refresh_token) ?? cfg.refreshToken;
  const refreshedAthleteName = formatAthleteDisplayName(data.athlete) ?? cfg.athleteName;
  const refreshedAthleteId =
    typeof data.athlete?.id === 'number' ? data.athlete.id : cfg.athleteId;

  const updatedPatch: Partial<StravaConfig> = {
    accessToken: nextAccess,
    refreshToken: nextRefresh,
    expiresAt: nextExpiresAt,
    athleteName: refreshedAthleteName,
    athleteId: refreshedAthleteId,
  };

  const nextConfig = usingStored
    ? await saveStravaConfig(updatedPatch)
    : normalizeConfig({ ...cfg, ...updatedPatch });

  return {
    accessToken: nextAccess,
    config: nextConfig,
    refreshed: true,
  };
}

/**
 * Verifies Strava connectivity by resolving a fresh access token and calling
 * GET https://www.strava.com/api/v3/athlete.
 */
export async function testStravaConnection(
  configOverride?: Partial<StravaConfig>,
  locale: Locale = 'zh-CN',
): Promise<StravaConnectionResult> {
  const isZh = locale === 'zh-CN';
  const stored = await loadStravaConfig();
  const effective = configOverride
    ? normalizeConfig({ ...stored, ...configOverride })
    : stored;

  try {
    const tokenRes = await ensureFreshStravaAccessToken(
      configOverride ? effective : undefined,
      locale,
    );

    let response: Response;
    try {
      response = await fetchWithTimeout(`${STRAVA_API_BASE_URL}/athlete`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          Accept: 'application/json',
        },
      });
    } catch (err) {
      if (isLikelyWebCorsError(err)) {
        return {
          ok: false,
          corsBlocked: true,
          message: corsMessage(isZh),
        };
      }
      const detail = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        message: isZh ? `请求 Strava 失败：${detail}` : `Strava request failed: ${detail}`,
      };
    }

    if (response.status === 401) {
      const canRefresh = hasOAuthRefreshCredentials(tokenRes.config);
      return {
        ok: false,
        tokenExpired: true,
        message: expiredTokenMessage(isZh, canRefresh),
      };
    }
    if (response.status === 429) {
      return {
        ok: false,
        message: rateLimitMessage(isZh),
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        message: isZh
          ? `Strava 接口返回错误（HTTP ${response.status}）`
          : `Strava API returned HTTP ${response.status}`,
      };
    }

    const athlete = (await response.json()) as StravaAthleteResponse;
    const athleteId = typeof athlete.id === 'number' ? athlete.id : tokenRes.config.athleteId;
    const athleteName =
      formatAthleteDisplayName(athlete) ??
      tokenRes.config.athleteName ??
      (athleteId ? `Athlete #${athleteId}` : 'Strava Athlete');

    await saveStravaConfig({
      athleteId,
      athleteName,
      accessToken: tokenRes.config.accessToken,
      refreshToken: tokenRes.config.refreshToken,
      expiresAt: tokenRes.config.expiresAt,
    });

    return {
      ok: true,
      athleteName,
      athleteId,
      message: isZh ? `已连接：${athleteName}` : `Connected as ${athleteName}`,
    };
  } catch (err) {
    if (err instanceof StravaRequestError) {
      return {
        ok: false,
        corsBlocked: err.corsBlocked,
        tokenExpired: err.tokenExpired,
        message: err.message,
      };
    }
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: isZh ? `连接测试失败：${detail}` : `Connection test failed: ${detail}`,
    };
  }
}

function formatStravaPullSummary(params: {
  importedCount: number;
  mergedCount: number;
  skippedCount: number;
  locale: Locale;
  rateLimitedPartial?: boolean;
}): string {
  const { importedCount, mergedCount, skippedCount, locale, rateLimitedPartial } = params;
  const isZh = locale === 'zh-CN';

  if (importedCount === 0 && mergedCount === 0) {
    if (rateLimitedPartial) {
      return rateLimitMessage(isZh);
    }
    if (skippedCount > 0) {
      return isZh
        ? `已是最新，跳过 ${skippedCount} 条已同步跑步`
        : `Up to date — skipped ${skippedCount} synced ${skippedCount === 1 ? 'run' : 'runs'}`;
    }
    return isZh ? '近阶段暂无新的 Strava 跑步记录' : 'No new Strava running activities found';
  }

  const parts: string[] = [];
  if (importedCount > 0) {
    parts.push(
      isZh
        ? `新增 ${importedCount} 条跑步`
        : `Imported ${importedCount} ${importedCount === 1 ? 'run' : 'runs'}`,
    );
  }
  if (mergedCount > 0) {
    parts.push(
      isZh
        ? `回填心率/步频 ${mergedCount} 条`
        : `Enriched ${mergedCount} ${mergedCount === 1 ? 'run' : 'runs'}`,
    );
  }
  if (skippedCount > 0) {
    parts.push(isZh ? `跳过 ${skippedCount} 条` : `skipped ${skippedCount}`);
  }
  if (rateLimitedPartial) {
    parts.push(isZh ? '（部分因 429 暂缓）' : '(partial — 429 rate limit)');
  }
  return parts.join(isZh ? '，' : ', ');
}

/**
 * Pulls recent Strava running activities read-only, skipping stream fetches
 * for already-synced runs to conserve Strava API rate limits.
 */
export async function runStravaAutoPull(
  params: RunStravaAutoPullParams,
): Promise<StravaPullResult> {
  const locale: Locale = params.locale ?? params.athleteProfile?.locale ?? 'zh-CN';
  const isZh = locale === 'zh-CN';

  if (pullInFlight) {
    return {
      ok: false,
      skipped: true,
      reason: 'already_running',
      importedCount: 0,
      mergedCount: 0,
      skippedCount: 0,
      summary: isZh ? 'Strava 正在拉取中…' : 'Strava pull already running…',
    };
  }

  const run = async (): Promise<StravaPullResult> => {
    const cfg = await loadStravaConfig();
    if (!hasStravaCredentials(cfg)) {
      return {
        ok: false,
        skipped: true,
        reason: 'unconfigured',
        importedCount: 0,
        mergedCount: 0,
        skippedCount: 0,
        summary: isZh ? '尚未配置 Strava 凭据' : 'Strava credentials not configured',
      };
    }

    const daysBack = Math.max(1, Math.min(90, Math.round(params.daysBack ?? DEFAULT_DAYS_BACK)));
    const afterEpochSec = Math.floor((Date.now() - daysBack * 86_400_000) / 1000);

    try {
      const tokenRes = await ensureFreshStravaAccessToken(undefined, locale);
      const listUrl = `${STRAVA_API_BASE_URL}/athlete/activities?after=${afterEpochSec}&per_page=${PER_PAGE}`;

      let listResp: Response;
      try {
        listResp = await fetchWithTimeout(listUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${tokenRes.accessToken}`,
            Accept: 'application/json',
          },
        });
      } catch (err) {
        if (isLikelyWebCorsError(err)) {
          const msg = corsMessage(isZh);
          if (!params.silent) {
            await saveStravaConfig({ lastSummary: msg });
          }
          return {
            ok: false,
            reason: 'cors_blocked',
            corsBlocked: true,
            importedCount: 0,
            mergedCount: 0,
            skippedCount: 0,
            summary: msg,
          };
        }
        throw err;
      }

      if (listResp.status === 401) {
        const msg = expiredTokenMessage(isZh, hasOAuthRefreshCredentials(tokenRes.config));
        if (!params.silent) {
          await saveStravaConfig({ lastSummary: msg });
        }
        return {
          ok: false,
          reason: 'token_expired',
          importedCount: 0,
          mergedCount: 0,
          skippedCount: 0,
          summary: msg,
        };
      }

      if (listResp.status === 429) {
        const msg = rateLimitMessage(isZh);
        if (!params.silent) {
          await saveStravaConfig({ lastSummary: msg });
        }
        return {
          ok: false,
          reason: 'rate_limited',
          importedCount: 0,
          mergedCount: 0,
          skippedCount: 0,
          summary: msg,
        };
      }

      if (!listResp.ok) {
        throw new StravaRequestError(
          isZh
            ? `获取 Strava 活动列表失败（HTTP ${listResp.status}）`
            : `Failed to fetch Strava activities (HTTP ${listResp.status})`,
          { status: listResp.status },
        );
      }

      const rawActivities = (await listResp.json()) as StravaApiActivitySummary[];
      const runningSummaries = Array.isArray(rawActivities)
        ? rawActivities.filter((item) => item && isStravaRunningActivity(item))
        : [];

      const existingByExternalId = new Map<string, ActivityRecord>();
      for (const act of params.existingActivities) {
        if (act.externalId) {
          existingByExternalId.set(act.externalId, act);
        }
      }

      const incomingActivities: ActivityRecord[] = [];
      let preSkippedCount = 0;
      let rateLimitedPartial = false;

      for (const summary of runningSummaries) {
        const extId = `strava:${summary.id}`;
        const existing = existingByExternalId.get(extId);
        const existingHasHr = Boolean(existing?.avgHr && existing.avgHr > 0);
        const stravaHasHr = Boolean(summary.average_heartrate && summary.average_heartrate > 0);

        // Conserve Strava API rate limits: skip stream fetch if already fully synced
        if (existing && (existingHasHr || !stravaHasHr)) {
          preSkippedCount += 1;
          continue;
        }

        let streams: StravaApiStreamsResponse | null = null;
        try {
          const streamUrl = `${STRAVA_API_BASE_URL}/activities/${summary.id}/streams?keys=time,latlng,altitude,heartrate,cadence,distance&key_by_type=true`;
          const streamResp = await fetchWithTimeout(streamUrl, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${tokenRes.accessToken}`,
              Accept: 'application/json',
            },
          });

          if (streamResp.status === 429) {
            rateLimitedPartial = true;
            break;
          }
          // Manual or indoor runs often return 404 for streams — fall back gracefully to summary
          if (streamResp.ok) {
            streams = (await streamResp.json()) as StravaApiStreamsResponse;
          } else if (streamResp.status === 401) {
            throw new StravaRequestError(
              expiredTokenMessage(isZh, hasOAuthRefreshCredentials(tokenRes.config)),
              { status: 401, tokenExpired: true },
            );
          }
        } catch (err) {
          if (err instanceof StravaRequestError && err.tokenExpired) {
            throw err;
          }
          // Keep summary-only conversion on transient stream errors
          streams = null;
        }

        incomingActivities.push(
          convertStravaStreamsToActivity(summary, streams, params.athleteProfile),
        );
      }

      const plan = planStravaPullBatch(params.existingActivities, incomingActivities);

      if (plan.toImport.length > 0) {
        await params.onImportActivities(plan.toImport);
      }
      for (const mergeItem of plan.toMerge) {
        await params.onUpdateActivity(mergeItem.merged);
      }

      const importedCount = plan.toImport.length;
      const mergedCount = plan.toMerge.length;
      const skippedCount = preSkippedCount + plan.skippedCount;
      const syncedAt = new Date().toISOString();
      const summaryText = formatStravaPullSummary({
        importedCount,
        mergedCount,
        skippedCount,
        locale,
        rateLimitedPartial,
      });

      await saveStravaConfig({
        lastSyncAt: syncedAt,
        lastSummary: summaryText,
      });

      return {
        ok: true,
        importedCount,
        mergedCount,
        skippedCount,
        summary: summaryText,
        syncedAt,
      };
    } catch (err) {
      if (err instanceof StravaRequestError) {
        if (!params.silent) {
          await saveStravaConfig({ lastSummary: err.message });
        }
        return {
          ok: false,
          reason: err.corsBlocked
            ? 'cors_blocked'
            : err.tokenExpired
              ? 'token_expired'
              : err.rateLimited
                ? 'rate_limited'
                : 'error',
          corsBlocked: err.corsBlocked,
          importedCount: 0,
          mergedCount: 0,
          skippedCount: 0,
          summary: err.message,
        };
      }
      const detail = err instanceof Error ? err.message : String(err);
      const summaryText = isZh
        ? `Strava 拉取失败：${detail}`
        : `Strava pull failed: ${detail}`;
      if (!params.silent) {
        await saveStravaConfig({ lastSummary: summaryText });
      }
      return {
        ok: false,
        reason: 'error',
        importedCount: 0,
        mergedCount: 0,
        skippedCount: 0,
        summary: summaryText,
      };
    }
  };

  pullInFlight = run();
  try {
    return await pullInFlight;
  } finally {
    pullInFlight = null;
  }
}
