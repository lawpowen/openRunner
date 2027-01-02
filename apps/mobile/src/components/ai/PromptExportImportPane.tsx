import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';
import {
  buildAutoRepairPrompt,
  buildExternalCopyPastePrompt,
  buildExtractPlanFromTablePrompt,
  extractPlanShoeSpecs,
  formatDistance,
  parseAndRepairPatchJson,
  parseAndRepairPlanJson,
  predictRaceTimeFromVdot,
  previewPlanPatch,
  type OpenRunnerPatchV1,
  type OpenRunnerPlanV1,
  type PlanDiffItem,
  type PlanGoalInput,
  type ValidationErrorItem,
} from '@openrunner/core';
import { useCoreApp, type StoredTrainingPlan } from '../../store/AppContext';
import {
  clearPlanBuilderJob,
  generatePlanFromGoalInBackground,
  stopPlanBuilderJob,
  useAiChatStore,
} from '../../services/aiChatStore';
import { isProviderMockFallback } from '../../services/aiClient';
import { addDaysIso, formatIsoDate } from '../../db/seedData';
import { formatDigitsAsIsoDate, parseIsoDateInput } from '../../utils/digitTimeInput';
import {
  buildAthleteContextSnapshot,
  estimatePlanStats,
} from './athleteContext';
import { PlanDiffCard } from './PlanDiffCard';

export interface PromptExportImportPaneProps {
  initialMode?: 'generate' | 'extract';
  onPlanApplied?: () => void;
  onOpenProposals?: () => void;
  onOpenProviderPicker?: () => void;
}

type GoalKey = 'GENERAL' | '5K' | '10K' | 'HM' | 'FM';

const GOAL_OPTIONS: ReadonlyArray<{
  key: GoalKey;
  labelZh: string;
  labelEn: string;
  meters?: number;
  distanceLabelZh: string;
  distanceLabelEn: string;
}> = [
  {
    key: 'GENERAL',
    labelZh: '无赛事·综合提升',
    labelEn: 'General Fitness',
    distanceLabelZh: '无赛事·综合提升',
    distanceLabelEn: 'General Fitness',
  },
  {
    key: '5K',
    labelZh: '5K',
    labelEn: '5K',
    meters: 5000,
    distanceLabelZh: '5K',
    distanceLabelEn: '5K',
  },
  {
    key: '10K',
    labelZh: '10K',
    labelEn: '10K',
    meters: 10000,
    distanceLabelZh: '10K',
    distanceLabelEn: '10K',
  },
  {
    key: 'HM',
    labelZh: '半马',
    labelEn: 'Half',
    meters: 21097.5,
    distanceLabelZh: '半程马拉松',
    distanceLabelEn: 'Half Marathon',
  },
  {
    key: 'FM',
    labelZh: '全马',
    labelEn: 'Full',
    meters: 42195,
    distanceLabelZh: '全程马拉松',
    distanceLabelEn: 'Marathon',
  },
];

const WEEK_PRESETS = [4, 6, 8, 12, 16] as const;
const DAYS_OPTIONS = [3, 4, 5, 6, 7] as const;
const LONG_RUN_OPTIONS = [
  { key: 'Saturday' as const, labelZh: '周六', labelEn: 'Saturday' },
  { key: 'Sunday' as const, labelZh: '周日', labelEn: 'Sunday' },
];

function getNextMondayIso(): string {
  const now = new Date();
  const jsDay = now.getDay();
  const offset = jsDay === 0 ? 1 : 8 - jsDay;
  const nextMon = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + offset,
    12,
    0,
    0,
  );
  return formatIsoDate(nextMon);
}

function isValidIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  if (!y || !m || !d) return false;
  const dt = new Date(y, m - 1, d, 12, 0, 0);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function diffDaysIso(startIso: string, endIso: string): number | null {
  if (!isValidIsoDate(startIso) || !isValidIsoDate(endIso)) return null;
  const [sy, sm, sd] = startIso.split('-').map(Number);
  const [ey, em, ed] = endIso.split('-').map(Number);
  const a = new Date(sy!, sm! - 1, sd!, 12, 0, 0).getTime();
  const b = new Date(ey!, em! - 1, ed!, 12, 0, 0).getTime();
  return Math.round((b - a) / 86_400_000);
}

function formatDurationCompact(totalSec: number): string {
  const rounded = Math.max(0, Math.round(totalSec));
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function parseGoalTimeToSec(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parts = trimmed.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
  if (parts.length === 2) {
    const [m, s] = parts;
    if (m === undefined || s === undefined || s >= 60) return undefined;
    const total = Math.round(m * 60 + s);
    return total >= 10 ? total : undefined;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (h === undefined || m === undefined || s === undefined || m >= 60 || s >= 60) {
      return undefined;
    }
    const total = Math.round(h * 3600 + m * 60 + s);
    return total >= 10 ? total : undefined;
  }
  return undefined;
}

type ParsedPreviewState =
  | { kind: 'idle' }
  | { kind: 'valid_plan'; plan: OpenRunnerPlanV1; warnings: string[] }
  | {
      kind: 'valid_patch';
      patch: OpenRunnerPatchV1;
      updatedPlan: OpenRunnerPlanV1;
      diffs: PlanDiffItem[];
      errors: string[];
      warnings: string[];
    }
  | { kind: 'invalid'; errors: ValidationErrorItem[]; repairPrompt: string };

export function PromptExportImportPane({
  initialMode,
  onPlanApplied,
  onOpenProposals,
  onOpenProviderPicker,
}: PromptExportImportPaneProps): React.ReactElement {
  const {
    profile,
    prs,
    activities,
    dailyFitness,
    shoes,
    activePlan,
    activeAiProvider,
    savePlan,
    saveProposal,
    theme,
    unitSystem,
    locale,
    t,
  } = useCoreApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';

  // interface-craft-25 radius ladder
  const panelRadius = isZine || isChrono ? 6 : 12;
  const controlRadius = isZine || isChrono ? 6 : 10;
  const chipRadius = isZine || isChrono ? 6 : 8;
  const tagRadius = 6;
  const innerThumbRadius = Math.max(4, controlRadius - 3);
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const aiChatState = useAiChatStore();
  const job = aiChatState.planBuilderJob;

  const [promptMode, setPromptMode] = useState<'generate' | 'extract'>(
    () => initialMode ?? (activePlan ? 'extract' : 'generate'),
  );
  useEffect(() => {
    if (initialMode) {
      setPromptMode(initialMode);
    }
  }, [initialMode]);

  const [isMockActive, setIsMockActive] = useState(true);
  useEffect(() => {
    let mounted = true;
    void isProviderMockFallback(activeAiProvider).then((mock) => {
      if (mounted) setIsMockActive(mock);
    });
    return () => {
      mounted = false;
    };
  }, [activeAiProvider]);

  const defaultStartDate = useMemo(() => getNextMondayIso(), []);
  const [goalKey, setGoalKey] = useState<GoalKey>('GENERAL');
  const [raceName, setRaceName] = useState('');
  const [startDate, setStartDate] = useState(defaultStartDate);
  const [totalWeeks, setTotalWeeks] = useState<number>(8);
  const [raceDate, setRaceDate] = useState('');
  const [targetTimeStr, setTargetTimeStr] = useState('');
  const [daysPerWeek, setDaysPerWeek] = useState<number>(4);
  const [longRunDay, setLongRunDay] = useState<'Saturday' | 'Sunday'>('Sunday');
  const [notes, setNotes] = useState('');
  const [showFullPrompt, setShowFullPrompt] = useState(false);
  const [copiedBanner, setCopiedBanner] = useState<string | null>(null);

  const [rawJsonInput, setRawJsonInput] = useState('');
  const [previewState, setPreviewState] = useState<ParsedPreviewState>({ kind: 'idle' });
  const [isImporting, setIsImporting] = useState(false);
  const [importSuccessText, setImportSuccessText] = useState<string | null>(null);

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

  const selectedGoal =
    GOAL_OPTIONS.find((g) => g.key === goalKey) ?? GOAL_OPTIONS[0]!;
  const isRaceGoal = goalKey !== 'GENERAL';

  const vdotPredictedPlaceholder = useMemo(() => {
    if (!selectedGoal.meters) return '';
    try {
      const predicted = predictRaceTimeFromVdot(
        profile.fitnessVdot,
        selectedGoal.meters,
      );
      if (!Number.isFinite(predicted) || predicted <= 0) return '1:45:00';
      return formatDurationCompact(predicted);
    } catch {
      return selectedGoal.key === '5K'
        ? '22:00'
        : selectedGoal.key === '10K'
          ? '45:00'
          : selectedGoal.key === 'FM'
            ? '3:45:00'
            : '1:45:00';
    }
  }, [profile.fitnessVdot, selectedGoal]);

  const effectiveStartDate = isValidIsoDate(startDate.trim())
    ? startDate.trim()
    : defaultStartDate;
  const computedEndDate = addDaysIso(effectiveStartDate, totalWeeks * 7 - 1);

  const handleSelectWeeks = (weeks: number): void => {
    setTotalWeeks(weeks);
    if (isRaceGoal && raceDate.trim().length > 0) {
      setRaceDate(addDaysIso(effectiveStartDate, weeks * 7 - 1));
    }
  };

  const handleRaceDateChange = (val: string): void => {
    const formatted = formatDigitsAsIsoDate(val);
    setRaceDate(formatted);
    const parsed = parseIsoDateInput(formatted);
    if (parsed.isoDate) {
      const delta = diffDaysIso(effectiveStartDate, parsed.isoDate);
      if (delta !== null && delta >= 7) {
        const computedWeeks = Math.max(2, Math.min(24, Math.ceil((delta + 1) / 7)));
        setTotalWeeks(computedWeeks);
      }
    }
  };

  const handleSelectGoal = (nextKey: GoalKey): void => {
    setGoalKey(nextKey);
    if (nextKey === 'GENERAL') {
      setRaceName('');
      setTargetTimeStr('');
      setRaceDate('');
    }
  };

  const goalInput: PlanGoalInput = useMemo(
    () => ({
      isGeneralFitness: !isRaceGoal,
      goalRaceName: isRaceGoal && raceName.trim() ? raceName.trim() : undefined,
      goalDistanceMeters: isRaceGoal ? selectedGoal.meters : undefined,
      goalDistanceLabel: isZh
        ? selectedGoal.distanceLabelZh
        : selectedGoal.distanceLabelEn,
      startDate: effectiveStartDate,
      goalDate:
        isRaceGoal && isValidIsoDate(raceDate.trim())
          ? raceDate.trim()
          : isRaceGoal
            ? computedEndDate
            : undefined,
      goalTimeSec: isRaceGoal ? parseGoalTimeToSec(targetTimeStr) : undefined,
      totalWeeks,
      daysPerWeek,
      longRunDay,
      notes: notes.trim() || undefined,
    }),
    [
      isRaceGoal,
      raceName,
      selectedGoal,
      isZh,
      effectiveStartDate,
      raceDate,
      computedEndDate,
      targetTimeStr,
      totalWeeks,
      daysPerWeek,
      longRunDay,
      notes,
    ],
  );

  const generatedPrompt = useMemo(
    () =>
      promptMode === 'extract'
        ? buildExtractPlanFromTablePrompt(athleteContext)
        : buildExternalCopyPastePrompt(athleteContext, goalInput),
    [promptMode, athleteContext, goalInput],
  );

  const activeModelLabel = useMemo(() => {
    if (!activeAiProvider || isMockActive) {
      return isZh ? '离线模拟' : 'Offline Mock';
    }
    return activeAiProvider.name;
  }, [activeAiProvider, isMockActive, isZh]);

  const flashCopied = (label: string) => {
    setCopiedBanner(label);
    setTimeout(() => {
      setCopiedBanner((prev) => (prev === label ? null : prev));
    }, 2800);
  };

  const handleCopyPrompt = async (): Promise<void> => {
    await Clipboard.setStringAsync(generatedPrompt);
    flashCopied(
      promptMode === 'extract'
        ? isZh
          ? `已复制提取 Prompt（${generatedPrompt.length} 字符）`
          : `Copied Extract Prompt (${generatedPrompt.length} chars)`
        : isZh
          ? `已复制生成 Prompt（${generatedPrompt.length} 字符）— 可直接粘贴到任意外部 AI`
          : `Copied Plan Prompt (${generatedPrompt.length} chars) — paste into any external AI`,
    );
  };

  const handleGenerateInApp = (): void => {
    if (job.status === 'running') return;
    void generatePlanFromGoalInBackground({
      goalInput,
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
    });
  };

  const handlePasteFromClipboard = async (): Promise<void> => {
    const clip = await Clipboard.getStringAsync();
    if (clip && clip.trim().length > 0) {
      setRawJsonInput(clip);
      setImportSuccessText(null);
      runValidation(clip);
    }
  };

  const runValidation = (sourceText: string): void => {
    setImportSuccessText(null);
    const trimmed = sourceText.trim();
    if (!trimmed) {
      setPreviewState({ kind: 'idle' });
      return;
    }

    const looksLikePatch =
      /"operations"\s*:/.test(trimmed) && !/"weeks"\s*:/.test(trimmed);

    if (looksLikePatch) {
      const patchResult = parseAndRepairPatchJson(trimmed);
      if (patchResult.ok && activePlan) {
        const preview = previewPlanPatch(activePlan.plan, patchResult.data);
        setPreviewState({
          kind: 'valid_patch',
          patch: patchResult.data,
          updatedPlan: preview.updatedPlan,
          diffs: preview.diffs,
          errors: preview.errors,
          warnings: patchResult.warnings,
        });
        return;
      }
      if (!patchResult.ok) {
        setPreviewState({
          kind: 'invalid',
          errors: patchResult.errors,
          repairPrompt: buildAutoRepairPrompt(trimmed, patchResult.errors),
        });
        return;
      }
    }

    const planResult = parseAndRepairPlanJson(trimmed);
    if (planResult.ok) {
      setPreviewState({
        kind: 'valid_plan',
        plan: planResult.data,
        warnings: planResult.warnings,
      });
    } else {
      setPreviewState({
        kind: 'invalid',
        errors: planResult.errors,
        repairPrompt: buildAutoRepairPrompt(trimmed, planResult.errors),
      });
    }
  };

  const handleImportPlan = async (plan: OpenRunnerPlanV1): Promise<void> => {
    setIsImporting(true);
    try {
      const nowIso = new Date().toISOString();
      const storedPlan: StoredTrainingPlan = {
        id: `plan-import-${Date.now()}`,
        status: 'active',
        plan,
        rawSourceJson: JSON.stringify(plan, null, 2),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await savePlan(storedPlan, { setActive: true });
      setImportSuccessText(
        isZh
          ? `已导入并激活「${plan.meta.title}」`
          : `Imported & activated "${plan.meta.title}"`,
      );
      onPlanApplied?.();
    } finally {
      setIsImporting(false);
    }
  };

  const handleApplyPastedPatch = async (updatedPlan: OpenRunnerPlanV1): Promise<void> => {
    if (!activePlan) return;
    setIsImporting(true);
    try {
      await savePlan(
        {
          ...activePlan,
          plan: updatedPlan,
          rawSourceJson: JSON.stringify(updatedPlan, null, 2),
          updatedAt: new Date().toISOString(),
        },
        { setActive: true },
      );
      setImportSuccessText(
        isZh
          ? '已应用调整补丁到当前训练计划'
          : 'Applied patch to active training plan',
      );
      setPreviewState({ kind: 'idle' });
      onPlanApplied?.();
    } finally {
      setIsImporting(false);
    }
  };

  const handleCopyRepairPrompt = async (repairPrompt: string): Promise<void> => {
    await Clipboard.setStringAsync(repairPrompt);
    flashCopied(
      isZh
        ? '已复制自动修复 Prompt，发回外部 AI 即可修正'
        : 'Copied Repair Prompt — paste back to your LLM to fix',
    );
  };

  const jobStats = useMemo(
    () => (job.generatedPlan ? estimatePlanStats(job.generatedPlan) : null),
    [job.generatedPlan],
  );
  const progressRatio =
    job.totalWeeks && job.totalWeeks > 0 && job.currentWeek !== undefined
      ? Math.max(0.08, Math.min(1, job.currentWeek / job.totalWeeks))
      : 0.12;

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {/* Top 2-Way Mode Segmented Bar */}
      <View
        style={[
          styles.modeTrack,
          {
            backgroundColor: colors.surfaceMuted,
            borderRadius: controlRadius,
            borderWidth: isZine ? 1.5 : 0,
            borderColor: colors.border,
          },
        ]}
      >
        {(
          [
            ['generate', isZh ? '从 0 生成计划' : 'Create From Scratch'],
            ['extract', isZh ? '表格/文档导入' : 'Extract Table / Doc'],
          ] as const
        ).map(([modeKey, label]) => {
          const active = promptMode === modeKey;
          return (
            <Pressable
              key={modeKey}
              testID={`builder-mode-${modeKey}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => setPromptMode(modeKey)}
              style={[
                styles.modeBtn,
                {
                  backgroundColor: active ? colors.surface : 'transparent',
                  borderRadius: innerThumbRadius,
                },
              ]}
            >
              <Text
                style={[
                  styles.modeLabel,
                  {
                    color: active ? colors.textPrimary : colors.textSecondary,
                    fontWeight: active ? '700' : '500',
                  },
                ]}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {copiedBanner ? (
        <View
          style={[
            styles.toastBar,
            {
              backgroundColor: colors.emeraldSoft,
              borderRadius: panelRadius,
            },
          ]}
        >
          <Ionicons name="checkmark-circle" size={16} color={colors.success} />
          <Text style={[styles.toastText, { color: colors.success }]}>
            {copiedBanner}
          </Text>
        </View>
      ) : null}

      {/* Card 1: Create From Scratch (Structured Parameters) OR Extract Table/Doc */}
      <View style={[surface.cardStyle, styles.card]}>
        {promptMode === 'generate' ? (
          <>
            <View style={styles.cardHeader}>
              <View style={styles.headerTitleCol}>
                <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                  {isZh ? '训练目标与周期参数' : 'Plan Parameters'}
                </Text>
                <Text
                  style={[
                    styles.cardSubtitle,
                    {
                      color: colors.textSecondary,
                      fontVariant: ['tabular-nums'],
                    },
                  ]}
                >
                  {isZh
                    ? `基于当前跑力 VDOT ${profile.fitnessVdot.toFixed(1)} · ${effectiveStartDate} 起`
                    : `VDOT ${profile.fitnessVdot.toFixed(1)} · Starts ${effectiveStartDate}`}
                </Text>
              </View>
              <Pressable
                testID="builder-toggle-preview-btn"
                onPress={() => setShowFullPrompt((v) => !v)}
                hitSlop={6}
              >
                <Text style={[styles.inlineLink, { color: colors.textSecondary }]}>
                  {showFullPrompt
                    ? isZh
                      ? '收起 Prompt'
                      : 'Hide Prompt'
                    : isZh
                      ? '预览 Prompt'
                      : 'Preview Prompt'}
                </Text>
              </Pressable>
            </View>

            {/* Training Goal Chips */}
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '训练目标' : 'TRAINING GOAL'}
              </Text>
              <View style={styles.chipWrap}>
                {GOAL_OPTIONS.map((opt) => {
                  const active = opt.key === goalKey;
                  return (
                    <Pressable
                      key={opt.key}
                      testID={`builder-goal-${opt.key}`}
                      onPress={() => handleSelectGoal(opt.key)}
                      style={({ pressed }) => [
                        styles.chip,
                        {
                          backgroundColor: active
                            ? colors.accent
                            : colors.surfaceMuted,
                          borderRadius: chipRadius,
                          borderWidth: isZine ? 1.5 : 0,
                          borderColor: '#0D0D0D',
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          {
                            color: active
                              ? colors.accentText
                              : colors.textPrimary,
                            fontWeight: active ? '700' : '500',
                          },
                        ]}
                      >
                        {isZh ? opt.labelZh : opt.labelEn}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Race Name (only when a race distance is chosen, empty by default) */}
            {isRaceGoal ? (
              <View style={styles.fieldGroup}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '目标赛事名称（选填）' : 'TARGET RACE NAME (OPTIONAL)'}
                </Text>
                <TextInput
                  testID="builder-race-name-input"
                  value={raceName}
                  onChangeText={setRaceName}
                  placeholder={
                    isZh
                      ? '例如：上海半程马拉松（可留空）'
                      : 'e.g. Autumn Half Marathon (optional)'
                  }
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.textInput,
                    {
                      backgroundColor: colors.surfaceMuted,
                      color: colors.textPrimary,
                      borderRadius: controlRadius,
                    },
                  ]}
                />
              </View>
            ) : null}

            {/* Dates Row */}
            <View style={styles.twoCol}>
              <View style={[styles.fieldGroup, { flex: 1 }]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '开始日期' : 'START DATE'}
                </Text>
                <TextInput
                  testID="builder-start-date-input"
                  value={startDate}
                  onChangeText={(v) => setStartDate(formatDigitsAsIsoDate(v))}
                  keyboardType="number-pad"
                  maxLength={10}
                  placeholder="20261230"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.textInput,
                    styles.tabularInput,
                    {
                      backgroundColor: colors.surfaceMuted,
                      color: colors.textPrimary,
                      borderRadius: controlRadius,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                />
              </View>

              {isRaceGoal ? (
                <View style={[styles.fieldGroup, { flex: 1 }]}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                    {isZh ? '目标赛事日期（选填）' : 'RACE DATE (OPTIONAL)'}
                  </Text>
                  <TextInput
                    testID="builder-race-date-input"
                    value={raceDate}
                    onChangeText={handleRaceDateChange}
                    keyboardType="number-pad"
                    maxLength={10}
                    placeholder={computedEndDate}
                    placeholderTextColor={colors.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.textInput,
                      styles.tabularInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: controlRadius,
                        fontFamily: typography.mono.fontFamily,
                      },
                    ]}
                  />
                </View>
              ) : null}
            </View>

            {/* Training Duration Chips */}
            <View style={styles.fieldGroup}>
              <View style={styles.labelRow}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '训练周期' : 'DURATION'}
                </Text>
                <Text
                  style={[
                    styles.windowHint,
                    {
                      color: colors.textMuted,
                      fontFamily: surface.numericFontFamily,
                    },
                  ]}
                >
                  {effectiveStartDate} → {computedEndDate} ·{' '}
                  {isZh ? `${totalWeeks} 周` : `${totalWeeks}w`}
                </Text>
              </View>
              <View style={styles.equalRow}>
                {WEEK_PRESETS.map((w) => {
                  const active = totalWeeks === w;
                  return (
                    <Pressable
                      key={w}
                      testID={`builder-weeks-${w}`}
                      onPress={() => handleSelectWeeks(w)}
                      style={[
                        styles.equalChip,
                        {
                          backgroundColor: active
                            ? colors.accent
                            : colors.surfaceMuted,
                          borderRadius: chipRadius,
                          borderWidth: isZine ? 1.5 : 0,
                          borderColor: '#0D0D0D',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          styles.tabularInput,
                          {
                            color: active
                              ? colors.accentText
                              : colors.textPrimary,
                            fontWeight: active ? '700' : '500',
                            fontFamily: surface.numericFontFamily,
                          },
                        ]}
                      >
                        {isZh ? `${w}周` : `${w}w`}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Target Finish Time (only for race distances, empty by default) */}
            {isRaceGoal ? (
              <View style={styles.fieldGroup}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '目标完赛时间（选填）' : 'TARGET TIME (OPTIONAL)'}
                </Text>
                <TextInput
                  testID="builder-target-time-input"
                  value={targetTimeStr}
                  onChangeText={setTargetTimeStr}
                  placeholder={
                    isZh
                      ? `参考跑力预测：${vdotPredictedPlaceholder}（留空按 VDOT 自动配速）`
                      : `VDOT estimate: ${vdotPredictedPlaceholder} (leave blank for auto)`
                  }
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.textInput,
                    styles.tabularInput,
                    {
                      backgroundColor: colors.surfaceMuted,
                      color: colors.textPrimary,
                      borderRadius: controlRadius,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                />
              </View>
            ) : null}

            {/* Weekly Days & Long Run Day */}
            <View style={styles.twoCol}>
              <View style={[styles.fieldGroup, { flex: 1.45 }]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '每周跑几天' : 'DAYS / WEEK'}
                </Text>
                <View style={styles.equalRow}>
                  {DAYS_OPTIONS.map((d) => {
                    const active = daysPerWeek === d;
                    return (
                      <Pressable
                        key={d}
                        testID={`builder-days-${d}`}
                        onPress={() => setDaysPerWeek(d)}
                        style={[
                          styles.equalChip,
                          {
                            backgroundColor: active
                              ? colors.accent
                              : colors.surfaceMuted,
                            borderRadius: chipRadius,
                            borderWidth: isZine ? 1.5 : 0,
                            borderColor: '#0D0D0D',
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            styles.tabularInput,
                            {
                              color: active
                                ? colors.accentText
                                : colors.textPrimary,
                              fontWeight: active ? '700' : '500',
                              fontFamily: surface.numericFontFamily,
                            },
                          ]}
                        >
                          {d}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={[styles.fieldGroup, { flex: 1 }]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '长距离日' : 'LONG RUN'}
                </Text>
                <View style={styles.equalRow}>
                  {LONG_RUN_OPTIONS.map((lr) => {
                    const active = longRunDay === lr.key;
                    return (
                      <Pressable
                        key={lr.key}
                        testID={`builder-longrun-${lr.key}`}
                        onPress={() => setLongRunDay(lr.key)}
                        style={[
                          styles.equalChip,
                          {
                            backgroundColor: active
                              ? colors.accent
                              : colors.surfaceMuted,
                            borderRadius: chipRadius,
                            borderWidth: isZine ? 1.5 : 0,
                            borderColor: '#0D0D0D',
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            {
                              color: active
                                ? colors.accentText
                                : colors.textPrimary,
                              fontWeight: active ? '700' : '500',
                            },
                          ]}
                        >
                          {isZh ? lr.labelZh : lr.labelEn}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </View>

            {/* Preferences & Notes (optional, empty by default) */}
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '偏好与备注（选填）' : 'PREFERENCES & NOTES (OPTIONAL)'}
              </Text>
              <TextInput
                testID="builder-notes-input"
                value={notes}
                onChangeText={setNotes}
                placeholder={
                  isZh
                    ? '例如：周二间歇、遇雨跑跑步机、目前膝盖微酸'
                    : 'e.g. Tue intervals, treadmill Plan B, mild knee soreness'
                }
                placeholderTextColor={colors.textMuted}
                multiline
                style={[
                  styles.textInput,
                  styles.notesInput,
                  {
                    backgroundColor: colors.surfaceMuted,
                    color: colors.textPrimary,
                    borderRadius: controlRadius,
                  },
                ]}
              />
            </View>

            {/* On-demand Prompt Preview */}
            {showFullPrompt ? (
              <View
                style={[
                  styles.previewBox,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: panelRadius,
                  },
                ]}
              >
                <Text
                  selectable
                  style={[
                    styles.previewText,
                    {
                      color: colors.textSecondary,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                >
                  {generatedPrompt}
                </Text>
              </View>
            ) : null}

            {/* Hairline divider before execution actions */}
            <View
              style={[styles.divider, { backgroundColor: hairlineColor }]}
            />

            {/* Two Clear Execution Actions */}
            <View style={styles.actionsBlock}>
              <Pressable
                testID="builder-model-switcher"
                onPress={onOpenProviderPicker}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '切换生成模型' : 'Switch AI model'}
                style={({ pressed }) => [
                  styles.modelRow,
                  { opacity: pressed ? 0.72 : 1 },
                ]}
              >
                <View style={styles.modelRowLeft}>
                  <View
                    style={[
                      styles.modelTag,
                      {
                        backgroundColor: isMockActive
                          ? colors.surfaceMuted
                          : colors.emeraldSoft,
                        borderRadius: tagRadius,
                      },
                    ]}
                  >
                    <Ionicons
                      name={isMockActive ? 'flash-outline' : 'radio-button-on'}
                      size={11}
                      color={isMockActive ? colors.textSecondary : colors.success}
                    />
                    <Text
                      style={[
                        styles.modelTagText,
                        {
                          color: isMockActive
                            ? colors.textSecondary
                            : colors.success,
                        },
                      ]}
                    >
                      {isMockActive
                        ? isZh
                          ? '离线模拟'
                          : 'Mock'
                        : isZh
                          ? '在线'
                          : 'Live'}
                    </Text>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[styles.modelName, { color: colors.textSecondary }]}
                  >
                    {activeModelLabel}
                  </Text>
                </View>
                <Text style={[styles.modelSwitchLink, { color: colors.accent }]}>
                  {isZh ? '切换模型 →' : 'Switch →'}
                </Text>
              </Pressable>

              <Pressable
                testID="builder-generate-inapp-btn"
                onPress={handleGenerateInApp}
                disabled={job.status === 'running'}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor:
                      job.status === 'running'
                        ? colors.surfaceMuted
                        : pressed
                          ? colors.accentPressed
                          : colors.accent,
                    borderRadius: controlRadius,
                    borderWidth: isZine && job.status !== 'running' ? 1.5 : 0,
                    borderColor: '#0D0D0D',
                  },
                ]}
              >
                {job.status === 'running' ? (
                  <ActivityIndicator size="small" color={colors.accent} />
                ) : (
                  <Ionicons
                    name="sparkles"
                    size={16}
                    color={colors.accentText}
                  />
                )}
                <Text
                  style={[
                    styles.primaryBtnText,
                    {
                      color:
                        job.status === 'running'
                          ? colors.textSecondary
                          : colors.accentText,
                    },
                  ]}
                >
                  {job.status === 'running'
                    ? isZh
                      ? '正在后台生成…'
                      : 'Generating…'
                    : isZh
                      ? '用 App 内 AI 生成计划'
                      : 'Generate with In-App AI'}
                </Text>
              </Pressable>

              <Pressable
                testID="builder-copy-prompt-btn"
                onPress={() => {
                  void handleCopyPrompt();
                }}
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: controlRadius,
                    borderWidth: isZine ? 1 : 0,
                    borderColor: colors.border,
                    opacity: pressed ? 0.76 : 1,
                  },
                ]}
              >
                <Ionicons
                  name="copy-outline"
                  size={15}
                  color={colors.textPrimary}
                />
                <Text
                  style={[
                    styles.secondaryBtnText,
                    { color: colors.textPrimary },
                  ]}
                >
                  {isZh
                    ? '复制 Prompt 给外部 AI'
                    : 'Copy Prompt for External AI'}
                </Text>
              </Pressable>
            </View>

            {/* Live Inline Progress / Result Card (survives tab switching!) */}
            {job.status !== 'idle' ? (
              <View
                testID="builder-job-status-card"
                style={[
                  styles.jobCard,
                  {
                    backgroundColor:
                      job.status === 'error'
                        ? colors.dangerSoft
                        : job.status === 'completed'
                          ? colors.emeraldSoft
                          : colors.surfaceMuted,
                    borderRadius: panelRadius,
                  },
                ]}
              >
                {job.status === 'running' ? (
                  <>
                    <View style={styles.jobHeaderRow}>
                      <View style={styles.jobTitleLeft}>
                        <ActivityIndicator size="small" color={colors.accent} />
                        <Text
                          style={[
                            styles.jobTitle,
                            { color: colors.textPrimary },
                          ]}
                        >
                          {job.progressText ||
                            (isZh ? '正在生成计划…' : 'Generating plan…')}
                        </Text>
                      </View>
                      <Pressable
                        testID="builder-stop-btn"
                        onPress={stopPlanBuilderJob}
                        hitSlop={6}
                        style={[
                          styles.stopChip,
                          {
                            backgroundColor: colors.surface,
                            borderRadius: tagRadius,
                          },
                        ]}
                      >
                        <Ionicons
                          name="stop-circle-outline"
                          size={13}
                          color={colors.danger}
                        />
                        <Text
                          style={[styles.stopChipText, { color: colors.danger }]}
                        >
                          {isZh ? '停止生成' : 'Stop'}
                        </Text>
                      </Pressable>
                    </View>
                    <View
                      style={[
                        styles.progressTrack,
                        { backgroundColor: colors.border },
                      ]}
                    >
                      <View
                        style={[
                          styles.progressFill,
                          {
                            backgroundColor: colors.accent,
                            width: `${Math.round(progressRatio * 100)}%`,
                          },
                        ]}
                      />
                    </View>
                    <Text
                      style={[
                        styles.jobHint,
                        { color: colors.textSecondary },
                      ]}
                    >
                      {isZh
                        ? '后台运行中，切换其他标签页不会中断。'
                        : 'Running in background — safe to switch tabs.'}
                    </Text>
                  </>
                ) : job.status === 'completed' && job.generatedPlan && jobStats ? (
                  <>
                    <View style={styles.jobHeaderRow}>
                      <View style={styles.jobTitleLeft}>
                        <Ionicons
                          name="checkmark-circle"
                          size={16}
                          color={colors.success}
                        />
                        <Text
                          style={[
                            styles.jobTitle,
                            { color: colors.success },
                          ]}
                        >
                          {job.autoApplied
                            ? isZh
                              ? '已生成并写入「计划」页 &「提案」箱'
                              : 'Saved to Plan & Proposals Inbox'
                            : isZh
                              ? '新计划已生成并送入「提案」箱等待审核'
                              : 'New Plan Sent to Proposals for Review'}
                        </Text>
                      </View>
                      <Pressable
                        testID="builder-dismiss-job-btn"
                        onPress={clearPlanBuilderJob}
                        hitSlop={8}
                      >
                        <Ionicons
                          name="close"
                          size={16}
                          color={colors.textSecondary}
                        />
                      </Pressable>
                    </View>

                    <Text
                      style={[
                        styles.jobPlanName,
                        { color: colors.textPrimary },
                      ]}
                    >
                      {job.generatedPlan.meta.title}
                    </Text>
                    <Text
                      style={[
                        styles.jobMeta,
                        {
                          color: colors.textSecondary,
                          fontFamily: surface.numericFontFamily,
                        },
                      ]}
                    >
                      {jobStats.totalWeeks}
                      {isZh ? ' 周' : 'w'} · {jobStats.totalWorkouts}{' '}
                      {isZh ? '节课' : 'runs'} ·{' '}
                      {formatDistance(jobStats.totalDistanceMeters, unitSystem, 0)}
                      {job.latencyMs !== undefined
                        ? ` · ${(job.latencyMs / 1000).toFixed(1)}s`
                        : ''}
                    </Text>

                    <View style={styles.jobActionRow}>
                      {job.autoApplied ? (
                        <>
                          <Pressable
                            testID="builder-view-plan-btn"
                            onPress={() => onPlanApplied?.()}
                            style={[
                              styles.jobPrimaryBtn,
                              {
                                backgroundColor: colors.accent,
                                borderRadius: controlRadius,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.jobPrimaryBtnText,
                                { color: colors.accentText },
                              ]}
                            >
                              {isZh ? '前往计划页查看 →' : 'View Plan →'}
                            </Text>
                          </Pressable>
                          <Pressable
                            testID="builder-view-proposals-btn"
                            onPress={() => onOpenProposals?.()}
                            style={[
                              styles.jobSecondaryBtn,
                              {
                                backgroundColor: colors.surface,
                                borderRadius: controlRadius,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.jobSecondaryBtnText,
                                { color: colors.textPrimary },
                              ]}
                            >
                              {isZh ? '查看提案记录' : 'View Proposals'}
                            </Text>
                          </Pressable>
                        </>
                      ) : (
                        <Pressable
                          testID="builder-view-proposals-btn"
                          onPress={() => onOpenProposals?.()}
                          style={[
                            styles.jobPrimaryBtn,
                            {
                              backgroundColor: colors.accent,
                              borderRadius: controlRadius,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.jobPrimaryBtnText,
                              { color: colors.accentText },
                            ]}
                          >
                            {isZh
                              ? '前往「提案」页审核并激活 →'
                              : 'Review in Proposals →'}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </>
                ) : job.status === 'error' ? (
                  <>
                    <View style={styles.jobHeaderRow}>
                      <View style={styles.jobTitleLeft}>
                        <Ionicons
                          name="alert-circle"
                          size={16}
                          color={colors.danger}
                        />
                        <Text
                          style={[styles.jobTitle, { color: colors.danger }]}
                        >
                          {isZh ? '生成失败' : 'Generation Failed'}
                        </Text>
                      </View>
                      <Pressable
                        testID="builder-dismiss-job-btn"
                        onPress={clearPlanBuilderJob}
                        hitSlop={8}
                      >
                        <Ionicons
                          name="close"
                          size={16}
                          color={colors.textSecondary}
                        />
                      </Pressable>
                    </View>
                    {job.errorText ? (
                      <Text
                        style={[
                          styles.errorLine,
                          {
                            color: colors.textPrimary,
                            fontFamily: typography.mono.fontFamily,
                          },
                        ]}
                      >
                        {job.errorText}
                      </Text>
                    ) : null}
                  </>
                ) : (
                  <View style={styles.jobHeaderRow}>
                    <Text
                      style={[
                        styles.jobHint,
                        { color: colors.textSecondary, flex: 1 },
                      ]}
                    >
                      {job.progressText ||
                        (isZh ? '已停止本次生成。' : 'Generation stopped.')}
                    </Text>
                    <Pressable
                      testID="builder-dismiss-job-btn"
                      onPress={clearPlanBuilderJob}
                      hitSlop={8}
                    >
                      <Ionicons
                        name="close"
                        size={16}
                        color={colors.textSecondary}
                      />
                    </Pressable>
                  </View>
                )}
              </View>
            ) : null}
          </>
        ) : (
          <>
            <View style={styles.cardHeader}>
              <View style={styles.headerTitleCol}>
                <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                  {isZh
                    ? '从表格 / 文档提取已有计划'
                    : 'Extract Plan from Table / Document'}
                </Text>
                <Text
                  style={[styles.cardSubtitle, { color: colors.textSecondary }]}
                >
                  {isZh
                    ? '复制提示词并连同你的 Excel、CSV、Markdown 表格或教练文档发给任意外部 AI'
                    : 'Copy the extraction prompt and send it with your spreadsheet, CSV, or coach notes to any AI'}
                </Text>
              </View>
              <Pressable
                testID="builder-toggle-preview-btn"
                onPress={() => setShowFullPrompt((v) => !v)}
                hitSlop={6}
              >
                <Text style={[styles.inlineLink, { color: colors.textSecondary }]}>
                  {showFullPrompt
                    ? isZh
                      ? '收起'
                      : 'Hide'
                    : isZh
                      ? '预览'
                      : 'Preview'}
                </Text>
              </Pressable>
            </View>

            {showFullPrompt ? (
              <View
                style={[
                  styles.previewBox,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: panelRadius,
                  },
                ]}
              >
                <Text
                  selectable
                  style={[
                    styles.previewText,
                    {
                      color: colors.textSecondary,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                >
                  {generatedPrompt}
                </Text>
              </View>
            ) : null}

            <Pressable
              testID="builder-copy-prompt-btn"
              onPress={() => {
                void handleCopyPrompt();
              }}
              style={({ pressed }) => [
                styles.primaryBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: controlRadius,
                  borderWidth: isZine ? 1.5 : 0,
                  borderColor: '#0D0D0D',
                },
              ]}
            >
              <Ionicons
                name="copy-outline"
                size={16}
                color={colors.accentText}
              />
              <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
                {isZh
                  ? '复制表格/文档提取 Prompt'
                  : 'Copy Table / Doc Extraction Prompt'}
              </Text>
            </Pressable>
          </>
        )}
      </View>

      {/* Card 2: Paste External AI Result & Auto-Repair Import */}
      <View style={[surface.cardStyle, styles.card]}>
        <View style={styles.cardHeader}>
          <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
            {isZh ? '粘贴外部 AI 返回结果导入' : 'Paste External AI Result'}
          </Text>
          <View style={styles.inlineTools}>
            <Pressable
              onPress={() => {
                void handlePasteFromClipboard();
              }}
              hitSlop={6}
            >
              <Text style={[styles.inlineLink, { color: colors.accent }]}>
                {isZh ? '粘贴' : 'Paste'}
              </Text>
            </Pressable>
            {rawJsonInput.length > 0 ? (
              <>
                <Text style={{ color: colors.textMuted, fontSize: 11 }}>·</Text>
                <Pressable
                  onPress={() => {
                    setRawJsonInput('');
                    setPreviewState({ kind: 'idle' });
                    setImportSuccessText(null);
                  }}
                  hitSlop={6}
                >
                  <Text style={[styles.inlineLink, { color: colors.textMuted }]}>
                    {isZh ? '清空' : 'Clear'}
                  </Text>
                </Pressable>
              </>
            ) : null}
          </View>
        </View>

        <TextInput
          testID="builder-paste-json-input"
          value={rawJsonInput}
          onChangeText={(val) => {
            setRawJsonInput(val);
            if (previewState.kind !== 'idle') {
              setPreviewState({ kind: 'idle' });
            }
          }}
          placeholder={t('coach.pasteJsonPlaceholder')}
          placeholderTextColor={colors.textMuted}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          style={[
            styles.jsonInput,
            {
              backgroundColor: colors.surfaceMuted,
              color: colors.textPrimary,
              borderRadius: controlRadius,
              fontFamily: typography.mono.fontFamily,
            },
          ]}
        />

        <Pressable
          testID="builder-validate-btn"
          onPress={() => runValidation(rawJsonInput)}
          disabled={rawJsonInput.trim().length === 0}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor:
                rawJsonInput.trim().length === 0
                  ? colors.surfaceMuted
                  : pressed
                    ? colors.accentPressed
                    : colors.accent,
              borderRadius: controlRadius,
              borderWidth: isZine && rawJsonInput.trim().length > 0 ? 1.5 : 0,
              borderColor: '#0D0D0D',
            },
          ]}
        >
          <Text
            style={[
              styles.primaryBtnText,
              {
                color:
                  rawJsonInput.trim().length === 0
                    ? colors.textMuted
                    : colors.accentText,
              },
            ]}
          >
            {t('coach.validatePreview')}
          </Text>
        </Pressable>

        {importSuccessText ? (
          <View
            style={[
              styles.toastBar,
              { backgroundColor: colors.emeraldSoft, borderRadius: panelRadius },
            ]}
          >
            <Ionicons name="checkmark-circle" size={16} color={colors.success} />
            <Text style={[styles.toastText, { color: colors.success }]}>
              {importSuccessText}
            </Text>
          </View>
        ) : null}

        {previewState.kind === 'invalid' ? (
          <View
            style={[
              styles.resultBlock,
              {
                backgroundColor: colors.dangerSoft,
                borderRadius: panelRadius,
              },
            ]}
          >
            <View style={styles.jobTitleLeft}>
              <Ionicons name="alert-circle" size={15} color={colors.danger} />
              <Text style={[styles.resultTitle, { color: colors.danger }]}>
                {t('coach.validationFailed', {
                  count: previewState.errors.length,
                })}
              </Text>
            </View>
            <View style={styles.errorsList}>
              {previewState.errors.slice(0, 8).map((err, idx) => (
                <Text
                  key={`${err.path}-${idx}`}
                  style={[
                    styles.errorLine,
                    {
                      color: colors.textPrimary,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                >
                  {err.path}: {err.message}
                </Text>
              ))}
            </View>
            <Pressable
              onPress={() => {
                void handleCopyRepairPrompt(previewState.repairPrompt);
              }}
              style={({ pressed }) => [
                styles.primaryBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: controlRadius,
                },
              ]}
            >
              <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
                {isZh ? '复制自动修复 Prompt' : 'Copy Repair Prompt'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {previewState.kind === 'valid_plan'
          ? (() => {
              const stats = estimatePlanStats(previewState.plan);
              const detectedShoes = extractPlanShoeSpecs(previewState.plan);
              const existingNames = new Set(
                shoes.map((s) => s.name.trim().toLowerCase()),
              );
              const newShoes = detectedShoes.filter(
                (s) => !existingNames.has(s.name.trim().toLowerCase()),
              );
              return (
                <View
                  style={[
                    styles.resultBlock,
                    {
                      backgroundColor: colors.surfaceMuted,
                      borderRadius: panelRadius,
                    },
                  ]}
                >
                  <View style={styles.cardHeader}>
                    <View style={styles.jobTitleLeft}>
                      <Ionicons
                        name="checkmark-circle"
                        size={14}
                        color={colors.success}
                      />
                      <Text style={[styles.eyebrow, { color: colors.success }]}>
                        {isZh ? '校验通过' : 'VALID PLAN'}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.metaMono,
                        {
                          color: colors.textSecondary,
                          fontFamily: surface.numericFontFamily,
                        },
                      ]}
                    >
                      {previewState.plan.meta.startDate}
                    </Text>
                  </View>

                  <Text
                    style={[styles.validTitle, { color: colors.textPrimary }]}
                  >
                    {previewState.plan.meta.title}
                  </Text>

                  <Text
                    style={[
                      styles.validMeta,
                      {
                        color: colors.textSecondary,
                        fontFamily: surface.numericFontFamily,
                      },
                    ]}
                  >
                    {stats.totalWeeks}
                    {isZh ? ' 周' : 'w'} · {stats.totalWorkouts}{' '}
                    {isZh ? '节课' : 'runs'} ·{' '}
                    {formatDistance(stats.totalDistanceMeters, unitSystem, 0)}
                  </Text>

                  {detectedShoes.length > 0 ? (
                    <Text style={[styles.repairNote, { color: colors.success }]}>
                      {newShoes.length > 0
                        ? isZh
                          ? `检测到 ${detectedShoes.length} 双跑鞋（导入时将自动新建 ${newShoes.length} 双：${newShoes.map((s) => s.name).join('、')}）`
                          : `${detectedShoes.length} shoe(s) linked (${newShoes.length} new will be auto-created: ${newShoes.map((s) => s.name).join(', ')})`
                        : isZh
                          ? `已自动关联现有鞋柜中的 ${detectedShoes.length} 双跑鞋`
                          : `Matched ${detectedShoes.length} shoe(s) from your rotation`}
                    </Text>
                  ) : null}

                  {previewState.warnings.length > 0 ? (
                    <Text style={[styles.repairNote, { color: colors.warning }]}>
                      {isZh
                        ? `自动修复 ${previewState.warnings.length} 处格式细节`
                        : `Auto-repaired ${previewState.warnings.length} format detail(s)`}
                    </Text>
                  ) : null}

                  <Pressable
                    testID="builder-import-plan-btn"
                    onPress={() => {
                      void handleImportPlan(previewState.plan);
                    }}
                    disabled={isImporting}
                    style={({ pressed }) => [
                      styles.primaryBtn,
                      {
                        backgroundColor: pressed
                          ? colors.accentPressed
                          : colors.accent,
                        borderRadius: controlRadius,
                      },
                    ]}
                  >
                    {isImporting ? (
                      <ActivityIndicator size="small" color={colors.accentText} />
                    ) : (
                      <Text
                        style={[
                          styles.primaryBtnText,
                          { color: colors.accentText },
                        ]}
                      >
                        {isZh
                          ? '导入并激活该训练计划'
                          : 'Import & Activate Plan'}
                      </Text>
                    )}
                  </Pressable>
                </View>
              );
            })()
          : null}

        {previewState.kind === 'valid_patch' ? (
          <PlanDiffCard
            patch={previewState.patch}
            diffs={previewState.diffs}
            errors={previewState.errors}
            originLabel={t('coach.origin.manual_import')}
            isApplying={isImporting}
            onApply={() => {
              void handleApplyPastedPatch(previewState.updatedPlan);
            }}
            onReject={() => setPreviewState({ kind: 'idle' })}
          />
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 32,
    gap: 16,
  },
  modeTrack: {
    flexDirection: 'row',
    padding: 3,
  },
  modeBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 8,
  },
  modeLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  toastBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  toastText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  card: {
    padding: 16,
    gap: 12,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerTitleCol: {
    flex: 1,
    gap: 2,
  },
  cardTitle: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '700',
  },
  cardSubtitle: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '400',
  },
  inlineLink: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  inlineTools: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fieldGroup: {
    gap: 6,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  fieldLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  windowHint: {
    fontSize: 10.5,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  equalRow: {
    flexDirection: 'row',
    gap: 6,
  },
  equalChip: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: {
    fontSize: 12,
    lineHeight: 16,
  },
  twoCol: {
    flexDirection: 'row',
    gap: 12,
  },
  textInput: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    lineHeight: 18,
  },
  tabularInput: {
    fontVariant: ['tabular-nums'],
  },
  notesInput: {
    minHeight: 56,
    textAlignVertical: 'top',
  },
  previewBox: {
    padding: 12,
    maxHeight: 220,
  },
  previewText: {
    fontSize: 11,
    lineHeight: 16,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
    marginVertical: 2,
  },
  actionsBlock: {
    gap: 8,
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 2,
  },
  modelRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  modelTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  modelTagText: {
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: '600',
  },
  modelName: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    flexShrink: 1,
  },
  modelSwitchLink: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '600',
  },
  primaryBtn: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  primaryBtnText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
  },
  secondaryBtn: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 11,
    paddingHorizontal: 16,
  },
  secondaryBtnText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  jobCard: {
    padding: 12,
    gap: 8,
    marginTop: 4,
  },
  jobHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  jobTitleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  jobTitle: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: '600',
    flexShrink: 1,
  },
  jobPlanName: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '700',
  },
  jobMeta: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  jobHint: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  stopChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  stopChipText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    width: '100%',
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
  jobActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  jobPrimaryBtn: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  jobPrimaryBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  jobSecondaryBtn: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  jobSecondaryBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  jsonInput: {
    padding: 12,
    minHeight: 112,
    maxHeight: 220,
    fontSize: 11.5,
    lineHeight: 16,
    textAlignVertical: 'top',
  },
  resultBlock: {
    padding: 12,
    gap: 8,
  },
  resultTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  errorsList: {
    gap: 4,
  },
  errorLine: {
    fontSize: 11,
    lineHeight: 15,
  },
  eyebrow: {
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  metaMono: {
    fontSize: 10.5,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  validTitle: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '700',
  },
  validMeta: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  repairNote: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: '500',
  },
});
