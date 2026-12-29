import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Platform } from 'react-native';
import type {
  ActivityRecord,
  AiProposal,
  AiProviderConfig,
  AthleteProfile,
  DailyFitnessMetric,
  Locale,
  PersonalRecord,
  ShoeRecord,
  UnitSystem,
  VariantChoice,
  WorkoutStatus,
} from '@openrunner/core';
import {
  deleteAiProvider as repoDeleteAiProvider,
  exportFullJsonBackup as repoExportFullJsonBackup,
  importFullJsonBackup as repoImportFullJsonBackup,
  initDb,
  loadAppState,
  mergeActivitySensors as repoMergeActivitySensors,
  resetToSeedData as repoResetToSeedData,
  resolveProposal as repoResolveProposal,
  retireShoe as repoRetireShoe,
  saveActivity as repoSaveActivity,
  saveAiProvider as repoSaveAiProvider,
  savePlan as repoSavePlan,
  saveProfile as repoSaveProfile,
  saveProposal as repoSaveProposal,
  saveShoe as repoSaveShoe,
  toggleWorkoutVariant as repoToggleWorkoutVariant,
  updateWorkoutStatus as repoUpdateWorkoutStatus,
  upsertPr as repoUpsertPr,
  type AppStateSnapshot,
  type SensorMergePayload,
  type StoredTrainingPlan,
} from '../db/repository';
import { createSeedState } from '../db/seedData';
import { translate, type TranslationKey, type TranslationVars } from '../i18n';
import { getSkinTheme, type ThemeMode, type ThemeSkinId, type ThemeTokens } from '../theme/tokens';
import { audioCoach } from '../services/audioCoach';

export type { AppStateSnapshot, SensorMergePayload, StoredTrainingPlan };

export interface CoachingSettings {
  autoPause: boolean;
  useGapAlerts: boolean;
  voiceEnabled: boolean;
  hapticsEnabled: boolean;
  outOfZoneDurationSec: number;
  alertCooldownSec: number;
}

const DEFAULT_COACHING_SETTINGS: CoachingSettings = {
  autoPause: true,
  useGapAlerts: true,
  voiceEnabled: true,
  hapticsEnabled: true,
  outOfZoneDurationSec: 12,
  alertCooldownSec: 45,
};

const PREFS_STORAGE_KEY = 'openrunner_ui_prefs_v2';

interface StoredUiPrefs {
  skinId?: ThemeSkinId;
  themeMode?: ThemeMode;
  coachingSettings?: Partial<CoachingSettings>;
}

function readUiPrefs(): StoredUiPrefs {
  if (Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      const raw = globalThis.localStorage.getItem(PREFS_STORAGE_KEY);
      if (raw) {
        return JSON.parse(raw) as StoredUiPrefs;
      }
    } catch {
      // Ignore storage access errors
    }
  }
  return {};
}

function writeUiPrefs(prefs: StoredUiPrefs): void {
  if (Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      globalThis.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage write errors
    }
  }
}

export interface AppContextValue {
  // Hydration status
  isReady: boolean;
  isLoading: boolean;
  error: string | null;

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
  mergeActivitySensors: (
    activityId: string,
    payload: SensorMergePayload,
  ) => Promise<ActivityRecord | null>;

  upsertPr: (pr: PersonalRecord) => Promise<PersonalRecord>;
  saveShoe: (shoe: ShoeRecord) => Promise<ShoeRecord>;
  retireShoe: (shoeId: string, isRetired?: boolean) => Promise<ShoeRecord | null>;

  saveAiProvider: (provider: AiProviderConfig) => Promise<AiProviderConfig>;
  deleteAiProvider: (providerId: string) => Promise<void>;

  saveProposal: (proposal: AiProposal) => Promise<AiProposal>;
  resolveProposal: (
    proposalId: string,
    status: 'applied' | 'rejected' | 'reverted',
  ) => Promise<AiProposal | null>;

  resetToSeedData: () => Promise<AppStateSnapshot>;
  exportFullJsonBackup: () => Promise<string>;
  importFullJsonBackup: (jsonString: string) => Promise<AppStateSnapshot>;
}

const AppContext = createContext<AppContextValue | null>(null);

export interface AppProviderProps {
  children: React.ReactNode;
}

export function AppProvider({ children }: AppProviderProps): React.JSX.Element {
  const initialPrefs = useMemo(() => readUiPrefs(), []);
  const [snapshot, setSnapshot] = useState<AppStateSnapshot>(() => createSeedState());
  const [isReady, setIsReady] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [skinId, setSkinIdState] = useState<ThemeSkinId>(initialPrefs.skinId ?? 'ekiden');
  const [coachingSettings, setCoachingSettings] = useState<CoachingSettings>({
    ...DEFAULT_COACHING_SETTINGS,
    ...(initialPrefs.coachingSettings ?? {}),
  });
  const theme = useMemo(() => getSkinTheme(skinId), [skinId]);
  const themeMode: ThemeMode = theme.mode;

  const refreshState = useCallback(async () => {
    setIsLoading(true);
    try {
      await initDb();
      const loaded = await loadAppState();
      setSnapshot(loaded);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
      setIsReady(true);
    }
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  // Keep AudioCoach synchronized with active locale and voice/haptics settings
  useEffect(() => {
    audioCoach.configure({
      locale: snapshot.profile.locale,
      voiceEnabled: coachingSettings.voiceEnabled,
      hapticsEnabled: coachingSettings.hapticsEnabled,
    });
  }, [
    snapshot.profile.locale,
    coachingSettings.voiceEnabled,
    coachingSettings.hapticsEnabled,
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

  const saveProfile = useCallback(async (profile: AthleteProfile) => {
    const saved = await repoSaveProfile(profile);
    setSnapshot((prev) => ({ ...prev, profile: saved }));
    return saved;
  }, []);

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
      return saved;
    },
    [],
  );

  const setActivePlan = useCallback(async (planId: string) => {
    const current = await loadAppState();
    const target = current.plans.find((p) => p.id === planId);
    if (!target) return;
    await repoSavePlan(target, { setActive: true });
    const reloaded = await loadAppState();
    setSnapshot(reloaded);
  }, []);

  const toggleWorkoutVariant = useCallback(
    async (planId: string, workoutId: string, variant?: VariantChoice) => {
      const updated = await repoToggleWorkoutVariant(planId, workoutId, variant);
      if (updated) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
      }
      return updated;
    },
    [],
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
      }
      return updated;
    },
    [],
  );

  const saveActivity = useCallback(async (activity: ActivityRecord) => {
    const saved = await repoSaveActivity(activity);
    const reloaded = await loadAppState();
    setSnapshot(reloaded);
    return saved;
  }, []);

  const mergeActivitySensors = useCallback(
    async (activityId: string, payload: SensorMergePayload) => {
      const merged = await repoMergeActivitySensors(activityId, payload);
      if (merged) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
      }
      return merged;
    },
    [],
  );

  const upsertPr = useCallback(async (pr: PersonalRecord) => {
    const saved = await repoUpsertPr(pr);
    const reloaded = await loadAppState();
    setSnapshot(reloaded);
    return saved;
  }, []);

  const saveShoe = useCallback(async (shoe: ShoeRecord) => {
    const saved = await repoSaveShoe(shoe);
    const reloaded = await loadAppState();
    setSnapshot(reloaded);
    return saved;
  }, []);

  const retireShoe = useCallback(async (shoeId: string, isRetired = true) => {
    const updated = await repoRetireShoe(shoeId, isRetired);
    if (updated) {
      const reloaded = await loadAppState();
      setSnapshot(reloaded);
    }
    return updated;
  }, []);

  const saveAiProvider = useCallback(async (provider: AiProviderConfig) => {
    const saved = await repoSaveAiProvider(provider);
    const reloaded = await loadAppState();
    setSnapshot(reloaded);
    return saved;
  }, []);

  const deleteAiProvider = useCallback(async (providerId: string) => {
    await repoDeleteAiProvider(providerId);
    const reloaded = await loadAppState();
    setSnapshot(reloaded);
  }, []);

  const saveProposal = useCallback(async (proposal: AiProposal) => {
    const saved = await repoSaveProposal(proposal);
    const reloaded = await loadAppState();
    setSnapshot(reloaded);
    return saved;
  }, []);

  const resolveProposal = useCallback(
    async (proposalId: string, status: 'applied' | 'rejected' | 'reverted') => {
      const resolved = await repoResolveProposal(proposalId, status);
      if (resolved) {
        const reloaded = await loadAppState();
        setSnapshot(reloaded);
      }
      return resolved;
    },
    [],
  );

  const resetToSeedData = useCallback(async () => {
    const seeded = await repoResetToSeedData();
    setSnapshot(seeded);
    return seeded;
  }, []);

  const exportFullJsonBackup = useCallback(async () => {
    return repoExportFullJsonBackup();
  }, []);

  const importFullJsonBackup = useCallback(async (jsonString: string) => {
    const restored = await repoImportFullJsonBackup(jsonString);
    setSnapshot(restored);
    return restored;
  }, []);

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
      mergeActivitySensors,
      upsertPr,
      saveShoe,
      retireShoe,
      saveAiProvider,
      deleteAiProvider,
      saveProposal,
      resolveProposal,
      resetToSeedData,
      exportFullJsonBackup,
      importFullJsonBackup,
    }),
    [
      isReady,
      isLoading,
      error,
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
      mergeActivitySensors,
      upsertPr,
      saveShoe,
      retireShoe,
      saveAiProvider,
      deleteAiProvider,
      saveProposal,
      resolveProposal,
      resetToSeedData,
      exportFullJsonBackup,
      importFullJsonBackup,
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
