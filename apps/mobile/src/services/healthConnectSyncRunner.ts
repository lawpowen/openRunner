import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  activityNeedsPointLevelHr,
  backfillActivityFromHealthConnect,
  detectBestEfforts,
  evaluateNewPrs,
  formatHealthConnectSourceLabel,
  matchActivityToPlannedWorkout,
  planHealthConnectSyncBatch,
  reconcileTrackpointsToDistance,
  resolveImportedActivityShoeId,
  type ActivityRecord,
  type AthleteProfile,
  type DistanceCategory,
  type HealthConnectActivityHrPayload,
  type Locale,
  type PersonalRecord,
  type PlannedWorkout,
  type ShoeRecord,
  type WorkoutStatus,
} from '@openrunner/core';
import {
  getHealthConnectAvailability,
  getHealthConnectGrantedPermissions,
  isHealthConnectNativeSupported,
  readHealthConnectHeartRateAndCadence,
  readHealthConnectRunningSessions,
  requestHealthConnectPermissions,
} from './healthConnect';

export interface HealthConnectSyncMeta {
  autoBackfillEnabled: boolean;
  lastSyncAt?: string;
  lastSummary?: string;
  lastBackfilledCount?: number;
  lastMergedCount?: number;
  lastImportedCount?: number;
  lastNewPrCount?: number;
  lastMatchedWorkouts?: number;
}

export interface HealthConnectSyncCallbacks {
  getState: () => Promise<{
    activities: ActivityRecord[];
    profile: AthleteProfile;
    prs: PersonalRecord[];
    shoes?: ShoeRecord[];
    activePlan?: {
      id: string;
      plan: {
        weeks: Array<{
          workouts: PlannedWorkout[];
        }>;
      };
    } | null;
  }>;
  saveActivity: (activity: ActivityRecord) => Promise<ActivityRecord>;
  updateWorkoutStatus: (
    planId: string,
    workoutId: string,
    status: WorkoutStatus,
    linkedActivityId?: string,
  ) => Promise<unknown>;
  upsertPr: (pr: PersonalRecord) => Promise<PersonalRecord>;
}

export interface RunHealthConnectSyncOptions {
  days?: number;
  requestPermissionsIfMissing?: boolean;
  silent?: boolean;
  locale?: Locale;
  callbacks: HealthConnectSyncCallbacks;
}

export interface HealthConnectSyncResult {
  ok: boolean;
  skipped?: boolean;
  reason?:
    | 'unsupported'
    | 'unavailable'
    | 'provider_update_required'
    | 'permissions_missing'
    | 'already_running'
    | 'error';
  summary: string;
  backfilledCount: number;
  mergedCount: number;
  importedCount: number;
  newPrCount: number;
  matchedWorkouts: number;
  syncedAt?: string;
  sourcePackages: string[];
}

export interface SingleActivityHealthConnectResult {
  changed: boolean;
  merged: ActivityRecord;
  matchedHrPoints: number;
  matchedCadencePoints: number;
  sourcePackages: string[];
  sourceLabel: string;
}

const HC_META_SECURE_KEY = 'openrunner.hc_sync.meta_v1';
const HC_META_WEB_KEY = 'openrunner_hc_sync_meta_v1';
const WINDOW_PAD_MS = 2 * 60 * 1000;
const DEFAULT_SYNC_DAYS = 14;

const DEFAULT_META: HealthConnectSyncMeta = {
  autoBackfillEnabled: true,
};

let metaCache: HealthConnectSyncMeta | null = null;
let syncInFlight: Promise<HealthConnectSyncResult> | null = null;

export async function getHealthConnectSyncMeta(): Promise<HealthConnectSyncMeta> {
  if (metaCache) return { ...metaCache };
  try {
    let raw: string | null = null;
    if (Platform.OS === 'web') {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
        raw = globalThis.localStorage.getItem(HC_META_WEB_KEY);
      }
    } else {
      raw = await SecureStore.getItemAsync(HC_META_SECURE_KEY);
    }
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<HealthConnectSyncMeta>;
      const normalized: HealthConnectSyncMeta = {
        autoBackfillEnabled:
          typeof parsed.autoBackfillEnabled === 'boolean'
            ? parsed.autoBackfillEnabled
            : true,
        lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : undefined,
        lastSummary: typeof parsed.lastSummary === 'string' ? parsed.lastSummary : undefined,
        lastBackfilledCount:
          typeof parsed.lastBackfilledCount === 'number'
            ? parsed.lastBackfilledCount
            : undefined,
        lastMergedCount:
          typeof parsed.lastMergedCount === 'number' ? parsed.lastMergedCount : undefined,
        lastImportedCount:
          typeof parsed.lastImportedCount === 'number'
            ? parsed.lastImportedCount
            : undefined,
        lastNewPrCount:
          typeof parsed.lastNewPrCount === 'number' ? parsed.lastNewPrCount : undefined,
        lastMatchedWorkouts:
          typeof parsed.lastMatchedWorkouts === 'number'
            ? parsed.lastMatchedWorkouts
            : undefined,
      };
      metaCache = normalized;
      return { ...normalized };
    }
  } catch {
    // Ignore storage read errors
  }
  return { ...DEFAULT_META };
}

export async function saveHealthConnectSyncMeta(
  patch: Partial<HealthConnectSyncMeta>,
): Promise<HealthConnectSyncMeta> {
  const current = await getHealthConnectSyncMeta();
  const next: HealthConnectSyncMeta = {
    ...current,
    ...patch,
  };
  metaCache = next;
  const serialized = JSON.stringify(next);
  try {
    if (Platform.OS === 'web') {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
        globalThis.localStorage.setItem(HC_META_WEB_KEY, serialized);
      }
    } else {
      await SecureStore.setItemAsync(HC_META_SECURE_KEY, serialized);
    }
  } catch {
    // Ignore storage write errors
  }
  return { ...next };
}

function getActivityTimeWindow(activity: ActivityRecord): {
  startIso: string;
  endIso: string;
} | null {
  const startMs = Date.parse(activity.startedAt);
  if (!Number.isFinite(startMs)) return null;
  const parsedEndMs = activity.endedAt ? Date.parse(activity.endedAt) : NaN;
  const fallbackDurationMs = Math.max(
    60,
    activity.elapsedSec || activity.movingSec || 0,
  ) * 1000;
  const endMs =
    Number.isFinite(parsedEndMs) && parsedEndMs > startMs
      ? parsedEndMs
      : startMs + fallbackDurationMs;
  return {
    startIso: new Date(startMs - WINDOW_PAD_MS).toISOString(),
    endIso: new Date(endMs + WINDOW_PAD_MS).toISOString(),
  };
}

function buildSourceDisplayLabel(
  sourcePackages: ReadonlyArray<string>,
  locale: Locale,
): string {
  const firstPkg = sourcePackages.find((pkg) => pkg.trim().length > 0);
  if (!firstPkg) {
    return 'Health Connect';
  }
  const friendly = formatHealthConnectSourceLabel(firstPkg, locale);
  if (friendly.toLowerCase().includes('health connect')) {
    return friendly;
  }
  return `Health Connect · ${friendly}`;
}

export function formatHealthConnectSyncSummary(params: {
  backfilledCount: number;
  mergedCount: number;
  importedCount: number;
  newPrCount: number;
  matchedWorkouts: number;
  sourcePackages: ReadonlyArray<string>;
  locale: Locale;
}): string {
  const {
    backfilledCount,
    mergedCount,
    importedCount,
    newPrCount,
    matchedWorkouts,
    sourcePackages,
    locale,
  } = params;
  const isZh = locale === 'zh-CN';
  const totalHrUpdated = backfilledCount + mergedCount;

  if (totalHrUpdated === 0 && importedCount === 0) {
    return isZh
      ? '已同步 Health Connect，暂无新的心率或运动记录'
      : 'Synced with Health Connect — no new HR or runs found';
  }

  const hasMiFitness = sourcePackages.some((pkg) => {
    const lower = pkg.toLowerCase();
    return lower.includes('mi.health') || lower.includes('xiaomi');
  });
  const hrLabelZh = hasMiFitness ? '小米手表心率' : '手表心率';
  const hrLabelEn = hasMiFitness ? 'Xiaomi watch HR' : 'watch HR';

  const parts: string[] = [];
  if (totalHrUpdated > 0) {
    parts.push(
      isZh
        ? `已为 ${totalHrUpdated} 次跑步回填${hrLabelZh}`
        : `Backfilled ${hrLabelEn} for ${totalHrUpdated} ${totalHrUpdated === 1 ? 'run' : 'runs'}`,
    );
  }
  if (importedCount > 0) {
    parts.push(
      isZh
        ? `新增 ${importedCount} 条手表记录`
        : `imported ${importedCount} watch ${importedCount === 1 ? 'run' : 'runs'}`,
    );
  }
  if (matchedWorkouts > 0) {
    parts.push(
      isZh
        ? `已关联 ${matchedWorkouts} 节计划课表`
        : `matched ${matchedWorkouts} ${matchedWorkouts === 1 ? 'workout' : 'workouts'}`,
    );
  }
  if (newPrCount > 0) {
    parts.push(
      isZh
        ? `刷新 ${newPrCount} 项 PR`
        : `${newPrCount} new ${newPrCount === 1 ? 'PR' : 'PRs'}`,
    );
  }
  return parts.join(isZh ? '，' : ', ');
}

export async function backfillSingleActivityFromHealthConnect(
  activity: ActivityRecord,
  profile: Partial<Pick<AthleteProfile, 'restingHr' | 'maxHr' | 'gender'>>,
  locale: Locale = 'zh-CN',
): Promise<SingleActivityHealthConnectResult> {
  const window = getActivityTimeWindow(activity);
  if (!window) {
    return {
      changed: false,
      merged: activity,
      matchedHrPoints: 0,
      matchedCadencePoints: 0,
      sourcePackages: [],
      sourceLabel: 'Health Connect',
    };
  }

  const hrRes = await readHealthConnectHeartRateAndCadence(
    window.startIso,
    window.endIso,
  );
  const backfill = backfillActivityFromHealthConnect(
    activity,
    hrRes.hrSamples,
    hrRes.cadenceSamples,
    profile,
    { overwriteExisting: true },
  );

  return {
    changed: backfill.changed,
    merged: backfill.merged,
    matchedHrPoints: backfill.matchedHrPoints,
    matchedCadencePoints: backfill.matchedCadencePoints,
    sourcePackages: hrRes.sourcePackages,
    sourceLabel: buildSourceDisplayLabel(hrRes.sourcePackages, locale),
  };
}

export async function runHealthConnectSync(
  options: RunHealthConnectSyncOptions,
): Promise<HealthConnectSyncResult> {
  const days = Math.max(1, Math.min(90, Math.round(options.days ?? DEFAULT_SYNC_DAYS)));
  const initialLocale: Locale = options.locale ?? 'en';
  const initialIsZh = initialLocale === 'zh-CN';

  // Perform all eligibility & mutex checks BEFORE calling callbacks.getState()
  // so unsupported or already-running syncs never trigger lifetime trackpoint hydration.
  if (syncInFlight) {
    return {
      ok: false,
      skipped: true,
      reason: 'already_running',
      summary: initialIsZh ? 'Health Connect 正在同步中…' : 'Health Connect sync already running…',
      backfilledCount: 0,
      mergedCount: 0,
      importedCount: 0,
      newPrCount: 0,
      matchedWorkouts: 0,
      sourcePackages: [],
    };
  }

  const run = async (): Promise<HealthConnectSyncResult> => {
    if (!isHealthConnectNativeSupported()) {
      return {
        ok: false,
        skipped: true,
        reason: 'unsupported',
        summary: initialIsZh
          ? 'Health Connect 仅支持 Android 设备'
          : 'Health Connect is only available on Android',
        backfilledCount: 0,
        mergedCount: 0,
        importedCount: 0,
        newPrCount: 0,
        matchedWorkouts: 0,
        sourcePackages: [],
      };
    }

    let locale: Locale = initialLocale;
    let isZh = initialIsZh;
    let backfilledCount = 0;
    let mergedCount = 0;
    let importedCount = 0;
    let matchedWorkouts = 0;
    let newPrCount = 0;
    const allSourcePackages = new Set<string>();

    try {
      const availability = await getHealthConnectAvailability();
      if (!availability.available) {
        const reason =
          availability.status === 'provider_update_required'
            ? 'provider_update_required'
            : 'unavailable';
        return {
          ok: false,
          skipped: true,
          reason,
          summary:
            reason === 'provider_update_required'
              ? isZh
                ? '请先更新系统 Health Connect 服务'
                : 'Please update Health Connect first'
              : isZh
                ? '当前设备不支持 Health Connect'
                : 'Health Connect is unavailable on this device',
          backfilledCount: 0,
          mergedCount: 0,
          importedCount: 0,
          newPrCount: 0,
          matchedWorkouts: 0,
          sourcePackages: [],
        };
      }

      let perms = await getHealthConnectGrantedPermissions();
      if (!perms.allGranted && perms.granted.length === 0) {
        if (options.requestPermissionsIfMissing) {
          perms = await requestHealthConnectPermissions();
        }
        if (!perms.allGranted && perms.granted.length === 0) {
          return {
            ok: false,
            skipped: true,
            reason: 'permissions_missing',
            summary: isZh
              ? '尚未授予 Health Connect 心率与运动读取权限'
              : 'Health Connect permissions have not been granted yet',
            backfilledCount: 0,
            mergedCount: 0,
            importedCount: 0,
            newPrCount: 0,
            matchedWorkouts: 0,
            sourcePackages: [],
          };
        }
      }

      // Only hydrate app state & trackpoints after platform, availability, and permissions pass.
      const state = await options.callbacks.getState();
      locale = options.locale ?? state.profile.locale;
      isZh = locale === 'zh-CN';

      const cutoffMs = Date.now() - days * 86_400_000;
      const missingHrRuns = state.activities.filter((act) => {
        if (!activityNeedsPointLevelHr(act)) return false;
        const startMs = Date.parse(act.startedAt);
        return Number.isFinite(startMs) && startMs >= cutoffMs;
      });

      const hrByActivityId: Record<string, HealthConnectActivityHrPayload> = {};

      for (const act of missingHrRuns) {
        const window = getActivityTimeWindow(act);
        if (!window) continue;
        try {
          const hrRes = await readHealthConnectHeartRateAndCadence(
            window.startIso,
            window.endIso,
          );
          for (const pkg of hrRes.sourcePackages) {
            if (pkg) allSourcePackages.add(pkg);
          }
          if (hrRes.hrSamples.length > 0 || hrRes.cadenceSamples.length > 0) {
            hrByActivityId[act.id] = hrRes;
          }
        } catch {
          // Keep syncing remaining activities even if one window fails
        }
      }

      let hcSessions = [] as Awaited<ReturnType<typeof readHealthConnectRunningSessions>>;
      try {
        hcSessions = await readHealthConnectRunningSessions(days);
        for (const sess of hcSessions) {
          if (sess.sourcePackage) allSourcePackages.add(sess.sourcePackage);
        }
      } catch {
        // Still allow HR backfill from continuous samples when session read is denied
      }

      const plan = planHealthConnectSyncBatch(
        state.activities,
        hcSessions,
        hrByActivityId,
        state.profile,
      );

      for (const item of plan.backfills) {
        await options.callbacks.saveActivity(item.merged);
        if (item.sourcePackage) allSourcePackages.add(item.sourcePackage);
        backfilledCount += 1;
      }

      for (const item of plan.sessionMerges) {
        await options.callbacks.saveActivity(item.merged);
        if (item.sourcePackage) allSourcePackages.add(item.sourcePackage);
        mergedCount += 1;
      }

      // Prepare mutable workout list & PR index for newly imported watch runs
      const activePlan = state.activePlan ?? null;
      const mutableWorkouts: PlannedWorkout[] = activePlan
        ? activePlan.plan.weeks.flatMap((w) => w.workouts.map((wo) => ({ ...wo })))
        : [];
      const bestByCat: Partial<Record<DistanceCategory, PersonalRecord>> = {};
      for (const pr of state.prs) {
        const existing = bestByCat[pr.distanceCategory];
        if (!existing || pr.durationSec < existing.durationSec) {
          bestByCat[pr.distanceCategory] = pr;
        }
      }

      for (const item of plan.imports) {
        let candidate = item.activity;
        let matchedWorkout: PlannedWorkout | undefined;
        if (activePlan && mutableWorkouts.length > 0) {
          const match = matchActivityToPlannedWorkout(candidate, mutableWorkouts);
          if (match) {
            matchedWorkout = match.workout;
            candidate = { ...candidate, plannedWorkoutId: match.workoutId };
          }
        }
        const assignedShoeId = resolveImportedActivityShoeId(candidate, {
          shoes: state.shoes,
          matchedWorkout,
        });
        if (assignedShoeId && !candidate.shoeId) {
          candidate = { ...candidate, shoeId: assignedShoeId };
        }

        const saved = await options.callbacks.saveActivity(candidate);
        if (item.sourcePackage) allSourcePackages.add(item.sourcePackage);
        importedCount += 1;

        if (activePlan && matchedWorkout) {
          await options.callbacks.updateWorkoutStatus(
            activePlan.id,
            matchedWorkout.id,
            'completed',
            saved.id,
          );
          const woIdx = mutableWorkouts.findIndex((w) => w.id === matchedWorkout!.id);
          if (woIdx >= 0) {
            mutableWorkouts[woIdx] = {
              ...mutableWorkouts[woIdx]!,
              status: 'completed',
              linkedActivityId: saved.id,
            };
          }
          matchedWorkouts += 1;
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
              state.profile.fitnessVdot,
            );
            for (const cand of evalRes.newPrs) {
              const created: PersonalRecord = {
                id: `pr-hc-${cand.distanceCategory}-${Date.now()}-${newPrCount}`,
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
              await options.callbacks.upsertPr(created);
              bestByCat[cand.distanceCategory] = created;
              newPrCount += 1;
            }
          }
        }
      }

      const sourcePackages = Array.from(allSourcePackages);
      const syncedAt = new Date().toISOString();
      const summary = formatHealthConnectSyncSummary({
        backfilledCount,
        mergedCount,
        importedCount,
        newPrCount,
        matchedWorkouts,
        sourcePackages,
        locale,
      });

      await saveHealthConnectSyncMeta({
        lastSyncAt: syncedAt,
        lastSummary: summary,
        lastBackfilledCount: backfilledCount,
        lastMergedCount: mergedCount,
        lastImportedCount: importedCount,
        lastNewPrCount: newPrCount,
        lastMatchedWorkouts: matchedWorkouts,
      });

      return {
        ok: true,
        summary,
        backfilledCount,
        mergedCount,
        importedCount,
        newPrCount,
        matchedWorkouts,
        syncedAt,
        sourcePackages,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const summary = isZh
        ? `Health Connect 同步失败：${msg}`
        : `Health Connect sync failed: ${msg}`;
      if (!options.silent) {
        try {
          await saveHealthConnectSyncMeta({ lastSummary: summary });
        } catch {
          // Preserve partial mutation counts even if persisting error summary fails
        }
      }
      return {
        ok: false,
        reason: 'error',
        summary,
        backfilledCount,
        mergedCount,
        importedCount,
        newPrCount,
        matchedWorkouts,
        sourcePackages: Array.from(allSourcePackages),
      };
    }
  };

  syncInFlight = run();
  try {
    return await syncInFlight;
  } finally {
    syncInFlight = null;
  }
}
