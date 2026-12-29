import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  type MacroOutline,
  type OpenRunnerPatchV1,
  type OpenRunnerPlanV1,
  type PlanDiffItem,
  type PlanWeek,
} from '@openrunner/core';
import { useApp, type StoredTrainingPlan } from '../../store/AppContext';
import {
  isProviderMockFallback,
  sendChatCompletion,
  type AiChatMessage,
} from '../../services/aiClient';
import { addDaysIso, formatIsoDate } from '../../db/seedData';
import { getPhaseTypeToken } from '../../theme/tokens';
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
  // Interactive structured cards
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
  return /2-stage|two-stage|generate.*plan|build.*plan|hm build|half marathon build|5k build|10k build|marathon plan|macro|生成.*计划|制定.*计划|两阶段|半马.*计划/i.test(
    text,
  );
}

function isPatchIntent(text: string): boolean {
  return /fatigu|tsb|cut|reduce|scale|swap|plan b|reschedule|skip|cold|sick|tired|sore|injured|deload|taper|调整|减量|B\s*方案|备选|感冒|疲劳|跳过|改期/i.test(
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

export function CoachChatPane({ onPlanApplied }: CoachChatPaneProps): React.ReactElement {
  const {
    profile,
    prs,
    activities,
    dailyFitness,
    activePlan,
    activeAiProvider,
    savePlan,
    theme,
    themeMode,
    unitSystem,
    locale,
    t,
  } = useApp();
  const { colors, spacing, radius, typography } = theme;
  const isZh = locale === 'zh-CN';

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [isMockMode, setIsMockMode] = useState(true);

  const athleteContext = useMemo(
    () =>
      buildAthleteContextSnapshot({
        profile,
        prs,
        activities,
        dailyFitness,
      }),
    [profile, prs, activities, dailyFitness],
  );

  const activePlanSummary = useMemo(
    () => (activePlan ? buildActivePlanSummary(activePlan) : null),
    [activePlan],
  );

  useEffect(() => {
    let mounted = true;
    void isProviderMockFallback(activeAiProvider).then((fallback) => {
      if (mounted) setIsMockMode(fallback);
    });
    return () => {
      mounted = false;
    };
  }, [activeAiProvider]);

  const [messages, setMessages] = useState<ChatItem[]>(() => [
    {
      id: 'welcome-msg',
      role: 'assistant',
      createdAt: new Date().toISOString(),
      text: isZh
        ? '你好！我已自动同步你的跑力锚点（VDOT）、PR 成绩、近期 CTL/ATL/TSB 负荷和当前训练计划。点击下方快捷指令即可体验「两阶段生计划」或「可视化 Diff 调整」。'
        : 'Ready to coach! I automatically inject your live VDOT pace zones, PR wall, CTL/ATL/TSB form, and active schedule. Try a quick prompt below to test 2-Stage Plan Generation or visual Diff Patches.',
    },
  ]);

  const quickPrompts = useMemo(
    () => [
      {
        id: 'qp-hm-2stage',
        icon: 'layers-outline' as const,
        label: isZh
          ? '生成 4 周半马强化计划（两阶段）'
          : 'Generate 4-Week HM Build (2-Stage)',
        mode: 'stage1' as const,
      },
      {
        id: 'qp-fatigue-cut',
        icon: 'battery-half-outline' as const,
        label: isZh
          ? '感觉疲劳（TSB 偏低）— 本周跑量减 25%'
          : 'Feeling fatigued (TSB low) — cut this week 25%',
        mode: 'patch' as const,
      },
      {
        id: 'qp-swap-planb',
        icon: 'swap-horizontal-outline' as const,
        label: isZh
          ? '将周四强度课切换为备选 Plan B'
          : 'Swap Thursday intervals to Plan B',
        mode: 'patch' as const,
      },
    ],
    [isZh],
  );

  const scrollToEnd = () => {
    setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 80);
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
          goalDate: addDaysIso(startDate, 27),
          totalWeeks: 4,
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
          activePlan ? `Active Plan: ${activePlan.plan.meta.title} (${activePlan.plan.weeks.length} weeks).` : 'No active plan.',
        ].join(' ');

        const recentHistory: AiChatMessage[] = messages
          .filter((m) => m.id !== 'welcome-msg' && m.text.trim().length > 0)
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

      // Parse structured payloads cleanly based on mode or detected JSON
      const candidateJson = extractJsonCandidate(completion.content);

      if (mode === 'stage1' && candidateJson) {
        const macroRes = parseAndRepairMacroOutlineJson(candidateJson);
        if (macroRes.ok) {
          assistantItem.macroOutline = macroRes.data;
          assistantItem.macroStatus = 'pending';
          assistantItem.text =
            stripJsonFencesForDisplay(completion.content) ||
            (isZh
              ? '阶段 1 宏观周期蓝图已生成。确认每周跑量与阶段分布后，点击下方按钮展开每日课表。'
              : 'Stage 1 macro periodization blueprint is ready. Review the phases and weekly mileage targets below, then approve to expand individual workouts.');
        } else {
          // Fallback: maybe LLM returned a full OpenRunnerPlanV1 directly
          const fullRes = parseAndRepairPlanJson(candidateJson);
          if (fullRes.ok) {
            assistantItem.generatedPlan = fullRes.data;
            assistantItem.generatedPlanWarnings = fullRes.warnings;
            assistantItem.planStatus = 'pending';
            assistantItem.text =
              stripJsonFencesForDisplay(completion.content) ||
              (isZh
                ? '已直接生成完整结构化训练计划，通过 Schema 校验：'
                : 'Generated a schema-validated training plan ready to apply:');
          }
        }
      } else if (candidateJson) {
        // Check patch first when activePlan exists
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
          assistantItem.text =
            stripJsonFencesForDisplay(completion.content) ||
            (isZh
              ? '已生成课表微调补丁，请核对下方变更对比（Diff）后确认应用：'
              : 'Prepared a surgical plan adjustment patch. Review the before/after diff below before applying:');
        } else {
          // Otherwise check full plan
          const planRes = parseAndRepairPlanJson(candidateJson);
          if (planRes.ok) {
            assistantItem.generatedPlan = planRes.data;
            assistantItem.generatedPlanWarnings = planRes.warnings;
            assistantItem.planStatus = 'pending';
            assistantItem.text =
              stripJsonFencesForDisplay(completion.content) ||
              (isZh
                ? '已生成完整结构化训练计划，通过 Schema 校验：'
                : 'Generated a complete schema-validated training plan:');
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
            ? '请求 AI 服务失败，请检查模型地址、网络连接或 API Key。'
            : 'AI request failed. Check your provider base URL, network connectivity, or API key.',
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

      // Single automatic AI repair round if the model produced minor schema errors
      if (!validated.ok && !res.isMock) {
        const repairPrompt = buildAutoRepairPrompt(combinedRaw, validated.errors);
        const repairRes = await sendChatCompletion(
          activeAiProvider,
          [{ role: 'user', content: repairPrompt }],
          { jsonMode: true, maxTokens: 3800, locale },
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
            text: isZh
              ? `阶段 2 展开完成！所有 ${validated.data.weeks.length} 周课表已通过 OpenRunnerPlanV1 Schema 严格校验。`
              : `Stage 2 complete! All ${validated.data.weeks.length} weeks passed OpenRunnerPlanV1 schema validation.`,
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
      {/* Live Athlete Context Strip */}
      <View
        style={[
          styles.contextStrip,
          {
            backgroundColor: colors.surfaceMuted,
            borderBottomColor: colors.border,
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.sm,
          },
        ]}
      >
        <View style={styles.contextItem}>
          <Ionicons name="pulse-outline" size={13} color={colors.accent} />
          <Text style={[typography.monoStrong, { color: colors.textPrimary, fontSize: 11, marginLeft: 4 }]}>
            VDOT {profile.fitnessVdot.toFixed(1)}
          </Text>
        </View>
        {latestFit ? (
          <View style={styles.contextItem}>
            <Text style={[typography.mono, { color: colors.sky, fontSize: 11 }]}>
              CTL {latestFit.ctl.toFixed(0)}
            </Text>
            <Text style={[typography.mono, { color: colors.textMuted, fontSize: 11, marginHorizontal: 4 }]}>
              ·
            </Text>
            <Text
              style={[
                typography.monoStrong,
                {
                  color: latestFit.tsb >= 0 ? colors.emerald : colors.amber,
                  fontSize: 11,
                },
              ]}
            >
              TSB {latestFit.tsb >= 0 ? '+' : ''}
              {latestFit.tsb.toFixed(1)}
            </Text>
          </View>
        ) : null}
        <View style={styles.contextItem}>
          <Ionicons name="checkmark-circle-outline" size={13} color={colors.emerald} />
          <Text style={[typography.micro, { color: colors.textSecondary, marginLeft: 3 }]}>
            {isZh ? '已注入档案上下文' : 'Context Synced'}
          </Text>
        </View>
      </View>

      {/* Offline Mock Banner */}
      {isMockMode ? (
        <View
          style={[
            styles.mockBanner,
            {
              backgroundColor: colors.amberSoft,
              borderBottomColor: colors.border,
              paddingHorizontal: spacing.lg,
              paddingVertical: 7,
            },
          ]}
        >
          <Ionicons name="sparkles-outline" size={14} color={colors.amber} />
          <Text style={[typography.caption, { color: colors.textPrimary, flex: 1, marginLeft: 8 }]}>
            {t('coach.offlineMockBanner')}
          </Text>
        </View>
      ) : null}

      {/* Chat Message Feed */}
      <ScrollView
        ref={scrollRef}
        style={styles.feed}
        contentContainerStyle={{
          padding: spacing.lg,
          gap: spacing.md,
          paddingBottom: spacing.xl,
        }}
        keyboardShouldPersistTaps="handled"
      >
        {messages.map((item) => {
          const isUser = item.role === 'user';
          const planStats = item.generatedPlan ? estimatePlanStats(item.generatedPlan) : null;

          return (
            <View
              key={item.id}
              style={[
                styles.msgContainer,
                isUser ? styles.msgRight : styles.msgLeft,
              ]}
            >
              {/* Text Bubble */}
              {item.text ? (
                <View
                  style={[
                    styles.bubble,
                    {
                      backgroundColor: isUser ? colors.accent : colors.surface,
                      borderColor: isUser ? colors.accent : colors.border,
                      borderRadius: radius.md,
                      paddingHorizontal: spacing.md,
                      paddingVertical: 10,
                    },
                  ]}
                >
                  <Text
                    style={[
                      typography.body,
                      { color: isUser ? colors.textInverse : colors.textPrimary },
                    ]}
                  >
                    {item.text}
                  </Text>

                  {item.errorText ? (
                    <View
                      style={[
                        styles.errorInline,
                        {
                          backgroundColor: colors.dangerSoft,
                          borderColor: colors.danger,
                          borderRadius: radius.xs,
                          marginTop: 8,
                        },
                      ]}
                    >
                      <Text style={[typography.mono, { color: colors.danger, fontSize: 11 }]}>
                        {item.errorText}
                      </Text>
                    </View>
                  ) : null}

                  {!isUser && item.providerLabel ? (
                    <Text
                      style={[
                        typography.micro,
                        { color: colors.textMuted, marginTop: 6 },
                      ]}
                    >
                      {item.providerLabel}
                      {item.latencyMs !== undefined ? ` · ${item.latencyMs}ms` : ''}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {/* Stage 1 MacroOutlineCard */}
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

              {/* Stage 2 / Full Plan Apply Card */}
              {item.generatedPlan && planStats ? (
                <View
                  style={[
                    styles.cardWrap,
                    styles.planApplyCard,
                    {
                      backgroundColor: colors.surface,
                      borderColor:
                        item.planStatus === 'applied' ? colors.emerald : colors.accentBorder,
                      borderRadius: radius.md,
                      padding: spacing.md,
                    },
                    theme.shadows.card,
                  ]}
                >
                  <View style={styles.planCardHeader}>
                    <View
                      style={[
                        styles.stageBadge,
                        { backgroundColor: colors.emeraldSoft, borderRadius: radius.pill },
                      ]}
                    >
                      <Ionicons name="shield-checkmark-outline" size={12} color={colors.emerald} />
                      <Text style={[typography.micro, { color: colors.emerald, marginLeft: 4 }]}>
                        {isZh ? 'SCHEMA 校验通过 · 阶段 2' : 'VALIDATED PLAN V1 · STAGE 2'}
                      </Text>
                    </View>
                    <Text style={[typography.mono, { color: colors.textMuted, fontSize: 11 }]}>
                      {item.generatedPlan.meta.startDate}
                    </Text>
                  </View>

                  <Text style={[typography.h3, { color: colors.textPrimary, marginTop: 8 }]}>
                    {item.generatedPlan.meta.title}
                  </Text>
                  {item.generatedPlan.meta.description ? (
                    <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 3 }]}>
                      {item.generatedPlan.meta.description}
                    </Text>
                  ) : null}

                  <View style={[styles.planMetricsRow, { marginTop: spacing.sm }]}>
                    <View
                      style={[
                        styles.metricChip,
                        { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
                      ]}
                    >
                      <Text style={[typography.micro, { color: colors.textMuted }]}>
                        {isZh ? '周数' : 'WEEKS'}
                      </Text>
                      <Text style={[typography.monoStrong, { color: colors.textPrimary }]}>
                        {planStats.totalWeeks}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.metricChip,
                        { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
                      ]}
                    >
                      <Text style={[typography.micro, { color: colors.textMuted }]}>
                        {isZh ? '课表' : 'WORKOUTS'}
                      </Text>
                      <Text style={[typography.monoStrong, { color: colors.textPrimary }]}>
                        {planStats.totalWorkouts}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.metricChip,
                        { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
                      ]}
                    >
                      <Text style={[typography.micro, { color: colors.textMuted }]}>
                        {isZh ? '总跑量' : 'VOLUME'}
                      </Text>
                      <Text style={[typography.monoStrong, { color: colors.textPrimary }]}>
                        {formatDistance(planStats.totalDistanceMeters, unitSystem, 0)}
                      </Text>
                    </View>
                  </View>

                  {/* Phase pills */}
                  <View style={styles.phaseRow}>
                    {item.generatedPlan.phases.map((p) => {
                      const tok = getPhaseTypeToken(p.type, themeMode);
                      return (
                        <View
                          key={p.id}
                          style={[
                            styles.miniPhase,
                            { backgroundColor: tok.bg, borderColor: tok.border },
                          ]}
                        >
                          <Text style={[typography.micro, { color: tok.fg }]}>
                            {p.name} (W{p.startWeek}–{p.endWeek})
                          </Text>
                        </View>
                      );
                    })}
                  </View>

                  {item.generatedPlanWarnings && item.generatedPlanWarnings.length > 0 ? (
                    <Text style={[typography.micro, { color: colors.amber, marginTop: 6 }]}>
                      {isZh
                        ? `自动修复了 ${item.generatedPlanWarnings.length} 处格式细节`
                        : `Auto-repaired ${item.generatedPlanWarnings.length} formatting detail(s)`}
                    </Text>
                  ) : null}

                  {item.planStatus === 'applied' ? (
                    <View
                      style={[
                        styles.appliedPill,
                        {
                          backgroundColor: colors.emeraldSoft,
                          borderColor: colors.emerald,
                          borderRadius: radius.sm,
                          marginTop: spacing.md,
                        },
                      ]}
                    >
                      <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
                      <Text style={[typography.captionStrong, { color: colors.emerald, marginLeft: 6 }]}>
                        {isZh ? '已设为当前活跃训练计划' : 'Activated on Training Calendar'}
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
                          borderRadius: radius.sm,
                          marginTop: spacing.md,
                        },
                      ]}
                    >
                      {applyingId === item.id ? (
                        <ActivityIndicator size="small" color={colors.textInverse} />
                      ) : (
                        <Ionicons name="calendar-outline" size={16} color={colors.textInverse} />
                      )}
                      <Text
                        style={[typography.bodyStrong, { color: colors.textInverse, marginLeft: 6 }]}
                      >
                        {t('coach.applyGeneratedPlan')}
                      </Text>
                    </Pressable>
                  )}
                </View>
              ) : null}

              {/* Conversational Patch Diff Card */}
              {item.patchData ? (
                <View style={styles.cardWrap}>
                  <PlanDiffCard
                    patch={item.patchData.patch}
                    diffs={item.patchData.diffs}
                    errors={item.patchData.errors}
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
          <View
            style={[
              styles.thinkingBubble,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderRadius: radius.md,
              },
            ]}
          >
            <ActivityIndicator size="small" color={colors.accent} />
            <Text style={[typography.caption, { color: colors.textSecondary, marginLeft: 8 }]}>
              {isZh ? 'AI 教练正在分析你的跑力与负荷...' : 'Coach is analyzing your VDOT & TSB...'}
            </Text>
          </View>
        ) : null}
      </ScrollView>

      {/* Quick Prompt Chips */}
      <View
        style={[
          styles.quickWrap,
          {
            borderTopColor: colors.border,
            backgroundColor: colors.bg,
          },
        ]}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: spacing.lg, paddingVertical: 8, gap: 8 }}
        >
          {quickPrompts.map((chip) => (
            <Pressable
              key={chip.id}
              disabled={isSending}
              onPress={() => {
                void handleSend(chip.label, chip.mode);
              }}
              style={({ pressed }) => [
                styles.quickChip,
                {
                  backgroundColor: pressed ? colors.accentSoft : colors.surface,
                  borderColor: pressed ? colors.accent : colors.borderStrong,
                  borderRadius: radius.pill,
                  opacity: isSending ? 0.55 : 1,
                },
              ]}
            >
              <Ionicons name={chip.icon} size={13} color={colors.accent} />
              <Text style={[typography.captionStrong, { color: colors.textPrimary, marginLeft: 6 }]}>
                {chip.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>

        {/* Chat Input Bar */}
        <View
          style={[
            styles.inputRow,
            {
              paddingHorizontal: spacing.lg,
              paddingBottom: spacing.md,
              gap: 8,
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
              typography.body,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                color: colors.textPrimary,
                borderRadius: radius.md,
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
                borderRadius: radius.md,
              },
            ]}
          >
            <Ionicons
              name="send"
              size={17}
              color={
                isSending || inputText.trim().length === 0
                  ? colors.textMuted
                  : colors.textInverse
              }
            />
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  contextStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    flexWrap: 'wrap',
    gap: 8,
  },
  contextItem: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  mockBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
  },
  feed: {
    flex: 1,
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
    maxWidth: '92%',
    borderWidth: 1,
  },
  errorInline: {
    borderWidth: 1,
    padding: 8,
  },
  cardWrap: {
    width: '100%',
  },
  planApplyCard: {
    borderWidth: 1,
  },
  planCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stageBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  planMetricsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  metricChip: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 7,
    paddingHorizontal: 8,
    alignItems: 'center',
  },
  phaseRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 10,
  },
  miniPhase: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  appliedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    paddingVertical: 9,
  },
  applyPlanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
  },
  thinkingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  quickWrap: {
    borderTopWidth: 1,
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
  },
  input: {
    flex: 1,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    maxHeight: 96,
    minHeight: 42,
  },
  sendBtn: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
