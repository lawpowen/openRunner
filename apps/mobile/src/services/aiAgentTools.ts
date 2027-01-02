import {
  buildFullAthleteDigest,
  calculateVdotFromRace,
  computeFitnessCurve,
  computeShoeMileageStats,
  diagnosePmcState,
  estimateThresholdPaceFromVdot,
  filterMemoryUpsertBatch,
  lockShoeMileageCheckpoint,
  parseAndRepairPatchJson,
  parseAndRepairPlanJson,
  previewPlanPatch,
  resolveShoeIdByName,
  simulateWeekLoadOutcome,
  toActivityDayKey,
  type ActivityRecord,
  type AgentToolCall,
  type AiProposal,
  type AthleteProfile,
  type CoachMemory,
  type CoachMemoryCategory,
  type DailyFitnessMetric,
  type DistanceCategory,
  type Locale,
  type OpenRunnerPatchV1,
  type OpenRunnerPlanV1,
  type PersonalRecord,
  type PlanDiffItem,
  type PlannedWorkout,
  type ShoeRecord,
  type UnitSystem,
  type VariantChoice,
  type WorkoutStatus,
  type WorkoutType,
} from '@openrunner/core';
import type {
  CoachingSettings,
  LiveSyncState,
  RecalculateMetricsOptions,
  RecalculateMetricsReport,
  StoredTrainingPlan,
} from '../store/AppContext';
import type { ThemeSkinId } from '../theme/tokens';
import { setAppIcon, isValidAppIconId } from './appIconSwitcher';
import { addDaysIso, formatIsoDate } from '../db/seedData';

export type AppNavTab = 'plan' | 'stats' | 'run' | 'ai' | 'settings';

export interface AgentSnapshotView {
  profile: AthleteProfile;
  plans: StoredTrainingPlan[];
  activePlan: StoredTrainingPlan | null;
  activities: ActivityRecord[];
  prs: PersonalRecord[];
  shoes: ShoeRecord[];
  dailyFitness: DailyFitnessMetric[];
  proposals: AiProposal[];
  coachingSettings: CoachingSettings;
  skinId: ThemeSkinId;
  syncState: LiveSyncState;
  locale: Locale;
  unitSystem: UnitSystem;
}

export interface AgentRuntimeBridge {
  getState: () => AgentSnapshotView;
  updateProfile: (patch: Partial<AthleteProfile>) => Promise<AthleteProfile>;
  updateCoachMemory: (updater: (prev: CoachMemory) => CoachMemory) => Promise<CoachMemory>;
  recalculateAllMetrics: (options?: RecalculateMetricsOptions) => Promise<RecalculateMetricsReport>;
  saveActivity: (activity: ActivityRecord) => Promise<ActivityRecord>;
  deleteActivity: (activityId: string) => Promise<boolean>;
  upsertPr: (pr: PersonalRecord) => Promise<PersonalRecord>;
  deletePr: (prId: string) => Promise<boolean>;
  saveShoe: (shoe: ShoeRecord) => Promise<ShoeRecord>;
  retireShoe: (shoeId: string, isRetired?: boolean) => Promise<ShoeRecord | null>;
  savePlan: (plan: StoredTrainingPlan, opts?: { setActive?: boolean }) => Promise<StoredTrainingPlan>;
  setActivePlan: (planId: string) => Promise<void>;
  toggleWorkoutVariant: (planId: string, workoutId: string, variant?: VariantChoice) => Promise<StoredTrainingPlan | null>;
  updateWorkoutStatus: (planId: string, workoutId: string, status: WorkoutStatus, linkedActivityId?: string) => Promise<StoredTrainingPlan | null>;
  resolveProposal: (proposalId: string, status: 'applied' | 'rejected' | 'reverted') => Promise<AiProposal | null>;
  setLocale: (locale: Locale) => Promise<void>;
  setUnitSystem: (unitSystem: UnitSystem) => Promise<void>;
  setSkinId: (skin: ThemeSkinId) => void;
  updateCoachingSettings: (patch: Partial<CoachingSettings>) => void;
  setAutoSyncEnabled: (enabled: boolean) => Promise<void>;
  triggerSyncNow: () => Promise<{ ok: boolean; message: string }>;
  resetToCleanState: () => Promise<unknown>;
  restoreLocalRollbackBackup: () => Promise<boolean>;
  navigateTab?: (tab: AppNavTab) => void;
  openActivity?: (activityId: string) => void;
  startWorkout?: (workout: PlannedWorkout) => void;
}

export interface PendingAgentAction {
  id: string;
  action: 'delete_activity' | 'reset_all_data' | 'restore_sync_rollback' | 'shoe_mileage_change';
  activityId?: string;
  shoePayload?: {
    shoeId: string;
    operation: 'update' | 'lock_mileage' | 'unlock_mileage';
    nextShoe: ShoeRecord;
  };
  label: string;
  summary: string;
  reason: string;
}

export interface AgentToolExecutionResult {
  ok: boolean;
  status: 'ok' | 'error' | 'pending_confirm';
  summary: string;
  payload: Record<string, unknown>;
  attachedPatchData?: {
    patch: OpenRunnerPatchV1;
    updatedPlan: OpenRunnerPlanV1;
    diffs: PlanDiffItem[];
    errors: string[];
    targetPlanId: string;
    applied: boolean;
  };
  attachedPlan?: OpenRunnerPlanV1;
  pendingAction?: PendingAgentAction;
}

const VALID_SKINS = new Set<ThemeSkinId>([
  'swiss', 'volt', 'chrono', 'aero', 'alpine', 'zine', 'nordic', 'heritage', 'titanium', 'ekiden',
]);

const VALID_MEMORY_CATEGORIES = new Set<CoachMemoryCategory>([
  'goal', 'preference', 'injury', 'lifestyle', 'insight', 'data_summary',
]);

function normalizeLocalCivilIso(raw: string, hour = 8): string {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number);
    return new Date(y!, (m ?? 1) - 1, d ?? 1, hour, 0, 0).toISOString();
  }
  return trimmed;
}

const RACE_DISTANCES_M: Record<DistanceCategory, number> = {
  '5K': 5000,
  '10K': 10000,
  HM: 21097.5,
  FM: 42195,
};

const TOOL_LABELS_ZH: Record<string, string> = {
  get_full_athlete_digest: '读取全量运动摘要',
  query_activities: '检索跑步记录',
  get_activity_detail: '查看单次跑步详情',
  get_fitness_and_prs: '读取体能曲线与 PR',
  get_training_plans: '读取训练计划',
  get_shoes_and_settings: '读取跑鞋与设置',
  get_coach_memory: '读取跑者记忆',
  simulate_week_load: '试算周课表负荷',
  update_coach_memory: '更新跑者记忆',
  recalculate_metrics: '重新计算负荷与体能',
  update_athlete_profile: '更新跑者档案',
  log_or_update_activity: '记录/校准跑步数据',
  manage_pr: '管理 PR 成绩',
  manage_shoe: '管理跑鞋',
  update_workout: '更新课表状态',
  apply_plan_patch: '微调训练计划',
  create_or_activate_plan: '保存并激活计划',
  resolve_pending_proposal: '处理待审批提案',
  update_app_settings: '调整应用设置',
  trigger_cloud_sync: '执行云端同步',
  navigate_or_start_workout: '跳转/启动训练',
  request_destructive_action: '请求高风险操作确认',
};

const TOOL_LABELS_EN: Record<string, string> = {
  get_full_athlete_digest: 'Full History Digest',
  query_activities: 'Query Activities',
  get_activity_detail: 'Activity Detail',
  get_fitness_and_prs: 'Fitness Curve & PRs',
  get_training_plans: 'Training Plans',
  get_shoes_and_settings: 'Shoes & Settings',
  get_coach_memory: 'Read Coach Memory',
  simulate_week_load: 'Simulate Week Load',
  update_coach_memory: 'Update Coach Memory',
  recalculate_metrics: 'Recalculate Metrics',
  update_athlete_profile: 'Update Profile',
  log_or_update_activity: 'Log / Update Run',
  manage_pr: 'Manage PR',
  manage_shoe: 'Manage Shoe',
  update_workout: 'Update Workout',
  apply_plan_patch: 'Apply Plan Patch',
  create_or_activate_plan: 'Save / Activate Plan',
  resolve_pending_proposal: 'Resolve Proposal',
  update_app_settings: 'Update App Settings',
  trigger_cloud_sync: 'Cloud Sync',
  navigate_or_start_workout: 'Navigate / Start Run',
  request_destructive_action: 'Confirm Action',
};

export function getToolDisplayLabel(toolName: string, isZh: boolean): string {
  return (isZh ? TOOL_LABELS_ZH[toolName] : TOOL_LABELS_EN[toolName]) ?? toolName;
}

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asNum(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function asBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

export async function executeConfirmedDestructiveAction(
  pending: PendingAgentAction,
  bridge: AgentRuntimeBridge,
): Promise<{ ok: boolean; summary: string }> {
  const isZh = bridge.getState().locale === 'zh-CN';
  if (pending.action === 'delete_activity') {
    if (!pending.activityId) {
      return { ok: false, summary: isZh ? '缺少跑步记录 ID' : 'Missing activity ID' };
    }
    const deleted = await bridge.deleteActivity(pending.activityId);
    return {
      ok: deleted,
      summary: deleted
        ? isZh
          ? `已删除跑步记录并重算跑鞋与体能曲线。`
          : 'Deleted activity and recomputed shoe mileage & fitness curve.'
        : isZh
          ? '未找到对应跑步记录。'
          : 'Activity not found.',
    };
  }
  if (pending.action === 'restore_sync_rollback') {
    const restored = await bridge.restoreLocalRollbackBackup();
    return {
      ok: restored,
      summary: restored
        ? isZh
          ? '已恢复同步前本地快照。'
          : 'Restored pre-sync local backup.'
        : isZh
          ? '暂无可用的同步前回滚备份。'
          : 'No pre-sync rollback backup found.',
    };
  }
  if (pending.action === 'shoe_mileage_change') {
    if (!pending.shoePayload) {
      return { ok: false, summary: isZh ? '缺少跑鞋变更信息' : 'Missing shoe change payload' };
    }
    const saved = await bridge.saveShoe({
      ...pending.shoePayload.nextShoe,
      updatedAt: new Date().toISOString(),
    });
    const opLabel =
      pending.shoePayload.operation === 'unlock_mileage'
        ? isZh
          ? '已解锁里程基准'
          : 'Unlocked mileage baseline'
        : pending.shoePayload.operation === 'lock_mileage'
          ? isZh
            ? '已更新并锁定里程基准'
            : 'Updated & locked mileage baseline'
          : isZh
            ? '已更新跑鞋里程'
            : 'Updated shoe mileage';
    return {
      ok: true,
      summary: `${opLabel} · ${saved.name}`,
    };
  }
  if (pending.action === 'reset_all_data') {
    await bridge.resetToCleanState();
    return {
      ok: true,
      summary: isZh ? '已清空本地数据。' : 'Cleared all local data.',
    };
  }
  return { ok: false, summary: isZh ? '未知操作' : 'Unknown action' };
}

export async function executeAgentTool(
  call: AgentToolCall,
  bridge: AgentRuntimeBridge,
): Promise<AgentToolExecutionResult> {
  const state = bridge.getState();
  const isZh = state.locale === 'zh-CN';
  const args = call.arguments ?? {};

  try {
    switch (call.name) {
      case 'get_full_athlete_digest': {
        const digest = buildFullAthleteDigest({
          profile: state.profile,
          prs: state.prs,
          activities: state.activities,
          dailyFitness: state.dailyFitness,
          shoes: state.shoes,
          activePlanTitle: state.activePlan?.plan.meta.title,
        });
        return {
          ok: true,
          status: 'ok',
          summary: isZh
            ? `${digest.totalActivities} 次跑步 · ${digest.totalDistanceKm} km · 有效 VDOT ${digest.realisticForecast.effectiveVdot.toFixed(1)}`
            : `${digest.totalActivities} runs · ${digest.totalDistanceKm} km · Eff. VDOT ${digest.realisticForecast.effectiveVdot.toFixed(1)}`,
          payload: { ok: true, digest },
        };
      }

      case 'query_activities': {
        const startDate = asStr(args.startDate);
        const endDate = asStr(args.endDate);
        const minKm = asNum(args.minDistanceKm);
        const maxKm = asNum(args.maxDistanceKm);
        const source = asStr(args.source);
        const missingHrOnly = asBool(args.missingHrOnly);
        const keyword = asStr(args.keyword)?.toLowerCase();
        const limit = Math.max(1, Math.min(100, Math.round(asNum(args.limit) ?? 20)));
        const offset = Math.max(0, Math.round(asNum(args.offset) ?? 0));

        const filtered = state.activities.filter((act) => {
          const day = toActivityDayKey(act.startedAt);
          if (startDate && day < startDate) return false;
          if (endDate && day > endDate) return false;
          const km = act.distanceMeters / 1000;
          if (minKm !== undefined && km < minKm) return false;
          if (maxKm !== undefined && km > maxKm) return false;
          if (source && act.source !== source) return false;
          if (missingHrOnly && act.avgHr && act.avgHr > 0) return false;
          if (keyword) {
            const hay = `${act.title ?? ''} ${act.notes ?? ''}`.toLowerCase();
            if (!hay.includes(keyword)) return false;
          }
          return true;
        });

        const totalKm = Math.round(
          (filtered.reduce((s, a) => s + a.distanceMeters, 0) / 1000) * 10,
        ) / 10;
        const page = filtered.slice(offset, offset + limit).map((a) => ({
          id: a.id,
          date: toActivityDayKey(a.startedAt),
          title: a.title ?? 'Run',
          distanceKm: Math.round((a.distanceMeters / 1000) * 100) / 100,
          movingSec: a.movingSec,
          avgPaceSecPerKm: a.avgPaceSecPerKm,
          avgGapSecPerKm: a.avgGapSecPerKm,
          avgHr: a.avgHr,
          rpe: a.rpe,
          load: a.computedTrimp ?? a.computedRtss,
          shoeId: a.shoeId,
          source: a.source,
        }));

        return {
          ok: true,
          status: 'ok',
          summary: isZh
            ? `命中 ${filtered.length} 次（共 ${totalKm} km），返回 ${page.length} 条`
            : `Matched ${filtered.length} runs (${totalKm} km), returned ${page.length}`,
          payload: { ok: true, totalMatched: filtered.length, totalKm, offset, limit, items: page },
        };
      }

      case 'get_activity_detail': {
        const activityId = asStr(args.activityId);
        const act = state.activities.find((a) => a.id === activityId);
        if (!act) {
          return {
            ok: false,
            status: 'error',
            summary: isZh ? '未找到该跑步记录' : 'Activity not found',
            payload: { ok: false, error: 'Activity not found' },
          };
        }
        const shoe = act.shoeId ? state.shoes.find((s) => s.id === act.shoeId) : undefined;
        return {
          ok: true,
          status: 'ok',
          summary: `${toActivityDayKey(act.startedAt)} · ${(act.distanceMeters / 1000).toFixed(2)} km`,
          payload: {
            ok: true,
            activity: {
              ...act,
              trackpoints: undefined,
              trackpointCount: act.trackpointCount ?? act.trackpoints?.length ?? 0,
              shoeName: shoe?.name,
            },
          },
        };
      }

      case 'get_fitness_and_prs': {
        const daysRaw = Math.round(asNum(args.days) ?? 42);
        const days = daysRaw <= 28 ? 28 : daysRaw >= 90 ? 90 : 42;
        const todayIso = formatIsoDate(new Date());
        const startIso = addDaysIso(todayIso, -(days - 1));
        const curve = computeFitnessCurve(
          state.activities.map((a) => ({
            startedAt: a.startedAt,
            distanceMeters: a.distanceMeters,
            computedTrimp: a.computedTrimp,
            computedRtss: a.computedRtss,
          })),
          startIso,
          todayIso,
        ).map((pt) => ({
          date: pt.date,
          distKm: Math.round((pt.totalDistanceMeters / 1000) * 10) / 10,
          load: Math.round(pt.dailyLoad * 10) / 10,
          ctl: Math.round(pt.ctl * 10) / 10,
          atl: Math.round(pt.atl * 10) / 10,
          tsb: Math.round(pt.tsb * 10) / 10,
        }));
        const latest = curve[curve.length - 1];
        const diagnostics = diagnosePmcState({
          activities: state.activities,
          dailyFitness: state.dailyFitness,
          referenceDateIso: todayIso,
          profile: state.profile,
        });
        return {
          ok: true,
          status: 'ok',
          summary: latest
            ? `CTL ${latest.ctl} · ATL ${latest.atl} · TSB ${latest.tsb >= 0 ? '+' : ''}${latest.tsb} · ${state.prs.length} PRs`
            : `${state.prs.length} PRs`,
          payload: { ok: true, days, latest, diagnostics, curve, prs: state.prs },
        };
      }

      case 'get_training_plans': {
        const planId = asStr(args.planId);
        const weekNumber = asNum(args.weekNumber);
        if (planId || weekNumber !== undefined) {
          const target =
            (planId ? state.plans.find((p) => p.id === planId) : state.activePlan) ?? null;
          if (!target) {
            return {
              ok: false,
              status: 'error',
              summary: isZh ? '未找到对应训练计划' : 'Plan not found',
              payload: { ok: false, error: 'Plan not found' },
            };
          }
          const weeks =
            weekNumber !== undefined
              ? target.plan.weeks.filter((w) => w.weekNumber === Math.round(weekNumber))
              : target.plan.weeks;
          return {
            ok: true,
            status: 'ok',
            summary: `${target.plan.meta.title} (${weeks.length}w)`,
            payload: {
              ok: true,
              planId: target.id,
              title: target.plan.meta.title,
              status: target.status,
              startDate: target.plan.meta.startDate,
              weeks,
            },
          };
        }
        return {
          ok: true,
          status: 'ok',
          summary: isZh ? `共 ${state.plans.length} 份计划` : `${state.plans.length} plans`,
          payload: {
            ok: true,
            plans: state.plans.map((p) => ({
              id: p.id,
              title: p.plan.meta.title,
              status: p.status,
              startDate: p.plan.meta.startDate,
              totalWeeks: p.plan.weeks.length,
            })),
          },
        };
      }

      case 'get_shoes_and_settings': {
        const enrichedShoes = state.shoes.map((shoe) => {
          const stats = computeShoeMileageStats(shoe, state.activities);
          return {
            ...shoe,
            totalKm: Number((stats.totalMeters / 1000).toFixed(2)),
            totalRuns: stats.totalRuns,
            baselineKm: Number((stats.baselineMeters / 1000).toFixed(2)),
            baselineDate: stats.baselineDate,
            baselineRuns: stats.baselineRuns,
            postBaselineKm: Number((stats.postBaselineMeters / 1000).toFixed(2)),
            postBaselineRuns: stats.postBaselineRuns,
            remainingKm: Number((stats.remainingMeters / 1000).toFixed(2)),
            wearPct: Number(stats.wearPct.toFixed(1)),
            mileageLocked: stats.isLocked,
            isRetired: shoe.isRetired,
          };
        });
        return {
          ok: true,
          status: 'ok',
          summary: isZh
            ? `${state.shoes.length} 双跑鞋 · 皮肤 ${state.skinId} · ${state.syncState.status}`
            : `${state.shoes.length} shoes · skin ${state.skinId} · ${state.syncState.status}`,
          payload: {
            ok: true,
            shoes: enrichedShoes,
            settings: {
              locale: state.locale,
              unitSystem: state.unitSystem,
              skinId: state.skinId,
              coachingSettings: state.coachingSettings,
              syncState: state.syncState,
            },
            pendingProposals: state.proposals.filter((p) => p.status === 'pending'),
          },
        };
      }

      case 'simulate_week_load': {
        const planId = asStr(args.planId);
        const target =
          (planId ? state.plans.find((p) => p.id === planId) : state.activePlan) ?? null;
        if (!target) {
          return {
            ok: false,
            status: 'error',
            summary: isZh ? '当前没有可试算的训练计划' : 'No training plan available to simulate',
            payload: { ok: false, error: 'Plan not found' },
          };
        }
        const weekNumber = asNum(args.weekNumber);
        const scaleFactor = asNum(args.scaleFactor);
        const skipWorkoutIds = Array.isArray(args.skipWorkoutIds)
          ? args.skipWorkoutIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : undefined;
        const sim = simulateWeekLoadOutcome({
          plan: target.plan,
          weekNumber: weekNumber !== undefined ? Math.round(weekNumber) : undefined,
          activities: state.activities,
          profile: state.profile,
          referenceDateIso: formatIsoDate(new Date()),
          scaleFactor,
          skipWorkoutIds,
        });
        return {
          ok: true,
          status: 'ok',
          summary: isZh
            ? `第 ${sim.weekNumber} 周预计 ${sim.totalProjectedDistanceKm.toFixed(1)} km · 期末 ATL ${sim.endOfWeekAtl.toFixed(1)} · TSB ${sim.endOfWeekTsb >= 0 ? '+' : ''}${sim.endOfWeekTsb.toFixed(1)}`
            : `Wk ${sim.weekNumber}: ${sim.totalProjectedDistanceKm.toFixed(1)} km · post-wk ATL ${sim.endOfWeekAtl.toFixed(1)} · TSB ${sim.endOfWeekTsb >= 0 ? '+' : ''}${sim.endOfWeekTsb.toFixed(1)}`,
          payload: { ok: true, simulation: sim },
        };
      }

      case 'get_coach_memory': {
        const mem = state.profile.coachMemory ?? { entries: [], updatedAt: '' };
        return {
          ok: true,
          status: 'ok',
          summary: isZh ? `${mem.entries.length} 条长期记忆` : `${mem.entries.length} memories`,
          payload: { ok: true, coachMemory: mem },
        };
      }

      case 'update_coach_memory': {
        const runnerSummary = asStr(args.runnerSummary);
        const upsertRaw = Array.isArray(args.upsertEntries) ? args.upsertEntries : [];
        const removeIds = Array.isArray(args.removeEntryIds)
          ? args.removeEntryIds.filter((x): x is string => typeof x === 'string')
          : [];
        const markOrganized = Boolean(args.markOrganized);
        const nowIso = new Date().toISOString();

        const candidates = upsertRaw
          .map((rawItem) => {
            const item = rawItem as Record<string, unknown>;
            const content = asStr(item?.content);
            const rawCat = asStr(item?.category) as CoachMemoryCategory | undefined;
            if (!content || !rawCat || !VALID_MEMORY_CATEGORIES.has(rawCat)) return null;
            return {
              id: asStr(item?.id),
              category: rawCat,
              content,
            };
          })
          .filter((c): c is NonNullable<typeof c> => c !== null);

        const filtered = filterMemoryUpsertBatch(candidates);

        const updatedMem = await bridge.updateCoachMemory((prev) => {
          const entries = prev.entries.filter((e) => !removeIds.includes(e.id));
          for (let i = 0; i < filtered.accepted.length; i += 1) {
            const item = filtered.accepted[i]!;
            const existingIdx = item.id
              ? entries.findIndex((e) => e.id === item.id)
              : entries.findIndex(
                  (e) =>
                    e.category === item.category &&
                    e.content.trim().toLowerCase() === item.content.toLowerCase(),
                );
            if (existingIdx >= 0) {
              entries[existingIdx] = {
                ...entries[existingIdx]!,
                content: item.content,
                source: 'ai',
                updatedAt: nowIso,
              };
            } else {
              entries.unshift({
                id: item.id ?? `mem-${Date.now()}-${i}`,
                category: item.category,
                content: item.content,
                source: 'ai',
                updatedAt: nowIso,
              });
            }
          }
          return {
            entries: entries.slice(0, 60),
            runnerSummary: runnerSummary ?? prev.runnerSummary,
            lastOrganizedAt: markOrganized ? nowIso : prev.lastOrganizedAt,
            updatedAt: nowIso,
          };
        });

        const rejectedInfo = filtered.rejected.map((r) => ({
          category: r.entry.category,
          content: r.entry.content,
          code: r.code,
          reason: r.reason,
        }));

        const summary = isZh
          ? `已保存 ${filtered.accepted.length} 条个人记忆（当前共 ${updatedMem.entries.length} 条）${rejectedInfo.length > 0 ? `，已拦截 ${rejectedInfo.length} 条通用公式/定义` : ''}`
          : `Saved ${filtered.accepted.length} personal memor${filtered.accepted.length === 1 ? 'y' : 'ies'} (${updatedMem.entries.length} total)${rejectedInfo.length > 0 ? `, blocked ${rejectedInfo.length} generic formula(s)` : ''}`;

        // Deliberately omit raw `mem-...` IDs from write receipt so models never echo them in chat prose
        return {
          ok: true,
          status: 'ok',
          summary,
          payload: {
            ok: true,
            savedCount: filtered.accepted.length,
            totalEntries: updatedMem.entries.length,
            rejectedEntries: rejectedInfo,
            summary,
          },
        };
      }

      case 'recalculate_metrics': {
        const report = await bridge.recalculateAllMetrics({
          forceActivityLoad: asBool(args.forceActivityLoad) ?? true,
          recomputeFitnessCurve: asBool(args.recomputeFitnessCurve) ?? true,
          recomputeShoes: asBool(args.recomputeShoes) ?? true,
          rescanPrs: asBool(args.rescanPrs) ?? true,
          calibrateVdot: asBool(args.calibrateVdot) ?? false,
          targetVdot: asNum(args.targetVdot),
        });
        const summary = isZh
          ? `更新 ${report.updatedActivities} 次负荷 · CTL ${report.before.ctl.toFixed(1)}→${report.after.ctl.toFixed(1)} · ATL ${report.after.atl.toFixed(1)} · TSB ${report.after.tsb >= 0 ? '+' : ''}${report.after.tsb.toFixed(1)}${report.newPrsAdded > 0 ? ` · 新增 ${report.newPrsAdded} PR` : ''}${report.calibratedVdot ? ` · VDOT ${report.after.vdot.toFixed(1)}` : ''}`
          : `Updated ${report.updatedActivities} runs · CTL ${report.before.ctl.toFixed(1)}→${report.after.ctl.toFixed(1)} · TSB ${report.after.tsb.toFixed(1)}`;
        return {
          ok: true,
          status: 'ok',
          summary,
          payload: { ok: true, summary, report },
        };
      }

      case 'update_athlete_profile': {
        const patch: Partial<AthleteProfile> = {};
        if (asStr(args.displayName)) patch.displayName = asStr(args.displayName);
        const gender = asStr(args.gender);
        if (gender === 'male' || gender === 'female' || gender === 'other') patch.gender = gender;
        const birthYear = asNum(args.birthYear);
        if (birthYear && birthYear >= 1920 && birthYear <= new Date().getFullYear() - 5) {
          patch.birthYear = Math.round(birthYear);
        }
        const heightCm = asNum(args.heightCm);
        if (heightCm && heightCm >= 100 && heightCm <= 250) patch.heightCm = heightCm;
        const weightKg = asNum(args.weightKg);
        if (weightKg && weightKg >= 25 && weightKg <= 250) patch.weightKg = weightKg;
        if (typeof args.bio === 'string') patch.bio = args.bio.trim() || undefined;
        const vdot = asNum(args.fitnessVdot);
        if (vdot && vdot >= 20 && vdot <= 90) {
          patch.fitnessVdot = Math.round(vdot * 10) / 10;
          if (asNum(args.thresholdPaceSecPerKm) === undefined) {
            patch.thresholdPaceSecPerKm = estimateThresholdPaceFromVdot(patch.fitnessVdot);
          }
        }
        const threshold = asNum(args.thresholdPaceSecPerKm);
        if (threshold && threshold >= 150 && threshold <= 600) {
          patch.thresholdPaceSecPerKm = Math.round(threshold);
        }
        const maxHr = asNum(args.maxHr);
        if (maxHr && maxHr >= 120 && maxHr <= 230) patch.maxHr = Math.round(maxHr);
        const restingHr = asNum(args.restingHr);
        if (restingHr && restingHr >= 30 && restingHr <= 110) patch.restingHr = Math.round(restingHr);
        const allowDirect = asBool(args.allowOsAiDirectWrite);
        if (allowDirect !== undefined) patch.allowOsAiDirectWrite = allowDirect;

        const saved = await bridge.updateProfile(patch);
        return {
          ok: true,
          status: 'ok',
          summary: isZh
            ? `已更新档案（${saved.displayName} · VDOT ${saved.fitnessVdot.toFixed(1)}）`
            : `Updated profile (${saved.displayName} · VDOT ${saved.fitnessVdot.toFixed(1)})`,
          payload: { ok: true, profile: saved },
        };
      }

      case 'log_or_update_activity': {
        const activityId = asStr(args.activityId);
        const existing = activityId ? state.activities.find((a) => a.id === activityId) : undefined;
        const shoeName = asStr(args.shoeName);
        const resolvedShoeId =
          asStr(args.shoeId) ??
          (shoeName
            ? state.shoes.find((s) => s.name.toLowerCase() === shoeName.toLowerCase())?.id
            : undefined);

        if (existing) {
          const nextMeters =
            asNum(args.distanceKm) !== undefined
              ? Math.round(asNum(args.distanceKm)! * 1000)
              : existing.distanceMeters;
          const nextDur =
            asNum(args.durationSec) !== undefined
              ? Math.round(asNum(args.durationSec)!)
              : existing.movingSec || existing.elapsedSec;
          const nextPace =
            nextMeters > 0 && nextDur > 0
              ? Math.round((nextDur / nextMeters) * 1000)
              : existing.avgPaceSecPerKm;
          const updated: ActivityRecord = {
            ...existing,
            title: asStr(args.title) ?? existing.title,
            startedAt: asStr(args.startedAt)
              ? normalizeLocalCivilIso(asStr(args.startedAt)!, 8)
              : existing.startedAt,
            distanceMeters: nextMeters,
            movingSec: nextDur,
            elapsedSec: Math.max(nextDur, existing.elapsedSec === existing.movingSec ? nextDur : existing.elapsedSec),
            avgPaceSecPerKm: nextPace,
            avgHr: asNum(args.avgHr) !== undefined ? Math.round(asNum(args.avgHr)!) : existing.avgHr,
            maxHr: asNum(args.maxHr) !== undefined ? Math.round(asNum(args.maxHr)!) : existing.maxHr,
            avgCadenceSpm:
              asNum(args.avgCadenceSpm) !== undefined
                ? Math.round(asNum(args.avgCadenceSpm)!)
                : existing.avgCadenceSpm,
            rpe: asNum(args.rpe) !== undefined ? Math.min(10, Math.max(1, Math.round(asNum(args.rpe)!))) : existing.rpe,
            shoeId: resolvedShoeId ?? existing.shoeId,
            plannedWorkoutId: asStr(args.plannedWorkoutId) ?? existing.plannedWorkoutId,
            notes: typeof args.notes === 'string' ? args.notes.trim() || undefined : existing.notes,
          };
          const saved = await bridge.saveActivity(updated);
          return {
            ok: true,
            status: 'ok',
            summary: isZh
              ? `已更新 ${saved.title ?? '跑步记录'}（${(saved.distanceMeters / 1000).toFixed(2)} km）`
              : `Updated ${saved.title ?? 'run'} (${(saved.distanceMeters / 1000).toFixed(2)} km)`,
            payload: { ok: true, activityId: saved.id },
          };
        }

        const distKm = asNum(args.distanceKm);
        const durSec = asNum(args.durationSec);
        if (!distKm || distKm <= 0 || !durSec || durSec <= 0) {
          return {
            ok: false,
            status: 'error',
            summary: isZh ? '新增跑步需要有效的 distanceKm 和 durationSec' : 'New run requires valid distanceKm and durationSec',
            payload: { ok: false, error: 'Missing distanceKm or durationSec' },
          };
        }
        const startedAtRaw = asStr(args.startedAt) ?? new Date().toISOString();
        const startedAt = normalizeLocalCivilIso(startedAtRaw, 8);
        const endedMs = (Date.parse(startedAt) || Date.now()) + Math.round(durSec) * 1000;
        const srcRaw = asStr(args.source);
        const source =
          srcRaw === 'treadmill' || srcRaw === 'phone_gps' ? srcRaw : 'manual';
        const meters = Math.round(distKm * 1000);
        const created: ActivityRecord = {
          id: `act-ai-${Date.now()}`,
          source,
          title: asStr(args.title) ?? (isZh ? `AI 记录 ${distKm.toFixed(1)} km` : `Run ${distKm.toFixed(1)} km`),
          startedAt,
          endedAt: new Date(endedMs).toISOString(),
          elapsedSec: Math.round(durSec),
          movingSec: Math.round(durSec),
          distanceMeters: meters,
          avgPaceSecPerKm: Math.round((durSec / meters) * 1000),
          elevationGainMeters: 0,
          elevationLossMeters: 0,
          avgHr: asNum(args.avgHr) !== undefined ? Math.round(asNum(args.avgHr)!) : undefined,
          maxHr: asNum(args.maxHr) !== undefined ? Math.round(asNum(args.maxHr)!) : undefined,
          avgCadenceSpm: asNum(args.avgCadenceSpm) !== undefined ? Math.round(asNum(args.avgCadenceSpm)!) : undefined,
          rpe: asNum(args.rpe) !== undefined ? Math.min(10, Math.max(1, Math.round(asNum(args.rpe)!))) : undefined,
          shoeId: resolvedShoeId,
          plannedWorkoutId: asStr(args.plannedWorkoutId),
          notes: asStr(args.notes),
          laps: [],
        };
        const saved = await bridge.saveActivity(created);
        return {
          ok: true,
          status: 'ok',
          summary: isZh
            ? `已记录 ${saved.title}（${(saved.distanceMeters / 1000).toFixed(2)} km）`
            : `Logged ${saved.title} (${(saved.distanceMeters / 1000).toFixed(2)} km)`,
          payload: { ok: true, activityId: saved.id },
        };
      }

      case 'manage_pr': {
        const action = asStr(args.action);
        if (action === 'delete') {
          const prId = asStr(args.prId);
          if (!prId) return { ok: false, status: 'error', summary: 'Missing prId', payload: { ok: false } };
          const ok = await bridge.deletePr(prId);
          return { ok, status: ok ? 'ok' : 'error', summary: ok ? (isZh ? '已删除 PR 记录' : 'Deleted PR') : 'PR not found', payload: { ok } };
        }
        const cat = asStr(args.distanceCategory) as DistanceCategory | undefined;
        const durSec = asNum(args.durationSec);
        if (!cat || !RACE_DISTANCES_M[cat] || !durSec || durSec <= 0) {
          return {
            ok: false,
            status: 'error',
            summary: isZh ? '缺少有效的距离类型或用时' : 'Invalid distanceCategory or durationSec',
            payload: { ok: false },
          };
        }
        const distM = RACE_DISTANCES_M[cat];
        const achievedAtRaw = asStr(args.achievedAt) ?? formatIsoDate(new Date());
        const achievedAt = normalizeLocalCivilIso(achievedAtRaw, 8);
        const vdot = Math.round(calculateVdotFromRace(distM, durSec) * 10) / 10;
        const srcRaw = asStr(args.source);
        const source: PersonalRecord['source'] =
          srcRaw === 'manual_training' || srcRaw === 'gps_auto' || srcRaw === 'imported_gpx'
            ? srcRaw
            : 'manual_race';
        const pr: PersonalRecord = {
          id: asStr(args.prId) ?? `pr-ai-${cat}-${Date.now()}`,
          distanceCategory: cat,
          distanceMeters: distM,
          durationSec: Math.round(durSec),
          avgPaceSecPerKm: Math.round((durSec / distM) * 1000),
          estimatedVdot: vdot,
          achievedAt,
          source,
          raceName: asStr(args.raceName),
          isAllTimeBest: false,
        };
        const saved = await bridge.upsertPr(pr);
        return {
          ok: true,
          status: 'ok',
          summary: isZh
            ? `已保存 ${cat} PR（VDOT ${saved.estimatedVdot.toFixed(1)}）`
            : `Saved ${cat} PR (VDOT ${saved.estimatedVdot.toFixed(1)})`,
          payload: { ok: true, pr: saved },
        };
      }

      case 'manage_shoe': {
        const action = asStr(args.action);
        const name = asStr(args.name);
        const resolvedId = asStr(args.shoeId) ?? (name ? resolveShoeIdByName(state.shoes, name) : undefined);
        const findShoe = () => (resolvedId ? state.shoes.find((s) => s.id === resolvedId) : undefined);

        if (action === 'retire' || action === 'unretire') {
          const target = findShoe();
          if (!target) return { ok: false, status: 'error', summary: isZh ? '未找到对应跑鞋' : 'Shoe not found', payload: { ok: false } };
          const updated = await bridge.retireShoe(target.id, action === 'retire');
          return {
            ok: Boolean(updated),
            status: updated ? 'ok' : 'error',
            summary: updated
              ? isZh
                ? `${action === 'retire' ? '已退役' : '已恢复'} ${updated.name}`
                : `${action === 'retire' ? 'Retired' : 'Restored'} ${updated.name}`
              : 'Shoe not found',
            payload: { ok: Boolean(updated) },
          };
        }

        if (action === 'lock_mileage' || action === 'unlock_mileage') {
          const existing = findShoe();
          if (!existing) {
            return { ok: false, status: 'error', summary: isZh ? '未找到对应跑鞋' : 'Shoe not found', payload: { ok: false } };
          }
          const currentStats = computeShoeMileageStats(existing, state.activities);
          const beforeKm = (currentStats.totalMeters / 1000).toFixed(2);
          const beforeDate = existing.mileageBaselineDate ?? (isZh ? '未设基准' : 'none');

          if (action === 'unlock_mileage') {
            const nextShoe: ShoeRecord = {
              ...existing,
              mileageLocked: false,
              updatedAt: new Date().toISOString(),
            };
            if (existing.mileageLocked) {
              const summary = isZh
                ? `${existing.name}\n当前：${beforeKm} km · ${currentStats.totalRuns} 次（已锁定至 ${beforeDate}）\n变更后：解除里程锁定（保留当前基准值，可重新编辑）`
                : `${existing.name}\nBefore: ${beforeKm} km · ${currentStats.totalRuns} runs (LOCKED thru ${beforeDate})\nAfter: Unlock mileage baseline`;
              const pendingAction: PendingAgentAction = {
                id: `confirm-shoe-${Date.now()}`,
                action: 'shoe_mileage_change',
                shoePayload: { shoeId: existing.id, operation: 'unlock_mileage', nextShoe },
                label: isZh ? '确认解锁跑鞋里程基准' : 'Confirm Unlock Shoe Mileage',
                summary,
                reason: isZh
                  ? '该跑鞋里程基准已锁定，需你手动确认后才会解锁。'
                  : 'This shoe mileage baseline is locked. Explicit confirmation is required to unlock.',
              };
              return {
                ok: true,
                status: 'pending_confirm',
                summary: pendingAction.label,
                payload: { ok: true, requiresConfirmation: true, awaitingUserConfirmation: true, summary },
                pendingAction,
              };
            }
            const saved = await bridge.saveShoe(nextShoe);
            return {
              ok: true,
              status: 'ok',
              summary: isZh ? `已解锁 ${saved.name}` : `Unlocked ${saved.name}`,
              payload: { ok: true, shoe: saved },
            };
          }

          // action === 'lock_mileage'
          const totalKmArg = asNum(args.totalDistanceKm) ?? asNum(args.initialDistanceKm);
          const nextTotalMeters =
            totalKmArg !== undefined
              ? Math.max(0, Math.round(totalKmArg * 1000))
              : currentStats.totalMeters;
          const nextBaselineDate = (asStr(args.mileageBaselineDate) ?? formatIsoDate(new Date())).slice(0, 10);
          const nextBaselineRuns =
            asNum(args.mileageBaselineRuns) !== undefined
              ? Math.max(0, Math.round(asNum(args.mileageBaselineRuns)!))
              : currentStats.totalRuns;
          const lockedShoe = lockShoeMileageCheckpoint(existing, {
            totalDistanceMeters: nextTotalMeters,
            baselineDate: nextBaselineDate,
            baselineRuns: nextBaselineRuns,
          });
          const afterKm = (lockedShoe.initialDistanceMeters / 1000).toFixed(2);

          if (existing.mileageLocked) {
            const summary = isZh
              ? `${existing.name}\n变更前：${beforeKm} km · ${currentStats.totalRuns} 次（锁定至 ${beforeDate}）\n变更后：${afterKm} km · ${lockedShoe.mileageBaselineRuns ?? 0} 次（重新锁定至 ${nextBaselineDate}）`
              : `${existing.name}\nBefore: ${beforeKm} km · ${currentStats.totalRuns} runs (locked thru ${beforeDate})\nAfter: ${afterKm} km · ${lockedShoe.mileageBaselineRuns ?? 0} runs (re-locked thru ${nextBaselineDate})`;
            const pendingAction: PendingAgentAction = {
              id: `confirm-shoe-${Date.now()}`,
              action: 'shoe_mileage_change',
              shoePayload: { shoeId: existing.id, operation: 'lock_mileage', nextShoe: lockedShoe },
              label: isZh ? '确认修改已锁定的跑鞋基准' : 'Confirm Locked Shoe Recalibration',
              summary,
              reason: isZh
                ? '该跑鞋已锁定历史里程基准，请核对新旧里程后再确认覆盖。'
                : 'This shoe already has a locked mileage baseline. Please confirm the change.',
            };
            return {
              ok: true,
              status: 'pending_confirm',
              summary: pendingAction.label,
              payload: { ok: true, requiresConfirmation: true, awaitingUserConfirmation: true, summary },
              pendingAction,
            };
          }

          const saved = await bridge.saveShoe(lockedShoe);
          return {
            ok: true,
            status: 'ok',
            summary: isZh
              ? `已锁定 ${saved.name} 里程基准：${afterKm} km（截至 ${nextBaselineDate}）`
              : `Locked ${saved.name} at ${afterKm} km thru ${nextBaselineDate}`,
            payload: { ok: true, shoe: saved },
          };
        }

        if (action === 'update' && resolvedId) {
          const existing = findShoe();
          if (!existing) return { ok: false, status: 'error', summary: isZh ? '未找到对应跑鞋' : 'Shoe not found', payload: { ok: false } };

          const reqInitKm = asNum(args.initialDistanceKm);
          const reqBaselineDate = asStr(args.mileageBaselineDate)?.slice(0, 10);
          const reqBaselineRuns = asNum(args.mileageBaselineRuns);
          const nextInitMeters =
            reqInitKm !== undefined ? Math.max(0, Math.round(reqInitKm * 1000)) : existing.initialDistanceMeters;
          const nextBaselineDate = reqBaselineDate ?? existing.mileageBaselineDate;
          const nextBaselineRuns =
            reqBaselineRuns !== undefined ? Math.max(0, Math.round(reqBaselineRuns)) : existing.mileageBaselineRuns;

          const mileageFieldsChanged =
            (reqInitKm !== undefined && nextInitMeters !== existing.initialDistanceMeters) ||
            (reqBaselineDate !== undefined && nextBaselineDate !== existing.mileageBaselineDate) ||
            (reqBaselineRuns !== undefined && nextBaselineRuns !== existing.mileageBaselineRuns);

          const candidate: ShoeRecord = {
            ...existing,
            name: name ?? existing.name,
            brand: asStr(args.brand) ?? existing.brand,
            initialDistanceMeters: nextInitMeters,
            mileageBaselineDate: nextBaselineDate,
            mileageBaselineRuns: nextBaselineRuns,
            maxDistanceMeters:
              asNum(args.maxDistanceKm) !== undefined
                ? Math.round(asNum(args.maxDistanceKm)! * 1000)
                : existing.maxDistanceMeters,
            defaultForTypes: Array.isArray(args.defaultForTypes)
              ? (args.defaultForTypes as WorkoutType[])
              : existing.defaultForTypes,
            updatedAt: new Date().toISOString(),
          };

          if (existing.mileageLocked && mileageFieldsChanged) {
            const beforeStats = computeShoeMileageStats(existing, state.activities);
            const afterStats = computeShoeMileageStats(candidate, state.activities);
            const summary = isZh
              ? `${existing.name}\n变更前：基准 ${(existing.initialDistanceMeters / 1000).toFixed(2)} km / ${existing.mileageBaselineRuns ?? 0} 次（截至 ${existing.mileageBaselineDate ?? '未设'}）→ 总计 ${(beforeStats.totalMeters / 1000).toFixed(2)} km\n变更后：基准 ${(candidate.initialDistanceMeters / 1000).toFixed(2)} km / ${candidate.mileageBaselineRuns ?? 0} 次（截至 ${candidate.mileageBaselineDate ?? '未设'}）→ 总计 ${(afterStats.totalMeters / 1000).toFixed(2)} km`
              : `${existing.name}\nBefore: ${(existing.initialDistanceMeters / 1000).toFixed(2)} km / ${existing.mileageBaselineRuns ?? 0} runs (thru ${existing.mileageBaselineDate ?? 'none'}) -> total ${(beforeStats.totalMeters / 1000).toFixed(2)} km\nAfter: ${(candidate.initialDistanceMeters / 1000).toFixed(2)} km / ${candidate.mileageBaselineRuns ?? 0} runs (thru ${candidate.mileageBaselineDate ?? 'none'}) -> total ${(afterStats.totalMeters / 1000).toFixed(2)} km`;
            const pendingAction: PendingAgentAction = {
              id: `confirm-shoe-${Date.now()}`,
              action: 'shoe_mileage_change',
              shoePayload: { shoeId: existing.id, operation: 'update', nextShoe: candidate },
              label: isZh ? '确认修改已锁定的跑鞋里程' : 'Confirm Locked Shoe Mileage Change',
              summary,
              reason: isZh
                ? '该跑鞋里程基准已锁定，AI 无权静默覆盖。请确认以上前后对比。'
                : 'This shoe mileage is locked. AI cannot silently overwrite it — please confirm.',
            };
            return {
              ok: true,
              status: 'pending_confirm',
              summary: pendingAction.label,
              payload: { ok: true, requiresConfirmation: true, awaitingUserConfirmation: true, summary },
              pendingAction,
            };
          }

          const saved = await bridge.saveShoe(candidate);
          return { ok: true, status: 'ok', summary: isZh ? `已更新跑鞋 ${saved.name}` : `Updated ${saved.name}`, payload: { ok: true, shoe: saved } };
        }

        if (!name) return { ok: false, status: 'error', summary: 'Missing shoe name', payload: { ok: false } };
        const nowIso = new Date().toISOString();
        const created = await bridge.saveShoe({
          id: asStr(args.shoeId) ?? `shoe-ai-${Date.now()}`,
          name,
          brand: asStr(args.brand),
          initialDistanceMeters: Math.round((asNum(args.initialDistanceKm) ?? 0) * 1000),
          loggedDistanceMeters: 0,
          maxDistanceMeters: Math.round((asNum(args.maxDistanceKm) ?? 600) * 1000),
          defaultForTypes: Array.isArray(args.defaultForTypes) ? (args.defaultForTypes as WorkoutType[]) : [],
          isRetired: false,
          mileageBaselineDate: asStr(args.mileageBaselineDate)?.slice(0, 10),
          mileageBaselineRuns:
            asNum(args.mileageBaselineRuns) !== undefined
              ? Math.max(0, Math.round(asNum(args.mileageBaselineRuns)!))
              : undefined,
          updatedAt: nowIso,
          createdAt: nowIso,
        });
        return { ok: true, status: 'ok', summary: isZh ? `已新增跑鞋 ${created.name}` : `Added ${created.name}`, payload: { ok: true, shoe: created } };
      }

      case 'update_workout': {
        const action = asStr(args.action);
        const planId = asStr(args.planId) ?? state.activePlan?.id;
        if (!planId) return { ok: false, status: 'error', summary: isZh ? '当前没有训练计划' : 'No active plan', payload: { ok: false } };
        if (action === 'set_active_plan') {
          await bridge.setActivePlan(planId);
          return { ok: true, status: 'ok', summary: isZh ? '已切换当前激活计划' : 'Switched active plan', payload: { ok: true, planId } };
        }
        const workoutId = asStr(args.workoutId);
        if (!workoutId) return { ok: false, status: 'error', summary: 'Missing workoutId', payload: { ok: false } };
        if (action === 'toggle_variant') {
          const variant = asStr(args.variant);
          const v: VariantChoice | undefined = variant === 'A' || variant === 'B' ? variant : undefined;
          const res = await bridge.toggleWorkoutVariant(planId, workoutId, v);
          return {
            ok: Boolean(res),
            status: res ? 'ok' : 'error',
            summary: res ? (isZh ? `已切换课表 ${workoutId} 方案 ${v ?? 'A/B'}` : `Toggled ${workoutId}`) : 'Workout not found',
            payload: { ok: Boolean(res) },
          };
        }
        const st = asStr(args.status) as WorkoutStatus | undefined;
        if (action === 'set_status' && st) {
          const res = await bridge.updateWorkoutStatus(planId, workoutId, st);
          return {
            ok: Boolean(res),
            status: res ? 'ok' : 'error',
            summary: res ? (isZh ? `已将 ${workoutId} 标记为 ${st}` : `Set ${workoutId} -> ${st}`) : 'Workout not found',
            payload: { ok: Boolean(res) },
          };
        }
        return { ok: false, status: 'error', summary: 'Invalid update_workout arguments', payload: { ok: false } };
      }

      case 'apply_plan_patch': {
        const targetPlan =
          (asStr(args.planId) ? state.plans.find((p) => p.id === asStr(args.planId)) : state.activePlan) ?? null;
        if (!targetPlan) {
          return { ok: false, status: 'error', summary: isZh ? '未找到目标计划' : 'Target plan not found', payload: { ok: false } };
        }

        const todayIsoForPatch = formatIsoDate(new Date());
        const availableWorkouts = targetPlan.plan.weeks
          .flatMap((wk) =>
            wk.workouts.map((wo) => ({
              id: wo.id,
              weekNumber: wk.weekNumber,
              dayOfWeek: wo.dayOfWeek,
              date: wo.date,
              type: wo.type,
              title: wo.primary.title,
            })),
          )
          .filter((w) => !w.date || w.date >= addDaysIso(todayIsoForPatch, -3))
          .slice(0, 14);

        const schemaHint =
          'Use op in [reschedule{workoutId,newDate:"YYYY-MM-DD"}, swap_variant{workoutId,variant:"A"|"B"}, scale_week_volume{weekNumber,scaleFactor:0.3..1.25}, replace_workout{workoutId,replacement:{type,primary:{title,summary,steps}}}, set_status{workoutId,status:"planned"|"skipped"|"completed"|"modified"}]';

        let rawOpsInput: unknown = args.operations;
        if (typeof rawOpsInput === 'string') {
          try {
            rawOpsInput = JSON.parse(rawOpsInput);
          } catch {
            // Let validator report malformed JSON
          }
        }
        if (rawOpsInput && typeof rawOpsInput === 'object' && !Array.isArray(rawOpsInput)) {
          rawOpsInput = [rawOpsInput];
        }

        const rawPatch =
          args.patch && typeof args.patch === 'object' && !Array.isArray(args.patch) && !Array.isArray(rawOpsInput)
            ? JSON.stringify(args.patch)
            : JSON.stringify({
                schemaVersion: '1.0.0',
                planId: targetPlan.id,
                rationale: asStr(args.rationale) ?? (isZh ? 'AI 教练调整建议' : 'AI Coach adjustment'),
                operations: Array.isArray(rawOpsInput) ? rawOpsInput : [],
              });

        const parsed = parseAndRepairPatchJson(rawPatch, {
          basePlan: targetPlan.plan,
          defaultPlanId: targetPlan.id,
        });
        if (!parsed.ok) {
          return {
            ok: false,
            status: 'error',
            summary: isZh ? '微调补丁未通过校验' : 'Invalid patch operations',
            payload: {
              ok: false,
              errors: parsed.errors,
              availableWorkouts,
              schemaHint,
            },
          };
        }

        const preview = previewPlanPatch(targetPlan.plan, parsed.data);
        if (preview.diffs.length === 0 && preview.errors.length > 0) {
          return {
            ok: false,
            status: 'error',
            summary: isZh ? '微调补丁未匹配到有效课表' : 'Patch did not match any workouts',
            payload: {
              ok: false,
              errors: preview.errors,
              availableWorkouts,
              schemaHint,
            },
          };
        }

        const applyImmediately = asBool(args.applyImmediately) ?? false;
        const applied = applyImmediately && preview.errors.length === 0;
        if (applied) {
          await bridge.savePlan(
            {
              ...targetPlan,
              plan: preview.updatedPlan,
              rawSourceJson: JSON.stringify(preview.updatedPlan, null, 2),
              updatedAt: new Date().toISOString(),
            },
            { setActive: true },
          );
        }

        const affectedWeeks = new Set<number>();
        for (const op of parsed.data.operations) {
          if (op.op === 'scale_week_volume') {
            affectedWeeks.add(op.weekNumber);
          } else if ('workoutId' in op) {
            const w = targetPlan.plan.weeks.find((wk) =>
              wk.workouts.some((wo) => wo.id === op.workoutId),
            );
            if (w) affectedWeeks.add(w.weekNumber);
          }
        }
        const refIso = formatIsoDate(new Date());
        const weekList = affectedWeeks.size > 0 ? Array.from(affectedWeeks) : [undefined];
        const loadSimulationComparison = weekList.map((wkNum) => {
          const before = simulateWeekLoadOutcome({
            plan: targetPlan.plan,
            weekNumber: wkNum,
            activities: state.activities,
            profile: state.profile,
            referenceDateIso: refIso,
          });
          const after = simulateWeekLoadOutcome({
            plan: preview.updatedPlan,
            weekNumber: before.weekNumber,
            activities: state.activities,
            profile: state.profile,
            referenceDateIso: refIso,
          });
          return {
            weekNumber: before.weekNumber,
            before,
            after,
            deltaDistanceKm: Number((after.totalProjectedDistanceKm - before.totalProjectedDistanceKm).toFixed(2)),
            deltaLoad: Number((after.totalProjectedLoad - before.totalProjectedLoad).toFixed(1)),
            deltaEndOfWeekAtl: Number((after.endOfWeekAtl - before.endOfWeekAtl).toFixed(1)),
            deltaEndOfWeekTsb: Number((after.endOfWeekTsb - before.endOfWeekTsb).toFixed(1)),
          };
        });

        return {
          ok: preview.errors.length === 0,
          status: preview.errors.length === 0 ? 'ok' : 'error',
          summary: applied
            ? isZh
              ? `已应用 ${preview.diffs.length} 项课表调整`
              : `Applied ${preview.diffs.length} changes`
            : isZh
              ? `已生成课表微调提案（${preview.diffs.length} 项调整，待确认）`
              : `Staged plan adjustment proposal (${preview.diffs.length} changes, pending review)`,
          payload: {
            ok: preview.errors.length === 0,
            stagedAsProposal: !applied,
            applied,
            diffs: preview.diffs,
            errors: preview.errors,
            loadSimulationComparison,
          },
          attachedPatchData: {
            patch: parsed.data,
            updatedPlan: preview.updatedPlan,
            diffs: preview.diffs,
            errors: preview.errors,
            targetPlanId: targetPlan.id,
            applied,
          },
        };
      }

      case 'create_or_activate_plan': {
        const planJson = asStr(args.planJson);
        if (!planJson) return { ok: false, status: 'error', summary: 'Missing planJson', payload: { ok: false } };
        const parsed = parseAndRepairPlanJson(planJson);
        if (!parsed.ok) {
          return {
            ok: false,
            status: 'error',
            summary: isZh ? '计划 JSON 校验失败' : 'Plan JSON validation failed',
            payload: { ok: false, errors: parsed.errors },
          };
        }
        const setActive = asBool(args.setActive) ?? true;
        const nowIso = new Date().toISOString();
        await bridge.savePlan(
          {
            id: `plan-ai-${Date.now()}`,
            status: setActive ? 'active' : 'draft',
            plan: parsed.data,
            rawSourceJson: JSON.stringify(parsed.data, null, 2),
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          { setActive },
        );
        return {
          ok: true,
          status: 'ok',
          summary: isZh ? `已保存并${setActive ? '激活' : '存入'}「${parsed.data.meta.title}」` : `Saved "${parsed.data.meta.title}"`,
          payload: { ok: true, title: parsed.data.meta.title, warnings: parsed.warnings },
          attachedPlan: parsed.data,
        };
      }

      case 'resolve_pending_proposal': {
        const proposalId = asStr(args.proposalId);
        const decision = asStr(args.decision);
        if (!proposalId || (decision !== 'applied' && decision !== 'rejected')) {
          return { ok: false, status: 'error', summary: 'Invalid proposal arguments', payload: { ok: false } };
        }
        const resolved = await bridge.resolveProposal(proposalId, decision);
        return {
          ok: Boolean(resolved),
          status: resolved ? 'ok' : 'error',
          summary: resolved
            ? isZh ? `提案已标记为 ${decision}` : `Proposal ${decision}`
            : 'Proposal not found',
          payload: { ok: Boolean(resolved) },
        };
      }

      case 'update_app_settings': {
        const changed: string[] = [];
        const loc = asStr(args.locale);
        if (loc === 'zh-CN' || loc === 'en') {
          await bridge.setLocale(loc);
          changed.push(`locale=${loc}`);
        }
        const unit = asStr(args.unitSystem);
        if (unit === 'metric' || unit === 'imperial') {
          await bridge.setUnitSystem(unit);
          changed.push(`unit=${unit}`);
        }
        const skin = asStr(args.skinId) as ThemeSkinId | undefined;
        if (skin && VALID_SKINS.has(skin)) {
          bridge.setSkinId(skin);
          changed.push(`skin=${skin}`);
        }
        const icon = asStr(args.appIcon);
        if (icon && isValidAppIconId(icon)) {
          await setAppIcon(icon);
          changed.push(`icon=${icon}`);
        }
        const coachPatch: Partial<CoachingSettings> = {};
        if (asBool(args.autoPause) !== undefined) coachPatch.autoPause = asBool(args.autoPause);
        if (asBool(args.useGapAlerts) !== undefined) coachPatch.useGapAlerts = asBool(args.useGapAlerts);
        if (asBool(args.voiceEnabled) !== undefined) coachPatch.voiceEnabled = asBool(args.voiceEnabled);
        if (asBool(args.hapticsEnabled) !== undefined) coachPatch.hapticsEnabled = asBool(args.hapticsEnabled);
        if (asBool(args.keepScreenOn) !== undefined) coachPatch.keepScreenOn = asBool(args.keepScreenOn);
        const smoothing = asStr(args.paceSmoothingProfile);
        if (smoothing === 'steady' || smoothing === 'balanced' || smoothing === 'responsive') {
          coachPatch.paceSmoothingProfile = smoothing;
        }
        const carry = asStr(args.carryMode);
        if (
          carry === 'auto' ||
          carry === 'rear_pocket' ||
          carry === 'armband' ||
          carry === 'handheld'
        ) {
          coachPatch.carryMode = carry;
        }
        const step = asNum(args.paceDisplayRoundingSec);
        if (step === 1 || step === 5) coachPatch.paceDisplayRoundingSec = step;
        const ooz = asNum(args.outOfZoneDurationSec);
        if (ooz !== undefined && ooz >= 3 && ooz <= 60) coachPatch.outOfZoneDurationSec = Math.round(ooz);
        const cd = asNum(args.alertCooldownSec);
        if (cd !== undefined && cd >= 10 && cd <= 300) coachPatch.alertCooldownSec = Math.round(cd);
        const rate = asNum(args.voiceRate);
        if (rate !== undefined && rate >= 0.5 && rate <= 2.0) coachPatch.voiceRate = rate;
        const pitch = asNum(args.voicePitch);
        if (pitch !== undefined && pitch >= 0.5 && pitch <= 2.0) coachPatch.voicePitch = pitch;
        if (Object.keys(coachPatch).length > 0) {
          bridge.updateCoachingSettings(coachPatch);
          changed.push(...Object.keys(coachPatch));
        }
        if (asBool(args.autoSyncEnabled) !== undefined) {
          await bridge.setAutoSyncEnabled(asBool(args.autoSyncEnabled)!);
          changed.push(`autoSync=${asBool(args.autoSyncEnabled)}`);
        }
        return {
          ok: changed.length > 0,
          status: changed.length > 0 ? 'ok' : 'error',
          summary: changed.length > 0
            ? (isZh ? `已更新：${changed.join(', ')}` : `Updated: ${changed.join(', ')}`)
            : (isZh ? '未提供有效设置项' : 'No valid settings provided'),
          payload: { ok: changed.length > 0, changed },
        };
      }

      case 'trigger_cloud_sync': {
        const res = await bridge.triggerSyncNow();
        return {
          ok: res.ok,
          status: res.ok ? 'ok' : 'error',
          summary: res.message,
          payload: { ok: res.ok, message: res.message },
        };
      }

      case 'navigate_or_start_workout': {
        const action = asStr(args.action);
        if (action === 'open_tab') {
          const tab = asStr(args.tab) as AppNavTab | undefined;
          if (!tab || !bridge.navigateTab) return { ok: false, status: 'error', summary: 'Cannot navigate tab', payload: { ok: false } };
          bridge.navigateTab(tab);
          return { ok: true, status: 'ok', summary: isZh ? `已切换至 ${tab}` : `Switched to ${tab}`, payload: { ok: true, tab } };
        }
        if (action === 'open_activity') {
          const activityId = asStr(args.activityId);
          if (!activityId || !bridge.openActivity) return { ok: false, status: 'error', summary: 'Missing activityId', payload: { ok: false } };
          bridge.openActivity(activityId);
          return { ok: true, status: 'ok', summary: isZh ? '已打开跑步详情' : 'Opened activity detail', payload: { ok: true, activityId } };
        }
        if (action === 'start_planned_workout') {
          const workoutId = asStr(args.workoutId);
          const allWorkouts = state.plans.flatMap((p) => p.plan.weeks.flatMap((w) => w.workouts));
          const wo = allWorkouts.find((w) => w.id === workoutId);
          if (!wo || !bridge.startWorkout) return { ok: false, status: 'error', summary: isZh ? '未找到课表' : 'Workout not found', payload: { ok: false } };
          bridge.startWorkout(wo);
          return { ok: true, status: 'ok', summary: isZh ? `已载入课表：${wo.primary.title}` : `Loaded: ${wo.primary.title}`, payload: { ok: true, workoutId } };
        }
        if (action === 'start_free_run' && bridge.startWorkout) {
          const distKm = asNum(args.freeRunDistanceKm) ?? 5;
          const paceSec = asNum(args.freeRunPaceSecPerKm);
          const title = asStr(args.freeRunTitle) ?? (isZh ? `自由跑 ${distKm} km` : `Free Run ${distKm} km`);
          const synthetic: PlannedWorkout = {
            id: `free-ai-${Date.now()}`,
            dayOfWeek: 1,
            date: formatIsoDate(new Date()),
            type: 'easy',
            primary: {
              title,
              estimatedDistanceMeters: Math.round(distKm * 1000),
              steps: [
                {
                  kind: 'step',
                  role: 'work',
                  label: title,
                  duration: { kind: 'distance', meters: Math.round(distKm * 1000) },
                  target: paceSec ? { paceRangeSecPerKm: [Math.max(150, paceSec - 10), Math.min(600, paceSec + 10)] } : { paceZone: 'E' },
                },
              ],
            },
          };
          bridge.startWorkout(synthetic);
          return { ok: true, status: 'ok', summary: isZh ? `已启动自由跑：${title}` : `Started: ${title}`, payload: { ok: true, title } };
        }
        return { ok: false, status: 'error', summary: 'Invalid navigation action', payload: { ok: false } };
      }

      case 'request_destructive_action': {
        const action = asStr(args.action) as PendingAgentAction['action'] | undefined;
        const reason = asStr(args.reason) ?? '';
        const activityId = asStr(args.activityId);
        if (
          action !== 'delete_activity' &&
          action !== 'reset_all_data' &&
          action !== 'restore_sync_rollback'
        ) {
          return { ok: false, status: 'error', summary: 'Invalid destructive action', payload: { ok: false } };
        }
        const label =
          action === 'delete_activity'
            ? isZh ? '确认删除跑步记录' : 'Confirm Delete Run'
            : action === 'reset_all_data'
              ? isZh ? '确认清空全部本地数据' : 'Confirm Reset All Data'
              : isZh ? '确认恢复同步前备份' : 'Confirm Restore Rollback';
        const targetRun = activityId ? state.activities.find((a) => a.id === activityId) : undefined;
        const summary =
          action === 'delete_activity'
            ? targetRun
              ? `${toActivityDayKey(targetRun.startedAt)} · ${targetRun.title ?? 'Run'} (${(targetRun.distanceMeters / 1000).toFixed(2)} km)`
              : activityId ?? ''
            : action === 'reset_all_data'
              ? isZh ? '将清空所有计划、跑步、PR 与跑鞋' : 'Erases all plans, runs, PRs, and shoes'
              : isZh ? '用上次同步前的本地备份覆盖当前数据' : 'Replaces current state with pre-sync backup';

        const pendingAction: PendingAgentAction = {
          id: `confirm-${Date.now()}`,
          action,
          activityId,
          label,
          summary,
          reason,
        };
        return {
          ok: true,
          status: 'pending_confirm',
          summary: label,
          payload: { ok: true, awaitingUserConfirmation: true, action, summary },
          pendingAction,
        };
      }

      default:
        return {
          ok: false,
          status: 'error',
          summary: `Unknown tool: ${call.name}`,
          payload: { ok: false, error: `Unknown tool: ${call.name}` },
        };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 'error',
      summary: msg,
      payload: { ok: false, error: msg },
    };
  }
}
