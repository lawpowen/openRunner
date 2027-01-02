import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  computeTrackpointsHash,
  countSnapshotEntities,
  detectBestEfforts,
  evaluateNewPrs,
  hasMeaningfulLocalUserState,
  matchActivityToPlannedWorkout,
  mergeSyncSnapshots,
  normalizePrAllTimeFlags,
  reconcileTrackpointsToDistance,
  resolveImportedActivityShoeId,
  sanitizeAiProvidersForSync,
  sha256Hex,
  type ActivityRecord,
  type AiProposal,
  type AiProviderConfig,
  type AthleteProfile,
  type CarryModePreference,
  type CoachMemory,
  type DailyFitnessMetric,
  type DistanceCategory,
  type Locale,
  type PaceSmoothingProfile,
  type PersonalRecord,
  type PlannedWorkout,
  type ShoeRecord,
  type TrackPoint,
  type UnitSystem,
  type VariantChoice,
  type WorkoutStatus,
} from '@openrunner/core';
import {
  deleteActivity as repoDeleteActivity,
  deleteAiProvider as repoDeleteAiProvider,
  exportFullJsonBackup as repoExportFullJsonBackup,
  getActivitiesTrackpointsMap as repoGetActivitiesTrackpointsMap,
  getActivityTrackpoints as repoGetActivityTrackpoints,
  getNativeMutationGen,
  importFullJsonBackup as repoImportFullJsonBackup,
  initDb,
  loadAppState,
  loadPreSyncRollbackBackup,
  mergeActivitySensors as repoMergeActivitySensors,
  recalculateAllMetrics as repoRecalculateAllMetrics,
  resetToCleanState as repoResetToCleanState,
  resetToSeedData as repoResetToSeedData,
  resolveProposal as repoResolveProposal,
  retireShoe as repoRetireShoe,
  saveActivity as repoSaveActivity,
  saveActivityWithState as repoSaveActivityWithState,
  saveAiProvider as repoSaveAiProvider,
  savePlan as repoSavePlan,
  savePreSyncRollbackBackup,
  saveProfile as repoSaveProfile,
  saveProposal as repoSaveProposal,
  saveShoe as repoSaveShoe,
  toggleWorkoutVariant as repoToggleWorkoutVariant,
  updateWorkoutStatus as repoUpdateWorkoutStatus,
  upsertPr as repoUpsertPr,
  deletePr as repoDeletePr,
  type AppStateSnapshot,
  type CleanStateOptions,
  type RecalculateMetricsOptions,
  type RecalculateMetricsReport,
  type SensorMergePayload,
  type StoredTrainingPlan,
} from '../db/repository';
import { createCleanState, isUntouchedDemoState } from '../db/seedData';
import { translate, type TranslationKey, type TranslationVars } from '../i18n';
import { getSkinTheme, THEME_SKINS, type ThemeMode, type ThemeSkinId, type ThemeTokens } from '../theme/tokens';
import { audioCoach } from '../services/audioCoach';
import {
  detectSyncProtocolVersion,
  fetchRemoteTrackpointHashes,
  fetchTrackpointBlobs,
  getSyncConfig,
  getSyncStatus,
  MAX_TRACKPOINT_UPLOAD_BATCH_BLOBS,
  MAX_TRACKPOINT_UPLOAD_BATCH_BYTES,
  normalizeSyncServerUrl,
  pullSyncSnapshot,
  pushSyncSnapshot,
  saveSyncConfig,
  SyncConflictError,
  SyncMissingBlobsError,
  SyncPayloadTooLargeError,
  uploadTrackpointBlobs,
  type SyncConfig,
} from '../services/syncClient';
import { setAiRuntimeSnapshotProvider } from '../services/aiChatStore';
import {
  getHealthConnectSyncMeta,
  runHealthConnectSync,
  type HealthConnectSyncResult,
} from '../services/healthConnectSyncRunner';
import {
  hasStravaCredentials,
  loadStravaConfig,
  runStravaAutoPull,
  type StravaPullResult,
} from '../services/stravaClient';

export type {
  AppStateSnapshot,
  RecalculateMetricsOptions,
  RecalculateMetricsReport,
  SensorMergePayload,
  StoredTrainingPlan,
};

export interface CoachingSettings {
  autoPause: boolean;
  useGapAlerts: boolean;
  voiceEnabled: boolean;
  hapticsEnabled: boolean;
  /** Keep display awake while running (helpful on treadmill console; off saves battery in pocket) */
  keepScreenOn: boolean;
  /** Real-time GPS+IMU pace smoothing responsiveness ('steady' | 'balanced' | 'responsive') */
  paceSmoothingProfile: PaceSmoothingProfile;
  /** Phone carry position preference for IMU/GNSS fusion ('auto' | 'rear_pocket' | 'armband' | 'handheld') */
  carryMode: CarryModePreference;
  /** Hero pace display step: 1s exact or 5s sports-watch hysteresis rounding */
  paceDisplayRoundingSec: 1 | 5;
  outOfZoneDurationSec: number;
  alertCooldownSec: number;
  voicePresetId: string;
  /** 'auto' follows UI locale; 'zh-CN' or 'en' forces spoken coaching & preview language */
  voiceLocale?: 'auto' | Locale;
  voiceIdentifier?: string;
  voiceLanguage?: string;
  voiceName?: string;
  voiceRate: number;
  voicePitch: number;
  /** Announce completed kilometer/mile split pace aloud */
  announceKmSplits: boolean;
  /** Announce average/live heart rate + zone in per-km splits & step cues */
  announceHrInSplits: boolean;
  /** Announce average/live cadence in per-km splits & step cues */
  announceCadenceInSplits: boolean;
  /** Enable real-time spoken alert when HR leaves target zone */
  hrZoneAlertEnabled: boolean;
  /** Enable real-time spoken alert when cadence drops below target */
  cadenceAlertEnabled: boolean;
  /** Minimum cadence threshold (spm) for low-cadence alerts */
  targetMinCadenceSpm: number;
}

const DEFAULT_COACHING_SETTINGS: CoachingSettings = {
  autoPause: true,
  useGapAlerts: true,
  voiceEnabled: true,
  hapticsEnabled: true,
  keepScreenOn: false,
  paceSmoothingProfile: 'balanced',
  carryMode: 'auto',
  paceDisplayRoundingSec: 1,
  outOfZoneDurationSec: 12,
  alertCooldownSec: 45,
  voicePresetId: 'balanced',
  voiceLocale: 'auto',
  voiceIdentifier: undefined,
  voiceLanguage: undefined,
  voiceRate: 1.0,
  voicePitch: 1.0,
  announceKmSplits: true,
  announceHrInSplits: true,
  announceCadenceInSplits: true,
  hrZoneAlertEnabled: true,
  cadenceAlertEnabled: false,
  targetMinCadenceSpm: 170,
};

const PREFS_STORAGE_KEY = 'openrunner_ui_prefs_v2';
const NATIVE_PREFS_SECURE_KEY = 'openrunner.ui_prefs.v2';

interface StoredUiPrefs {
  skinId?: ThemeSkinId;
  themeMode?: ThemeMode;
  coachingSettings?: Partial<CoachingSettings>;
  onboardingCompleted?: boolean;
}

let cachedUiPrefs: StoredUiPrefs | null = null;

const VALID_SKIN_IDS = new Set<string>(THEME_SKINS.map((s) => s.id));

interface WebLaunchParams {
  lang?: Locale;
  skin?: ThemeSkinId;
  demo?: boolean;
}

function readWebLaunchParams(): WebLaunchParams {
  if (Platform.OS !== 'web' || typeof globalThis === 'undefined' || !('location' in globalThis)) {
    return {};
  }
  try {
    const search = globalThis.location?.search;
    if (!search) return {};
    const params = new URLSearchParams(search);
    const rawLang = params.get('lang');
    const lang: Locale | undefined =
      rawLang === 'en' ? 'en' : rawLang === 'zh-CN' || rawLang === 'zh' ? 'zh-CN' : undefined;
    const rawSkin = params.get('skin');
    const skin: ThemeSkinId | undefined =
      rawSkin && VALID_SKIN_IDS.has(rawSkin) ? (rawSkin as ThemeSkinId) : undefined;
    const demo = params.get('demo') === '1' || params.get('demo') === 'true';
    return { lang, skin, demo };
  } catch {
    return {};
  }
}

function readUiPrefsSync(): StoredUiPrefs {
  if (cachedUiPrefs) return cachedUiPrefs;
  if (Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      const raw = globalThis.localStorage.getItem(PREFS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as StoredUiPrefs;
        cachedUiPrefs = parsed;
        return parsed;
      }
    } catch {
      // Ignore storage access errors
    }
  }
  return {};
}

async function readUiPrefsAsync(): Promise<StoredUiPrefs> {
  if (Platform.OS === 'web') {
    return readUiPrefsSync();
  }
  try {
    const raw = await SecureStore.getItemAsync(NATIVE_PREFS_SECURE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredUiPrefs;
      cachedUiPrefs = parsed;
      return parsed;
    }
  } catch {
    // Ignore secure store errors
  }
  return cachedUiPrefs ?? {};
}

function writeUiPrefs(patch: Partial<StoredUiPrefs>): void {
  const merged: StoredUiPrefs = { ...(cachedUiPrefs ?? readUiPrefsSync()), ...patch };
  cachedUiPrefs = merged;
  const serialized = JSON.stringify(merged);
  if (Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      globalThis.localStorage.setItem(PREFS_STORAGE_KEY, serialized);
    } catch {
      // Ignore storage write errors
    }
    return;
  }
  void SecureStore.setItemAsync(NATIVE_PREFS_SECURE_KEY, serialized).catch(() => {
    // Ignore storage write errors on unsupported platforms
  });
}

export interface LiveSyncState {
  configured: boolean;
  autoSyncEnabled: boolean;
  status: 'idle' | 'syncing' | 'synced' | 'offline_pending' | 'error';
  pendingPush: boolean;
  lastRevision?: number;
  lastSyncAt?: string;
  lastError?: string;
  lastSummary?: string;
}

export interface AppContextValue {
  // Hydration & Onboarding status
  isReady: boolean;
  isLoading: boolean;
  error: string | null;
  needsOnboarding: boolean;
  isUntouchedDemo: boolean;

  // Core reactive state
  profile: AthleteProfile;
  plans: StoredTrainingPlan[];
  activePlan: StoredTrainingPlan | null;
  activities: ActivityRecord[];
  prs: PersonalRecord[];
  shoes: ShoeRecord[];
  dailyFitness: DailyFitnessMetric[];
  aiProviders: AiProviderConfig[];
  activeAiProvider: AiProviderConfig | null;
  proposals: AiProposal[];
  pendingProposals: AiProposal[];

  // UI & Coaching preferences
  locale: Locale;
  unitSystem: UnitSystem;
  skinId: ThemeSkinId;
  themeMode: ThemeMode;
  theme: ThemeTokens;
  coachingSettings: CoachingSettings;

  // Translation helper
  t: (key: TranslationKey, vars?: TranslationVars) => string;

  // Actions
  refreshState: () => Promise<void>;
  saveProfile: (profile: AthleteProfile) => Promise<AthleteProfile>;
  updateProfile: (patch: Partial<AthleteProfile>) => Promise<AthleteProfile>;
  setLocale: (locale: Locale) => Promise<void>;
  setUnitSystem: (unitSystem: UnitSystem) => Promise<void>;
  setSkinId: (skin: ThemeSkinId) => void;
  setThemeMode: (mode: ThemeMode) => void;
  toggleThemeMode: () => void;
  updateCoachingSettings: (patch: Partial<CoachingSettings>) => void;

  savePlan: (
    storedPlan: StoredTrainingPlan,
    options?: { setActive?: boolean },
  ) => Promise<StoredTrainingPlan>;
  setActivePlan: (planId: string) => Promise<void>;
  toggleWorkoutVariant: (
    planId: string,
    workoutId: string,
    variant?: VariantChoice,
  ) => Promise<StoredTrainingPlan | null>;
  updateWorkoutStatus: (
    planId: string,
    workoutId: string,
    status: WorkoutStatus,
    linkedActivityId?: string,
  ) => Promise<StoredTrainingPlan | null>;

  saveActivity: (activity: ActivityRecord) => Promise<ActivityRecord>;
  loadActivityTrackpoints: (activityId: string) => Promise<TrackPoint[]>;
  loadActivitiesTrackpointsMap: (activityIds: string[]) => Promise<Map<string, TrackPoint[]>>;
  deleteActivity: (activityId: string) => Promise<boolean>;
  mergeActivitySensors: (
    activityId: string,
    payload: SensorMergePayload,
  ) => Promise<ActivityRecord | null>;
  recalculateAllMetrics: (
    options?: RecalculateMetricsOptions,
  ) => Promise<RecalculateMetricsReport>;
  updateCoachMemory: (
    updater: (prev: CoachMemory) => CoachMemory,
  ) => Promise<CoachMemory>;

  upsertPr: (pr: PersonalRecord) => Promise<PersonalRecord>;
  deletePr: (prId: string) => Promise<boolean>;
  saveShoe: (shoe: ShoeRecord) => Promise<ShoeRecord>;
  retireShoe: (shoeId: string, isRetired?: boolean) => Promise<ShoeRecord | null>;

  saveAiProvider: (provider: AiProviderConfig) => Promise<AiProviderConfig>;
  deleteAiProvider: (providerId: string) => Promise<void>;

  saveProposal: (proposal: AiProposal) => Promise<AiProposal>;
  resolveProposal: (
    proposalId: string,
    status: 'applied' | 'rejected' | 'reverted',
  ) => Promise<AiProposal | null>;

  completeOnboarding: () => Promise<void>;
  restartOnboarding: () => void;
  resetToCleanState: (options?: CleanStateOptions) => Promise<AppStateSnapshot>;
  resetToSeedData: () => Promise<AppStateSnapshot>;
  exportFullJsonBackup: () => Promise<string>;
  importFullJsonBackup: (
    jsonString: string,
    options?: { skipAutoSync?: boolean },
  ) => Promise<AppStateSnapshot>;

  // Automatic bidirectional sync state & controls
  syncState: LiveSyncState;
  triggerSyncNow: () => Promise<{ ok: boolean; message: string }>;
  setAutoSyncEnabled: (enabled: boolean) => Promise<void>;
  refreshSyncConfig: (opts?: { syncNow?: boolean }) => Promise<void>;
  restoreLocalRollbackBackup: () => Promise<boolean>;
  forcePullFromHub: (
    overrideConfig?: SyncConfig,
  ) => Promise<{ revision: number; sizeBytes: number }>;
  restoreHistoricalRevision: (
    revision: number,
    overrideConfig?: SyncConfig,
  ) => Promise<{ revision: number; sizeBytes: number }>;

  // BYO Strava read-only pull helper
  pullStravaNow: (options?: { daysBack?: number; silent?: boolean }) => Promise<StravaPullResult>;

  // Health Connect sync helper (always loads full trackpoints safely)
  syncHealthConnectNow: (options?: {
    days?: number;
    requestPermissionsIfMissing?: boolean;
    silent?: boolean;
  }) => Promise<HealthConnectSyncResult>;
}

const DEFAULT_GEMINI_HELIUM_MODEL = 'gemini-4-helium';
const DEFAULT_GEMINI_FLASH_MODEL = 'gemini-3-flash-preview';

async function maybeAutoDiscoverWebHomelabGemini(
  currentState: AppStateSnapshot,
): Promise<AppStateSnapshot | null> {
  if (Platform.OS !== 'web') return null;
  if (currentState.aiProviders.length > 0) return null;
  if (
    typeof window === 'undefined' ||
    !window.location?.origin ||
    !window.location.origin.startsWith('http')
  ) {
    return null;
  }

  const origin = window.location.origin.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${origin}/health`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;

    const health = (await res.json()) as {
      ok?: boolean;
      geminiProxyConfigured?: boolean;
      geminiProxyPublic?: boolean;
      geminiDefaultModel?: string;
    };
    if (
      health?.ok !== true ||
      health?.geminiProxyConfigured !== true ||
      health?.geminiProxyPublic !== true
    ) {
      return null;
    }

    // Re-check persisted state right before saving so we never overwrite user-configured providers
    const latest = await loadAppState();
    if (latest.aiProviders.length > 0) return null;

    const baseUrl = `${origin}/gemini/v1beta`;
    const heliumModel =
      typeof health.geminiDefaultModel === 'string' && health.geminiDefaultModel.trim()
        ? health.geminiDefaultModel.trim()
        : DEFAULT_GEMINI_HELIUM_MODEL;

    await repoSaveAiProvider({
      id: 'hub-gemini-helium',
      name: 'Homelab Gemini 4 Helium',
      providerType: 'gemini',
      baseUrl,
      modelId: heliumModel,
      isDefault: true,
    });
    await repoSaveAiProvider({
      id: 'hub-gemini-flash',
      name: 'Homelab Gemini 3 Flash',
      providerType: 'gemini',
      baseUrl,
      modelId: DEFAULT_GEMINI_FLASH_MODEL,
      isDefault: false,
    });
    return await loadAppState();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface SyncStatusContextValue {
  syncState: LiveSyncState;
  syncStatus: LiveSyncState['status'];
  lastSyncError?: string;
  pendingSyncDirty: boolean;
  triggerSyncNow: () => Promise<{ ok: boolean; message: string }>;
  setAutoSyncEnabled: (enabled: boolean) => Promise<void>;
  refreshSyncConfig: (opts?: { syncNow?: boolean }) => Promise<void>;
  restoreLocalRollbackBackup: () => Promise<boolean>;
}

type CoreAppContextValue = Omit<AppContextValue, 'syncState'>;
export type { CoreAppContextValue };

function verifyTrackpointsIntegrity(
  points: readonly TrackPoint[] | undefined,
  expectedHash: string,
  expectedCount?: number,
): points is TrackPoint[] {
  if (!Array.isArray(points) || points.length === 0) return false;
  if (expectedCount !== undefined && points.length !== expectedCount) return false;
  try {
    return computeTrackpointsHash(points) === expectedHash;
  } catch {
    return false;
  }
}

function estimateJsonUtf8Bytes(str: string): number {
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

function serializeFullJsonBackup(state: AppStateSnapshot): string {
  const sanitizedState: AppStateSnapshot = {
    ...state,
    aiProviders: sanitizeAiProvidersForSync(state.aiProviders),
  };
  return JSON.stringify(
    {
      backupVersion: '1.0.0',
      app: 'openRunner',
      exportedAt: new Date().toISOString(),
      data: sanitizedState,
    },
    null,
    2,
  );
}

function areJsonValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!areJsonValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
  const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i]!;
    if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
    if (!areJsonValuesEqual(recA[key], recB[key])) return false;
  }
  return true;
}

function areSyncSnapshotsEqual(a: AppStateSnapshot, b: AppStateSnapshot): boolean {
  if (a === b) return true;
  return areJsonValuesEqual(
    { ...a, aiProviders: sanitizeAiProvidersForSync(a.aiProviders) },
    { ...b, aiProviders: sanitizeAiProvidersForSync(b.aiProviders) },
  );
}

type LocalHashIndex = {
  hashToActivityIds: Map<string, string[]>;
  activityIdToHash: Map<string, string>;
  inlineByHash: Map<string, TrackPoint[]>;
};

function addHashMapping(
  map: Map<string, string[]>,
  hash: string,
  activityId: string,
): void {
  const existing = map.get(hash);
  if (!existing) {
    map.set(hash, [activityId]);
  } else if (!existing.includes(activityId)) {
    existing.push(activityId);
  }
}

async function buildLocalHashIndex(
  summaryState: AppStateSnapshot,
): Promise<LocalHashIndex> {
  const hashToActivityIds = new Map<string, string[]>();
  const activityIdToHash = new Map<string, string>();
  const inlineByHash = new Map<string, TrackPoint[]>();
  const unhashedIds: string[] = [];

  for (const act of summaryState.activities) {
    if (Array.isArray(act.trackpoints)) {
      if (act.trackpoints.length === 0) continue;
      const hash = computeTrackpointsHash(act.trackpoints);
      if (hash) {
        addHashMapping(hashToActivityIds, hash, act.id);
        activityIdToHash.set(act.id, hash);
        if (!inlineByHash.has(hash)) {
          inlineByHash.set(hash, act.trackpoints);
        }
      }
    } else if (act.trackpointsHash) {
      addHashMapping(hashToActivityIds, act.trackpointsHash, act.id);
      activityIdToHash.set(act.id, act.trackpointsHash);
    } else if ((act.trackpointCount ?? 0) > 0) {
      unhashedIds.push(act.id);
    }
  }
  if (unhashedIds.length > 0) {
    const ptsMap = await repoGetActivitiesTrackpointsMap(unhashedIds);
    for (const id of unhashedIds) {
      const pts = ptsMap.get(id);
      if (!pts || pts.length === 0) continue;
      const hash = computeTrackpointsHash(pts);
      if (hash) {
        addHashMapping(hashToActivityIds, hash, id);
        activityIdToHash.set(id, hash);
      }
    }
  }

  return { hashToActivityIds, activityIdToHash, inlineByHash };
}

async function hydrateRemoteV2StateWithConfig(
  remoteSlim: AppStateSnapshot,
  localIndexSource: AppStateSnapshot,
  targetCfg: Pick<SyncConfig, 'serverUrl' | 'token'>,
  activeLocale: Locale,
): Promise<AppStateSnapshot> {
  const isZh = activeLocale === 'zh-CN';
  const { hashToActivityIds, inlineByHash } = await buildLocalHashIndex(localIndexSource);
  const neededRemoteHashes = new Set<string>();
  const verifiedBlobByHash = new Map<string, TrackPoint[]>();
  const localIdsToLoad = new Set<string>();
  const requiredHashes = new Set<string>();

  for (const act of remoteSlim.activities) {
    if (Array.isArray(act.trackpoints) && act.trackpoints.length > 0) {
      if (act.trackpointsHash) {
        if (
          verifyTrackpointsIntegrity(
            act.trackpoints,
            act.trackpointsHash,
            act.trackpointCount,
          )
        ) {
          verifiedBlobByHash.set(act.trackpointsHash, act.trackpoints);
          continue;
        }
        requiredHashes.add(act.trackpointsHash);
      } else {
        continue;
      }
    }
    if (!act.trackpointsHash) {
      if ((act.trackpointCount ?? 0) > 0) {
        throw new Error(
          isZh
            ? `云端活动「${act.title || act.id}」缺少轨迹数据和哈希值，已中止拉取。`
            : `Remote activity "${act.id}" declares ${act.trackpointCount} trackpoints without points or hash; aborted pull.`,
        );
      }
      continue;
    }
    requiredHashes.add(act.trackpointsHash);
    const inlineLocal = inlineByHash.get(act.trackpointsHash);
    if (verifyTrackpointsIntegrity(inlineLocal, act.trackpointsHash)) {
      verifiedBlobByHash.set(act.trackpointsHash, inlineLocal);
      continue;
    }
    const candidateIds = hashToActivityIds.get(act.trackpointsHash);
    if (candidateIds && candidateIds.length > 0) {
      for (const id of candidateIds) {
        localIdsToLoad.add(id);
      }
    }
  }

  const localPtsMap =
    localIdsToLoad.size > 0
      ? await repoGetActivitiesTrackpointsMap(Array.from(localIdsToLoad))
      : new Map<string, TrackPoint[]>();

  for (const act of remoteSlim.activities) {
    const hash = act.trackpointsHash;
    if (!hash || !requiredHashes.has(hash)) continue;
    const existingVerified = verifiedBlobByHash.get(hash);
    if (verifyTrackpointsIntegrity(existingVerified, hash, act.trackpointCount)) {
      continue;
    }
    let matchedLocal: TrackPoint[] | undefined;
    const candidateIds = hashToActivityIds.get(hash) ?? [];
    for (const localId of candidateIds) {
      const candidatePts = localPtsMap.get(localId);
      if (verifyTrackpointsIntegrity(candidatePts, hash, act.trackpointCount)) {
        matchedLocal = candidatePts;
        break;
      }
    }
    if (matchedLocal) {
      verifiedBlobByHash.set(hash, matchedLocal);
    } else {
      neededRemoteHashes.add(hash);
    }
  }

  if (neededRemoteHashes.size > 0) {
    const remoteFetched = await fetchTrackpointBlobs(
      Array.from(neededRemoteHashes),
      targetCfg,
      activeLocale,
    );
    if (remoteFetched.missingHashes.length > 0) {
      throw new Error(
        isZh
          ? `云端缺少 ${remoteFetched.missingHashes.length} 个轨迹数据块，已中止拉取。`
          : `Missing ${remoteFetched.missingHashes.length} remote trackpoint blob(s); aborted pull.`,
      );
    }
    for (const hash of neededRemoteHashes) {
      const pts = remoteFetched.blobs[hash];
      if (!verifyTrackpointsIntegrity(pts, hash)) {
        throw new Error(
          isZh
            ? `云端返回的轨迹块 ${hash} 哈希校验失败，已中止拉取。`
            : `Remote trackpoint blob "${hash}" failed integrity verification; aborted pull.`,
        );
      }
      verifiedBlobByHash.set(hash, pts);
    }
  }

  const hydratedActivities = remoteSlim.activities.map((act) => {
    const hash = act.trackpointsHash;
    if (!hash) {
      if ((act.trackpointCount ?? 0) > 0 && (!act.trackpoints || act.trackpoints.length === 0)) {
        throw new Error(
          isZh
            ? `云端活动「${act.title || act.id}」缺少轨迹数据，已中止拉取。`
            : `Remote activity "${act.id}" is missing required trackpoints; aborted pull.`,
        );
      }
      return act;
    }
    if (
      Array.isArray(act.trackpoints) &&
      act.trackpoints.length > 0 &&
      verifyTrackpointsIntegrity(act.trackpoints, hash, act.trackpointCount)
    ) {
      return act;
    }
    const pts = verifiedBlobByHash.get(hash);
    if (!verifyTrackpointsIntegrity(pts, hash, act.trackpointCount)) {
      throw new Error(
        isZh
          ? `活动「${act.title || act.id}」的轨迹块 ${hash} 校验失败或缺失，已中止拉取。`
          : `Trackpoint blob "${hash}" for activity "${act.id}" failed verification or is missing; aborted pull.`,
      );
    }
    return {
      ...act,
      trackpoints: pts,
      trackpointCount: pts.length,
    };
  });

  return {
    ...remoteSlim,
    activities: hydratedActivities,
  };
}

export interface ThemeContextValue {
  theme: ThemeTokens;
  skinId: ThemeSkinId;
  setSkinId: (skin: ThemeSkinId) => void;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  toggleThemeMode: () => void;
}

const AppContext = createContext<CoreAppContextValue | null>(null);
const SyncStatusContext = createContext<SyncStatusContextValue | null>(null);
const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface AppProviderProps {
  children: React.ReactNode;
}

export function AppProvider({ children }: AppProviderProps): React.JSX.Element {
  const initialPrefs = useMemo(() => readUiPrefsSync(), []);
  const webLaunchParams = useMemo(() => readWebLaunchParams(), []);
  const [snapshot, setSnapshot] = useState<AppStateSnapshot>(() => createCleanState());
  const [isReady, setIsReady] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [skinId, setSkinIdState] = useState<ThemeSkinId>(
    webLaunchParams.skin ?? initialPrefs.skinId ?? 'volt',
  );
  const [coachingSettings, setCoachingSettings] = useState<CoachingSettings>({
    ...DEFAULT_COACHING_SETTINGS,
    ...(initialPrefs.coachingSettings ?? {}),
  });
  const [syncState, setSyncStateRaw] = useState<LiveSyncState>({
    configured: false,
    autoSyncEnabled: true,
    status: 'idle',
    pendingPush: false,
  });
  const setSyncState = useCallback(
    (next: LiveSyncState | ((prev: LiveSyncState) => LiveSyncState)) => {
      setSyncStateRaw((prev) => {
        const candidate = typeof next === 'function' ? next(prev) : next;
        if (
          prev.configured === candidate.configured &&
          prev.autoSyncEnabled === candidate.autoSyncEnabled &&
          prev.status === candidate.status &&
          prev.pendingPush === candidate.pendingPush &&
          prev.lastRevision === candidate.lastRevision &&
          prev.lastSyncAt === candidate.lastSyncAt &&
          prev.lastError === candidate.lastError &&
          prev.lastSummary === candidate.lastSummary
        ) {
          return prev;
        }
        return candidate;
      });
    },
    [],
  );
  const theme = useMemo(() => getSkinTheme(skinId), [skinId]);
  const themeMode: ThemeMode = theme.mode;

  const syncInFlightRef = useRef<Promise<{ ok: boolean; message: string }> | null>(null);
  const localMutationSeqRef = useRef<number>(0);
  const debounceSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastForegroundSyncMsRef = useRef<number>(0);
  const lastForegroundHcSyncMsRef = useRef<number>(0);
  const lastForegroundStravaSyncMsRef = useRef<number>(0);
  const localeRef = useRef<Locale>(snapshot.profile.locale);
  localeRef.current = snapshot.profile.locale;
  const coachingSettingsRef = useRef<CoachingSettings>(coachingSettings);
  coachingSettingsRef.current = coachingSettings;
  const snapshotRef = useRef<AppStateSnapshot>(snapshot);
  snapshotRef.current = snapshot;

  // P1-15: Register provider-lifetime snapshot getter so background AI tool diagnostics never read stale unmounted refs.
  useEffect(() => {
    setAiRuntimeSnapshotProvider(() => snapshotRef.current);
    return () => {
      setAiRuntimeSnapshotProvider(null);
    };
  }, []);

  const refreshSyncConfigState = useCallback(async () => {
    const cfg = await getSyncConfig();
    setSyncState((prev) => ({
      ...prev,
      configured: cfg.serverUrl.trim().length > 0,
      autoSyncEnabled: cfg.autoSyncEnabled,
      pendingPush: Boolean(cfg.pendingPush),
      lastRevision: cfg.lastRevision,
      lastSyncAt: cfg.lastSyncAt,
      status:
        !cfg.serverUrl.trim()
          ? 'idle'
          : prev.status === 'syncing'
            ? 'syncing'
            : cfg.pendingPush
              ? 'offline_pending'
              : cfg.lastRevision
                ? 'synced'
                : 'idle',
    }));
  }, []);

  const parseRemoteSnapshotState = useCallback((snapshotJson: string, fallback: AppStateSnapshot): AppStateSnapshot => {
    const parsed = JSON.parse(snapshotJson) as { data?: Partial<AppStateSnapshot> } & Partial<AppStateSnapshot>;
    const raw = (parsed.data ?? parsed) as Partial<AppStateSnapshot> & {
      personalRecords?: PersonalRecord[];
      planRecords?: StoredTrainingPlan[];
      dailyFitnessMetrics?: DailyFitnessMetric[];
    };
    const plans: StoredTrainingPlan[] =
      Array.isArray(raw.plans) && raw.plans.length > 0 && 'plan' in (raw.plans[0] as object)
        ? (raw.plans as StoredTrainingPlan[])
        : Array.isArray(raw.planRecords)
          ? raw.planRecords
          : [];
    return {
      profile: raw.profile ?? fallback.profile,
      plans,
      activities: Array.isArray(raw.activities) ? raw.activities : [],
      prs: Array.isArray(raw.prs)
        ? raw.prs
        : Array.isArray(raw.personalRecords)
          ? raw.personalRecords
          : [],
      shoes: Array.isArray(raw.shoes) ? raw.shoes : [],
      dailyFitness: Array.isArray(raw.dailyFitness)
        ? raw.dailyFitness
        : Array.isArray(raw.dailyFitnessMetrics)
          ? raw.dailyFitnessMetrics
          : [],
      aiProviders: Array.isArray(raw.aiProviders) ? raw.aiProviders : [],
      proposals: Array.isArray(raw.proposals) ? raw.proposals : [],
    };
  }, []);

  const runBidirectionalSync = useCallback(
    async (
      reason: 'boot' | 'foreground' | 'mutation' | 'poll' | 'manual',
    ): Promise<{ ok: boolean; message: string }> => {
      if (syncInFlightRef.current) {
        return syncInFlightRef.current;
      }

      const task = (async (): Promise<{ ok: boolean; message: string }> => {
        const activeLocale = localeRef.current;
        const isZh = activeLocale === 'zh-CN';
        // P0-1: Capture local mutation sequence BEFORE any config/DB/network I/O.
        const seqBeforeSync = localMutationSeqRef.current;
        const [cfg, nativeGenAtStart] = await Promise.all([
          getSyncConfig(),
          getNativeMutationGen(),
        ]);

        if (!cfg.serverUrl.trim()) {
          setSyncState((prev) => ({
            ...prev,
            configured: false,
            autoSyncEnabled: cfg.autoSyncEnabled,
            status: 'idle',
          }));
          return {
            ok: false,
            message: isZh ? '尚未配置自托管同步服务。' : 'Sync server not configured.',
          };
        }

        if (reason !== 'manual' && !cfg.autoSyncEnabled) {
          return { ok: true, message: isZh ? '自动同步已关闭。' : 'Auto-sync disabled.' };
        }

        setSyncState((prev) => ({
          ...prev,
          configured: true,
          autoSyncEnabled: cfg.autoSyncEnabled,
          status: 'syncing',
          lastError: undefined,
        }));

        try {
          const normalizedServerUrl = normalizeSyncServerUrl(cfg.serverUrl);
          const [status, protocolVersion] = await Promise.all([
            getSyncStatus(cfg, activeLocale),
            detectSyncProtocolVersion(cfg),
          ]);
          const useV2 = protocolVersion >= 2;
          const remoteRev = status.revision;
          const knownRev = cfg.lastRevision ?? 0;

          const localState = await loadAppState();
          const untouchedDemo = isUntouchedDemoState(localState);
          const pendingPush = Boolean(cfg.pendingPush);
          const lastSyncedNativeGen = cfg.lastSyncedNativeMutationGen ?? 0;
          const nativeMutationDirty = nativeGenAtStart > lastSyncedNativeGen;
          const hasDirtyLocalChanges = pendingPush || nativeMutationDirty;
          const hasRealLocalData =
            !untouchedDemo &&
            (hasMeaningfulLocalUserState(localState) || hasDirtyLocalChanges);

          type BlobSourceEntry = {
            activityId: string;
            points?: TrackPoint[];
            localActivityIds: string[];
          };

          const buildSlimSnapshotPayload = async (
            state: AppStateSnapshot,
            localHashIndex: LocalHashIndex,
          ): Promise<{
            slimJson: string;
            blobSources: Map<string, BlobSourceEntry>;
          }> => {
            const blobSources = new Map<string, BlobSourceEntry>();
            const slimActivities: ActivityRecord[] = state.activities.map((act) => {
              if (Array.isArray(act.trackpoints)) {
                if (act.trackpoints.length === 0) {
                  const {
                    trackpoints: _omitted,
                    trackpointsHash: _omittedHash,
                    ...rest
                  } = act;
                  return {
                    ...rest,
                    trackpointCount: 0,
                  };
                }
                const hash = computeTrackpointsHash(act.trackpoints);
                if (!hash) {
                  throw new Error(
                    isZh
                      ? `活动「${act.title || act.id}」的轨迹哈希计算失败，已中止推送。`
                      : `Failed to compute trackpoints hash for activity "${act.id}"; aborted push.`,
                  );
                }
                const existingSrc = blobSources.get(hash);
                blobSources.set(hash, {
                  activityId: existingSrc?.activityId ?? act.id,
                  points: act.trackpoints,
                  localActivityIds:
                    localHashIndex.hashToActivityIds.get(hash) ??
                    existingSrc?.localActivityIds ??
                    [],
                });
                const { trackpoints: _omitted, ...rest } = act;
                return {
                  ...rest,
                  trackpointsHash: hash,
                  trackpointCount: act.trackpoints.length,
                };
              }

              const resolvedHash =
                act.trackpointsHash || localHashIndex.activityIdToHash.get(act.id);
              const candidateLocalIds = resolvedHash
                ? (localHashIndex.hashToActivityIds.get(resolvedHash) ?? [])
                : [];
              const inlinePts = resolvedHash
                ? localHashIndex.inlineByHash.get(resolvedHash)
                : undefined;

              if (
                (act.trackpointCount ?? 0) > 0 &&
                (!resolvedHash || (!inlinePts && candidateLocalIds.length === 0))
              ) {
                throw new Error(
                  isZh
                    ? `活动「${act.title || act.id}」声明有 ${act.trackpointCount} 个轨迹点，但本地缺少可解析的轨迹数据，已中止推送。`
                    : `Activity "${act.id}" declares ${act.trackpointCount} trackpoints, but neither inline points nor a resolvable local blob exists; aborted push.`,
                );
              }

              if (resolvedHash) {
                const existingSrc = blobSources.get(resolvedHash);
                const mergedLocalIds = Array.from(
                  new Set([...(existingSrc?.localActivityIds ?? []), ...candidateLocalIds]),
                );
                blobSources.set(resolvedHash, {
                  activityId: existingSrc?.activityId ?? act.id,
                  points: existingSrc?.points ?? inlinePts,
                  localActivityIds: mergedLocalIds,
                });
                if (!act.trackpointsHash) {
                  const { trackpoints: _omitted, ...rest } = act;
                  return {
                    ...rest,
                    trackpointsHash: resolvedHash,
                  };
                }
              }
              return act;
            });
            const slimJson = serializeFullJsonBackup({
              ...state,
              activities: slimActivities,
            });
            return { slimJson, blobSources };
          };

          const uploadSpecificBlobs = async (
            hashes: readonly string[],
            blobSources: Map<string, BlobSourceEntry>,
          ): Promise<void> => {
            const uniqueHashes = Array.from(
              new Set(hashes.filter((h) => typeof h === 'string' && h.length > 0)),
            );
            if (uniqueHashes.length === 0) return;

            const uploadedHashes = new Set<string>();
            let batchEntries: Array<{ hash: string; activityId?: string; points: TrackPoint[] }> = [];
            let batchBytes = 12; // '{"blobs":[]}'.length

            const flushBatch = async (): Promise<void> => {
              if (batchEntries.length === 0) return;
              const toSend = batchEntries;
              batchEntries = [];
              batchBytes = 12;
              await uploadTrackpointBlobs(toSend, cfg, activeLocale);
              for (const item of toSend) {
                uploadedHashes.add(item.hash);
              }
            };

            // Load and upload in bounded windows to avoid holding the entire history in memory.
            for (let i = 0; i < uniqueHashes.length; i += MAX_TRACKPOINT_UPLOAD_BATCH_BLOBS) {
              const windowHashes = uniqueHashes.slice(i, i + MAX_TRACKPOINT_UPLOAD_BATCH_BLOBS);
              const localIdsNeeded = new Set<string>();
              for (const hash of windowHashes) {
                if (uploadedHashes.has(hash)) continue;
                const src = blobSources.get(hash);
                if (!src) {
                  throw new Error(
                    isZh
                      ? `无法上传缺失的轨迹块 ${hash}：本地未找到对应活动来源，已中止推送。`
                      : `Cannot upload missing trackpoint blob "${hash}": no local source found; aborted push.`,
                  );
                }
                const hasValidInline = verifyTrackpointsIntegrity(src.points, hash);
                if (!hasValidInline) {
                  for (const localId of src.localActivityIds) {
                    localIdsNeeded.add(localId);
                  }
                }
              }

              const loadedMap =
                localIdsNeeded.size > 0
                  ? await repoGetActivitiesTrackpointsMap(Array.from(localIdsNeeded))
                  : new Map<string, TrackPoint[]>();

              for (const hash of windowHashes) {
                if (uploadedHashes.has(hash)) continue;
                const src = blobSources.get(hash)!;
                let verifiedPts: TrackPoint[] | undefined;
                if (verifyTrackpointsIntegrity(src.points, hash)) {
                  verifiedPts = src.points;
                } else {
                  for (const localId of src.localActivityIds) {
                    const candidate = loadedMap.get(localId);
                    if (verifyTrackpointsIntegrity(candidate, hash)) {
                      verifiedPts = candidate;
                      break;
                    }
                  }
                }
                if (!verifiedPts) {
                  throw new Error(
                    isZh
                      ? `无法上传轨迹块 ${hash}：本地数据为空或哈希校验失败，已中止推送。`
                      : `Cannot upload trackpoint blob "${hash}": local points missing or failed hash verification; aborted push.`,
                  );
                }

                const entry = { hash, activityId: src.activityId, points: verifiedPts };
                const entryBytes = estimateJsonUtf8Bytes(JSON.stringify(entry)) + 1;
                const singleRequestBytes = 12 + entryBytes;
                if (singleRequestBytes > MAX_TRACKPOINT_UPLOAD_BATCH_BYTES) {
                  throw new SyncPayloadTooLargeError(
                    isZh
                      ? `单个轨迹数据块（${hash}，${verifiedPts.length} 点，约 ${Math.round(singleRequestBytes / 1024)} KB）超出单批上传体积上限 (${Math.round(MAX_TRACKPOINT_UPLOAD_BATCH_BYTES / 1024)} KB)。`
                      : `Single trackpoint blob "${hash}" (${verifiedPts.length} pts, ~${Math.round(singleRequestBytes / 1024)} KB) exceeds the ${Math.round(MAX_TRACKPOINT_UPLOAD_BATCH_BYTES / 1024)} KB upload batch budget.`,
                  );
                }
                if (
                  batchEntries.length > 0 &&
                  (batchEntries.length >= MAX_TRACKPOINT_UPLOAD_BATCH_BLOBS ||
                    batchBytes + entryBytes > MAX_TRACKPOINT_UPLOAD_BATCH_BYTES)
                ) {
                  await flushBatch();
                }
                batchEntries.push(entry);
                batchBytes += entryBytes;
              }
            }

            await flushBatch();
          };

          const pushV2SlimWithBlobSync = async (
            state: AppStateSnapshot,
            localSummary: AppStateSnapshot,
            expectedRevision: number,
          ) => {
            const localHashIndex = await buildLocalHashIndex(localSummary);
            const { slimJson, blobSources } = await buildSlimSnapshotPayload(state, localHashIndex);
            const allHashes = Array.from(blobSources.keys());
            if (allHashes.length > 0) {
              const remoteHashSet = new Set(await fetchRemoteTrackpointHashes(cfg, activeLocale));
              const missingOnRemote = allHashes.filter((h) => !remoteHashSet.has(h));
              if (missingOnRemote.length > 0) {
                await uploadSpecificBlobs(missingOnRemote, blobSources);
              }
            }
            try {
              return await pushSyncSnapshot(slimJson, cfg, activeLocale, { expectedRevision });
            } catch (err) {
              if (err instanceof SyncMissingBlobsError && err.missingHashes.length > 0) {
                await uploadSpecificBlobs(err.missingHashes, blobSources);
                return await pushSyncSnapshot(slimJson, cfg, activeLocale, { expectedRevision });
              }
              throw err;
            }
          };

          const hydrateRemoteV2State = (
            remoteSlim: AppStateSnapshot,
            localIndexSource: AppStateSnapshot,
          ): Promise<AppStateSnapshot> =>
            hydrateRemoteV2StateWithConfig(remoteSlim, localIndexSource, cfg, activeLocale);

          const markPendingPushIfMutated = async (
            expectedSeq: number,
            expectedNativeGen?: number,
          ): Promise<boolean> => {
            const seqChanged = localMutationSeqRef.current !== expectedSeq;
            const nativeChanged =
              expectedNativeGen !== undefined &&
              (await getNativeMutationGen()) > expectedNativeGen;
            if (!seqChanged && !nativeChanged) return false;
            await saveSyncConfig({ pendingPush: true });
            setSyncState((prev) => ({
              ...prev,
              pendingPush: true,
              status: 'offline_pending',
            }));
            return true;
          };

          const mergeAndPush = async (
            baseRemoteRev: number,
          ): Promise<{ ok: boolean; message: string }> => {
            let currentRev = baseRemoteRev;
            let rollbackSaved = false;
            let mergedStats = {
              addedActivities: 0,
              mergedActivities: 0,
              addedPlans: 0,
              addedPrs: 0,
              addedShoes: 0,
              resolvedConflicts: 0,
            };

            const maxAttempts = 3; // initial attempt + up to 2 retries
            for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
              const seqBefore = localMutationSeqRef.current;
              const [attemptLocalState, attemptNativeGen] = await Promise.all([
                loadAppState({ includeTrackpoints: true }),
                getNativeMutationGen(),
              ]);
              if (localMutationSeqRef.current !== seqBefore) {
                if (attempt < maxAttempts - 1) continue;
                throw new Error(
                  isZh
                    ? '同步期间本地数据持续变更，请稍后重试。'
                    : 'Local data changed concurrently during sync; please try again.',
                );
              }
              const attemptHasRealLocalData =
                !isUntouchedDemoState(attemptLocalState) &&
                (hasMeaningfulLocalUserState(attemptLocalState) || hasDirtyLocalChanges);

              const pulled = await pullSyncSnapshot(cfg, activeLocale, {
                slim: useV2,
                persistMeta: false,
              });
              const rawRemoteState = parseRemoteSnapshotState(
                pulled.snapshotJson,
                attemptLocalState,
              );
              // Always hydrate against this attempt's freshly loaded local state (P1-8).
              const remoteState = useV2
                ? await hydrateRemoteV2State(rawRemoteState, attemptLocalState)
                : rawRemoteState;
              const { merged, stats } = mergeSyncSnapshots(attemptLocalState, remoteState);
              if (attempt === 0) {
                mergedStats = stats;
              }

              // Re-check local mutation generation before committing or clearing pendingPush (P1-11).
              if (localMutationSeqRef.current !== seqBefore) {
                if (attempt < maxAttempts - 1) continue;
                await markPendingPushIfMutated(seqBefore);
                throw new Error(
                  isZh
                    ? '同步期间本地数据发生变更，已中止覆盖，请稍后重试。'
                    : 'Local data changed during sync; aborted overwrite to protect local edits.',
                );
              }

              const localNeedsUpdate = !areSyncSnapshotsEqual(attemptLocalState, merged);
              const remoteNeedsUpdate = !areSyncSnapshotsEqual(remoteState, merged);

              if (!localNeedsUpdate && !remoteNeedsUpdate) {
                if (await markPendingPushIfMutated(seqBefore, attemptNativeGen)) {
                  if (attempt < maxAttempts - 1) continue;
                  return {
                    ok: true,
                    message: isZh ? '检测到新改动，等待下次同步。' : 'Local edits detected; queued next sync.',
                  };
                }
                await saveSyncConfig({
                  serverUrl: normalizedServerUrl,
                  lastSyncedServerUrl: normalizedServerUrl,
                  ...(pulled.revision > 0 ? { lastRevision: pulled.revision } : {}),
                  lastSyncedSha256: pulled.sha256,
                  lastSyncAt: pulled.updatedAt ?? new Date().toISOString(),
                  pendingPush: false,
                  lastSyncedNativeMutationGen: attemptNativeGen,
                });
                const summary = isZh
                  ? `已是最新 · #${pulled.revision}`
                  : `Up to date · #${pulled.revision}`;
                setSyncState({
                  configured: true,
                  autoSyncEnabled: cfg.autoSyncEnabled,
                  status: 'synced',
                  pendingPush: false,
                  lastRevision: pulled.revision,
                  lastSyncAt: pulled.updatedAt ?? new Date().toISOString(),
                  lastSummary: summary,
                });
                return { ok: true, message: summary };
              }

              let serializedMerged: string | null = null;
              let latestLocalSummary = attemptLocalState;
              if (localNeedsUpdate) {
                if (attemptHasRealLocalData && !rollbackSaved) {
                  await savePreSyncRollbackBackup(serializeFullJsonBackup(attemptLocalState));
                  rollbackSaved = true;
                }
                if (localMutationSeqRef.current !== seqBefore) {
                  if (attempt < maxAttempts - 1) continue;
                  await markPendingPushIfMutated(seqBefore);
                  throw new Error(
                    isZh
                      ? '同步期间本地数据发生变更，已中止覆盖，请稍后重试。'
                      : 'Local data changed during sync; aborted overwrite to protect local edits.',
                  );
                }
                serializedMerged = serializeFullJsonBackup(merged);
                const restored = await repoImportFullJsonBackup(serializedMerged);
                setSnapshot(restored);
                latestLocalSummary = restored;
                const mergedCounts = countSnapshotEntities(restored);
                if (mergedCounts.total > 0 && !isUntouchedDemoState(restored)) {
                  writeUiPrefs({ onboardingCompleted: true });
                  setNeedsOnboarding(false);
                }
              }

              if (!remoteNeedsUpdate) {
                if (await markPendingPushIfMutated(seqBefore, attemptNativeGen)) {
                  if (attempt < maxAttempts - 1) continue;
                  return {
                    ok: true,
                    message: isZh ? '已拉取更新，本地新改动待推送。' : 'Pulled update; local edits queued.',
                  };
                }
                await saveSyncConfig({
                  serverUrl: normalizedServerUrl,
                  lastSyncedServerUrl: normalizedServerUrl,
                  ...(pulled.revision > 0 ? { lastRevision: pulled.revision } : {}),
                  lastSyncedSha256: pulled.sha256,
                  lastSyncAt: pulled.updatedAt ?? new Date().toISOString(),
                  pendingPush: false,
                  lastSyncedNativeMutationGen: attemptNativeGen,
                });
                const summary = isZh
                  ? `已自动拉取云端更新 · #${pulled.revision}`
                  : `Pulled cloud update · #${pulled.revision}`;
                setSyncState({
                  configured: true,
                  autoSyncEnabled: cfg.autoSyncEnabled,
                  status: 'synced',
                  pendingPush: false,
                  lastRevision: pulled.revision,
                  lastSyncAt: pulled.updatedAt ?? new Date().toISOString(),
                  lastSummary: summary,
                });
                return { ok: true, message: summary };
              }

              // Always push with the revision of the snapshot this merge was derived from (P2-3).
              const expectedRevision = pulled.revision >= 0 ? pulled.revision : currentRev;
              try {
                const pushed = useV2
                  ? await pushV2SlimWithBlobSync(merged, latestLocalSummary, expectedRevision)
                  : await pushSyncSnapshot(
                      serializedMerged ?? serializeFullJsonBackup(merged),
                      cfg,
                      activeLocale,
                      { expectedRevision },
                    );
                const mutatedDuringPush = await markPendingPushIfMutated(
                  seqBefore,
                  attemptNativeGen,
                );
                if (!mutatedDuringPush) {
                  await saveSyncConfig({
                    serverUrl: normalizedServerUrl,
                    lastSyncedServerUrl: normalizedServerUrl,
                    lastSyncedNativeMutationGen: attemptNativeGen,
                  });
                }
                const totalMerged =
                  mergedStats.addedActivities +
                  mergedStats.mergedActivities +
                  mergedStats.addedPlans +
                  mergedStats.addedPrs +
                  mergedStats.addedShoes +
                  mergedStats.resolvedConflicts;
                const summary =
                  totalMerged > 0
                    ? isZh
                      ? `已合并并同步 · #${pushed.revision}`
                      : `Merged & synced · #${pushed.revision}`
                    : isZh
                      ? `已同步 · #${pushed.revision}`
                      : `Synced · #${pushed.revision}`;

                setSyncState({
                  configured: true,
                  autoSyncEnabled: cfg.autoSyncEnabled,
                  status: mutatedDuringPush ? 'offline_pending' : 'synced',
                  pendingPush: mutatedDuringPush,
                  lastRevision: pushed.revision,
                  lastSyncAt: pushed.updatedAt,
                  lastSummary: summary,
                });
                return { ok: true, message: summary };
              } catch (pushErr) {
                if (pushErr instanceof SyncConflictError && attempt < maxAttempts - 1) {
                  currentRev = pushErr.currentRevision;
                  continue;
                }
                throw pushErr;
              }
            }

            throw new Error(
              isZh
                ? '同步冲突重试次数已达上限，请稍后再试。'
                : 'Sync conflict retry limit reached; please try again.',
            );
          };

          // P0-1: If a local mutation happened while reading config / status, never overwrite via Branch A.
          if (remoteRev > knownRev && localMutationSeqRef.current !== seqBeforeSync) {
            return await mergeAndPush(remoteRev);
          }

          // Branch A: Remote ahead & no pending local edits (or local is blank/untouched demo)
          if (remoteRev > knownRev && (!hasDirtyLocalChanges || untouchedDemo)) {
            const pulled = await pullSyncSnapshot(cfg, activeLocale, {
              slim: useV2,
              persistMeta: false,
            });
            if (
              localMutationSeqRef.current !== seqBeforeSync ||
              (await getNativeMutationGen()) > nativeGenAtStart
            ) {
              return await mergeAndPush(pulled.revision);
            }
            const rawRemoteState = parseRemoteSnapshotState(pulled.snapshotJson, localState);
            const remoteState = useV2
              ? await hydrateRemoteV2State(rawRemoteState, localState)
              : rawRemoteState;
            if (
              localMutationSeqRef.current !== seqBeforeSync ||
              (await getNativeMutationGen()) > nativeGenAtStart
            ) {
              return await mergeAndPush(pulled.revision);
            }

            if (hasRealLocalData) {
              const fullLocalState = await loadAppState({ includeTrackpoints: true });
              if (
                localMutationSeqRef.current !== seqBeforeSync ||
                (await getNativeMutationGen()) > nativeGenAtStart
              ) {
                return await mergeAndPush(pulled.revision);
              }
              if (areSyncSnapshotsEqual(fullLocalState, remoteState)) {
                await saveSyncConfig({
                  serverUrl: normalizedServerUrl,
                  lastSyncedServerUrl: normalizedServerUrl,
                  ...(pulled.revision > 0 ? { lastRevision: pulled.revision } : {}),
                  lastSyncedSha256: pulled.sha256,
                  lastSyncAt: pulled.updatedAt ?? new Date().toISOString(),
                  pendingPush: false,
                  lastSyncedNativeMutationGen: nativeGenAtStart,
                });
                const summary = isZh
                  ? `已是最新 · #${pulled.revision}`
                  : `Up to date · #${pulled.revision}`;
                setSyncState({
                  configured: true,
                  autoSyncEnabled: cfg.autoSyncEnabled,
                  status: 'synced',
                  pendingPush: false,
                  lastRevision: pulled.revision,
                  lastSyncAt: pulled.updatedAt ?? new Date().toISOString(),
                  lastSummary: summary,
                });
                return { ok: true, message: summary };
              }
              // P0-12: Rollback backup errors propagate and abort BEFORE destructive import.
              await savePreSyncRollbackBackup(serializeFullJsonBackup(fullLocalState));
              if (
                localMutationSeqRef.current !== seqBeforeSync ||
                (await getNativeMutationGen()) > nativeGenAtStart
              ) {
                return await mergeAndPush(pulled.revision);
              }
            }
            const restored = await repoImportFullJsonBackup(
              useV2 ? serializeFullJsonBackup(remoteState) : pulled.snapshotJson,
            );
            setSnapshot(restored);
            const restoredCounts = countSnapshotEntities(restored);
            if (restoredCounts.total > 0 && !isUntouchedDemoState(restored)) {
              writeUiPrefs({ onboardingCompleted: true });
              setNeedsOnboarding(false);
            }
            const mutatedDuringPull = await markPendingPushIfMutated(
              seqBeforeSync,
              nativeGenAtStart,
            );
            if (!mutatedDuringPull) {
              await saveSyncConfig({
                serverUrl: normalizedServerUrl,
                lastSyncedServerUrl: normalizedServerUrl,
                ...(pulled.revision > 0 ? { lastRevision: pulled.revision } : {}),
                lastSyncedSha256: pulled.sha256,
                lastSyncAt: pulled.updatedAt ?? new Date().toISOString(),
                pendingPush: false,
                lastSyncedNativeMutationGen: nativeGenAtStart,
              });
            }
            const summary = isZh
              ? `已自动拉取云端更新 · #${pulled.revision}`
              : `Pulled cloud update · #${pulled.revision}`;
            setSyncState({
              configured: true,
              autoSyncEnabled: cfg.autoSyncEnabled,
              status: mutatedDuringPull ? 'offline_pending' : 'synced',
              pendingPush: mutatedDuringPull,
              lastRevision: pulled.revision,
              lastSyncAt: pulled.updatedAt ?? new Date().toISOString(),
              lastSummary: summary,
            });
            return { ok: true, message: summary };
          }

          // Branch B: Both remote and local changed -> lossless union merge & push
          if (remoteRev > knownRev && hasDirtyLocalChanges && hasRealLocalData) {
            return await mergeAndPush(remoteRev);
          }

          // Branch C: Remote matches knownRev (or empty cloud) & local has real data
          if (
            hasRealLocalData &&
            (hasDirtyLocalChanges || remoteRev === 0 || reason === 'manual')
          ) {
            if (localMutationSeqRef.current !== seqBeforeSync) {
              return await mergeAndPush(remoteRev);
            }
            if (useV2) {
              try {
                const pushed = await pushV2SlimWithBlobSync(localState, localState, remoteRev);
                const mutatedDuringPush = await markPendingPushIfMutated(
                  seqBeforeSync,
                  nativeGenAtStart,
                );
                if (!mutatedDuringPush) {
                  await saveSyncConfig({
                    serverUrl: normalizedServerUrl,
                    lastSyncedServerUrl: normalizedServerUrl,
                    lastSyncedNativeMutationGen: nativeGenAtStart,
                  });
                }
                const summary = pushed.unchanged
                  ? isZh
                    ? `已是最新 · #${pushed.revision}`
                    : `Up to date · #${pushed.revision}`
                  : isZh
                    ? `已自动推送 · #${pushed.revision}`
                    : `Auto-pushed · #${pushed.revision}`;
                setSyncState({
                  configured: true,
                  autoSyncEnabled: cfg.autoSyncEnabled,
                  status: mutatedDuringPush ? 'offline_pending' : 'synced',
                  pendingPush: mutatedDuringPush,
                  lastRevision: pushed.revision,
                  lastSyncAt: pushed.updatedAt,
                  lastSummary: summary,
                });
                return { ok: true, message: summary };
              } catch (pushErr) {
                if (pushErr instanceof SyncConflictError) {
                  return await mergeAndPush(pushErr.currentRevision);
                }
                throw pushErr;
              }
            }

            const fullLocalState = await loadAppState({ includeTrackpoints: true });
            if (localMutationSeqRef.current !== seqBeforeSync) {
              return await mergeAndPush(remoteRev);
            }
            const payload = serializeFullJsonBackup(fullLocalState);
            const localSha = sha256Hex(payload.trim());
            if (status.sha256 && localSha.toLowerCase() === status.sha256.toLowerCase()) {
              await saveSyncConfig({
                serverUrl: normalizedServerUrl,
                lastSyncedServerUrl: normalizedServerUrl,
                ...(remoteRev > 0 ? { lastRevision: remoteRev } : {}),
                lastSyncedSha256: status.sha256,
                lastSyncAt: status.updatedAt ?? new Date().toISOString(),
                pendingPush: false,
                lastSyncedNativeMutationGen: nativeGenAtStart,
              });
              const summary = isZh ? `已是最新 · #${remoteRev}` : `Up to date · #${remoteRev}`;
              setSyncState({
                configured: true,
                autoSyncEnabled: cfg.autoSyncEnabled,
                status: 'synced',
                pendingPush: false,
                lastRevision: remoteRev,
                lastSyncAt: status.updatedAt ?? new Date().toISOString(),
                lastSummary: summary,
              });
              return { ok: true, message: summary };
            }

            try {
              const pushed = await pushSyncSnapshot(payload, cfg, activeLocale, {
                expectedRevision: remoteRev,
              });
              const mutatedDuringPush = await markPendingPushIfMutated(
                seqBeforeSync,
                nativeGenAtStart,
              );
              if (!mutatedDuringPush) {
                await saveSyncConfig({
                  serverUrl: normalizedServerUrl,
                  lastSyncedServerUrl: normalizedServerUrl,
                  lastSyncedNativeMutationGen: nativeGenAtStart,
                });
              }
              const summary = pushed.unchanged
                ? isZh
                  ? `已是最新 · #${pushed.revision}`
                  : `Up to date · #${pushed.revision}`
                : isZh
                  ? `已自动推送 · #${pushed.revision}`
                  : `Auto-pushed · #${pushed.revision}`;
              setSyncState({
                configured: true,
                autoSyncEnabled: cfg.autoSyncEnabled,
                status: mutatedDuringPush ? 'offline_pending' : 'synced',
                pendingPush: mutatedDuringPush,
                lastRevision: pushed.revision,
                lastSyncAt: pushed.updatedAt,
                lastSummary: summary,
              });
              return { ok: true, message: summary };
            } catch (pushErr) {
              if (pushErr instanceof SyncConflictError) {
                return await mergeAndPush(pushErr.currentRevision);
              }
              throw pushErr;
            }
          }

          // Branch D: Already in sync
          const summary =
            remoteRev > 0
              ? isZh
                ? `已是最新 · #${remoteRev}`
                : `Up to date · #${remoteRev}`
              : isZh
                ? '已连接 · 暂无云端数据'
                : 'Connected · no cloud data yet';
          setSyncState({
            configured: true,
            autoSyncEnabled: cfg.autoSyncEnabled,
            status: 'synced',
            pendingPush: false,
            lastRevision: remoteRev > 0 ? remoteRev : cfg.lastRevision,
            lastSyncAt: status.updatedAt ?? cfg.lastSyncAt,
            lastSummary: summary,
          });
          return { ok: true, message: summary };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const latestCfg = await getSyncConfig();
          const silentOffline = reason !== 'manual';
          setSyncState({
            configured: true,
            autoSyncEnabled: latestCfg.autoSyncEnabled,
            status: silentOffline
              ? latestCfg.pendingPush
                ? 'offline_pending'
                : 'idle'
              : 'error',
            pendingPush: Boolean(latestCfg.pendingPush),
            lastRevision: latestCfg.lastRevision,
            lastSyncAt: latestCfg.lastSyncAt,
            lastError: silentOffline ? undefined : msg,
          });
          return { ok: false, message: msg };
        }
      })();

      syncInFlightRef.current = task;
      try {
        return await task;
      } finally {
        syncInFlightRef.current = null;
      }
    },
    [parseRemoteSnapshotState],
  );

  const markLocalDirtyAndScheduleSync = useCallback(() => {
    localMutationSeqRef.current += 1;
    void getSyncConfig().then((cfg) => {
      if (!cfg.serverUrl.trim()) return;
      void saveSyncConfig({ pendingPush: true }).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        setSyncState((prev) => ({
          ...prev,
          configured: true,
          pendingPush: true,
          status: 'error',
          lastError: msg,
        }));
      });
      setSyncState((prev) => ({
        ...prev,
        configured: true,
        pendingPush: true,
        status: prev.status === 'syncing' ? 'syncing' : 'offline_pending',
      }));
      if (!cfg.autoSyncEnabled) return;
      if (debounceSyncTimerRef.current) {
        clearTimeout(debounceSyncTimerRef.current);
      }
      debounceSyncTimerRef.current = setTimeout(() => {
        debounceSyncTimerRef.current = null;
        void runBidirectionalSync('mutation');
      }, 2500);
    });
  }, [runBidirectionalSync]);

  const refreshState = useCallback(async () => {
    setIsLoading(true);
    try {
      const [prefs] = await Promise.all([readUiPrefsAsync(), initDb()]);
      const launch = readWebLaunchParams();
      if (launch.skin) {
        setSkinIdState(launch.skin);
        writeUiPrefs({ skinId: launch.skin, themeMode: getSkinTheme(launch.skin).mode });
      } else if (prefs.skinId) {
        setSkinIdState(prefs.skinId);
      }
      if (prefs.coachingSettings) {
        setCoachingSettings((prev) => ({ ...prev, ...prefs.coachingSettings }));
      }
      let loaded = await loadAppState();
      const untouchedDemo = isUntouchedDemoState(loaded);
      const isFreshClean =
        loaded.plans.length === 0 &&
        loaded.activities.length === 0 &&
        loaded.prs.length === 0 &&
        loaded.shoes.length === 0;

      if (launch.demo) {
        const targetLocale: Locale = launch.lang ?? loaded.profile.locale;
        const seedId = loaded.plans[0]?.id;
        const isSeedPlan =
          loaded.plans.length === 1 &&
          (seedId === 'plan-hm-sub92' || seedId === 'plan-hm-sub95');
        const needsReseedForLang =
          isSeedPlan && Boolean(launch.lang) && loaded.profile.locale !== launch.lang;
        if (isFreshClean || untouchedDemo || needsReseedForLang) {
          loaded = await repoResetToSeedData(targetLocale);
          writeUiPrefs({ onboardingCompleted: true });
        }
      }
      if (launch.lang && loaded.profile.locale !== launch.lang) {
        const nextProfile: AthleteProfile = {
          ...loaded.profile,
          locale: launch.lang,
          updatedAt: new Date().toISOString(),
        };
        await repoSaveProfile(nextProfile);
        loaded = { ...loaded, profile: nextProfile };
      }

      setSnapshot(loaded);
      if (loaded.aiProviders.length === 0 && !launch.demo) {
        void maybeAutoDiscoverWebHomelabGemini(loaded).then((discovered) => {
          if (discovered) {
            setSnapshot(discovered);
          }
        });
      }

      const finalUntouchedDemo = isUntouchedDemoState(loaded);
      const finalFreshClean =
        loaded.plans.length === 0 &&
        loaded.activities.length === 0 &&
        loaded.prs.length === 0 &&
        loaded.shoes.length === 0;
      const shouldOnboard = launch.demo
        ? false
        : !prefs.onboardingCompleted && (finalFreshClean || finalUntouchedDemo);
      setNeedsOnboarding(shouldOnboard);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
      setIsReady(true);
    }
  }, []);

  useEffect(() => {
    void refreshState().then(() => refreshSyncConfigState());
  }, [refreshState, refreshSyncConfigState]);

  // Initial sync on boot once local DB hydration completes
  useEffect(() => {
    if (!isReady) return;
    void runBidirectionalSync('boot');
  }, [isReady, runBidirectionalSync]);

  const pullStravaNow = useCallback(
    async (options?: { daysBack?: number; silent?: boolean }): Promise<StravaPullResult> => {
      // Load full trackpoints so merging Strava sensor streams never drops local GPS/HR points.
      const current = await loadAppState({ includeTrackpoints: true });
      const active =
        current.plans.find((p) => p.status === 'active') ?? current.plans[0] ?? null;
      const mutableWorkouts: PlannedWorkout[] = active
        ? active.plan.weeks.flatMap((w) => w.workouts.map((wo) => ({ ...wo })))
        : [];
      const bestByCat: Partial<Record<DistanceCategory, PersonalRecord>> = {};
      for (const pr of current.prs) {
        const prev = bestByCat[pr.distanceCategory];
        if (!prev || pr.durationSec < prev.durationSec) {
          bestByCat[pr.distanceCategory] = pr;
        }
      }

      let didMutate = false;
      let newPrCount = 0;

      const result = await runStravaAutoPull({
        existingActivities: current.activities,
        athleteProfile: current.profile,
        daysBack: options?.daysBack ?? 14,
        locale: localeRef.current,
        silent: options?.silent ?? false,
        onImportActivities: async (items) => {
          for (const activity of items) {
            localMutationSeqRef.current += 1;
            let candidate = activity;
            let matchedWorkout: PlannedWorkout | undefined;
            if (active && mutableWorkouts.length > 0) {
              const match = matchActivityToPlannedWorkout(candidate, mutableWorkouts);
              if (match) {
                matchedWorkout = match.workout;
                candidate = { ...candidate, plannedWorkoutId: match.workoutId };
              }
            }
            const assignedShoeId = resolveImportedActivityShoeId(candidate, {
              shoes: current.shoes,
              matchedWorkout,
            });
            if (assignedShoeId && !candidate.shoeId) {
              candidate = { ...candidate, shoeId: assignedShoeId };
            }

            const saved = await repoSaveActivity(candidate);
            didMutate = true;

            if (active && matchedWorkout) {
              await repoUpdateWorkoutStatus(
                active.id,
                matchedWorkout.id,
                'completed',
                saved.id,
              );
              const idx = mutableWorkouts.findIndex((w) => w.id === matchedWorkout!.id);
              if (idx >= 0) {
                mutableWorkouts[idx] = {
                  ...mutableWorkouts[idx]!,
                  status: 'completed',
                  linkedActivityId: saved.id,
                };
              }
            }

            if (saved.trackpoints && saved.trackpoints.length >= 2) {
              const reconciledPts = reconcileTrackpointsToDistance(
                saved.trackpoints,
                saved.distanceMeters,
              );
              const candidates = detectBestEfforts(reconciledPts).filter(
                (cand) => cand.distanceMeters <= saved.distanceMeters,
              );
              if (candidates.length > 0) {
                const evalRes = evaluateNewPrs(
                  candidates,
                  bestByCat,
                  current.profile.fitnessVdot,
                );
                for (const cand of evalRes.newPrs) {
                  const created: PersonalRecord = {
                    id: `pr-strava-${cand.distanceCategory}-${Date.now()}-${newPrCount}`,
                    distanceCategory: cand.distanceCategory,
                    distanceMeters: cand.distanceMeters,
                    durationSec: Math.round(cand.durationSec),
                    avgPaceSecPerKm: Math.round(cand.avgPaceSecPerKm),
                    estimatedVdot: Math.round(cand.estimatedVdot * 10) / 10,
                    achievedAt: saved.startedAt,
                    source: 'gps_auto',
                    activityId: saved.id,
                    isAllTimeBest: true,
                  };
                  await repoUpsertPr(created);
                  bestByCat[cand.distanceCategory] = created;
                  newPrCount += 1;
                }
              }
            }
          }
        },
        onUpdateActivity: async (updated) => {
          localMutationSeqRef.current += 1;
          await repoSaveActivity(updated);
          didMutate = true;
        },
      });

      if (didMutate || result.importedCount > 0 || result.mergedCount > 0 || newPrCount > 0) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
        markLocalDirtyAndScheduleSync();
      }
      return result;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const syncHealthConnectNow = useCallback(
    async (options?: {
      days?: number;
      requestPermissionsIfMissing?: boolean;
      silent?: boolean;
    }): Promise<HealthConnectSyncResult> => {
      let didMutateLocal = false;
      let result: HealthConnectSyncResult | undefined;
      try {
        result = await runHealthConnectSync({
          days: options?.days ?? 14,
          requestPermissionsIfMissing: options?.requestPermissionsIfMissing ?? true,
          silent: options?.silent ?? false,
          locale: localeRef.current,
          callbacks: {
            getState: async () => {
              // P2-6: Lazy load — invoked only after healthConnectSyncRunner passes eligibility & in-flight checks.
              const current = await loadAppState({ includeTrackpoints: true });
              const active =
                current.plans.find((p) => p.status === 'active') ?? current.plans[0] ?? null;
              return {
                activities: current.activities,
                profile: current.profile,
                prs: current.prs,
                shoes: current.shoes,
                activePlan: active,
              };
            },
            saveActivity: async (act) => {
              localMutationSeqRef.current += 1;
              const saved = await repoSaveActivity(act);
              didMutateLocal = true;
              return saved;
            },
            updateWorkoutStatus: async (planId, workoutId, status, linkedId) => {
              localMutationSeqRef.current += 1;
              const updated = await repoUpdateWorkoutStatus(planId, workoutId, status, linkedId);
              if (updated) {
                didMutateLocal = true;
              }
              return updated;
            },
            upsertPr: async (pr) => {
              localMutationSeqRef.current += 1;
              const saved = await repoUpsertPr(pr);
              didMutateLocal = true;
              return saved;
            },
          },
        });
        return result;
      } finally {
        const reportedMutations = Boolean(
          result &&
            (result.backfilledCount > 0 ||
              result.mergedCount > 0 ||
              result.importedCount > 0 ||
              result.newPrCount > 0),
        );
        // P1-4: Always refresh UI and mark dirty if any write succeeded, even on partial failure.
        if (didMutateLocal || reportedMutations) {
          markLocalDirtyAndScheduleSync();
          try {
            const reloaded = await loadAppState();
            setSnapshot(reloaded);
          } catch {
            // Preserve original Health Connect sync error if state reload also fails.
          }
        }
      }
    },
    [markLocalDirtyAndScheduleSync],
  );

  // Foreground / online / gentle 60s background poll triggers
  useEffect(() => {
    if (!isReady) return;

    const triggerForeground = (force = false) => {
      const now = Date.now();
      if (!force && now - lastForegroundSyncMsRef.current < 15_000) return;
      lastForegroundSyncMsRef.current = now;
      void runBidirectionalSync('foreground');
    };

    const triggerForegroundHealthConnect = () => {
      if (Platform.OS !== 'android') return;
      const now = Date.now();
      if (now - lastForegroundHcSyncMsRef.current < 5 * 60 * 1000) return;
      lastForegroundHcSyncMsRef.current = now;
      void (async () => {
        const meta = await getHealthConnectSyncMeta();
        if (!meta.autoBackfillEnabled) return;
        await syncHealthConnectNow({
          days: 14,
          requestPermissionsIfMissing: false,
          silent: true,
        });
      })();
    };

    const triggerForegroundStrava = () => {
      const now = Date.now();
      if (now - lastForegroundStravaSyncMsRef.current < 15 * 60 * 1000) return;
      lastForegroundStravaSyncMsRef.current = now;
      void (async () => {
        const cfg = await loadStravaConfig();
        if (!cfg.autoPullEnabled || !hasStravaCredentials(cfg)) return;
        await pullStravaNow({ daysBack: 14, silent: true });
      })();
    };

    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        triggerForeground(false);
        triggerForegroundHealthConnect();
        triggerForegroundStrava();
      }
    });

    let cleanupWeb: (() => void) | undefined;
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const onVis = () => {
        if (document.visibilityState === 'visible') triggerForeground(false);
      };
      const onFocus = () => triggerForeground(false);
      const onOnline = () => triggerForeground(true);
      document.addEventListener('visibilitychange', onVis);
      window.addEventListener('focus', onFocus);
      window.addEventListener('online', onOnline);
      cleanupWeb = () => {
        document.removeEventListener('visibilitychange', onVis);
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('online', onOnline);
      };
    }

    const pollTimer = setInterval(() => {
      const isVisible =
        Platform.OS !== 'web' || typeof document === 'undefined' || document.visibilityState === 'visible';
      if (isVisible) {
        void runBidirectionalSync('poll');
      }
    }, 60_000);

    return () => {
      appSub.remove();
      cleanupWeb?.();
      clearInterval(pollTimer);
      if (debounceSyncTimerRef.current) {
        clearTimeout(debounceSyncTimerRef.current);
        debounceSyncTimerRef.current = null;
      }
    };
  }, [isReady, runBidirectionalSync, syncHealthConnectNow]);

  // Keep AudioCoach synchronized with active locale and voice/haptics/timbre settings
  useEffect(() => {
    audioCoach.configure({
      locale: snapshot.profile.locale,
      voiceLocale:
        coachingSettings.voiceLocale === 'zh-CN' || coachingSettings.voiceLocale === 'en'
          ? coachingSettings.voiceLocale
          : undefined,
      voiceEnabled: coachingSettings.voiceEnabled,
      hapticsEnabled: coachingSettings.hapticsEnabled,
      voiceIdentifier: coachingSettings.voiceIdentifier,
      voiceLanguage: coachingSettings.voiceLanguage,
      rate: coachingSettings.voiceRate ?? 1.0,
      pitch: coachingSettings.voicePitch ?? 1.0,
    });
  }, [
    snapshot.profile.locale,
    coachingSettings.voiceLocale,
    coachingSettings.voiceEnabled,
    coachingSettings.hapticsEnabled,
    coachingSettings.voiceIdentifier,
    coachingSettings.voiceLanguage,
    coachingSettings.voiceRate,
    coachingSettings.voicePitch,
  ]);

  const setSkinId = useCallback((skin: ThemeSkinId) => {
    setSkinIdState(skin);
    writeUiPrefs({
      skinId: skin,
      themeMode: getSkinTheme(skin).mode,
      coachingSettings: coachingSettingsRef.current,
    });
  }, []);

  const setThemeMode = useCallback((mode: ThemeMode) => {
    const nextSkin: ThemeSkinId = mode === 'dark' ? 'volt' : 'ekiden';
    setSkinIdState(nextSkin);
    writeUiPrefs({
      skinId: nextSkin,
      themeMode: mode,
      coachingSettings: coachingSettingsRef.current,
    });
  }, []);

  const toggleThemeMode = useCallback(() => {
    setSkinIdState((prev) => {
      const nextSkin: ThemeSkinId = prev === 'volt' ? 'ekiden' : 'volt';
      writeUiPrefs({
        skinId: nextSkin,
        themeMode: getSkinTheme(nextSkin).mode,
        coachingSettings: coachingSettingsRef.current,
      });
      return nextSkin;
    });
  }, []);

  const updateCoachingSettings = useCallback(
    (patch: Partial<CoachingSettings>) => {
      setCoachingSettings((prev) => {
        const next = { ...prev, ...patch };
        writeUiPrefs({ skinId, themeMode, coachingSettings: next });
        return next;
      });
    },
    [skinId, themeMode],
  );

  const saveProfile = useCallback(
    async (profile: AthleteProfile) => {
      localMutationSeqRef.current += 1;
      const saved = await repoSaveProfile(profile);
      setSnapshot((prev) => ({ ...prev, profile: saved }));
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const updateProfile = useCallback(
    async (patch: Partial<AthleteProfile>) => {
      const next: AthleteProfile = {
        ...snapshot.profile,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      return saveProfile(next);
    },
    [snapshot.profile, saveProfile],
  );

  const setLocale = useCallback(
    async (locale: Locale) => {
      await updateProfile({ locale });
    },
    [updateProfile],
  );

  const setUnitSystem = useCallback(
    async (unitSystem: UnitSystem) => {
      await updateProfile({ unitSystem });
    },
    [updateProfile],
  );

  const savePlan = useCallback(
    async (storedPlan: StoredTrainingPlan, options?: { setActive?: boolean }) => {
      localMutationSeqRef.current += 1;
      const saved = await repoSavePlan(storedPlan, options);
      const reloaded = await loadAppState();
      setSnapshot(reloaded);
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const setActivePlan = useCallback(
    async (planId: string) => {
      localMutationSeqRef.current += 1;
      const current = await loadAppState();
      const target = current.plans.find((p) => p.id === planId);
      if (!target) return;
      await repoSavePlan(target, { setActive: true });
      const reloaded = await loadAppState();
      setSnapshot(reloaded);
      markLocalDirtyAndScheduleSync();
    },
    [markLocalDirtyAndScheduleSync],
  );

  const toggleWorkoutVariant = useCallback(
    async (planId: string, workoutId: string, variant?: VariantChoice) => {
      localMutationSeqRef.current += 1;
      const updated = await repoToggleWorkoutVariant(planId, workoutId, variant);
      if (updated) {
        setSnapshot((prev) => ({
          ...prev,
          plans: prev.plans.map((p) => (p.id === updated.id ? updated : p)),
        }));
        markLocalDirtyAndScheduleSync();
      }
      return updated;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const updateWorkoutStatus = useCallback(
    async (
      planId: string,
      workoutId: string,
      status: WorkoutStatus,
      linkedActivityId?: string,
    ) => {
      localMutationSeqRef.current += 1;
      const updated = await repoUpdateWorkoutStatus(planId, workoutId, status, linkedActivityId);
      if (updated) {
        setSnapshot((prev) => ({
          ...prev,
          plans: prev.plans.map((p) => (p.id === updated.id ? updated : p)),
        }));
        markLocalDirtyAndScheduleSync();
      }
      return updated;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const saveActivity = useCallback(
    async (activity: ActivityRecord) => {
      localMutationSeqRef.current += 1;
      const { activity: saved, state: nextState } = await repoSaveActivityWithState(activity);
      setSnapshot(nextState);
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const loadActivityTrackpoints = useCallback(
    async (activityId: string) => repoGetActivityTrackpoints(activityId),
    [],
  );

  const loadActivitiesTrackpointsMap = useCallback(
    async (activityIds: string[]) => repoGetActivitiesTrackpointsMap(activityIds),
    [],
  );

  const deleteActivity = useCallback(
    async (activityId: string) => {
      localMutationSeqRef.current += 1;
      const deleted = await repoDeleteActivity(activityId);
      if (deleted) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
        markLocalDirtyAndScheduleSync();
      }
      return deleted;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const mergeActivitySensors = useCallback(
    async (activityId: string, payload: SensorMergePayload) => {
      localMutationSeqRef.current += 1;
      const merged = await repoMergeActivitySensors(activityId, payload);
      if (merged) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
        markLocalDirtyAndScheduleSync();
      }
      return merged;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const recalculateAllMetrics = useCallback(
    async (options?: RecalculateMetricsOptions) => {
      localMutationSeqRef.current += 1;
      const { state: nextState, report } = await repoRecalculateAllMetrics(options);
      setSnapshot(nextState);
      markLocalDirtyAndScheduleSync();
      return report;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const updateCoachMemory = useCallback(
    async (updater: (prev: CoachMemory) => CoachMemory) => {
      localMutationSeqRef.current += 1;
      const current = await loadAppState();
      const base: CoachMemory = current.profile.coachMemory ?? {
        entries: [],
        updatedAt: new Date().toISOString(),
      };
      const nextMemory: CoachMemory = {
        ...updater(base),
        updatedAt: new Date().toISOString(),
      };
      const savedProfile = await repoSaveProfile({
        ...current.profile,
        coachMemory: nextMemory,
        updatedAt: new Date().toISOString(),
      });
      setSnapshot((prev) => ({ ...prev, profile: savedProfile }));
      markLocalDirtyAndScheduleSync();
      return nextMemory;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const upsertPr = useCallback(
    async (pr: PersonalRecord) => {
      localMutationSeqRef.current += 1;
      const saved = await repoUpsertPr(pr);
      setSnapshot((prev) => {
        const idx = prev.prs.findIndex((item) => item.id === saved.id);
        const nextPrs =
          idx >= 0
            ? prev.prs.map((item) => (item.id === saved.id ? saved : item))
            : [saved, ...prev.prs];
        return { ...prev, prs: normalizePrAllTimeFlags(nextPrs) };
      });
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const deletePr = useCallback(
    async (prId: string) => {
      localMutationSeqRef.current += 1;
      const deleted = await repoDeletePr(prId);
      if (deleted) {
        setSnapshot((prev) => ({
          ...prev,
          prs: normalizePrAllTimeFlags(prev.prs.filter((item) => item.id !== prId)),
        }));
        markLocalDirtyAndScheduleSync();
      }
      return deleted;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const saveShoe = useCallback(
    async (shoe: ShoeRecord) => {
      localMutationSeqRef.current += 1;
      const saved = await repoSaveShoe(shoe);
      setSnapshot((prev) => {
        const idx = prev.shoes.findIndex((s) => s.id === saved.id);
        const nextShoes =
          idx >= 0
            ? prev.shoes.map((s) => (s.id === saved.id ? saved : s))
            : [saved, ...prev.shoes];
        return { ...prev, shoes: nextShoes };
      });
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const retireShoe = useCallback(
    async (shoeId: string, isRetired = true) => {
      localMutationSeqRef.current += 1;
      const updated = await repoRetireShoe(shoeId, isRetired);
      if (updated) {
        setSnapshot((prev) => ({
          ...prev,
          shoes: prev.shoes.map((s) => (s.id === updated.id ? updated : s)),
        }));
        markLocalDirtyAndScheduleSync();
      }
      return updated;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const saveAiProvider = useCallback(
    async (provider: AiProviderConfig) => {
      localMutationSeqRef.current += 1;
      const saved = await repoSaveAiProvider(provider);
      setSnapshot((prev) => {
        const cleared = prev.aiProviders.map((p) =>
          saved.isDefault ? { ...p, isDefault: false } : p,
        );
        const idx = cleared.findIndex((p) => p.id === saved.id);
        const nextProviders =
          idx >= 0
            ? cleared.map((p) => (p.id === saved.id ? saved : p))
            : [...cleared, saved];
        return { ...prev, aiProviders: nextProviders };
      });
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const deleteAiProvider = useCallback(
    async (providerId: string) => {
      localMutationSeqRef.current += 1;
      await repoDeleteAiProvider(providerId);
      setSnapshot((prev) => ({
        ...prev,
        aiProviders: prev.aiProviders.filter((p) => p.id !== providerId),
      }));
      markLocalDirtyAndScheduleSync();
    },
    [markLocalDirtyAndScheduleSync],
  );

  const saveProposal = useCallback(
    async (proposal: AiProposal) => {
      localMutationSeqRef.current += 1;
      const saved = await repoSaveProposal(proposal);
      setSnapshot((prev) => {
        const idx = prev.proposals.findIndex((p) => p.id === saved.id);
        const nextProposals =
          idx >= 0
            ? prev.proposals.map((p) => (p.id === saved.id ? saved : p))
            : [saved, ...prev.proposals];
        return { ...prev, proposals: nextProposals };
      });
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const resolveProposal = useCallback(
    async (proposalId: string, status: 'applied' | 'rejected' | 'reverted') => {
      localMutationSeqRef.current += 1;
      const resolved = await repoResolveProposal(proposalId, status);
      if (resolved) {
        setSnapshot((prev) => ({
          ...prev,
          proposals: prev.proposals.map((p) => (p.id === resolved.id ? resolved : p)),
        }));
        markLocalDirtyAndScheduleSync();
      }
      return resolved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const completeOnboarding = useCallback(async () => {
    writeUiPrefs({ onboardingCompleted: true });
    setNeedsOnboarding(false);
  }, []);

  const restartOnboarding = useCallback(() => {
    writeUiPrefs({ onboardingCompleted: false });
    setNeedsOnboarding(true);
  }, []);

  const resetToCleanState = useCallback(async (options?: CleanStateOptions) => {
    localMutationSeqRef.current += 1;
    const clean = await repoResetToCleanState(options);
    setSnapshot(clean);
    if (debounceSyncTimerRef.current) {
      clearTimeout(debounceSyncTimerRef.current);
      debounceSyncTimerRef.current = null;
    }
    await saveSyncConfig({ pendingPush: false });
    setSyncState((prev) => ({
      ...prev,
      pendingPush: false,
      status: prev.configured ? 'idle' : 'idle',
    }));
    if (clean.aiProviders.length === 0) {
      void maybeAutoDiscoverWebHomelabGemini(clean).then((discovered) => {
        if (discovered) {
          setSnapshot(discovered);
        }
      });
    }
    return clean;
  }, []);

  const resetToSeedData = useCallback(async () => {
    localMutationSeqRef.current += 1;
    const seeded = await repoResetToSeedData();
    setSnapshot(seeded);
    if (debounceSyncTimerRef.current) {
      clearTimeout(debounceSyncTimerRef.current);
      debounceSyncTimerRef.current = null;
    }
    await saveSyncConfig({ pendingPush: false });
    setSyncState((prev) => ({
      ...prev,
      pendingPush: false,
      status: prev.configured ? 'idle' : 'idle',
    }));
    return seeded;
  }, []);

  const exportFullJsonBackup = useCallback(async () => {
    return repoExportFullJsonBackup();
  }, []);

  const importFullJsonBackup = useCallback(
    async (jsonString: string, options?: { skipAutoSync?: boolean }) => {
      localMutationSeqRef.current += 1;
      const restored = await repoImportFullJsonBackup(jsonString);
      setSnapshot(restored);
      writeUiPrefs({ onboardingCompleted: true });
      setNeedsOnboarding(false);
      if (options?.skipAutoSync) {
        if (debounceSyncTimerRef.current) {
          clearTimeout(debounceSyncTimerRef.current);
          debounceSyncTimerRef.current = null;
        }
      } else {
        markLocalDirtyAndScheduleSync();
      }
      return restored;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const triggerSyncNow = useCallback(async () => {
    return runBidirectionalSync('manual');
  }, [runBidirectionalSync]);

  const setAutoSyncEnabled = useCallback(
    async (enabled: boolean) => {
      await saveSyncConfig({ autoSyncEnabled: enabled });
      setSyncState((prev) => ({
        ...prev,
        autoSyncEnabled: enabled,
      }));
      if (enabled) {
        void runBidirectionalSync('foreground');
      }
    },
    [runBidirectionalSync],
  );

  const refreshSyncConfig = useCallback(
    async (opts?: { syncNow?: boolean }) => {
      await refreshSyncConfigState();
      if (opts?.syncNow) {
        void runBidirectionalSync('manual');
      }
    },
    [refreshSyncConfigState, runBidirectionalSync],
  );

  const restoreLocalRollbackBackup = useCallback(async (): Promise<boolean> => {
    const raw = await loadPreSyncRollbackBackup();
    if (!raw) return false;
    localMutationSeqRef.current += 1;
    const restored = await repoImportFullJsonBackup(raw);
    setSnapshot(restored);
    markLocalDirtyAndScheduleSync();
    return true;
  }, [markLocalDirtyAndScheduleSync]);

  const forcePullFromHub = useCallback(
    async (
      overrideConfig?: SyncConfig,
    ): Promise<{ revision: number; sizeBytes: number }> => {
      const effectiveCfg = overrideConfig ?? (await getSyncConfig());
      const activeLocale = localeRef.current;
      const isZh = activeLocale === 'zh-CN';
      const normalizedUrl = normalizeSyncServerUrl(effectiveCfg.serverUrl);
      const protocolVersion = await detectSyncProtocolVersion(effectiveCfg);
      const useV2 = protocolVersion >= 2;

      const [localState, nativeGen] = await Promise.all([
        loadAppState({ includeTrackpoints: true }),
        getNativeMutationGen(),
      ]);

      const pulled = await pullSyncSnapshot(effectiveCfg, activeLocale, {
        slim: useV2,
        persistMeta: false,
      });
      const rawRemoteState = parseRemoteSnapshotState(pulled.snapshotJson, localState);
      const remoteState = useV2
        ? await hydrateRemoteV2StateWithConfig(
            rawRemoteState,
            localState,
            effectiveCfg,
            activeLocale,
          )
        : rawRemoteState;

      // P0-12: Save rollback backup BEFORE destructive import; propagate failure to abort!
      if (hasMeaningfulLocalUserState(localState) && !isUntouchedDemoState(localState)) {
        await savePreSyncRollbackBackup(serializeFullJsonBackup(localState));
      }

      if (debounceSyncTimerRef.current) {
        clearTimeout(debounceSyncTimerRef.current);
        debounceSyncTimerRef.current = null;
      }
      localMutationSeqRef.current += 1;
      const restored = await repoImportFullJsonBackup(
        useV2 ? serializeFullJsonBackup(remoteState) : pulled.snapshotJson,
      );
      setSnapshot(restored);
      if (hasMeaningfulLocalUserState(restored) && !isUntouchedDemoState(restored)) {
        writeUiPrefs({ onboardingCompleted: true });
        setNeedsOnboarding(false);
      }

      const updatedAt = pulled.updatedAt ?? new Date().toISOString();
      await saveSyncConfig({
        serverUrl: normalizedUrl,
        token: effectiveCfg.token,
        autoSyncEnabled: effectiveCfg.autoSyncEnabled,
        lastSyncedServerUrl: normalizedUrl,
        ...(pulled.revision > 0 ? { lastRevision: pulled.revision } : {}),
        lastSyncedSha256: pulled.sha256,
        lastSyncAt: updatedAt,
        pendingPush: false,
        lastSyncedNativeMutationGen: nativeGen,
      });

      const summary = isZh
        ? `已从云端覆盖拉取 · #${pulled.revision}`
        : `Force-pulled rev #${pulled.revision}`;
      setSyncState({
        configured: true,
        autoSyncEnabled: effectiveCfg.autoSyncEnabled,
        status: 'synced',
        pendingPush: false,
        lastRevision: pulled.revision,
        lastSyncAt: updatedAt,
        lastSummary: summary,
      });

      return { revision: pulled.revision, sizeBytes: pulled.sizeBytes };
    },
    [parseRemoteSnapshotState],
  );

  const restoreHistoricalRevision = useCallback(
    async (
      revision: number,
      overrideConfig?: SyncConfig,
    ): Promise<{ revision: number; sizeBytes: number }> => {
      const effectiveCfg = overrideConfig ?? (await getSyncConfig());
      const activeLocale = localeRef.current;
      const isZh = activeLocale === 'zh-CN';
      const normalizedUrl = normalizeSyncServerUrl(effectiveCfg.serverUrl);
      const protocolVersion = await detectSyncProtocolVersion(effectiveCfg);
      const useV2 = protocolVersion >= 2;

      const [localState, nativeGen] = await Promise.all([
        loadAppState({ includeTrackpoints: true }),
        getNativeMutationGen(),
      ]);

      const pulled = await pullSyncSnapshot(effectiveCfg, activeLocale, {
        revision,
        slim: useV2,
        persistMeta: false,
      });
      const rawRemoteState = parseRemoteSnapshotState(pulled.snapshotJson, localState);
      const remoteState = useV2
        ? await hydrateRemoteV2StateWithConfig(
            rawRemoteState,
            localState,
            effectiveCfg,
            activeLocale,
          )
        : rawRemoteState;

      // P0-12: Save rollback backup BEFORE destructive import; propagate failure to abort!
      if (hasMeaningfulLocalUserState(localState) && !isUntouchedDemoState(localState)) {
        await savePreSyncRollbackBackup(serializeFullJsonBackup(localState));
      }

      if (debounceSyncTimerRef.current) {
        clearTimeout(debounceSyncTimerRef.current);
        debounceSyncTimerRef.current = null;
      }
      localMutationSeqRef.current += 1;
      const restored = await repoImportFullJsonBackup(
        useV2 ? serializeFullJsonBackup(remoteState) : pulled.snapshotJson,
      );
      setSnapshot(restored);
      if (hasMeaningfulLocalUserState(restored) && !isUntouchedDemoState(restored)) {
        writeUiPrefs({ onboardingCompleted: true });
        setNeedsOnboarding(false);
      }

      const updatedAt = pulled.updatedAt ?? new Date().toISOString();
      // P0-2: Suspend automatic sync and clear pendingPush so restoring an older revision NEVER overwrites cloud head!
      await saveSyncConfig({
        serverUrl: normalizedUrl,
        token: effectiveCfg.token,
        autoSyncEnabled: false,
        lastSyncedServerUrl: normalizedUrl,
        ...(pulled.revision > 0 ? { lastRevision: pulled.revision } : {}),
        lastSyncedSha256: pulled.sha256,
        lastSyncAt: updatedAt,
        pendingPush: false,
        lastSyncedNativeMutationGen: nativeGen,
      });

      const summary = isZh
        ? `已恢复历史版本 #${pulled.revision}（自动同步已暂停）`
        : `Restored rev #${pulled.revision} (auto-sync paused)`;
      setSyncState({
        configured: true,
        autoSyncEnabled: false,
        status: 'idle',
        pendingPush: false,
        lastRevision: pulled.revision,
        lastSyncAt: updatedAt,
        lastSummary: summary,
      });

      return { revision: pulled.revision, sizeBytes: pulled.sizeBytes };
    },
    [parseRemoteSnapshotState],
  );

  const isUntouchedDemo = useMemo(() => isUntouchedDemoState(snapshot), [snapshot]);

  const locale = snapshot.profile.locale;
  const unitSystem = snapshot.profile.unitSystem;

  const activePlan = useMemo(
    () => snapshot.plans.find((p) => p.status === 'active') ?? snapshot.plans[0] ?? null,
    [snapshot.plans],
  );

  const activeAiProvider = useMemo(
    () => snapshot.aiProviders.find((p) => p.isDefault) ?? snapshot.aiProviders[0] ?? null,
    [snapshot.aiProviders],
  );

  const pendingProposals = useMemo(
    () => snapshot.proposals.filter((p) => p.status === 'pending'),
    [snapshot.proposals],
  );

  const t = useCallback(
    (key: TranslationKey, vars?: TranslationVars) => translate(locale, key, vars),
    [locale],
  );

  const value = useMemo<CoreAppContextValue>(
    () => ({
      isReady,
      isLoading,
      error,
      needsOnboarding,
      isUntouchedDemo,
      profile: snapshot.profile,
      plans: snapshot.plans,
      activePlan,
      activities: snapshot.activities,
      prs: snapshot.prs,
      shoes: snapshot.shoes,
      dailyFitness: snapshot.dailyFitness,
      aiProviders: snapshot.aiProviders,
      activeAiProvider,
      proposals: snapshot.proposals,
      pendingProposals,
      locale,
      unitSystem,
      skinId,
      themeMode,
      theme,
      coachingSettings,
      t,
      refreshState,
      saveProfile,
      updateProfile,
      setLocale,
      setUnitSystem,
      setSkinId,
      setThemeMode,
      toggleThemeMode,
      updateCoachingSettings,
      savePlan,
      setActivePlan,
      toggleWorkoutVariant,
      updateWorkoutStatus,
      saveActivity,
      loadActivityTrackpoints,
      loadActivitiesTrackpointsMap,
      deleteActivity,
      mergeActivitySensors,
      recalculateAllMetrics,
      updateCoachMemory,
      upsertPr,
      deletePr,
      saveShoe,
      retireShoe,
      saveAiProvider,
      deleteAiProvider,
      saveProposal,
      resolveProposal,
      completeOnboarding,
      restartOnboarding,
      resetToCleanState,
      resetToSeedData,
      exportFullJsonBackup,
      importFullJsonBackup,
      triggerSyncNow,
      setAutoSyncEnabled,
      refreshSyncConfig,
      restoreLocalRollbackBackup,
      forcePullFromHub,
      restoreHistoricalRevision,
      pullStravaNow,
      syncHealthConnectNow,
    }),
    [
      isReady,
      isLoading,
      error,
      needsOnboarding,
      isUntouchedDemo,
      snapshot,
      activePlan,
      activeAiProvider,
      pendingProposals,
      locale,
      unitSystem,
      skinId,
      themeMode,
      theme,
      coachingSettings,
      t,
      refreshState,
      saveProfile,
      updateProfile,
      setLocale,
      setUnitSystem,
      setSkinId,
      setThemeMode,
      toggleThemeMode,
      updateCoachingSettings,
      savePlan,
      setActivePlan,
      toggleWorkoutVariant,
      updateWorkoutStatus,
      saveActivity,
      loadActivityTrackpoints,
      loadActivitiesTrackpointsMap,
      deleteActivity,
      mergeActivitySensors,
      recalculateAllMetrics,
      updateCoachMemory,
      upsertPr,
      deletePr,
      saveShoe,
      retireShoe,
      saveAiProvider,
      deleteAiProvider,
      saveProposal,
      resolveProposal,
      completeOnboarding,
      restartOnboarding,
      resetToCleanState,
      resetToSeedData,
      exportFullJsonBackup,
      importFullJsonBackup,
      triggerSyncNow,
      setAutoSyncEnabled,
      refreshSyncConfig,
      restoreLocalRollbackBackup,
      forcePullFromHub,
      restoreHistoricalRevision,
      pullStravaNow,
      syncHealthConnectNow,
    ],
  );

  const syncStatusValue = useMemo<SyncStatusContextValue>(
    () => ({
      syncState,
      syncStatus: syncState.status,
      lastSyncError: syncState.lastError,
      pendingSyncDirty: syncState.pendingPush,
      triggerSyncNow,
      setAutoSyncEnabled,
      refreshSyncConfig,
      restoreLocalRollbackBackup,
    }),
    [
      syncState,
      triggerSyncNow,
      setAutoSyncEnabled,
      refreshSyncConfig,
      restoreLocalRollbackBackup,
    ],
  );

  const themeValue = useMemo<ThemeContextValue>(
    () => ({
      theme,
      skinId,
      setSkinId,
      themeMode,
      setThemeMode,
      toggleThemeMode,
    }),
    [theme, skinId, setSkinId, themeMode, setThemeMode, toggleThemeMode],
  );

  return (
    <ThemeContext.Provider value={themeValue}>
      <AppContext.Provider value={value}>
        <SyncStatusContext.Provider value={syncStatusValue}>
          {children}
        </SyncStatusContext.Provider>
      </AppContext.Provider>
    </ThemeContext.Provider>
  );
}

export function useSyncStatus(): SyncStatusContextValue {
  const ctx = useContext(SyncStatusContext);
  if (!ctx) {
    throw new Error('useSyncStatus must be used inside <AppProvider>.');
  }
  return ctx;
}

export function useCoreApp(): CoreAppContextValue {
  const ctx = useContext(AppContext);
  const themeCtx = useContext(ThemeContext);
  if (!ctx || !themeCtx) {
    throw new Error('useCoreApp must be used inside <AppProvider>.');
  }
  return useMemo(
    () => ({
      ...ctx,
      theme: themeCtx.theme,
      skinId: themeCtx.skinId,
      setSkinId: themeCtx.setSkinId,
      themeMode: themeCtx.themeMode,
      setThemeMode: themeCtx.setThemeMode,
      toggleThemeMode: themeCtx.toggleThemeMode,
    }),
    [ctx, themeCtx],
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  const syncCtx = useContext(SyncStatusContext);
  if (!ctx || !syncCtx) {
    throw new Error('useApp must be used inside <AppProvider>.');
  }
  return useMemo(
    () => ({
      ...ctx,
      syncState: syncCtx.syncState,
    }),
    [ctx, syncCtx.syncState],
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside <AppProvider>.');
  }
  return ctx;
}

export function useI18n(): {
  locale: Locale;
  setLocale: (locale: Locale) => Promise<void>;
  t: (key: TranslationKey, vars?: TranslationVars) => string;
} {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useI18n must be used inside <AppProvider>.');
  }
  const { locale, setLocale, t } = ctx;
  return { locale, setLocale, t };
}
