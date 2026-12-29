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
  formatDistance,
  parseAndRepairPatchJson,
  previewPlanPatch,
  type AiProposal,
  type MacroOutline,
  type OpenRunnerPlanV1,
} from '@openrunner/core';
import { useApp, type StoredTrainingPlan } from '../../store/AppContext';
import {
  cancelAiChatRequest,
  createNewChatSession,
  deleteChatSession,
  expandMacroOutlineInBackground,
  exportChatSessionToMarkdown,
  selectChatSession,
  sendAiChatMessageInBackground,
  setChatDraft,
  updateChatMessage,
  useAiChatStore,
  type ChatItem,
} from '../../services/aiChatStore';
import {
  buildActivePlanSummary,
  buildAthleteContextSnapshot,
  estimatePlanStats,
} from './athleteContext';
import { MacroOutlineCard } from './MacroOutlineCard';
import { MarkdownText } from './MarkdownText';
import { PlanDiffCard } from './PlanDiffCard';

export interface CoachChatPaneProps {
  onPlanApplied?: () => void;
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

export function CoachChatPane({ onPlanApplied }: CoachChatPaneProps): React.ReactElement {
  const {
    profile,
    prs,
    activities,
    dailyFitness,
    shoes,
    plans,
    activePlan,
    activeAiProvider,
    pendingProposals,
    savePlan,
    resolveProposal,
    theme,
    unitSystem,
    locale,
    t,
  } = useApp();
  const { colors, surface, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const blockRadius = isZine || isChrono ? 6 : 12;
  const chipRadius = isZine || isChrono ? 6 : 999;
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const chatState = useAiChatStore();
  const activeSession =
    chatState.sessions.find((s) => s.id === chatState.activeSessionId) ??
    chatState.sessions[0]!;
  const sessionId = activeSession.id;
  const messages = activeSession.messages;
  const isSending = Boolean(chatState.sendingSessionIds[sessionId]);
  const inputText = chatState.draftBySession[sessionId] ?? '';
  const otherBackgroundJobs = Object.entries(chatState.sendingSessionIds).filter(
    ([id, running]) => running && id !== sessionId,
  ).length;

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const scrollMetricsRef = useRef({ y: 0, contentH: 0, layoutH: 0 });
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportFlash, setExportFlash] = useState<string | null>(null);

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
    const parsedPatch = parseAndRepairPatchJson(firstPatch.payloadJson);
    const targetPlan =
      (firstPatch.targetPlanId
        ? plans.find((p) => p.id === firstPatch.targetPlanId)
        : undefined) ?? activePlan;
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
        id: 'qp-hm-plan',
        label: isZh ? '生成 12 周半马周期计划' : 'Build 12-wk HM Plan',
        prompt: isZh
          ? '为我生成 12 周半程马拉松周期计划（两阶段）'
          : 'Build a 12-week Half Marathon periodized plan (2-stage)',
        mode: 'stage1' as const,
      },
      {
        id: 'qp-sick-week',
        label: isZh ? '感冒降量 30%' : 'Sick week -30%',
        prompt: isZh
          ? '这周有点感冒疲劳，建议将本周跑量降低 30% 并切备选 Plan B'
          : 'Sick week — reduce this week volume by 30% and swap key session to Plan B',
        mode: 'patch' as const,
      },
      {
        id: 'qp-analyze-tsb',
        label: isZh ? '分析近两周 TSB' : 'Analyze TSB',
        prompt: isZh
          ? '分析我近两周的 CTL / ATL / TSB 状态，给出本周训练强度建议'
          : 'Analyze my recent 2-week CTL / ATL / TSB form and recommend intensity for this week',
        mode: 'auto' as const,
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
    }).finally(() => {
      scrollToEnd();
    });
  };

  const handleApplyGeneratedPlan = async (
    messageId: string,
    plan: OpenRunnerPlanV1,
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
      onPlanApplied?.();
    } finally {
      setApplyingId(null);
    }
  };

  const handleApplyPatch = async (
    messageId: string,
    patchData: NonNullable<ChatItem['patchData']>,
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
        file.write(md);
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
        // Fall through to clipboard
      }
    }

    await Clipboard.setStringAsync(md);
    setExportFlash(isZh ? '已复制 Markdown' : 'Copied MD');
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
              {isZh ? '两阶段计划生成 · 快捷指令' : 'Quick AI Coach Prompts'}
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
                disabled={isSending}
                onPress={() => {
                  handleSend(chip.prompt, chip.mode);
                }}
                style={({ pressed }) => [
                  styles.quickChip,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: chipRadius,
                    borderWidth: isZine ? 1 : 0,
                    borderColor: colors.border,
                    opacity: isSending ? 0.5 : pressed ? 0.72 : 1,
                  },
                ]}
              >
                <Text style={[styles.quickChipText, { color: colors.textPrimary }]}>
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
                    <View
                      style={[
                        styles.appliedBar,
                        {
                          backgroundColor: colors.surfaceMuted,
                          borderRadius: blockRadius,
                        },
                      ]}
                    >
                      <Text style={[styles.appliedText, { color: colors.success }]}>
                        {isZh ? '✓ 已激活至训练日历' : '✓ Activated on Calendar'}
                      </Text>
                    </View>
                  ) : (
                    <Pressable
                      onPress={() => {
                        void handleApplyGeneratedPlan(item.id, item.generatedPlan!);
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
                            void handleApplyPatch(item.id, item.patchData!);
                          }
                        : undefined
                    }
                    onReject={
                      item.patchStatus === 'pending'
                        ? () => {
                            updateChatMessage(sessionId, item.id, { patchStatus: 'rejected' });
                          }
                        : undefined
                    }
                  />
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
                {isZh
                  ? '正在后台生成回复（切换其他页面不会中断）…'
                  : 'Generating in background (safe to switch tabs)…'}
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
          onChangeText={(txt) => setChatDraft(sessionId, txt)}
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
  appliedBar: {
    width: '100%',
    paddingVertical: 9,
    alignItems: 'center',
  },
  appliedText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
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
