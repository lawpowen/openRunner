import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  buildAutoRepairPrompt,
  buildConversationalPatchPrompt,
  buildStage1MacroPrompt,
  buildStage2WeeksPrompt,
  formatDistance,
  parseAndRepairMacroOutlineJson,
  parseAndRepairPatchJson,
  parseAndRepairPlanJson,
  previewPlanPatch,
  type AiProposal,
  type MacroOutline,
  type OpenRunnerPatchV1,
  type OpenRunnerPlanV1,
  type PlanDiffItem,
  type PlanWeek,
} from '@openrunner/core';
import { useApp, type StoredTrainingPlan } from '../../store/AppContext';
import {
  sendChatCompletion,
  type AiChatMessage,
} from '../../services/aiClient';
import { addDaysIso, formatIsoDate } from '../../db/seedData';
import {
  buildActivePlanSummary,
  buildAthleteContextSnapshot,
  estimatePlanStats,
  extractJsonCandidate,
  stripJsonFencesForDisplay,
} from './athleteContext';
import { MacroOutlineCard } from './MacroOutlineCard';
import { PlanDiffCard } from './PlanDiffCard';

export interface CoachChatPaneProps {
  onPlanApplied?: () => void;
}

interface ChatItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  providerLabel?: string;
  latencyMs?: number;
  isMock?: boolean;
  errorText?: string;
  macroOutline?: MacroOutline;
  macroStatus?: 'pending' | 'expanding' | 'expanded' | 'rejected';
  generatedPlan?: OpenRunnerPlanV1;
  generatedPlanWarnings?: string[];
  planStatus?: 'pending' | 'applied' | 'rejected';
  patchData?: {
    patch: OpenRunnerPatchV1;
    updatedPlan: OpenRunnerPlanV1;
    diffs: PlanDiffItem[];
    errors: string[];
    targetPlanId: string;
  };
  patchStatus?: 'pending' | 'applied' | 'rejected';
}

function getNextMondayIso(): string {
  const now = new Date();
  const jsDay = now.getDay();
  const offset = jsDay === 0 ? 1 : 8 - jsDay;
  const nextMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12, 0, 0);
  return formatIsoDate(nextMon);
}

function isPlanGenerationIntent(text: string): boolean {
  return /2-stage|two-stage|generate.*plan|build.*plan|12-wk|hm plan|hm build|half marathon|5k build|10k build|marathon plan|macro|生成.*计划|制定.*计划|两阶段|半马.*计划/i.test(
    text,
  );
}

function isPatchIntent(text: string): boolean {
  return /fatigu|cut|reduce|scale|swap|plan b|reschedule|skip|cold|sick|tired|sore|injured|deload|taper|-30%|-20%|-10%|调整|减量|降量|B\s*方案|备选|感冒|疲劳|跳过|改期/i.test(
    text,
  );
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
      return isZh ? '外部 JSON 提案' : 'External JSON Proposal';
    default:
      return isZh ? 'AI 教练建议' : 'AI Coach Proposal';
  }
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

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatItem[]>([]);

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

  // Featured top pending patch proposal (mirrors the HTML showcase cleanly!)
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

  const scrollToEnd = () => {
    setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 80);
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

  const handleSend = async (
    overrideText?: string,
    forcedMode?: 'stage1' | 'patch' | 'auto',
  ): Promise<void> => {
    const raw = (overrideText ?? inputText).trim();
    if (!raw || isSending) return;

    const userMsg: ChatItem = {
      id: `user-${Date.now()}`,
      role: 'user',
      text: raw,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    if (!overrideText) setInputText('');
    setIsSending(true);
    scrollToEnd();

    try {
      const mode =
        forcedMode && forcedMode !== 'auto'
          ? forcedMode
          : isPlanGenerationIntent(raw)
            ? 'stage1'
            : isPatchIntent(raw) && activePlanSummary
              ? 'patch'
              : 'general';

      let llmMessages: AiChatMessage[];
      let jsonMode = false;

      if (mode === 'stage1') {
        const startDate = getNextMondayIso();
        const is5k = /5k|5公里/i.test(raw);
        const is10k = /10k|10公里/i.test(raw);
        const isFm = /full marathon|marathon(?!.*half)|全马/i.test(raw);
        const weeksCount = /12/.test(raw) ? 12 : 4;
        const goalInput = {
          goalRaceName: is5k
            ? 'Target 5K Race'
            : is10k
              ? 'Target 10K Race'
              : isFm
                ? 'Target Marathon'
                : 'City Waterfront Half Marathon',
          goalDistanceMeters: is5k ? 5000 : is10k ? 10000 : isFm ? 42195 : 21097.5,
          goalDistanceLabel: is5k ? '5K' : is10k ? '10K' : isFm ? 'Marathon' : 'Half Marathon',
          startDate,
          goalDate: addDaysIso(startDate, weeksCount * 7 - 1),
          totalWeeks: weeksCount,
          daysPerWeek: 4,
          longRunDay: 'Saturday',
          notes: raw,
        };
        const stage1Prompt = buildStage1MacroPrompt(athleteContext, goalInput);
        llmMessages = [
          { role: 'system', content: stage1Prompt },
          { role: 'user', content: raw },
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
        const latestFit = athleteContext.latestFitness;
        const sysSummary = [
          `You are openRunner AI Coach. Respond concisely in ${isZh ? 'Simplified Chinese' : 'English'}.`,
          `Athlete: ${profile.displayName}, VDOT ${profile.fitnessVdot.toFixed(1)}, units=${profile.unitSystem}.`,
          latestFit
            ? `Current Load: CTL=${latestFit.ctl.toFixed(1)}, ATL=${latestFit.atl.toFixed(1)}, TSB=${latestFit.tsb.toFixed(1)}.`
            : 'No fitness history yet.',
          activePlan
            ? `Active Plan: ${activePlan.plan.meta.title} (${activePlan.plan.weeks.length} weeks).`
            : 'No active plan.',
        ].join(' ');

        const recentHistory: AiChatMessage[] = messages
          .filter((m) => m.text.trim().length > 0)
          .slice(-6)
          .map((m) => ({ role: m.role, content: m.text }));

        llmMessages = [
          { role: 'system', content: sysSummary },
          ...recentHistory,
          { role: 'user', content: raw },
        ];
      }

      const completion = await sendChatCompletion(activeAiProvider, llmMessages, {
        jsonMode,
        activePlanId: activePlan?.id,
        activePlan: activePlan?.plan,
        locale,
      });

      const assistantItem: ChatItem = {
        id: `asst-${Date.now()}`,
        role: 'assistant',
        text: completion.content,
        createdAt: new Date().toISOString(),
        providerLabel: completion.providerName,
        latencyMs: completion.latencyMs,
        isMock: completion.isMock,
      };

      const candidateJson = extractJsonCandidate(completion.content);

      if (mode === 'stage1' && candidateJson) {
        const macroRes = parseAndRepairMacroOutlineJson(candidateJson);
        if (macroRes.ok) {
          assistantItem.macroOutline = macroRes.data;
          assistantItem.macroStatus = 'pending';
          assistantItem.text = stripJsonFencesForDisplay(completion.content);
        } else {
          const fullRes = parseAndRepairPlanJson(candidateJson);
          if (fullRes.ok) {
            assistantItem.generatedPlan = fullRes.data;
            assistantItem.generatedPlanWarnings = fullRes.warnings;
            assistantItem.planStatus = 'pending';
            assistantItem.text = stripJsonFencesForDisplay(completion.content);
          }
        }
      } else if (candidateJson) {
        const patchRes = parseAndRepairPatchJson(candidateJson);
        if (patchRes.ok && activePlan) {
          const preview = previewPlanPatch(activePlan.plan, patchRes.data);
          assistantItem.patchData = {
            patch: patchRes.data,
            updatedPlan: preview.updatedPlan,
            diffs: preview.diffs,
            errors: preview.errors,
            targetPlanId: activePlan.id,
          };
          assistantItem.patchStatus = 'pending';
          assistantItem.text = stripJsonFencesForDisplay(completion.content);
        } else {
          const planRes = parseAndRepairPlanJson(candidateJson);
          if (planRes.ok) {
            assistantItem.generatedPlan = planRes.data;
            assistantItem.generatedPlanWarnings = planRes.warnings;
            assistantItem.planStatus = 'pending';
            assistantItem.text = stripJsonFencesForDisplay(completion.content);
          }
        }
      }

      setMessages((prev) => [...prev, assistantItem]);
      scrollToEnd();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          text: isZh
            ? '请求 AI 服务失败，请检查模型地址或 API Key。'
            : 'AI request failed. Check your provider base URL or API key.',
          errorText: msg,
          createdAt: new Date().toISOString(),
        },
      ]);
      scrollToEnd();
    } finally {
      setIsSending(false);
    }
  };

  const handleExpandMacro = async (messageId: string, outline: MacroOutline): Promise<void> => {
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, macroStatus: 'expanding' } : m)),
    );

    try {
      const weekNums = outline.weekOutlines.map((w) => w.weekNumber);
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
          maxTokens: 3800,
          activePlanId: activePlan?.id,
          activePlan: activePlan?.plan,
          locale,
        },
      );

      let combinedRaw = tryCombineStage2Output(res.content, outline);
      let validated = parseAndRepairPlanJson(combinedRaw);

      if (!validated.ok && !res.isMock) {
        const repairPrompt = buildAutoRepairPrompt(combinedRaw, validated.errors);
        const repairRes = await sendChatCompletion(
          activeAiProvider,
          [{ role: 'user', content: repairPrompt }],
          { jsonMode: true, maxTokens: 6144, locale },
        );
        combinedRaw = tryCombineStage2Output(repairRes.content, outline);
        validated = parseAndRepairPlanJson(combinedRaw);
      }

      if (validated.ok) {
        setMessages((prev) => [
          ...prev.map((m) => (m.id === messageId ? { ...m, macroStatus: 'expanded' as const } : m)),
          {
            id: `stage2-${Date.now()}`,
            role: 'assistant',
            createdAt: new Date().toISOString(),
            providerLabel: res.providerName,
            latencyMs: res.latencyMs,
            isMock: res.isMock,
            text: '',
            generatedPlan: validated.data,
            generatedPlanWarnings: validated.warnings,
            planStatus: 'pending',
          },
        ]);
      } else {
        setMessages((prev) => [
          ...prev.map((m) => (m.id === messageId ? { ...m, macroStatus: 'pending' as const } : m)),
          {
            id: `stage2-err-${Date.now()}`,
            role: 'assistant',
            createdAt: new Date().toISOString(),
            text: isZh
              ? '阶段 2 展开结果未能通过 Schema 校验：'
              : 'Stage 2 output failed schema validation:',
            errorText: validated.errors.map((e) => `${e.path}: ${e.message}`).join('\n'),
          },
        ]);
      }
      scrollToEnd();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMessages((prev) => [
        ...prev.map((m) => (m.id === messageId ? { ...m, macroStatus: 'pending' as const } : m)),
        {
          id: `stage2-fail-${Date.now()}`,
          role: 'assistant',
          createdAt: new Date().toISOString(),
          text: isZh ? '展开课表失败。' : 'Failed to expand Stage 2 workouts.',
          errorText: msg,
        },
      ]);
      scrollToEnd();
    }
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
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, planStatus: 'applied' } : m)),
      );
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
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, patchStatus: 'applied' } : m)),
      );
      onPlanApplied?.();
    } finally {
      setApplyingId(null);
    }
  };

  const latestFit = athleteContext.latestFitness;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={96}
    >
      <ScrollView
        ref={scrollRef}
        style={styles.feed}
        contentContainerStyle={styles.feedContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Pending Proposal Diff Card (matches HTML showcase hero card when pending) */}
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

        {/* Clean Quick Prompt Chips Card (exact match to ui_styles_showcase.html) */}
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
                  void handleSend(chip.prompt, chip.mode);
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

        {/* Uncluttered Conversation Feed */}
        {messages.map((item) => {
          const isUser = item.role === 'user';
          const planStats = item.generatedPlan ? estimatePlanStats(item.generatedPlan) : null;

          return (
            <View
              key={item.id}
              style={[styles.msgContainer, isUser ? styles.msgRight : styles.msgLeft]}
            >
              {item.text ? (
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
                      : surface.cardStyle,
                  ]}
                >
                  <Text
                    style={[
                      styles.bubbleText,
                      { color: isUser ? colors.accentText : colors.textPrimary },
                    ]}
                  >
                    {item.text}
                  </Text>

                  {item.errorText ? (
                    <Text style={[styles.errorText, { color: colors.danger }]}>
                      {item.errorText}
                    </Text>
                  ) : null}

                  {!isUser && item.providerLabel ? (
                    <Text style={[styles.metaTiny, { color: colors.textMuted }]}>
                      {item.providerLabel}
                      {item.latencyMs !== undefined ? ` · ${item.latencyMs}ms` : ''}
                    </Text>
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
                            void handleExpandMacro(item.id, item.macroOutline!);
                          }
                        : undefined
                    }
                    onReject={
                      item.macroStatus === 'pending'
                        ? () => {
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === item.id ? { ...m, macroStatus: 'rejected' } : m,
                              ),
                            );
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
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === item.id ? { ...m, patchStatus: 'rejected' } : m,
                              ),
                            );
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
            <ActivityIndicator size="small" color={colors.accent} />
            <Text style={[styles.thinkingText, { color: colors.textSecondary }]}>
              {isZh ? '正在结合 VDOT 与负荷生成建议...' : 'Analyzing VDOT & load...'}
            </Text>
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
          onChangeText={setInputText}
          placeholder={t('coach.chatPlaceholder')}
          placeholderTextColor={colors.textMuted}
          multiline
          maxLength={1000}
          returnKeyType="send"
          onSubmitEditing={() => {
            void handleSend();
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
            void handleSend();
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
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  feed: {
    flex: 1,
  },
  feedContent: {
    paddingHorizontal: 16,
    paddingTop: 4,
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
    maxWidth: '90%',
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  bubbleText: {
    fontSize: 13,
    lineHeight: 18,
  },
  errorText: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 6,
  },
  metaTiny: {
    fontSize: 10,
    lineHeight: 13,
    marginTop: 4,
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
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  thinkingText: {
    fontSize: 12,
    lineHeight: 16,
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
    maxHeight: 88,
  },
  sendBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
