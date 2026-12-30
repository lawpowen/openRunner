import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { File as ExpoFile, Paths } from 'expo-file-system';
import {
  buildAlternatingLlmMessages,
  buildAutoRepairPrompt,
  buildCoachChatSystemPrompt,
  buildConversationalPatchPrompt,
  buildFullAthleteDigest,
  buildStage1MacroPrompt,
  buildStage2WeeksPrompt,
  classifyCoachChatIntent,
  compactChatHistoryDeterministically,
  formatFullDigestForPrompt,
  OPENRUNNER_AGENT_TOOLS,
  parseAndRepairMacroOutlineJson,
  parseAndRepairPatchJson,
  parseAndRepairPlanJson,
  previewPlanPatch,
  selectContextWindow,
  stripLlmThinkingTags,
  type ActivePlanSummary,
  type AiProposal,
  type AiProviderConfig,
  type AthleteContextSnapshot,
  type Locale,
  type MacroOutline,
  type OpenRunnerPatchV1,
  type OpenRunnerPlanV1,
  type PlanDiffItem,
  type PlanWeek,
} from '@openrunner/core';
import {
  isLocalNetworkUrl,
  isProviderMockFallback,
  sendChatCompletion,
  type AiChatMessage,
} from './aiClient';
import {
  executeAgentTool,
  executeConfirmedDestructiveAction,
  getToolDisplayLabel,
  type AgentRuntimeBridge,
  type PendingAgentAction,
} from './aiAgentTools';
import { addDaysIso, formatIsoDate } from '../db/seedData';
import {
  extractJsonCandidate,
  stripJsonFencesForDisplay,
} from '../components/ai/athleteContext';
import type { StoredTrainingPlan } from '../store/AppContext';

export interface ToolExecutionBadge {
  id: string;
  name: string;
  label: string;
  status: 'ok' | 'error' | 'pending_confirm';
  summary: string;
}

export interface ChatItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  providerLabel?: string;
  latencyMs?: number;
  isMock?: boolean;
  errorText?: string;
  toolExecutions?: ToolExecutionBadge[];
  pendingAction?: PendingAgentAction & {
    status: 'pending' | 'confirmed' | 'cancelled';
    resultSummary?: string;
  };
  macroOutline?: MacroOutline;
  macroStatus?: 'pending' | 'expanding' | 'expanded' | 'rejected';
  generatedPlan?: OpenRunnerPlanV1;
  generatedPlanWarnings?: string[];
  planStatus?: 'pending' | 'applied' | 'rejected';
  proposalId?: string;
  patchData?: {
    patch: OpenRunnerPatchV1;
    updatedPlan: OpenRunnerPlanV1;
    diffs: PlanDiffItem[];
    errors: string[];
    targetPlanId: string;
  };
  patchStatus?: 'pending' | 'applied' | 'rejected';
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  contextSummary?: string;
  summarizedCount?: number;
  messages: ChatItem[];
}

export interface AiChatStoreState {
  hydrated: boolean;
  sessions: ChatSession[];
  activeSessionId: string;
  sendingSessionIds: Record<string, boolean>;
  agentStatusBySession: Record<string, string>;
  draftBySession: Record<string, string>;
}

const WEB_CHAT_STORAGE_KEY = 'openrunner_ai_chat_sessions_v1';
const NATIVE_CHAT_FILENAME = 'openrunner_ai_chat_sessions_v1.json';
const MAX_SESSIONS = 30;
const MAX_MESSAGES_PER_SESSION = 80;

function createEmptySession(title = ''): ChatSession {
  const now = new Date().toISOString();
  return {
    id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function getNextMondayIso(): string {
  const now = new Date();
  const jsDay = now.getDay();
  const offset = jsDay === 0 ? 1 : 8 - jsDay;
  const nextMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12, 0, 0);
  return formatIsoDate(nextMon);
}

function tryCombineStage2Output(rawContent: string, outline: MacroOutline): string {
  const candidate = extractJsonCandidate(rawContent) ?? rawContent;
  try {
    const cleaned = candidate.replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray(parsed.weeks) &&
      !('meta' in parsed) &&
      !('phases' in parsed)
    ) {
      const assembled: OpenRunnerPlanV1 = {
        schemaVersion: '1.0.0',
        meta: outline.meta,
        phases: outline.phases,
        weeks: parsed.weeks as PlanWeek[],
      };
      return JSON.stringify(assembled);
    }
  } catch {
    // Let parseAndRepairPlanJson handle full repair & error reporting
  }
  return rawContent;
}

const initialSession = createEmptySession();

let state: AiChatStoreState = {
  hydrated: false,
  sessions: [initialSession],
  activeSessionId: initialSession.id,
  sendingSessionIds: {},
  agentStatusBySession: {},
  draftBySession: {},
};

const listeners = new Set<() => void>();
const activeControllers = new Map<string, AbortController>();
let hydrationStarted = false;

function setSessionAgentStatus(sessionId: string, label?: string): void {
  setState(
    (prev) => {
      const next = { ...prev.agentStatusBySession };
      if (label) next[sessionId] = label;
      else delete next[sessionId];
      return { ...prev, agentStatusBySession: next };
    },
    false,
  );
}

export function cancelAiChatRequest(sessionId: string): void {
  const controller = activeControllers.get(sessionId);
  if (controller) {
    activeControllers.delete(sessionId);
    controller.abort();
  }
  if (state.sendingSessionIds[sessionId] || state.agentStatusBySession[sessionId]) {
    setState(
      (prev) => {
        const nextSending = { ...prev.sendingSessionIds };
        const nextStatus = { ...prev.agentStatusBySession };
        delete nextSending[sessionId];
        delete nextStatus[sessionId];
        return { ...prev, sendingSessionIds: nextSending, agentStatusBySession: nextStatus };
      },
      false,
    );
  }
}

export function compactChatSessionNow(sessionId: string): string {
  const sess = state.sessions.find((s) => s.id === sessionId);
  if (!sess) return '';
  const valid = sess.messages.filter((m) => !m.errorText && !m.id.startsWith('err-'));
  const keepCount = Math.min(4, valid.length);
  const cutIdx = Math.max(0, valid.length - keepCount);
  if (cutIdx <= (sess.summarizedCount ?? 0)) {
    return sess.contextSummary ?? '';
  }
  const toCompact = valid.slice(sess.summarizedCount ?? 0, cutIdx).map((m) => ({
    id: m.id,
    role: m.role,
    text: m.text,
    createdAt: m.createdAt,
    toolSummaries: m.toolExecutions?.map((te) => `${te.name}: ${te.summary}`),
    cardSummary: m.generatedPlan
      ? `Plan: ${m.generatedPlan.meta.title}`
      : m.patchData
        ? `Patch: ${m.patchData.patch.rationale}`
        : undefined,
  }));
  const nextSummary = compactChatHistoryDeterministically(toCompact, sess.contextSummary);
  setState((prev) => ({
    ...prev,
    sessions: prev.sessions.map((s) =>
      s.id !== sessionId
        ? s
        : {
            ...s,
            contextSummary: nextSummary,
            summarizedCount: cutIdx,
            updatedAt: new Date().toISOString(),
          },
    ),
  }));
  return nextSummary;
}

export async function resolvePendingAgentAction(
  sessionId: string,
  messageId: string,
  approved: boolean,
  bridge: AgentRuntimeBridge,
): Promise<void> {
  const sess = state.sessions.find((s) => s.id === sessionId);
  const msg = sess?.messages.find((m) => m.id === messageId);
  const pending = msg?.pendingAction;
  if (!pending || pending.status !== 'pending') return;
  const isZh = bridge.getState().locale === 'zh-CN';

  if (!approved) {
    updateChatMessage(sessionId, messageId, {
      pendingAction: {
        ...pending,
        status: 'cancelled',
        resultSummary: isZh ? '已取消操作' : 'Cancelled',
      },
    });
    return;
  }

  const res = await executeConfirmedDestructiveAction(pending, bridge);
  updateChatMessage(sessionId, messageId, {
    pendingAction: {
      ...pending,
      status: res.ok ? 'confirmed' : 'cancelled',
      resultSummary: res.summary,
    },
  });
}

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(updater: (prev: AiChatStoreState) => AiChatStoreState, persist = true): void {
  state = updater(state);
  emit();
  if (persist) {
    void persistSessionsToDisk(state.sessions, state.activeSessionId);
  }
}

async function persistSessionsToDisk(
  sessions: ChatSession[],
  activeSessionId: string,
): Promise<void> {
  const trimmed = sessions.slice(0, MAX_SESSIONS).map((s) => ({
    ...s,
    messages: s.messages.slice(-MAX_MESSAGES_PER_SESSION),
  }));
  const payload = JSON.stringify({
    version: 1,
    activeSessionId,
    sessions: trimmed,
  });

  if (Platform.OS === 'web') {
    try {
      const storage = (
        globalThis as unknown as { localStorage?: { setItem(k: string, v: string): void } }
      ).localStorage;
      storage?.setItem(WEB_CHAT_STORAGE_KEY, payload);
    } catch {
      // Ignore quota / private browsing errors
    }
    return;
  }

  try {
    const file = new ExpoFile(Paths.document, NATIVE_CHAT_FILENAME);
    file.write(payload);
  } catch {
    // Ignore native disk write issues
  }
}

async function loadSessionsFromDisk(): Promise<{
  sessions: ChatSession[];
  activeSessionId?: string;
} | null> {
  let raw: string | null = null;
  if (Platform.OS === 'web') {
    try {
      const storage = (
        globalThis as unknown as { localStorage?: { getItem(k: string): string | null } }
      ).localStorage;
      raw = storage?.getItem(WEB_CHAT_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  } else {
    try {
      const file = new ExpoFile(Paths.document, NATIVE_CHAT_FILENAME);
      if (file.exists) {
        raw = await file.text();
      }
    } catch {
      return null;
    }
  }

  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      sessions?: ChatSession[];
      activeSessionId?: string;
    };
    if (!Array.isArray(parsed.sessions) || parsed.sessions.length === 0) {
      return null;
    }
    const valid = parsed.sessions.filter(
      (s) => s && typeof s.id === 'string' && Array.isArray(s.messages),
    );
    if (valid.length === 0) return null;
    return {
      sessions: valid.slice(0, MAX_SESSIONS),
      activeSessionId: parsed.activeSessionId,
    };
  } catch {
    return null;
  }
}

export function hydrateAiChatStore(): void {
  if (hydrationStarted) return;
  hydrationStarted = true;
  void loadSessionsFromDisk().then((loaded) => {
    setState((prev) => {
      if (!loaded) {
        return { ...prev, hydrated: true };
      }
      // Preserve any messages already sent before hydration finished
      const activeNow = prev.sessions.find((s) => s.id === prev.activeSessionId);
      const hasInFlightOrNew =
        Boolean(activeNow && activeNow.messages.length > 0) ||
        Object.values(prev.sendingSessionIds).some(Boolean);

      if (hasInFlightOrNew && activeNow) {
        const merged = [
          activeNow,
          ...loaded.sessions.filter((s) => s.id !== activeNow.id),
        ].slice(0, MAX_SESSIONS);
        return {
          ...prev,
          hydrated: true,
          sessions: merged,
          activeSessionId: activeNow.id,
        };
      }

      const nextActiveId =
        loaded.activeSessionId && loaded.sessions.some((s) => s.id === loaded.activeSessionId)
          ? loaded.activeSessionId
          : loaded.sessions[0]!.id;
      return {
        ...prev,
        hydrated: true,
        sessions: loaded.sessions,
        activeSessionId: nextActiveId,
      };
    }, false);
  });
}

export function getAiChatSnapshot(): AiChatStoreState {
  return state;
}

export function subscribeAiChatStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAiChatStore(): AiChatStoreState {
  hydrateAiChatStore();
  return useSyncExternalStore(subscribeAiChatStore, getAiChatSnapshot, getAiChatSnapshot);
}

export function setChatDraft(sessionId: string, text: string): void {
  setState(
    (prev) => ({
      ...prev,
      draftBySession: { ...prev.draftBySession, [sessionId]: text },
    }),
    false,
  );
}

export function createNewChatSession(): string {
  const fresh = createEmptySession();
  setState((prev) => ({
    ...prev,
    sessions: [fresh, ...prev.sessions].slice(0, MAX_SESSIONS),
    activeSessionId: fresh.id,
  }));
  return fresh.id;
}

export function selectChatSession(sessionId: string): void {
  if (!state.sessions.some((s) => s.id === sessionId)) return;
  setState((prev) => ({ ...prev, activeSessionId: sessionId }));
}

export function deleteChatSession(sessionId: string): void {
  setState((prev) => {
    const remaining = prev.sessions.filter((s) => s.id !== sessionId);
    if (remaining.length === 0) {
      const fresh = createEmptySession();
      return {
        ...prev,
        sessions: [fresh],
        activeSessionId: fresh.id,
      };
    }
    const nextActive =
      prev.activeSessionId === sessionId ? remaining[0]!.id : prev.activeSessionId;
    return {
      ...prev,
      sessions: remaining,
      activeSessionId: nextActive,
    };
  });
}

export function updateChatMessage(
  sessionId: string,
  messageId: string,
  patch: Partial<ChatItem>,
): void {
  const nowIso = new Date().toISOString();
  setState((prev) => ({
    ...prev,
    sessions: prev.sessions.map((s) =>
      s.id !== sessionId
        ? s
        : {
            ...s,
            updatedAt: nowIso,
            messages: s.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)),
          },
    ),
  }));
}

export function syncChatProposalStatus(
  proposalId: string,
  status: 'applied' | 'rejected',
): void {
  if (!proposalId) return;
  const hasMatch = state.sessions.some((s) =>
    s.messages.some(
      (m) =>
        m.proposalId === proposalId &&
        ((m.generatedPlan && m.planStatus !== status) ||
          (m.patchData && m.patchStatus !== status)),
    ),
  );
  if (!hasMatch) return;

  const nowIso = new Date().toISOString();
  setState((prev) => ({
    ...prev,
    sessions: prev.sessions.map((s) => {
      let changed = false;
      const nextMessages = s.messages.map((m) => {
        if (m.proposalId !== proposalId) return m;
        const next: ChatItem = { ...m };
        if (m.generatedPlan && m.planStatus !== status) {
          next.planStatus = status;
          changed = true;
        }
        if (m.patchData && m.patchStatus !== status) {
          next.patchStatus = status;
          changed = true;
        }
        return changed ? next : m;
      });
      if (!changed) return s;
      return {
        ...s,
        updatedAt: nowIso,
        messages: nextMessages,
      };
    }),
  }));
}

async function persistChatPlanProposal(
  plan: OpenRunnerPlanV1,
  isApplied: boolean,
  saveProposal?: (proposal: AiProposal) => Promise<AiProposal>,
  nowIso = new Date().toISOString(),
): Promise<string | undefined> {
  if (!saveProposal) return undefined;
  const proposalId = `prop-chat-plan-${Date.now()}`;
  try {
    await saveProposal({
      id: proposalId,
      origin: 'in_app_chat',
      proposalType: 'full_plan',
      summary: plan.meta.title,
      payloadJson: JSON.stringify(plan),
      status: isApplied ? 'applied' : 'pending',
      createdAt: nowIso,
      ...(isApplied ? { resolvedAt: nowIso } : {}),
    });
    return proposalId;
  } catch {
    return undefined;
  }
}

async function persistChatPatchProposal(
  patchData: NonNullable<ChatItem['patchData']>,
  isApplied: boolean,
  isZh: boolean,
  saveProposal?: (proposal: AiProposal) => Promise<AiProposal>,
  nowIso = new Date().toISOString(),
): Promise<string | undefined> {
  if (!saveProposal) return undefined;
  const proposalId = `prop-chat-patch-${Date.now()}`;
  try {
    await saveProposal({
      id: proposalId,
      origin: 'in_app_chat',
      proposalType: 'plan_patch',
      targetPlanId: patchData.targetPlanId,
      summary:
        patchData.patch.rationale ||
        (isZh ? 'AI 教练课表调整' : 'AI Coach Schedule Adjustment'),
      payloadJson: JSON.stringify(patchData.patch),
      status: isApplied ? 'applied' : 'pending',
      createdAt: nowIso,
      ...(isApplied ? { resolvedAt: nowIso } : {}),
    });
    return proposalId;
  } catch {
    return undefined;
  }
}

function appendChatMessage(sessionId: string, item: ChatItem, maybeTitle?: string): void {
  const nowIso = new Date().toISOString();
  setState((prev) => {
    const updated = prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      const nextTitle =
        s.title.trim().length > 0
          ? s.title
          : (maybeTitle ?? item.text).replace(/\s+/g, ' ').trim().slice(0, 28);
      return {
        ...s,
        title: nextTitle,
        updatedAt: nowIso,
        messages: [...s.messages, item].slice(-MAX_MESSAGES_PER_SESSION),
      };
    });
    // Bubble updated session to top so history is ordered by most recently active
    updated.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { ...prev, sessions: updated };
  });
}

export interface SendChatContext {
  sessionId: string;
  rawText: string;
  forcedMode?: 'stage1' | 'patch' | 'auto';
  activeAiProvider: AiProviderConfig | null;
  athleteContext: AthleteContextSnapshot;
  activePlan: StoredTrainingPlan | null;
  activePlanSummary: ActivePlanSummary | null;
  locale: Locale;
  agentBridge?: AgentRuntimeBridge;
  saveProposal?: (proposal: AiProposal) => Promise<AiProposal>;
}

const MAX_AGENT_TOOL_ROUNDS = 6;

/**
 * Dispatches an AI chat request in the module-level store so it continues running
 * cleanly in the background even if the user navigates away to another tab!
 */
export async function sendAiChatMessageInBackground(ctx: SendChatContext): Promise<void> {
  const {
    sessionId,
    rawText,
    forcedMode,
    activeAiProvider,
    athleteContext,
    activePlan,
    activePlanSummary,
    locale,
    agentBridge,
    saveProposal,
  } = ctx;
  const raw = rawText.trim();
  const isZh = locale === 'zh-CN';
  if (!raw || state.sendingSessionIds[sessionId]) return;

  const existingSession = state.sessions.find((s) => s.id === sessionId);
  const priorMessages = existingSession?.messages ?? [];

  const userMsg: ChatItem = {
    id: `user-${Date.now()}`,
    role: 'user',
    text: raw,
    createdAt: new Date().toISOString(),
  };
  appendChatMessage(sessionId, userMsg, raw);
  setState(
    (prev) => ({
      ...prev,
      sendingSessionIds: { ...prev.sendingSessionIds, [sessionId]: true },
    }),
    false,
  );

  const controller = new AbortController();
  activeControllers.set(sessionId, controller);

  try {
    const mode = classifyCoachChatIntent(raw, Boolean(activePlanSummary), forcedMode);
    const useAgentLoop = mode === 'general' && Boolean(agentBridge);

    if (useAgentLoop && agentBridge) {
      // Automatic rolling context compaction (keeps prompt crisp over long conversations)
      const contextWindow = selectContextWindow({
        messages: priorMessages.map((m) => ({
          id: m.id,
          role: m.role,
          text: m.text,
          createdAt: m.createdAt,
          isError: Boolean(m.errorText) || m.id.startsWith('err-'),
          toolSummaries: m.toolExecutions?.map((te) => `${te.name}: ${te.summary}`),
          cardSummary: m.generatedPlan
            ? `Generated plan: ${m.generatedPlan.meta.title}`
            : m.patchData
              ? `Proposed plan patch: ${m.patchData.patch.rationale}`
              : m.macroOutline
                ? `Proposed macro outline: ${m.macroOutline.meta.title}`
                : undefined,
        })),
        existingSummary: existingSession?.contextSummary,
        summarizedCount: existingSession?.summarizedCount ?? 0,
        keepRecentCount: 6,
        tokenTrigger: 3600,
      });

      let activeSummary = existingSession?.contextSummary;
      if (contextWindow.shouldCompact) {
        activeSummary = compactChatHistoryDeterministically(
          contextWindow.toCompact,
          existingSession?.contextSummary,
        );
        setState((prev) => ({
          ...prev,
          sessions: prev.sessions.map((s) =>
            s.id !== sessionId
              ? s
              : {
                  ...s,
                  contextSummary: activeSummary,
                  summarizedCount: contextWindow.nextSummarizedCount,
                },
          ),
        }));
      }

      const liveView = agentBridge.getState();
      const digest = buildFullAthleteDigest({
        profile: liveView.profile,
        prs: liveView.prs,
        activities: liveView.activities,
        dailyFitness: liveView.dailyFitness,
        shoes: liveView.shoes,
        activePlanTitle: liveView.activePlan?.plan.meta.title,
      });
      const fullDigestText = formatFullDigestForPrompt(digest, liveView.unitSystem);

      const sysPrompt = buildCoachChatSystemPrompt(
        { ...athleteContext, profile: liveView.profile },
        activePlanSummary,
        locale,
        {
          fullDigestText,
          coachMemory: liveView.profile.coachMemory,
          sessionSummary: activeSummary,
          enableAgentTools: true,
        },
      );

      const llmMessages: AiChatMessage[] = buildAlternatingLlmMessages(
        sysPrompt,
        contextWindow.recentMessages.map((m) => ({
          role: m.role,
          text: m.text,
          isError: m.isError,
          cardSummary: m.cardSummary,
        })),
        raw,
        10,
      );

      const toolExecutions: ToolExecutionBadge[] = [];
      let attachedPatch: ChatItem['patchData'] | undefined;
      let attachedPatchStatus: ChatItem['patchStatus'] | undefined;
      let attachedPlan: OpenRunnerPlanV1 | undefined;
      let attachedPendingAction: ChatItem['pendingAction'] | undefined;
      let preferPromptTools = false;
      let totalLatencyMs = 0;
      let lastProviderLabel: string | undefined;
      let lastIsMock = false;
      let finalText = '';

      for (let round = 0; round < MAX_AGENT_TOOL_ROUNDS; round += 1) {
        if (controller.signal.aborted) {
          throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }
        const allowTools = round < MAX_AGENT_TOOL_ROUNDS - 1;
        setSessionAgentStatus(
          sessionId,
          round === 0
            ? isZh ? '正在分析你的全量数据与记忆…' : 'Analyzing full data & memory…'
            : isZh ? `正在整合工具结果（第 ${round + 1} 轮）…` : `Synthesizing results (step ${round + 1})…`,
        );

        const completion = await sendChatCompletion(activeAiProvider, llmMessages, {
          tools: allowTools ? OPENRUNNER_AGENT_TOOLS : undefined,
          preferPromptTools,
          signal: controller.signal,
          activePlanId: activePlan?.id,
          activePlan: activePlan?.plan,
          locale,
        });

        totalLatencyMs += completion.latencyMs;
        lastProviderLabel = completion.providerName;
        lastIsMock = completion.isMock;
        if (completion.usedFallbackToolPrompt) {
          preferPromptTools = true;
        }

        const cleanedText = stripLlmThinkingTags(completion.content) || completion.content.trim();
        const calls = completion.toolCalls ?? [];

        if (!allowTools || calls.length === 0) {
          finalText = cleanedText;
          break;
        }

        llmMessages.push({
          role: 'assistant',
          content: cleanedText,
          tool_calls: calls,
        });

        for (const call of calls) {
          if (controller.signal.aborted) {
            throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
          }
          const label = getToolDisplayLabel(call.name, isZh);
          setSessionAgentStatus(sessionId, isZh ? `正在执行：${label}…` : `Running: ${label}…`);

          const execRes = await executeAgentTool(call, agentBridge);
          toolExecutions.push({
            id: call.id,
            name: call.name,
            label,
            status: execRes.status,
            summary: execRes.summary,
          });
          if (execRes.attachedPatchData) {
            attachedPatch = {
              patch: execRes.attachedPatchData.patch,
              updatedPlan: execRes.attachedPatchData.updatedPlan,
              diffs: execRes.attachedPatchData.diffs,
              errors: execRes.attachedPatchData.errors,
              targetPlanId: execRes.attachedPatchData.targetPlanId,
            };
            attachedPatchStatus = execRes.attachedPatchData.applied ? 'applied' : 'pending';
          }
          if (execRes.attachedPlan) {
            attachedPlan = execRes.attachedPlan;
          }
          if (execRes.pendingAction) {
            attachedPendingAction = { ...execRes.pendingAction, status: 'pending' };
          }

          llmMessages.push({
            role: 'tool',
            tool_call_id: call.id,
            name: call.name,
            content: JSON.stringify(execRes.payload),
          });
        }
      }

      const nowIso = new Date().toISOString();
      let attachedProposalId: string | undefined;
      if (attachedPlan) {
        attachedProposalId = await persistChatPlanProposal(
          attachedPlan,
          true,
          saveProposal,
          nowIso,
        );
      }
      if (attachedPatch) {
        const patchPropId = await persistChatPatchProposal(
          attachedPatch,
          attachedPatchStatus === 'applied',
          isZh,
          saveProposal,
          nowIso,
        );
        if (!attachedProposalId) {
          attachedProposalId = patchPropId;
        }
      }

      const assistantItem: ChatItem = {
        id: `asst-${Date.now()}`,
        role: 'assistant',
        text:
          finalText ||
          (toolExecutions.length > 0
            ? isZh
              ? '已完成上述操作。'
              : 'Completed the requested actions above.'
            : isZh
              ? '（模型未返回正文内容，请重试）'
              : '(Model returned empty text. Please retry.)'),
        createdAt: nowIso,
        providerLabel: lastProviderLabel,
        latencyMs: totalLatencyMs,
        isMock: lastIsMock,
        ...(toolExecutions.length > 0 ? { toolExecutions } : {}),
        ...(attachedPatch ? { patchData: attachedPatch, patchStatus: attachedPatchStatus } : {}),
        ...(attachedPlan ? { generatedPlan: attachedPlan, planStatus: 'applied' as const } : {}),
        ...(attachedProposalId ? { proposalId: attachedProposalId } : {}),
        ...(attachedPendingAction ? { pendingAction: attachedPendingAction } : {}),
      };
      appendChatMessage(sessionId, assistantItem);
      return;
    }

    let llmMessages: AiChatMessage[];
    let jsonMode = false;

    if (mode === 'stage1') {
      const startDate = getNextMondayIso();
      const recentTurns = priorMessages
        .filter((m) => !m.errorText && !m.id.startsWith('err-') && m.text.trim().length > 0)
        .slice(-6);
      const historySummary = recentTurns
        .map((m) => {
          const speaker = m.role === 'user' ? (isZh ? '跑者' : 'Runner') : isZh ? '教练' : 'Coach';
          const snippet = m.text.replace(/\s+/g, ' ').trim().slice(0, 240);
          return `- ${speaker}: ${snippet}`;
        })
        .join('\n');
      const combinedSource = [raw, ...recentTurns.map((m) => m.text)].join('\n');

      const parseClampedInt = (
        text: string,
        re: RegExp,
        min: number,
        max: number,
      ): number | undefined => {
        const match = text.match(re);
        if (!match) return undefined;
        const numToken = match.slice(1).find((g) => g !== undefined && /^\d+$/.test(g));
        if (!numToken) return undefined;
        const parsed = Number.parseInt(numToken, 10);
        if (!Number.isFinite(parsed)) return undefined;
        return Math.max(min, Math.min(max, parsed));
      };

      const weeksRe = /(\d{1,2})\s*-?\s*(?:周|weeks?)/i;
      const daysRe = /每周\s*(\d)|(\d)\s*-?\s*天|(\d)\s*-?\s*days?/i;

      const weeksCount =
        parseClampedInt(raw, weeksRe, 2, 24) ??
        parseClampedInt(combinedSource, weeksRe, 2, 24) ??
        4;
      const daysPerWeek =
        parseClampedInt(raw, daysRe, 2, 7) ??
        parseClampedInt(combinedSource, daysRe, 2, 7) ??
        4;

      const is5k = /(?:^|[^0-9])5\s*(?:k|公里)/i.test(combinedSource);
      const is10k = /(?:^|[^0-9])10\s*(?:k|公里)/i.test(combinedSource);
      const isHm = /half\s*marathon|半马|半程马拉松|\bhm\b/i.test(combinedSource);
      const isFm = /full\s*marathon|全马|全程马拉松|\bfm\b|(?<!half\s)\bmarathon\b/i.test(
        combinedSource,
      );

      let goalRaceName: string;
      let goalDistanceMeters: number;
      let goalDistanceLabel: string;

      if (is5k && !is10k && !isHm && !isFm) {
        goalRaceName = isZh ? '5公里目标训练计划' : '5K Training Plan';
        goalDistanceMeters = 5000;
        goalDistanceLabel = '5K';
      } else if (is10k && !isHm && !isFm) {
        goalRaceName = isZh ? '10公里目标训练计划' : '10K Training Plan';
        goalDistanceMeters = 10000;
        goalDistanceLabel = '10K';
      } else if (isHm) {
        goalRaceName = isZh ? '半程马拉松训练计划' : 'Half Marathon Training Plan';
        goalDistanceMeters = 21097.5;
        goalDistanceLabel = isZh ? '半马' : 'Half Marathon';
      } else if (isFm) {
        goalRaceName = isZh ? '全程马拉松训练计划' : 'Marathon Training Plan';
        goalDistanceMeters = 42195;
        goalDistanceLabel = isZh ? '全马' : 'Marathon';
      } else {
        goalRaceName = isZh ? '个性化跑步训练计划' : 'Personalized Running Plan';
        goalDistanceMeters = 10000;
        goalDistanceLabel = isZh ? '综合有氧提升' : 'General Fitness Build';
      }

      const stage1UserMessage = historySummary
        ? isZh
          ? `近期对话上下文：\n${historySummary}\n\n当前请求：\n${raw}`
          : `Recent conversation context:\n${historySummary}\n\nCurrent request:\n${raw}`
        : raw;

      const goalInput = {
        goalRaceName,
        goalDistanceMeters,
        goalDistanceLabel,
        startDate,
        goalDate: addDaysIso(startDate, weeksCount * 7 - 1),
        totalWeeks: weeksCount,
        daysPerWeek,
        longRunDay: 'Saturday',
        notes: stage1UserMessage,
      };
      const stage1Prompt = buildStage1MacroPrompt(athleteContext, goalInput);
      llmMessages = [
        { role: 'system', content: stage1Prompt },
        { role: 'user', content: stage1UserMessage },
      ];
      jsonMode = true;
    } else if (mode === 'patch' && activePlanSummary) {
      const patchPrompt = buildConversationalPatchPrompt(
        athleteContext,
        activePlanSummary,
        raw,
      );
      llmMessages = [
        { role: 'system', content: patchPrompt },
        { role: 'user', content: raw },
      ];
      jsonMode = true;
    } else {
      const sysPrompt = buildCoachChatSystemPrompt(
        athleteContext,
        activePlanSummary,
        locale,
      );
      llmMessages = buildAlternatingLlmMessages(
        sysPrompt,
        priorMessages.map((m) => ({
          role: m.role,
          text: m.text,
          isError: Boolean(m.errorText) || m.id.startsWith('err-'),
          cardSummary: m.generatedPlan
            ? `Generated plan: ${m.generatedPlan.meta.title}`
            : m.patchData
              ? `Proposed plan patch: ${m.patchData.patch.rationale}`
              : m.macroOutline
                ? `Proposed macro outline: ${m.macroOutline.meta.title}`
                : undefined,
        })),
        raw,
        10,
      );
    }

    const isLocal = activeAiProvider !== null && isLocalNetworkUrl(activeAiProvider.baseUrl);
    const completion = await sendChatCompletion(activeAiProvider, llmMessages, {
      jsonMode,
      ...(mode === 'stage1' ? { maxTokens: isLocal ? 16384 : 8192 } : {}),
      signal: controller.signal,
      activePlanId: activePlan?.id,
      activePlan: activePlan?.plan,
      locale,
    });

    const cleanedContent = stripLlmThinkingTags(completion.content) || completion.content.trim();

    const assistantItem: ChatItem = {
      id: `asst-${Date.now()}`,
      role: 'assistant',
      text: cleanedContent,
      createdAt: new Date().toISOString(),
      providerLabel: completion.providerName,
      latencyMs: completion.latencyMs,
      isMock: completion.isMock,
    };

    const candidateJson = extractJsonCandidate(cleanedContent);

    if (mode === 'stage1' && candidateJson) {
      const macroRes = parseAndRepairMacroOutlineJson(candidateJson);
      if (macroRes.ok) {
        assistantItem.macroOutline = macroRes.data;
        assistantItem.macroStatus = 'pending';
        assistantItem.text = stripJsonFencesForDisplay(cleanedContent);
      } else {
        const fullRes = parseAndRepairPlanJson(candidateJson);
        if (fullRes.ok) {
          assistantItem.generatedPlan = fullRes.data;
          assistantItem.generatedPlanWarnings = fullRes.warnings;
          assistantItem.planStatus = 'pending';
          assistantItem.proposalId = await persistChatPlanProposal(
            fullRes.data,
            false,
            saveProposal,
            assistantItem.createdAt,
          );
          assistantItem.text = stripJsonFencesForDisplay(cleanedContent);
        }
      }
    } else if (candidateJson) {
      const patchRes = parseAndRepairPatchJson(candidateJson);
      if (patchRes.ok && activePlan) {
        const preview = previewPlanPatch(activePlan.plan, patchRes.data);
        const patchData = {
          patch: patchRes.data,
          updatedPlan: preview.updatedPlan,
          diffs: preview.diffs,
          errors: preview.errors,
          targetPlanId: activePlan.id,
        };
        assistantItem.patchData = patchData;
        assistantItem.patchStatus = 'pending';
        assistantItem.proposalId = await persistChatPatchProposal(
          patchData,
          false,
          isZh,
          saveProposal,
          assistantItem.createdAt,
        );
        assistantItem.text = stripJsonFencesForDisplay(cleanedContent);
      } else {
        const planRes = parseAndRepairPlanJson(candidateJson);
        if (planRes.ok) {
          assistantItem.generatedPlan = planRes.data;
          assistantItem.generatedPlanWarnings = planRes.warnings;
          assistantItem.planStatus = 'pending';
          assistantItem.proposalId = await persistChatPlanProposal(
            planRes.data,
            false,
            saveProposal,
            assistantItem.createdAt,
          );
          assistantItem.text = stripJsonFencesForDisplay(cleanedContent);
        }
      }
    }

    // Never allow an invisible empty assistant bubble.
    if (
      !assistantItem.text.trim() &&
      !assistantItem.macroOutline &&
      !assistantItem.generatedPlan &&
      !assistantItem.patchData
    ) {
      assistantItem.text =
        completion.content.trim() ||
        (isZh
          ? '（模型未返回正文内容，请重试）'
          : '(Model returned empty text. Please retry.)');
    }

    appendChatMessage(sessionId, assistantItem);
  } catch (err) {
    if (
      controller.signal.aborted ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      appendChatMessage(sessionId, {
        id: `stop-${Date.now()}`,
        role: 'assistant',
        text: isZh ? '已停止本次生成。' : 'Generation stopped.',
        createdAt: new Date().toISOString(),
      });
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      appendChatMessage(sessionId, {
        id: `err-${Date.now()}`,
        role: 'assistant',
        text: isZh
          ? '请求 AI 服务失败，请检查模型地址或 API Key。'
          : 'AI request failed. Check your provider base URL or API key.',
        errorText: msg,
        createdAt: new Date().toISOString(),
      });
    }
  } finally {
    if (activeControllers.get(sessionId) === controller) {
      activeControllers.delete(sessionId);
    }
    setState(
      (prev) => {
        const nextSending = { ...prev.sendingSessionIds };
        const nextStatus = { ...prev.agentStatusBySession };
        delete nextSending[sessionId];
        delete nextStatus[sessionId];
        return { ...prev, sendingSessionIds: nextSending, agentStatusBySession: nextStatus };
      },
      false,
    );
  }
}

export async function expandMacroOutlineInBackground(ctx: {
  sessionId: string;
  messageId: string;
  outline: MacroOutline;
  activeAiProvider: AiProviderConfig | null;
  athleteContext: AthleteContextSnapshot;
  activePlan: StoredTrainingPlan | null;
  locale: Locale;
  autoApplyPlan?: (plan: OpenRunnerPlanV1) => Promise<void>;
  saveProposal?: (proposal: AiProposal) => Promise<AiProposal>;
}): Promise<void> {
  const {
    sessionId,
    messageId,
    outline,
    activeAiProvider,
    athleteContext,
    activePlan,
    locale,
    autoApplyPlan,
    saveProposal,
  } = ctx;
  const isZh = locale === 'zh-CN';

  const commitValidatedPlan = async (
    planData: OpenRunnerPlanV1,
    warnings: string[],
    meta: { providerLabel?: string; latencyMs: number; isMock: boolean },
  ): Promise<void> => {
    let applied = false;
    let applyError: string | undefined;
    if (autoApplyPlan) {
      try {
        await autoApplyPlan(planData);
        applied = true;
      } catch (applyErr) {
        applyError = applyErr instanceof Error ? applyErr.message : String(applyErr);
      }
    }
    const nowIso = new Date().toISOString();
    const proposalId = await persistChatPlanProposal(
      planData,
      applied,
      saveProposal,
      nowIso,
    );
    updateChatMessage(sessionId, messageId, { macroStatus: 'expanded' });
    appendChatMessage(sessionId, {
      id: `stage2-${Date.now()}`,
      role: 'assistant',
      createdAt: nowIso,
      providerLabel: meta.providerLabel,
      latencyMs: meta.latencyMs,
      isMock: meta.isMock,
      text: applyError
        ? isZh
          ? '课表已生成，但自动写入计划页失败，请点击下方按钮手动应用：'
          : 'Plan generated, but auto-save failed. Tap below to apply manually:'
        : '',
      ...(applyError ? { errorText: applyError } : {}),
      generatedPlan: planData,
      generatedPlanWarnings: warnings,
      planStatus: applied ? 'applied' : 'pending',
      ...(proposalId ? { proposalId } : {}),
    });
  };

  updateChatMessage(sessionId, messageId, { macroStatus: 'expanding' });
  setState(
    (prev) => ({
      ...prev,
      sendingSessionIds: { ...prev.sendingSessionIds, [sessionId]: true },
    }),
    false,
  );

  const controller = new AbortController();
  activeControllers.set(sessionId, controller);

  const sortedOutlines = [...outline.weekOutlines].sort((a, b) => a.weekNumber - b.weekNumber);
  const total = sortedOutlines.length;
  const collectedWeeks: PlanWeek[] = [];

  try {
    const isMockProvider = await isProviderMockFallback(activeAiProvider);
    const isLocal = activeAiProvider !== null && isLocalNetworkUrl(activeAiProvider.baseUrl);
    const stage2MaxTokens = isLocal ? 16384 : 8192;

    if (isMockProvider) {
      const weekNums = sortedOutlines.map((w) => w.weekNumber);
      const startWk = Math.min(...weekNums);
      const endWk = Math.max(...weekNums);
      const stage2Prompt = buildStage2WeeksPrompt(athleteContext, outline, startWk, endWk);

      const res = await sendChatCompletion(
        activeAiProvider,
        [
          { role: 'system', content: stage2Prompt },
          {
            role: 'user',
            content: `Stage 2: Expand approved Weeks ${startWk}-${endWk} for "${outline.meta.title}" into valid OpenRunnerPlanV1 JSON.`,
          },
        ],
        {
          jsonMode: true,
          maxTokens: stage2MaxTokens,
          signal: controller.signal,
          activePlanId: activePlan?.id,
          activePlan: activePlan?.plan,
          locale,
        },
      );

      const combinedRaw = tryCombineStage2Output(res.content, outline);
      const validated = parseAndRepairPlanJson(combinedRaw);

      if (validated.ok) {
        await commitValidatedPlan(validated.data, validated.warnings, {
          providerLabel: res.providerName,
          latencyMs: res.latencyMs,
          isMock: res.isMock,
        });
      } else {
        updateChatMessage(sessionId, messageId, { macroStatus: 'pending' });
        appendChatMessage(sessionId, {
          id: `stage2-err-${Date.now()}`,
          role: 'assistant',
          createdAt: new Date().toISOString(),
          text: isZh
            ? '阶段 2 展开结果未能通过 Schema 校验：'
            : 'Stage 2 output failed schema validation:',
          errorText: validated.errors.map((e) => `${e.path}: ${e.message}`).join('\n'),
        });
      }
      return;
    }

    // Real model path: generate 1 week per batch for high reliability and large JSON budget headroom.
    let totalLatencyMs = 0;
    let lastProviderName: string | undefined;
    let lastIsMock = false;

    for (let i = 0; i < sortedOutlines.length; i += 1) {
      if (controller.signal.aborted) {
        throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      }

      const wkOutline = sortedOutlines[i]!;
      const wk = wkOutline.weekNumber;

      setSessionAgentStatus(
        sessionId,
        isZh
          ? `正在逐周生成课表：第 ${i + 1}/${total} 周（第 ${wk} 周）…`
          : `Generating schedule week ${i + 1}/${total} (Week ${wk})…`,
      );

      let prevWeekSummary: string | undefined;
      if (collectedWeeks.length > 0) {
        const prev = collectedWeeks[collectedWeeks.length - 1]!;
        const tail = [...prev.workouts]
          .sort((a, b) => a.dayOfWeek - b.dayOfWeek)
          .slice(-2)
          .map((wo) => `Day ${wo.dayOfWeek} (${wo.type}): ${wo.primary.title}`)
          .join('; ');
        prevWeekSummary = `Week ${prev.weekNumber} completed (${prev.workouts.length} workouts). Ending sessions: ${tail || 'rest'}.`;
      }

      const singleWeekOutline: MacroOutline = {
        ...outline,
        weekOutlines: [wkOutline],
      };
      const weekPrompt = buildStage2WeeksPrompt(athleteContext, outline, wk, wk, prevWeekSummary);

      const res = await sendChatCompletion(
        activeAiProvider,
        [
          { role: 'system', content: weekPrompt },
          {
            role: 'user',
            content: `Stage 2: Expand approved Week ${wk} (${i + 1}/${total}) for "${outline.meta.title}" into valid OpenRunnerPlanV1 JSON ({ "weeks": [ ... ] }).`,
          },
        ],
        {
          jsonMode: true,
          maxTokens: stage2MaxTokens,
          signal: controller.signal,
          activePlanId: activePlan?.id,
          activePlan: activePlan?.plan,
          locale,
        },
      );

      totalLatencyMs += res.latencyMs;
      lastProviderName = res.providerName;
      lastIsMock = res.isMock;

      let combinedRaw = tryCombineStage2Output(res.content, singleWeekOutline);
      let validatedWeek = parseAndRepairPlanJson(combinedRaw);

      if (!validatedWeek.ok && !res.isMock) {
        const repairPrompt = buildAutoRepairPrompt(combinedRaw, validatedWeek.errors);
        const repairRes = await sendChatCompletion(
          activeAiProvider,
          [{ role: 'user', content: repairPrompt }],
          {
            jsonMode: true,
            maxTokens: stage2MaxTokens,
            signal: controller.signal,
            locale,
          },
        );
        totalLatencyMs += repairRes.latencyMs;
        combinedRaw = tryCombineStage2Output(repairRes.content, singleWeekOutline);
        validatedWeek = parseAndRepairPlanJson(combinedRaw);
      }

      if (!validatedWeek.ok) {
        updateChatMessage(sessionId, messageId, { macroStatus: 'pending' });
        appendChatMessage(sessionId, {
          id: `stage2-err-${Date.now()}`,
          role: 'assistant',
          createdAt: new Date().toISOString(),
          text: isZh
            ? `阶段 2 展开第 ${wk} 周（${i + 1}/${total}）未能通过 Schema 校验：`
            : `Stage 2 output failed schema validation on Week ${wk} (${i + 1}/${total}):`,
          errorText: validatedWeek.errors.map((e) => `${e.path}: ${e.message}`).join('\n'),
        });
        return;
      }

      const matchedWeek =
        validatedWeek.data.weeks.find((w) => w.weekNumber === wk) ?? validatedWeek.data.weeks[0];
      if (!matchedWeek) {
        updateChatMessage(sessionId, messageId, { macroStatus: 'pending' });
        appendChatMessage(sessionId, {
          id: `stage2-err-${Date.now()}`,
          role: 'assistant',
          createdAt: new Date().toISOString(),
          text: isZh
            ? `阶段 2 展开第 ${wk} 周（${i + 1}/${total}）未返回有效周课表。`
            : `Stage 2 output returned no valid week entry for Week ${wk} (${i + 1}/${total}).`,
        });
        return;
      }

      collectedWeeks.push(matchedWeek);
    }

    const assembled: OpenRunnerPlanV1 = {
      schemaVersion: '1.0.0',
      meta: outline.meta,
      phases: outline.phases,
      weeks: collectedWeeks,
    };
    const finalValidated = parseAndRepairPlanJson(JSON.stringify(assembled));

    if (finalValidated.ok) {
      await commitValidatedPlan(finalValidated.data, finalValidated.warnings, {
        providerLabel: lastProviderName,
        latencyMs: totalLatencyMs,
        isMock: lastIsMock,
      });
    } else {
      updateChatMessage(sessionId, messageId, { macroStatus: 'pending' });
      appendChatMessage(sessionId, {
        id: `stage2-err-${Date.now()}`,
        role: 'assistant',
        createdAt: new Date().toISOString(),
        text: isZh
          ? '阶段 2 汇总结果未能通过 Schema 校验：'
          : 'Stage 2 assembled output failed schema validation:',
        errorText: finalValidated.errors.map((e) => `${e.path}: ${e.message}`).join('\n'),
      });
    }
  } catch (err) {
    updateChatMessage(sessionId, messageId, { macroStatus: 'pending' });
    if (
      controller.signal.aborted ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      appendChatMessage(sessionId, {
        id: `stage2-stop-${Date.now()}`,
        role: 'assistant',
        createdAt: new Date().toISOString(),
        text:
          collectedWeeks.length > 0
            ? isZh
              ? `已停止展开课表（已完成 ${collectedWeeks.length}/${total} 周）。`
              : `Plan expansion stopped (${collectedWeeks.length}/${total} weeks completed).`
            : isZh
              ? '已停止展开课表。'
              : 'Plan expansion stopped.',
      });
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      appendChatMessage(sessionId, {
        id: `stage2-fail-${Date.now()}`,
        role: 'assistant',
        createdAt: new Date().toISOString(),
        text: isZh ? '展开课表失败。' : 'Failed to expand Stage 2 workouts.',
        errorText: msg,
      });
    }
  } finally {
    if (activeControllers.get(sessionId) === controller) {
      activeControllers.delete(sessionId);
    }
    setState(
      (prev) => {
        const nextSending = { ...prev.sendingSessionIds };
        const nextStatus = { ...prev.agentStatusBySession };
        delete nextSending[sessionId];
        delete nextStatus[sessionId];
        return { ...prev, sendingSessionIds: nextSending, agentStatusBySession: nextStatus };
      },
      false,
    );
  }
}

export function exportChatSessionToMarkdown(session: ChatSession, isZh: boolean): string {
  const lines: string[] = [
    `# ${session.title || (isZh ? 'openRunner AI 教练对话' : 'openRunner AI Coach Chat')}`,
    '',
    `> ${isZh ? '导出时间' : 'Exported'}: ${new Date().toISOString()}`,
    '',
    '---',
    '',
  ];

  for (const msg of session.messages) {
    const who = msg.role === 'user' ? (isZh ? '## 跑者' : '## Runner') : (isZh ? '## AI 教练' : '## AI Coach');
    lines.push(who);
    lines.push('');
    if (msg.text.trim()) {
      lines.push(msg.text.trim());
      lines.push('');
    }
    if (msg.generatedPlan) {
      lines.push(`\`\`\`json\n${JSON.stringify(msg.generatedPlan, null, 2)}\n\`\`\``);
      lines.push('');
    }
    if (msg.patchData?.patch) {
      lines.push(`\`\`\`json\n${JSON.stringify(msg.patchData.patch, null, 2)}\n\`\`\``);
      lines.push('');
    }
    if (msg.errorText) {
      lines.push(`> Error: ${msg.errorText}`);
      lines.push('');
    }
  }

  return lines.join('\n');
}
