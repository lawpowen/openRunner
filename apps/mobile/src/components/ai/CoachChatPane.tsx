import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { File as ExpoFile, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Ionicons } from '@expo/vector-icons';
import {
  decideTextExportDelivery,
  formatDistance,
  parseAndRepairPatchJson,
  previewPlanPatch,
  type AiProposal,
  type MacroOutline,
  type OpenRunnerPlanV1,
  type PlannedWorkout,
} from '@openrunner/core';
import { useCoreApp, useSyncStatus, type StoredTrainingPlan } from '../../store/AppContext';
import {
  cancelAiChatRequest,
  createNewChatSession,
  deleteChatSession,
  expandMacroOutlineInBackground,
  exportChatSessionToMarkdown,
  resolvePendingAgentAction,
  selectChatSession,
  sendAiChatMessageInBackground,
  setChatDraft,
  syncChatProposalStatus,
  updateChatMessage,
  useAiChatStore,
  type ChatItem,
} from '../../services/aiChatStore';
import type { AgentRuntimeBridge, AppNavTab } from '../../services/aiAgentTools';
import {
  buildActivePlanSummary,
  buildAthleteContextSnapshot,
  estimatePlanStats,
} from './athleteContext';
import { CoachContextModal } from './CoachContextModal';
import { MacroOutlineCard } from './MacroOutlineCard';
import { MarkdownText } from './MarkdownText';
import { PlanDiffCard } from './PlanDiffCard';

export interface CoachChatPaneProps {
  initialDraftPrompt?: string | null;
  onConsumeDraftPrompt?: () => void;
  onPlanApplied?: () => void;
  onOpenPlanBuilder?: () => void;
  onNavigateTab?: (tab: AppNavTab) => void;
  onStartWorkout?: (workout: PlannedWorkout) => void;
  onOpenActivity?: (activityId?: string) => void;
}

function getProposalOriginTitle(
  origin: AiProposal['origin'],
  isZh: boolean,
): string {
  switch (origin) {
    case 'android_appfunction':
      return isZh ? 'Android Gemini 系统调用' : 'Android Gemini AppFunction';
    case 'ios_app_intent':
      return isZh ? 'iOS 系统快捷指令' : 'iOS App Intent';
    case 'manual_import':
      return isZh ? '外部导入提案' : 'External Import Proposal';
    default:
      return isZh ? 'AI 教练建议' : 'AI Coach Proposal';
  }
}

function formatSessionTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${m}-${d} ${hh}:${mm}`;
}

export function CoachChatPane({
  initialDraftPrompt,
  onConsumeDraftPrompt,
  onPlanApplied,
  onOpenPlanBuilder,
  onNavigateTab,
  onStartWorkout,
  onOpenActivity,
}: CoachChatPaneProps): React.ReactElement {
  const {
    profile,
    prs,
    activities,
    dailyFitness,
    shoes,
    plans,
    activePlan,
    activeAiProvider,
    proposals,
    pendingProposals,
    coachingSettings,
    skinId,
    savePlan,
    setActivePlan,
    toggleWorkoutVariant,
    updateWorkoutStatus,
    saveActivity,
    deleteActivity,
    upsertPr,
    deletePr,
    saveShoe,
    retireShoe,
    updateProfile,
    updateCoachMemory,
    recalculateAllMetrics,
    saveProposal,
    resolveProposal,
    setLocale,
    setUnitSystem,
    setSkinId,
    updateCoachingSettings,
    setAutoSyncEnabled,
    triggerSyncNow,
    resetToCleanState,
    restoreLocalRollbackBackup,
    theme,
    unitSystem,
    locale,
    t,
  } = useCoreApp();
  const { syncState } = useSyncStatus();
  const { colors, surface } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const blockRadius = isZine || isChrono ? 6 : 12;
  const chipRadius = isZine || isChrono ? 6 : 8;
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const liveSnapshotRef = useRef({
    profile,
    plans,
    activePlan,
    activities,
    prs,
    shoes,
    dailyFitness,
    proposals,
    coachingSettings,
    skinId,
    syncState,
    locale,
    unitSystem,
  });
  liveSnapshotRef.current = {
    profile,
    plans,
    activePlan,
    activities,
    prs,
    shoes,
    dailyFitness,
    proposals,
    coachingSettings,
    skinId,
    syncState,
    locale,
    unitSystem,
  };

  const agentBridgeRef = useRef<AgentRuntimeBridge | null>(null);
  agentBridgeRef.current = {
    getState: () => liveSnapshotRef.current,
    updateProfile,
    updateCoachMemory,
    recalculateAllMetrics,
    saveActivity,
    deleteActivity,
    upsertPr,
    deletePr,
    saveShoe,
    retireShoe,
    savePlan,
    setActivePlan,
    toggleWorkoutVariant,
    updateWorkoutStatus,
    resolveProposal,
    setLocale,
    setUnitSystem,
    setSkinId,
    updateCoachingSettings,
    setAutoSyncEnabled,
    triggerSyncNow,
    resetToCleanState,
    restoreLocalRollbackBackup,
    navigateTab: onNavigateTab,
    openActivity: (id: string) => onOpenActivity?.(id),
    startWorkout: onStartWorkout,
  };

  const chatState = useAiChatStore();
  const activeSession =
    chatState.sessions.find((s) => s.id === chatState.activeSessionId) ??
    chatState.sessions[0]!;
  const sessionId = activeSession.id;
  const messages = activeSession.messages;
  const isSending = Boolean(chatState.sendingSessionIds[sessionId]);
  const agentStatus = chatState.agentStatusBySession[sessionId];
  const inputText = chatState.draftBySession[sessionId] ?? '';
  const otherBackgroundJobs = Object.entries(chatState.sendingSessionIds).filter(
    ([id, running]) => running && id !== sessionId,
  ).length;

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const scrollMetricsRef = useRef({ y: 0, contentH: 0, layoutH: 0 });
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [contextModalOpen, setContextModalOpen] = useState(false);
  const [draftGuideVisible, setDraftGuideVisible] = useState(false);
  const [exportFlash, setExportFlash] = useState<string | null>(null);
  const memoryCount = profile.coachMemory?.entries.length ?? 0;

  useEffect(() => {
    if (!initialDraftPrompt) return;
    setChatDraft(sessionId, initialDraftPrompt);
    setDraftGuideVisible(true);
    onConsumeDraftPrompt?.();
  }, [initialDraftPrompt, onConsumeDraftPrompt, sessionId]);

  useEffect(() => {
    shouldAutoScrollRef.current = true;
    const timer = setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: false });
    }, 60);
    return () => clearTimeout(timer);
  }, [sessionId]);

  const athleteContext = useMemo(
    () =>
      buildAthleteContextSnapshot({
        profile,
        prs,
        activities,
        dailyFitness,
        shoes,
      }),
    [profile, prs, activities, dailyFitness, shoes],
  );

  const activePlanSummary = useMemo(
    () => (activePlan ? buildActivePlanSummary(activePlan) : null),
    [activePlan],
  );

  // Featured top pending patch proposal
  const featuredProposalPreview = useMemo(() => {
    const firstPatch = pendingProposals.find((p) => p.proposalType === 'plan_patch');
    if (!firstPatch) return null;
    const targetPlan =
      (firstPatch.targetPlanId
        ? plans.find((p) => p.id === firstPatch.targetPlanId)
        : undefined) ?? activePlan;
    const parsedPatch = parseAndRepairPatchJson(
      firstPatch.payloadJson,
      targetPlan ? { basePlan: targetPlan.plan, defaultPlanId: targetPlan.id } : undefined,
    );
    if (!parsedPatch.ok || !targetPlan) return null;
    const preview = previewPlanPatch(targetPlan.plan, parsedPatch.data);
    return {
      proposal: firstPatch,
      patch: parsedPatch.data,
      targetPlan,
      preview,
    };
  }, [pendingProposals, plans, activePlan]);

  const quickPrompts = useMemo(
    () => [
      {
        id: 'qp-open-builder',
        label: isZh ? '从 0 填参生成新计划 →' : 'Build New Plan →',
        prompt: '',
        mode: 'auto' as const,
        primary: true,
        isNav: true,
      },
      {
        id: 'qp-analyze-volume',
        label: isZh ? '分析我近期跑量与体能' : 'Analyze Volume & Form',
        prompt: isZh
          ? '请结合我近期的跑步记录与 CTL / ATL / TSB 状态，分析我的跑量与体能趋势，并给出本周训练强度建议。'
          : 'Analyze my recent running volume and CTL / ATL / TSB form trends, and recommend training intensity for this week.',
        mode: 'auto' as const,
        primary: false,
        isNav: false,
      },
      {
        id: 'qp-cut-20',
        label: isZh ? '本周减量 20% 防疲劳' : 'Cut Week -20%',
        prompt: isZh
          ? '近期有些疲劳，请帮我将本周训练量降低 20% 以预防过度疲劳。'
          : 'Feeling fatigued — please reduce this week volume by 20% to prevent overtraining.',
        mode: 'patch' as const,
        primary: false,
        isNav: false,
      },
      {
        id: 'qp-swap-b',
        label: isZh ? '下节强度课切 B 方案' : 'Swap Next to Plan B',
        prompt: isZh
          ? '请将下一节重点强度课切换为更温和的 B 备选方案。'
          : 'Please switch the next key quality workout to Plan B.',
        mode: 'patch' as const,
        primary: false,
        isNav: false,
      },
    ],
    [isZh],
  );

  const scrollToEnd = (animated = true) => {
    shouldAutoScrollRef.current = true;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        scrollRef.current?.scrollToEnd({ animated });
      });
    }
    setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated });
    }, 80);
  };

  const handleFeedScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    scrollMetricsRef.current = {
      y: contentOffset.y,
      contentH: contentSize.height,
      layoutH: layoutMeasurement.height,
    };
    const distanceFromBottom =
      contentSize.height - (contentOffset.y + layoutMeasurement.height);
    shouldAutoScrollRef.current = distanceFromBottom < 96;
  };

  const handleFeedContentSizeChange = (_w: number, h: number) => {
    scrollMetricsRef.current.contentH = h;
    if (shouldAutoScrollRef.current) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          scrollRef.current?.scrollToEnd({ animated: true });
        });
      } else {
        scrollRef.current?.scrollToEnd({ animated: true });
      }
    }
  };

  const handleApproveFeaturedProposal = async (): Promise<void> => {
    if (!featuredProposalPreview) return;
    const { proposal, targetPlan, preview } = featuredProposalPreview;
    setApplyingId(proposal.id);
    try {
      await savePlan(
        {
          ...targetPlan,
          plan: preview.updatedPlan,
          rawSourceJson: JSON.stringify(preview.updatedPlan, null, 2),
          updatedAt: new Date().toISOString(),
        },
        { setActive: true },
      );
      await resolveProposal(proposal.id, 'applied');
      syncChatProposalStatus(proposal.id, 'applied');
      onPlanApplied?.();
    } finally {
      setApplyingId(null);
    }
  };

  const handleRejectFeaturedProposal = async (): Promise<void> => {
    if (!featuredProposalPreview) return;
    setApplyingId(featuredProposalPreview.proposal.id);
    try {
      await resolveProposal(featuredProposalPreview.proposal.id, 'rejected');
      syncChatProposalStatus(featuredProposalPreview.proposal.id, 'rejected');
    } finally {
      setApplyingId(null);
    }
  };

  const handleSend = (
    overrideText?: string,
    forcedMode?: 'stage1' | 'patch' | 'auto',
  ): void => {
    const raw = (overrideText ?? inputText).trim();
    if (!raw || isSending) return;
    if (!overrideText) setChatDraft(sessionId, '');
    setDraftGuideVisible(false);
    setHistoryOpen(false);
    Keyboard.dismiss();
    scrollToEnd(true);

    // Runs in module-level aiChatStore so switching tabs NEVER aborts or drops the reply!
    void sendAiChatMessageInBackground({
      sessionId,
      rawText: raw,
      forcedMode,
      activeAiProvider,
      athleteContext,
      activePlan,
      activePlanSummary,
      locale,
      agentBridge: agentBridgeRef.current ?? undefined,
      saveProposal,
    }).finally(() => {
      if (shouldAutoScrollRef.current) {
        scrollToEnd(true);
      }
    });
  };

  const handleExpandMacro = (messageId: string, outline: MacroOutline): void => {
    void expandMacroOutlineInBackground({
      sessionId,
      messageId,
      outline,
      activeAiProvider,
      athleteContext,
      activePlan,
      locale,
      saveProposal,
      autoApplyPlan: !activePlan
        ? async (plan) => {
            const nowIso = new Date().toISOString();
            const storedPlan: StoredTrainingPlan = {
              id: `plan-ai-${Date.now()}`,
              status: 'active',
              plan,
              rawSourceJson: JSON.stringify(plan, null, 2),
              createdAt: nowIso,
              updatedAt: nowIso,
            };
            await savePlan(storedPlan, { setActive: true });
          }
        : undefined,
    }).finally(() => {
      scrollToEnd();
    });
  };

  const handleApplyGeneratedPlan = async (
    messageId: string,
    plan: OpenRunnerPlanV1,
    proposalId?: string,
  ): Promise<void> => {
    setApplyingId(messageId);
    try {
      const nowIso = new Date().toISOString();
      const storedPlan: StoredTrainingPlan = {
        id: `plan-ai-${Date.now()}`,
        status: 'active',
        plan,
        rawSourceJson: JSON.stringify(plan, null, 2),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await savePlan(storedPlan, { setActive: true });
      updateChatMessage(sessionId, messageId, { planStatus: 'applied' });
      if (proposalId) {
        await resolveProposal(proposalId, 'applied');
      }
      onPlanApplied?.();
    } finally {
      setApplyingId(null);
    }
  };

  const handleRejectGeneratedPlan = async (
    messageId: string,
    proposalId?: string,
  ): Promise<void> => {
    updateChatMessage(sessionId, messageId, { planStatus: 'rejected' });
    if (proposalId) {
      await resolveProposal(proposalId, 'rejected');
    }
  };

  const handleApplyPatch = async (
    messageId: string,
    patchData: NonNullable<ChatItem['patchData']>,
    proposalId?: string,
  ): Promise<void> => {
    if (!activePlan) return;
    setApplyingId(messageId);
    try {
      const updatedStored: StoredTrainingPlan = {
        ...activePlan,
        plan: patchData.updatedPlan,
        rawSourceJson: JSON.stringify(patchData.updatedPlan, null, 2),
        updatedAt: new Date().toISOString(),
      };
      await savePlan(updatedStored, { setActive: true });
      updateChatMessage(sessionId, messageId, { patchStatus: 'applied' });
      if (proposalId) {
        await resolveProposal(proposalId, 'applied');
      }
      onPlanApplied?.();
    } finally {
      setApplyingId(null);
    }
  };

  const handleExportMarkdown = async (): Promise<void> => {
    if (messages.length === 0) return;
    const md = exportChatSessionToMarkdown(activeSession, isZh);
    const filename = `openrunner-coach-${new Date().toISOString().slice(0, 10)}.md`;

    if (Platform.OS === 'web') {
      try {
        const doc = (globalThis as unknown as {
          document?: {
            createElement(tag: string): {
              href: string;
              download: string;
              click(): void;
            };
            body: { appendChild(n: unknown): void; removeChild(n: unknown): void };
          };
        }).document;
        if (doc && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
          const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = doc.createElement('a');
          a.href = url;
          a.download = filename;
          doc.body.appendChild(a);
          a.click();
          doc.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          setExportFlash(isZh ? '已下载 .md' : 'Saved .md');
          setTimeout(() => setExportFlash(null), 2000);
          return;
        }
      } catch {
        // Fall through to clipboard
      }
    } else {
      try {
        const file = new ExpoFile(Paths.cache, filename);
        file.create({ overwrite: true, intermediates: true });
        await file.write(md);
        const canShare = await Sharing.isAvailableAsync();
        if (canShare) {
          await Sharing.shareAsync(file.uri, {
            mimeType: 'text/markdown',
            dialogTitle: filename,
          });
          setExportFlash(isZh ? '已导出 .md' : 'Shared .md');
          setTimeout(() => setExportFlash(null), 2000);
          return;
        }
      } catch {
        // Fall through to guarded clipboard fallback
      }
    }

    if (
      Platform.OS === 'android' &&
      decideTextExportDelivery({ platform: Platform.OS, text: md, copyOnly: true })
        .exceededClipboardLimit
    ) {
      setExportFlash(isZh ? '对话过大，请用文件分享' : 'Too large to copy');
      setTimeout(() => setExportFlash(null), 2500);
      return;
    }
    try {
      await Clipboard.setStringAsync(md);
      setExportFlash(isZh ? '已复制 Markdown' : 'Copied MD');
    } catch {
      setExportFlash(isZh ? '复制失败，请重试' : 'Copy failed');
    }
    setTimeout(() => setExportFlash(null), 2000);
  };

  const latestFit = athleteContext.latestFitness;
  const nonEmptyCount = chatState.sessions.filter((s) => s.messages.length > 0).length;

  return (
    <View style={styles.root}>
      {/* Slim Top History / New Chat / Export .md Bar */}
      <View style={[styles.toolbarRow, { borderBottomColor: hairlineColor }]}>
        <Pressable
          onPress={() => setHistoryOpen((v) => !v)}
          style={({ pressed }) => [
            styles.toolbarBtn,
            {
              backgroundColor: historyOpen ? colors.accentSoft : colors.surfaceMuted,
              borderRadius: chipRadius,
              opacity: pressed ? 0.72 : 1,
            },
          ]}
        >
          <Ionicons
            name="time-outline"
            size={13}
            color={historyOpen ? colors.accent : colors.textSecondary}
          />
          <Text
            style={[
              styles.toolbarBtnText,
              { color: historyOpen ? colors.accent : colors.textPrimary },
            ]}
          >
            {isZh ? `历史对话 (${nonEmptyCount})` : `History (${nonEmptyCount})`}
          </Text>
          {otherBackgroundJobs > 0 ? (
            <View style={[styles.liveDot, { backgroundColor: colors.accent }]} />
          ) : null}
        </Pressable>

        <View style={styles.toolbarRight}>
          <Pressable
            onPress={() => setContextModalOpen(true)}
            accessibilityRole="button"
            accessibilityLabel={isZh ? '跑者记忆与上下文' : 'Memory and context'}
            style={({ pressed }) => [
              styles.toolbarBtn,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: chipRadius,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Ionicons name="albums-outline" size={13} color={colors.textSecondary} />
            <Text style={[styles.toolbarBtnText, { color: colors.textPrimary }]}>
              {isZh
                ? memoryCount > 0
                  ? `记忆 (${memoryCount})`
                  : '记忆'
                : memoryCount > 0
                  ? `Memory (${memoryCount})`
                  : 'Memory'}
            </Text>
          </Pressable>

          {messages.length > 0 ? (
            <Pressable
              onPress={() => void handleExportMarkdown()}
              style={({ pressed }) => [
                styles.toolbarBtn,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: chipRadius,
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
            >
              <Ionicons name="document-text-outline" size={13} color={colors.textSecondary} />
              <Text style={[styles.toolbarBtnText, { color: colors.textSecondary }]}>
                {exportFlash ?? (isZh ? '导出 .md' : 'Export .md')}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => {
              createNewChatSession();
              setHistoryOpen(false);
            }}
            style={({ pressed }) => [
              styles.toolbarBtn,
              {
                backgroundColor: colors.accentSoft,
                borderRadius: chipRadius,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Ionicons name="add" size={14} color={colors.accent} />
            <Text style={[styles.toolbarBtnText, { color: colors.accent }]}>
              {isZh ? '新对话' : 'New Chat'}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Expandable Persisted Chat History Switcher */}
      {historyOpen ? (
        <View
          style={[
            styles.historyDrawer,
            {
              backgroundColor: colors.surface,
              borderBottomColor: hairlineColor,
            },
          ]}
        >
          <ScrollView style={{ maxHeight: 210 }} nestedScrollEnabled>
            {chatState.sessions.map((sess) => {
              const isSelected = sess.id === sessionId;
              const sessRunning = Boolean(chatState.sendingSessionIds[sess.id]);
              return (
                <Pressable
                  key={sess.id}
                  onPress={() => {
                    selectChatSession(sess.id);
                    setHistoryOpen(false);
                  }}
                  style={({ pressed }) => [
                    styles.historyRow,
                    {
                      backgroundColor: isSelected ? colors.accentSoft : 'transparent',
                      borderBottomColor: hairlineColor,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.historyTitle,
                          {
                            color: isSelected ? colors.accent : colors.textPrimary,
                            fontWeight: isSelected ? '700' : '600',
                          },
                        ]}
                      >
                        {sess.title || (isZh ? '新对话（未发送）' : 'New Conversation')}
                      </Text>
                      {sessRunning ? (
                        <Text style={[styles.historyRunningBadge, { color: colors.accent }]}>
                          {isZh ? '后台运行中…' : 'Running…'}
                        </Text>
                      ) : null}
                    </View>
                    <Text style={[styles.historyMeta, { color: colors.textMuted }]}>
                      {formatSessionTime(sess.updatedAt)} · {sess.messages.length}{' '}
                      {isZh ? '条消息' : 'msgs'}
                    </Text>
                  </View>

                  {chatState.sessions.length > 1 ? (
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        deleteChatSession(sess.id);
                      }}
                      hitSlop={8}
                      style={{ padding: 4 }}
                    >
                      <Ionicons name="trash-outline" size={14} color={colors.textMuted} />
                    </Pressable>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      <ScrollView
        ref={scrollRef}
        style={styles.feed}
        contentContainerStyle={styles.feedContent}
        nestedScrollEnabled
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={100}
        onScroll={handleFeedScroll}
        onContentSizeChange={handleFeedContentSizeChange}
        showsVerticalScrollIndicator={false}
      >
        {/* Pending Proposal Diff Card */}
        {featuredProposalPreview ? (
          <PlanDiffCard
            patch={featuredProposalPreview.patch}
            diffs={featuredProposalPreview.preview.diffs}
            errors={featuredProposalPreview.preview.errors}
            title={featuredProposalPreview.proposal.summary}
            originLabel={getProposalOriginTitle(
              featuredProposalPreview.proposal.origin,
              isZh,
            )}
            status={featuredProposalPreview.proposal.status}
            isApplying={applyingId === featuredProposalPreview.proposal.id}
            onApply={() => {
              void handleApproveFeaturedProposal();
            }}
            onReject={() => {
              void handleRejectFeaturedProposal();
            }}
          />
        ) : null}

        {/* Clean Quick Prompt Chips Card */}
        <View style={[surface.cardStyle, styles.quickCard]}>
          <View style={styles.quickCardHeader}>
            <Text style={[styles.quickCardTitle, { color: colors.textPrimary }]}>
              {isZh ? '快捷调课与分析' : 'Quick Coaching Actions'}
            </Text>
            <Text
              style={[
                styles.contextMini,
                {
                  color: colors.textMuted,
                  fontFamily: surface.numericFontFamily,
                },
              ]}
            >
              VDOT {profile.fitnessVdot.toFixed(1)}
              {latestFit
                ? ` · TSB ${latestFit.tsb >= 0 ? '+' : ''}${latestFit.tsb.toFixed(1)}`
                : ''}
            </Text>
          </View>

          <View style={styles.quickChipsWrap}>
            {quickPrompts.map((chip) => (
              <Pressable
                key={chip.id}
                testID={chip.id}
                disabled={!chip.isNav && isSending}
                onPress={() => {
                  if (chip.isNav) {
                    onOpenPlanBuilder?.();
                    return;
                  }
                  handleSend(chip.prompt, chip.mode);
                }}
                style={({ pressed }) => [
                  styles.quickChip,
                  chip.primary ? styles.quickChipPrimary : null,
                  {
                    backgroundColor: chip.primary ? colors.accentSoft : colors.surfaceMuted,
                    borderRadius: chipRadius,
                    borderWidth: isZine ? 1 : 0,
                    borderColor: colors.border,
                    opacity: !chip.isNav && isSending ? 0.5 : pressed ? 0.72 : 1,
                  },
                ]}
              >
                {chip.primary ? (
                  <Ionicons
                    name="sparkles-outline"
                    size={12}
                    color={isZine ? colors.textPrimary : colors.accent}
                  />
                ) : null}
                <Text
                  style={[
                    styles.quickChipText,
                    {
                      color: chip.primary
                        ? isZine
                          ? colors.textPrimary
                          : colors.accent
                        : colors.textPrimary,
                      fontWeight: chip.primary ? '600' : '500',
                    },
                  ]}
                >
                  {chip.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Persisted Conversation Feed with Full Markdown Support */}
        {messages.map((item) => {
          const isUser = item.role === 'user';
          const planStats = item.generatedPlan ? estimatePlanStats(item.generatedPlan) : null;

          return (
            <View
              key={item.id}
              style={[styles.msgContainer, isUser ? styles.msgRight : styles.msgLeft]}
            >
              {item.text ||
              (!isUser &&
                !item.macroOutline &&
                !item.generatedPlan &&
                !item.patchData) ? (
                <View
                  style={[
                    styles.bubble,
                    isUser
                      ? {
                          backgroundColor: colors.accent,
                          borderRadius: blockRadius,
                          borderWidth: isZine ? 1.5 : 0,
                          borderColor: '#0D0D0D',
                        }
                      : [surface.cardStyle, styles.assistantBubble],
                  ]}
                >
                  {!isUser && item.toolExecutions && item.toolExecutions.length > 0 ? (
                    <View
                      style={[
                        styles.toolListBlock,
                        { backgroundColor: colors.surfaceMuted, borderRadius: chipRadius },
                      ]}
                    >
                      {item.toolExecutions.map((te) => {
                        const iconName =
                          te.status === 'error'
                            ? 'alert-circle'
                            : te.status === 'pending_confirm'
                              ? 'time'
                              : 'checkmark-circle';
                        const iconColor =
                          te.status === 'error'
                            ? colors.danger
                            : te.status === 'pending_confirm'
                              ? colors.warning
                              : colors.emerald;
                        return (
                          <View key={te.id} style={styles.toolBadgeRow}>
                            <Ionicons name={iconName} size={13} color={iconColor} />
                            <Text style={[styles.toolBadgeLabel, { color: colors.textPrimary }]}>
                              {te.label}
                            </Text>
                            <Text
                              numberOfLines={1}
                              style={[styles.toolBadgeSummary, { color: colors.textSecondary }]}
                            >
                              {te.summary}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}

                  {isUser ? (
                    <Text style={[styles.bubbleText, { color: colors.accentText }]}>
                      {item.text}
                    </Text>
                  ) : (
                    <MarkdownText
                      content={
                        item.text ||
                        (isZh
                          ? '（模型未返回正文内容，请重试）'
                          : '(Model returned empty text. Please retry.)')
                      }
                      baseColor={colors.textPrimary}
                    />
                  )}

                  {item.errorText ? (
                    <Text style={[styles.errorText, { color: colors.danger }]}>
                      {item.errorText}
                    </Text>
                  ) : null}

                  {!isUser ? (
                    <View style={styles.msgMetaRow}>
                      <Text style={[styles.metaTiny, { color: colors.textMuted }]}>
                        {item.providerLabel ?? ''}
                        {item.latencyMs !== undefined
                          ? `${item.providerLabel ? ' · ' : ''}${(item.latencyMs / 1000).toFixed(1)}s`
                          : ''}
                      </Text>
                      <Pressable
                        onPress={() => {
                          void Clipboard.setStringAsync(item.text);
                        }}
                        hitSlop={8}
                      >
                        <Text style={[styles.metaTiny, { color: colors.textMuted }]}>
                          {isZh ? '复制 MD' : 'Copy MD'}
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {item.macroOutline ? (
                <View style={styles.cardWrap}>
                  <MacroOutlineCard
                    outline={item.macroOutline}
                    hasActivePlan={Boolean(activePlan)}
                    isExpanding={item.macroStatus === 'expanding'}
                    isExpanded={item.macroStatus === 'expanded'}
                    onApproveAndExpand={
                      item.macroStatus === 'pending'
                        ? () => {
                            handleExpandMacro(item.id, item.macroOutline!);
                          }
                        : undefined
                    }
                    onReject={
                      item.macroStatus === 'pending'
                        ? () => {
                            updateChatMessage(sessionId, item.id, { macroStatus: 'rejected' });
                          }
                        : undefined
                    }
                  />
                </View>
              ) : null}

              {item.generatedPlan && planStats ? (
                <View style={[styles.cardWrap, surface.cardStyle, styles.planCard]}>
                  <View style={styles.planTopRow}>
                    <Text style={[styles.planEyebrow, { color: colors.accent }]}>
                      {isZh ? '阶段 2 · 校验通过' : 'STAGE 2 · VALIDATED PLAN'}
                    </Text>
                    <Text
                      style={[
                        styles.planDate,
                        {
                          color: colors.textMuted,
                          fontFamily: surface.numericFontFamily,
                        },
                      ]}
                    >
                      {item.generatedPlan.meta.startDate}
                    </Text>
                  </View>

                  <Text style={[styles.planTitle, { color: colors.textPrimary }]}>
                    {item.generatedPlan.meta.title}
                  </Text>

                  <View
                    style={[
                      styles.planMetricsBlock,
                      {
                        backgroundColor: colors.surfaceMuted,
                        borderRadius: blockRadius,
                      },
                    ]}
                  >
                    <View style={styles.planMetricRow}>
                      <Text style={[styles.planMetricLabel, { color: colors.textSecondary }]}>
                        {isZh ? '周期与课表' : 'Schedule'}
                      </Text>
                      <Text
                        style={[
                          styles.planMetricVal,
                          {
                            color: colors.textPrimary,
                            fontFamily: surface.numericFontFamily,
                          },
                        ]}
                      >
                        {planStats.totalWeeks}w · {planStats.totalWorkouts}{' '}
                        {isZh ? '节' : 'runs'}
                      </Text>
                    </View>
                    <View style={styles.planMetricRow}>
                      <Text style={[styles.planMetricLabel, { color: colors.textSecondary }]}>
                        {isZh ? '计划总跑量' : 'Total Volume'}
                      </Text>
                      <Text
                        style={[
                          styles.planMetricVal,
                          {
                            color: colors.accent,
                            fontFamily: surface.numericFontFamily,
                          },
                        ]}
                      >
                        {formatDistance(planStats.totalDistanceMeters, unitSystem, 0)}
                      </Text>
                    </View>
                  </View>

                  {item.planStatus === 'applied' ? (
                    <View style={styles.appliedActionRow}>
                      <View
                        style={[
                          styles.appliedPill,
                          {
                            backgroundColor: colors.surfaceMuted,
                            borderRadius: blockRadius,
                          },
                        ]}
                      >
                        <Text style={[styles.appliedText, { color: colors.success }]}>
                          {isZh ? '✓ 已写入训练计划' : '✓ Saved to Training Plan'}
                        </Text>
                      </View>
                      {onPlanApplied ? (
                        <Pressable
                          onPress={() => {
                            onPlanApplied();
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={isZh ? '前往计划页查看' : 'View in Plan'}
                          style={({ pressed }) => [
                            styles.viewPlanBtn,
                            {
                              backgroundColor: pressed ? colors.accentPressed : colors.accent,
                              borderRadius: blockRadius,
                              borderWidth: isZine ? 1.5 : 0,
                              borderColor: '#0D0D0D',
                            },
                          ]}
                        >
                          <Text style={[styles.viewPlanBtnText, { color: colors.accentText }]}>
                            {isZh ? '前往计划页查看 →' : 'View in Plan →'}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : item.planStatus === 'rejected' ? (
                    <View
                      style={[
                        styles.appliedPill,
                        {
                          backgroundColor: colors.surfaceMuted,
                          borderRadius: blockRadius,
                          alignSelf: 'flex-start',
                        },
                      ]}
                    >
                      <Text style={[styles.appliedText, { color: colors.textMuted }]}>
                        {isZh ? '已忽略此计划提案' : 'Plan Proposal Dismissed'}
                      </Text>
                    </View>
                  ) : (
                    <View style={styles.pendingPlanActions}>
                      <Pressable
                        onPress={() => {
                          void handleApplyGeneratedPlan(
                            item.id,
                            item.generatedPlan!,
                            item.proposalId,
                          );
                        }}
                        disabled={applyingId === item.id}
                        style={({ pressed }) => [
                          styles.applyPlanBtn,
                          {
                            backgroundColor: pressed ? colors.accentPressed : colors.accent,
                            borderRadius: blockRadius,
                            borderWidth: isZine ? 1.5 : 0,
                            borderColor: '#0D0D0D',
                          },
                        ]}
                      >
                        {applyingId === item.id ? (
                          <ActivityIndicator size="small" color={colors.accentText} />
                        ) : (
                          <Text style={[styles.applyPlanBtnText, { color: colors.accentText }]}>
                            {t('coach.applyGeneratedPlan')}
                          </Text>
                        )}
                      </Pressable>
                      <View style={styles.inboxSyncFooterRow}>
                        {item.proposalId ? (
                          <Text style={[styles.inboxSyncHint, { color: colors.textMuted }]}>
                            {isZh ? '已同步至「提案」箱' : 'Also saved in Inbox'}
                          </Text>
                        ) : (
                          <View />
                        )}
                        <Pressable
                          onPress={() => {
                            void handleRejectGeneratedPlan(item.id, item.proposalId);
                          }}
                          disabled={applyingId === item.id}
                          hitSlop={6}
                        >
                          <Text style={[styles.dismissPlanText, { color: colors.textMuted }]}>
                            {isZh ? '忽略' : 'Dismiss'}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  )}
                </View>
              ) : null}

              {item.pendingAction ? (
                <View style={[styles.cardWrap, surface.cardStyle, styles.confirmCard]}>
                  <View style={styles.confirmHeader}>
                    <Ionicons
                      name={
                        item.pendingAction.status === 'confirmed'
                          ? 'checkmark-circle'
                          : item.pendingAction.status === 'cancelled'
                            ? 'close-circle'
                            : 'warning-outline'
                      }
                      size={16}
                      color={
                        item.pendingAction.status === 'confirmed'
                          ? colors.emerald
                          : item.pendingAction.status === 'cancelled'
                            ? colors.textMuted
                            : colors.danger
                      }
                    />
                    <Text style={[styles.confirmTitle, { color: colors.textPrimary }]}>
                      {item.pendingAction.label}
                    </Text>
                  </View>
                  <Text style={[styles.confirmSummary, { color: colors.textSecondary }]}>
                    {item.pendingAction.summary}
                  </Text>
                  {item.pendingAction.reason ? (
                    <Text style={[styles.confirmReason, { color: colors.textMuted }]}>
                      {item.pendingAction.reason}
                    </Text>
                  ) : null}
                  {item.pendingAction.status === 'pending' ? (
                    <View style={styles.confirmActions}>
                      <Pressable
                        onPress={() => {
                          if (agentBridgeRef.current) {
                            void resolvePendingAgentAction(sessionId, item.id, false, agentBridgeRef.current);
                          }
                        }}
                        style={[
                          styles.confirmBtn,
                          { backgroundColor: colors.surfaceMuted, borderRadius: 10 },
                        ]}
                      >
                        <Text style={[styles.confirmBtnText, { color: colors.textPrimary }]}>
                          {isZh ? '取消' : 'Cancel'}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => {
                          if (agentBridgeRef.current) {
                            void resolvePendingAgentAction(sessionId, item.id, true, agentBridgeRef.current);
                          }
                        }}
                        style={[
                          styles.confirmBtn,
                          { backgroundColor: colors.danger, borderRadius: 10 },
                        ]}
                      >
                        <Text style={[styles.confirmBtnText, { color: '#FFFFFF' }]}>
                          {isZh ? '确认执行' : 'Confirm'}
                        </Text>
                      </Pressable>
                    </View>
                  ) : (
                    <Text style={[styles.confirmResult, { color: colors.textSecondary }]}>
                      {item.pendingAction.resultSummary}
                    </Text>
                  )}
                </View>
              ) : null}

              {item.patchData ? (
                <View style={styles.cardWrap}>
                  <PlanDiffCard
                    patch={item.patchData.patch}
                    diffs={item.patchData.diffs}
                    errors={item.patchData.errors}
                    originLabel={
                      item.providerLabel ??
                      (isZh ? 'AI 教练调整建议' : 'AI Coach Proposal')
                    }
                    status={item.patchStatus ?? 'pending'}
                    isApplying={applyingId === item.id}
                    onApply={
                      item.patchStatus === 'pending'
                        ? () => {
                            void handleApplyPatch(item.id, item.patchData!, item.proposalId);
                          }
                        : undefined
                    }
                    onReject={
                      item.patchStatus === 'pending'
                        ? () => {
                            updateChatMessage(sessionId, item.id, { patchStatus: 'rejected' });
                            if (item.proposalId) {
                              void resolveProposal(item.proposalId, 'rejected');
                            }
                          }
                        : undefined
                    }
                  />
                  {item.patchStatus === 'pending' && item.proposalId ? (
                    <Text
                      style={[
                        styles.inboxSyncHint,
                        styles.patchInboxSyncHint,
                        { color: colors.textMuted },
                      ]}
                    >
                      {isZh ? '已同步至「提案」箱' : 'Also saved in Inbox'}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}

        {isSending ? (
          <View style={[surface.cardStyle, styles.thinkingRow]}>
            <View style={styles.thinkingLeft}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text style={[styles.thinkingText, { color: colors.textSecondary }]}>
                {agentStatus ??
                  (isZh
                    ? '正在后台生成回复（切换其他页面不会中断）…'
                    : 'Generating in background (safe to switch tabs)…')}
              </Text>
            </View>
            <Pressable
              onPress={() => cancelAiChatRequest(sessionId)}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '停止生成' : 'Stop generation'}
              style={({ pressed }) => [
                styles.stopBtn,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: hairlineColor,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Ionicons name="stop-circle-outline" size={14} color={colors.danger} />
              <Text style={[styles.stopBtnText, { color: colors.danger }]}>
                {isZh ? '停止' : 'Stop'}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>

      {/* Guided Draft Prompt Banner (only shown when handed off from Plan screen) */}
      {draftGuideVisible && inputText.trim().length > 0 ? (
        <View
          style={[
            styles.draftBanner,
            {
              backgroundColor: colors.accentSoft,
              borderTopColor: hairlineColor,
            },
          ]}
        >
          <Ionicons
            name="sparkles-outline"
            size={14}
            color={isZine ? colors.textPrimary : colors.accent}
          />
          <Text
            style={[
              styles.draftBannerText,
              { color: isZine ? colors.textPrimary : colors.textPrimary },
            ]}
          >
            {isZh
              ? '已为你填入定制计划开场白，可编辑目标后点击发送'
              : 'Plan prompt pre-filled — edit your goal if needed, then tap Send'}
          </Text>
          <Pressable
            onPress={() => setDraftGuideVisible(false)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={isZh ? '关闭提示' : 'Dismiss tip'}
          >
            <Ionicons name="close" size={14} color={colors.textSecondary} />
          </Pressable>
        </View>
      ) : null}

      {/* Compact Uncluttered Input Bar */}
      <View
        style={[
          styles.composerBar,
          {
            backgroundColor: colors.bg,
            borderTopColor: hairlineColor,
          },
        ]}
      >
        <TextInput
          value={inputText}
          onChangeText={(txt) => {
            setChatDraft(sessionId, txt);
            if (draftGuideVisible && txt.trim().length === 0) {
              setDraftGuideVisible(false);
            }
          }}
          placeholder={t('coach.chatPlaceholder')}
          placeholderTextColor={colors.textMuted}
          multiline
          maxLength={4000}
          returnKeyType="send"
          onSubmitEditing={() => {
            handleSend();
          }}
          style={[
            styles.input,
            {
              backgroundColor: colors.surfaceMuted,
              color: colors.textPrimary,
              borderRadius: blockRadius,
            },
          ]}
        />
        <Pressable
          onPress={() => {
            handleSend();
          }}
          disabled={isSending || inputText.trim().length === 0}
          style={({ pressed }) => [
            styles.sendBtn,
            {
              backgroundColor:
                isSending || inputText.trim().length === 0
                  ? colors.surfaceMuted
                  : pressed
                    ? colors.accentPressed
                    : colors.accent,
              borderRadius: blockRadius,
              borderWidth: isZine && inputText.trim().length > 0 ? 1.5 : 0,
              borderColor: '#0D0D0D',
            },
          ]}
        >
          <Ionicons
            name="arrow-up"
            size={16}
            color={
              isSending || inputText.trim().length === 0
                ? colors.textMuted
                : colors.accentText
            }
          />
        </Pressable>
      </View>

      <CoachContextModal
        visible={contextModalOpen}
        session={activeSession}
        onClose={() => setContextModalOpen(false)}
        onTriggerOrganize={() => {
          handleSend(
            isZh
              ? '帮我整理全部运动数据，重新计算负荷与体能曲线，并更新长期跑者记忆'
              : 'Organize all my running data, recalculate training load & fitness, and update Coach Memory',
            'auto',
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  toolbarRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  toolbarBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  toolbarBtnText: {
    fontSize: 11,
    fontWeight: '700',
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  historyDrawer: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  historyTitle: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  historyRunningBadge: {
    fontSize: 10,
    fontWeight: '700',
  },
  historyMeta: {
    fontSize: 10.5,
  },
  feed: {
    flex: 1,
    minHeight: 0,
  },
  feedContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 16,
    gap: 14,
  },
  quickCard: {
    padding: 14,
    gap: 9,
  },
  quickCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  quickCardTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  contextMini: {
    fontSize: 10,
    lineHeight: 13,
    fontVariant: ['tabular-nums'],
  },
  quickChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  quickChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  quickChipPrimary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  quickChipText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
  },
  msgContainer: {
    maxWidth: '100%',
    gap: 8,
  },
  msgLeft: {
    alignItems: 'flex-start',
  },
  msgRight: {
    alignItems: 'flex-end',
  },
  bubble: {
    maxWidth: '86%',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  assistantBubble: {
    width: '100%',
    maxWidth: '100%',
  },
  bubbleText: {
    fontSize: 13,
    lineHeight: 19,
  },
  errorText: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 6,
  },
  msgMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginTop: 6,
  },
  metaTiny: {
    fontSize: 10,
    lineHeight: 13,
  },
  cardWrap: {
    width: '100%',
  },
  planCard: {
    padding: 14,
    gap: 10,
  },
  planTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  planEyebrow: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  planDate: {
    fontSize: 10,
    lineHeight: 13,
    fontVariant: ['tabular-nums'],
  },
  planTitle: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '700',
  },
  planMetricsBlock: {
    padding: 10,
    gap: 5,
  },
  planMetricRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  planMetricLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  planMetricVal: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  applyPlanBtn: {
    width: '100%',
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyPlanBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  appliedActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  appliedPill: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appliedText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  viewPlanBtn: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewPlanBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  pendingPlanActions: {
    gap: 6,
  },
  inboxSyncFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  inboxSyncHint: {
    fontSize: 10.5,
    lineHeight: 14,
  },
  patchInboxSyncHint: {
    marginTop: 4,
    paddingHorizontal: 4,
  },
  dismissPlanText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  thinkingRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 10,
  },
  thinkingLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  thinkingText: {
    fontSize: 12,
    lineHeight: 16,
    flexShrink: 1,
  },
  stopBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    minHeight: 30,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  stopBtnText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  toolListBlock: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 5,
    marginBottom: 8,
  },
  toolBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  toolBadgeLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  toolBadgeSummary: {
    fontSize: 11,
    lineHeight: 15,
    flex: 1,
    fontVariant: ['tabular-nums'],
  },
  confirmCard: {
    padding: 14,
    gap: 8,
  },
  confirmHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  confirmTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
  },
  confirmSummary: {
    fontSize: 12,
    lineHeight: 17,
  },
  confirmReason: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  confirmActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  confirmBtn: {
    flex: 1,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  confirmResult: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  draftBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  draftBannerText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '500',
  },
  composerBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    lineHeight: 18,
    minHeight: 38,
    maxHeight: 96,
  },
  sendBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
