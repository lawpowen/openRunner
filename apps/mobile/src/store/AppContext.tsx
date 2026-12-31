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
  countSnapshotEntities,
  detectBestEfforts,
  evaluateNewPrs,
  matchActivityToPlannedWorkout,
  mergeSyncSnapshots,
  resolveImportedActivityShoeId,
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
  type UnitSystem,
  type VariantChoice,
  type WorkoutStatus,
} from '@openrunner/core';
import {
  deleteActivity as repoDeleteActivity,
  deleteAiProvider as repoDeleteAiProvider,
  exportFullJsonBackup as repoExportFullJsonBackup,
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
  getSyncConfig,
  getSyncStatus,
  pullSyncSnapshot,
  pushSyncSnapshot,
  saveSyncConfig,
  SyncConflictError,
} from '../services/syncClient';
import {
  getHealthConnectSyncMeta,
  runHealthConnectSync,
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

  // BYO Strava read-only pull helper
  pullStravaNow: (options?: { daysBack?: number; silent?: boolean }) => Promise<StravaPullResult>;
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

const AppContext = createContext<AppContextValue | null>(null);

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
  const [syncState, setSyncState] = useState<LiveSyncState>({
    configured: false,
    autoSyncEnabled: true,
    status: 'idle',
    pendingPush: false,
  });
  const theme = useMemo(() => getSkinTheme(skinId), [skinId]);
  const themeMode: ThemeMode = theme.mode;

  const syncInFlightRef = useRef<Promise<{ ok: boolean; message: string }> | null>(null);
  const debounceSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastForegroundSyncMsRef = useRef<number>(0);
  const lastForegroundHcSyncMsRef = useRef<number>(0);
  const lastForegroundStravaSyncMsRef = useRef<number>(0);
  const localeRef = useRef<Locale>(snapshot.profile.locale);
  localeRef.current = snapshot.profile.locale;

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
        const cfg = await getSyncConfig();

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
          const status = await getSyncStatus(cfg, activeLocale);
          const remoteRev = status.revision;
          const knownRev = cfg.lastRevision ?? 0;

          const localState = await loadAppState();
          const localCounts = countSnapshotEntities(localState);
          const untouchedDemo = isUntouchedDemoState(localState);
          const hasRealLocalData = localCounts.total > 0 && !untouchedDemo;
          const pendingPush = Boolean(cfg.pendingPush);

          const mergeAndPush = async (baseRemoteRev: number): Promise<{ ok: boolean; message: string }> => {
            const pulled = await pullSyncSnapshot(cfg, activeLocale);
            if (hasRealLocalData) {
              const preBackup = await repoExportFullJsonBackup();
              await savePreSyncRollbackBackup(preBackup);
            }
            const remoteState = parseRemoteSnapshotState(pulled.snapshotJson, localState);
            const { merged, stats } = mergeSyncSnapshots(localState, remoteState);

            const mergedBundle = JSON.stringify(
              {
                backupVersion: '1.0.0',
                app: 'openRunner',
                exportedAt: new Date().toISOString(),
                data: merged,
              },
              null,
              2,
            );
            const restored = await repoImportFullJsonBackup(mergedBundle);
            setSnapshot(restored);
            const mergedCounts = countSnapshotEntities(restored);
            if (mergedCounts.total > 0 && !isUntouchedDemoState(restored)) {
              writeUiPrefs({ onboardingCompleted: true });
              setNeedsOnboarding(false);
            }

            const pushPayload = await repoExportFullJsonBackup();
            let pushed;
            try {
              pushed = await pushSyncSnapshot(pushPayload, cfg, activeLocale, {
                expectedRevision: baseRemoteRev,
              });
            } catch (pushErr) {
              if (pushErr instanceof SyncConflictError) {
                const retryPulled = await pullSyncSnapshot(cfg, activeLocale);
                const retryRemote = parseRemoteSnapshotState(retryPulled.snapshotJson, restored);
                const retryMerged = mergeSyncSnapshots(restored, retryRemote).merged;
                const retryBundle = JSON.stringify(
                  {
                    backupVersion: '1.0.0',
                    app: 'openRunner',
                    exportedAt: new Date().toISOString(),
                    data: retryMerged,
                  },
                  null,
                  2,
                );
                const retryRestored = await repoImportFullJsonBackup(retryBundle);
                setSnapshot(retryRestored);
                const retryPayload = await repoExportFullJsonBackup();
                pushed = await pushSyncSnapshot(retryPayload, cfg, activeLocale, {
                  expectedRevision: pushErr.currentRevision,
                });
              } else {
                throw pushErr;
              }
            }

            const totalMerged =
              stats.addedActivities +
              stats.mergedActivities +
              stats.addedPlans +
              stats.addedPrs +
              stats.addedShoes +
              stats.resolvedConflicts;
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
              status: 'synced',
              pendingPush: false,
              lastRevision: pushed.revision,
              lastSyncAt: pushed.updatedAt,
              lastSummary: summary,
            });
            return { ok: true, message: summary };
          };

          // Branch A: Remote ahead & no pending local edits (or local is blank/untouched demo)
          if (remoteRev > knownRev && (!pendingPush || !hasRealLocalData)) {
            const pulled = await pullSyncSnapshot(cfg, activeLocale);
            if (hasRealLocalData) {
              const preBackup = await repoExportFullJsonBackup();
              await savePreSyncRollbackBackup(preBackup);
            }
            const restored = await repoImportFullJsonBackup(pulled.snapshotJson);
            setSnapshot(restored);
            const restoredCounts = countSnapshotEntities(restored);
            if (restoredCounts.total > 0 && !isUntouchedDemoState(restored)) {
              writeUiPrefs({ onboardingCompleted: true });
              setNeedsOnboarding(false);
            }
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

          // Branch B: Both remote and local changed -> lossless union merge & push
          if (remoteRev > knownRev && pendingPush && hasRealLocalData) {
            return await mergeAndPush(remoteRev);
          }

          // Branch C: Remote matches knownRev (or empty cloud) & local has real data
          if (hasRealLocalData && (pendingPush || remoteRev === 0 || reason === 'manual')) {
            const payload = await repoExportFullJsonBackup();
            const localSha = sha256Hex(payload.trim());
            if (status.sha256 && localSha.toLowerCase() === status.sha256.toLowerCase()) {
              await saveSyncConfig({
                lastRevision: remoteRev,
                lastSyncedSha256: status.sha256,
                lastSyncAt: status.updatedAt ?? new Date().toISOString(),
                pendingPush: false,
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
                status: 'synced',
                pendingPush: false,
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
    void getSyncConfig().then((cfg) => {
      if (!cfg.serverUrl.trim()) return;
      void saveSyncConfig({ pendingPush: true });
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
      const current = await loadAppState();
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
              const candidates = detectBestEfforts(saved.trackpoints);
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
        const result = await runHealthConnectSync({
          days: 14,
          requestPermissionsIfMissing: false,
          silent: true,
          locale: localeRef.current,
          callbacks: {
            getState: async () => {
              const current = await loadAppState();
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
            saveActivity: repoSaveActivity,
            updateWorkoutStatus: repoUpdateWorkoutStatus,
            upsertPr: repoUpsertPr,
          },
        });
        if (
          result.ok &&
          (result.backfilledCount > 0 ||
            result.mergedCount > 0 ||
            result.importedCount > 0 ||
            result.newPrCount > 0)
        ) {
          const reloaded = await loadAppState();
          setSnapshot(reloaded);
          markLocalDirtyAndScheduleSync();
        }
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
  }, [isReady, runBidirectionalSync]);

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

  const setSkinId = useCallback(
    (skin: ThemeSkinId) => {
      setSkinIdState(skin);
      writeUiPrefs({ skinId: skin, themeMode: getSkinTheme(skin).mode, coachingSettings });
    },
    [coachingSettings],
  );

  const setThemeMode = useCallback(
    (mode: ThemeMode) => {
      const nextSkin: ThemeSkinId = mode === 'dark' ? 'volt' : 'ekiden';
      setSkinIdState(nextSkin);
      writeUiPrefs({ skinId: nextSkin, themeMode: mode, coachingSettings });
    },
    [coachingSettings],
  );

  const toggleThemeMode = useCallback(() => {
    setSkinIdState((prev) => {
      const nextSkin: ThemeSkinId = prev === 'volt' ? 'ekiden' : 'volt';
      writeUiPrefs({ skinId: nextSkin, themeMode: getSkinTheme(nextSkin).mode, coachingSettings });
      return nextSkin;
    });
  }, [coachingSettings]);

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
      const updated = await repoToggleWorkoutVariant(planId, workoutId, variant);
      if (updated) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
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
      const updated = await repoUpdateWorkoutStatus(planId, workoutId, status, linkedActivityId);
      if (updated) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
        markLocalDirtyAndScheduleSync();
      }
      return updated;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const saveActivity = useCallback(
    async (activity: ActivityRecord) => {
      const { activity: saved, state: nextState } = await repoSaveActivityWithState(activity);
      setSnapshot(nextState);
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const deleteActivity = useCallback(
    async (activityId: string) => {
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
      const { state: nextState, report } = await repoRecalculateAllMetrics(options);
      setSnapshot(nextState);
      markLocalDirtyAndScheduleSync();
      return report;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const updateCoachMemory = useCallback(
    async (updater: (prev: CoachMemory) => CoachMemory) => {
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
      const saved = await repoUpsertPr(pr);
      const reloaded = await loadAppState();
      setSnapshot(reloaded);
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const deletePr = useCallback(
    async (prId: string) => {
      const deleted = await repoDeletePr(prId);
      if (deleted) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
        markLocalDirtyAndScheduleSync();
      }
      return deleted;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const saveShoe = useCallback(
    async (shoe: ShoeRecord) => {
      const saved = await repoSaveShoe(shoe);
      const reloaded = await loadAppState();
      setSnapshot(reloaded);
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const retireShoe = useCallback(
    async (shoeId: string, isRetired = true) => {
      const updated = await repoRetireShoe(shoeId, isRetired);
      if (updated) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
        markLocalDirtyAndScheduleSync();
      }
      return updated;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const saveAiProvider = useCallback(
    async (provider: AiProviderConfig) => {
      const saved = await repoSaveAiProvider(provider);
      const reloaded = await loadAppState();
      setSnapshot(reloaded);
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const deleteAiProvider = useCallback(
    async (providerId: string) => {
      await repoDeleteAiProvider(providerId);
      const reloaded = await loadAppState();
      setSnapshot(reloaded);
      markLocalDirtyAndScheduleSync();
    },
    [markLocalDirtyAndScheduleSync],
  );

  const saveProposal = useCallback(
    async (proposal: AiProposal) => {
      const saved = await repoSaveProposal(proposal);
      const reloaded = await loadAppState();
      setSnapshot(reloaded);
      markLocalDirtyAndScheduleSync();
      return saved;
    },
    [markLocalDirtyAndScheduleSync],
  );

  const resolveProposal = useCallback(
    async (proposalId: string, status: 'applied' | 'rejected' | 'reverted') => {
      const resolved = await repoResolveProposal(proposalId, status);
      if (resolved) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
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
    const restored = await repoImportFullJsonBackup(raw);
    setSnapshot(restored);
    return true;
  }, []);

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

  const value = useMemo<AppContextValue>(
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
      syncState,
      triggerSyncNow,
      setAutoSyncEnabled,
      refreshSyncConfig,
      restoreLocalRollbackBackup,
      pullStravaNow,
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
      syncState,
      triggerSyncNow,
      setAutoSyncEnabled,
      refreshSyncConfig,
      restoreLocalRollbackBackup,
      pullStravaNow,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside <AppProvider>.');
  }
  return ctx;
}

export function useTheme(): {
  theme: ThemeTokens;
  skinId: ThemeSkinId;
  setSkinId: (skin: ThemeSkinId) => void;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  toggleThemeMode: () => void;
} {
  const { theme, skinId, setSkinId, themeMode, setThemeMode, toggleThemeMode } = useApp();
  return { theme, skinId, setSkinId, themeMode, setThemeMode, toggleThemeMode };
}

export function useI18n(): {
  locale: Locale;
  setLocale: (locale: Locale) => Promise<void>;
  t: (key: TranslationKey, vars?: TranslationVars) => string;
} {
  const { locale, setLocale, t } = useApp();
  return { locale, setLocale, t };
}
