import React, { useMemo, useState } from 'react';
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
import {
  buildAutoRepairPrompt,
  buildConversationalPatchPrompt,
  buildExternalCopyPastePrompt,
  buildExtractPlanFromTablePrompt,
  extractPlanShoeSpecs,
  formatDistance,
  parseAndRepairPatchJson,
  parseAndRepairPlanJson,
  previewPlanPatch,
  type OpenRunnerPatchV1,
  type OpenRunnerPlanV1,
  type PlanDiffItem,
  type PlanGoalInput,
  type ValidationErrorItem,
} from '@openrunner/core';
import { useApp, type StoredTrainingPlan } from '../../store/AppContext';
import { addDaysIso, formatIsoDate } from '../../db/seedData';
import {
  buildActivePlanSummary,
  buildAthleteContextSnapshot,
  estimatePlanStats,
} from './athleteContext';
import { PlanDiffCard } from './PlanDiffCard';

export interface PromptExportImportPaneProps {
  onPlanApplied?: () => void;
}

const DISTANCE_PRESETS = [
  { key: '5K', label: '5K', meters: 5000, defaultTime: '19:45' },
  { key: '10K', label: '10K', meters: 10000, defaultTime: '41:00' },
  { key: 'HM', label: 'Half Marathon', meters: 21097.5, defaultTime: '1:34:00' },
  { key: 'FM', label: 'Marathon', meters: 42195, defaultTime: '3:18:00' },
] as const;

const DAYS_OPTIONS = [3, 4, 5, 6, 7] as const;

function parseGoalTimeToSec(raw: string): number | undefined {
  const parts = raw
    .trim()
    .split(':')
    .map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
  if (parts.length === 2) {
    const [m, s] = parts;
    if (m === undefined || s === undefined) return undefined;
    return Math.round(m * 60 + s);
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (h === undefined || m === undefined || s === undefined) return undefined;
    return Math.round(h * 3600 + m * 60 + s);
  }
  return undefined;
}

function buildSampleFencedPlanJson(): string {
  const today = formatIsoDate(new Date());
  const startDate = addDaysIso(today, 3);
  const raceDate = addDaysIso(startDate, 13);
  return [
    '```json',
    '{',
    '  "schemaVersion": "1.0.0",',
    '  "meta": {',
    '    "title": "External LLM 2-Week Threshold Sharpener",',
    '    "description": "Imported via Copy-Paste with automatic mm:ss pace repair.",',
    '    "author": "External LLM (Sample)",',
    `    "startDate": "${startDate}",`,
    '    "goalRace": {',
    '      "name": "Riverside 10K",',
    `      "date": "${raceDate}",`,
    '      "distanceMeters": 10000,',
    '      "targetTimeSec": 2460',
    '    },',
    '    "paceSystem": "vdot",',
    '    "pacePolicy": "dynamic",',
    '    "referenceVdot": 49.5,',
    '    "tags": ["external-import", "10k"]',
    '  },',
    '  "shoes": [',
    '    { "name": "ASICS Novablast 4", "brand": "ASICS", "initialDistanceKm": 280, "maxDistanceKm": 650, "defaultForTypes": ["easy", "long"] },',
    '    { "name": "Saucony Endorphin Pro 4", "brand": "Saucony", "initialDistanceKm": 45, "maxDistanceKm": 450, "defaultForTypes": ["threshold", "interval", "race"] }',
    '  ],',
    '  "phases": [',
    '    { "id": "p1", "name": "Threshold Build", "type": "build", "startWeek": 1, "endWeek": 1 },',
    '    { "id": "p2", "name": "Race Week", "type": "taper", "startWeek": 2, "endWeek": 2 }',
    '  ],',
    '  "weeks": [',
    '    {',
    '      "weekNumber": 1,',
    '      "phaseId": "p1",',
    '      "targetDistanceMeters": 42000,',
    '      "maxDistanceMeters": 48000,',
    '      "targetTss": 265,',
    '      "workouts": [',
    '        {',
    '          "id": "ext-w1-tue",',
    '          "dayOfWeek": 2,',
    '          "type": "threshold",',
    '          "estimatedTss": 72,',
    '          "recommendedShoe": "Saucony Endorphin Pro 4",',
    '          "primary": {',
    '            "title": "4 × 2000m @ Race Pace",',
    '            "surface": "road",',
    '            "estimatedDistanceMeters": 12000,',
    '            "steps": [',
    '              { "kind": "step", "role": "warmup", "label": "2km Easy", "duration": { "kind": "distance", "meters": 2000 }, "target": { "paceZone": "E" } },',
    '              {',
    '                "kind": "repeat",',
    '                "repeats": 4,',
    '                "steps": [',
    '                  { "kind": "step", "role": "work", "label": "2km Threshold", "duration": { "kind": "distance", "meters": 2000 }, "target": { "paceRangeSecPerKm": ["4:08", "4:15"] } },',
    '                  { "kind": "step", "role": "recovery", "label": "90s Jog", "duration": { "kind": "time", "seconds": 90 }, "target": { "paceZone": "RECOVERY" } }',
    '                ]',
    '              },',
    '              { "kind": "step", "role": "cooldown", "label": "2km Cooldown", "duration": { "kind": "distance", "meters": 2000 }, "target": { "paceZone": "E" } }',
    '            ]',
    '          },',
    '          "alternative": {',
    '            "title": "Treadmill 30min Easy",',
    '            "surface": "treadmill",',
    '            "estimatedDistanceMeters": 6000,',
    '            "steps": [',
    '              { "kind": "step", "role": "work", "label": "30min Easy", "duration": { "kind": "time", "seconds": 1800 }, "target": { "paceZone": "E" } }',
    '            ]',
    '          }',
    '        },',
    '        {',
    '          "id": "ext-w1-sat",',
    '          "dayOfWeek": 6,',
    '          "type": "long",',
    '          "estimatedTss": 92,',
    '          "primary": {',
    '            "title": "16km Aerobic Long Run",',
    '            "surface": "road",',
    '            "estimatedDistanceMeters": 16000,',
    '            "steps": [',
    '              { "kind": "step", "role": "work", "label": "16km Easy", "duration": { "kind": "distance", "meters": 16000 }, "target": { "paceZone": "E" } }',
    '            ]',
    '          }',
    '        },',
    '      ]',
    '    },',
    '    {',
    '      "weekNumber": 2,',
    '      "phaseId": "p2",',
    '      "targetDistanceMeters": 28000,',
    '      "maxDistanceMeters": 34000,',
    '      "targetTss": 195,',
    '      "workouts": [',
    '        {',
    '          "id": "ext-w2-sun",',
    '          "dayOfWeek": 7,',
    '          "type": "race",',
    '          "estimatedTss": 110,',
    '          "primary": {',
    '            "title": "Riverside 10K Race Day",',
    '            "surface": "road",',
    '            "estimatedDistanceMeters": 10000,',
    '            "steps": [',
    '              { "kind": "step", "role": "work", "label": "10K Race", "duration": { "kind": "distance", "meters": 10000 }, "target": { "paceRangeSecPerKm": ["4:04", "4:08"] } }',
    '            ]',
    '          }',
    '        }',
    '      ]',
    '    }',
    '  ]',
    '}',
    '```',
  ].join('\n');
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
  onPlanApplied,
}: PromptExportImportPaneProps): React.ReactElement {
  const {
    profile,
    prs,
    activities,
    dailyFitness,
    shoes,
    activePlan,
    savePlan,
    theme,
    unitSystem,
    locale,
    t,
  } = useApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const blockRadius = isZine || isChrono ? 6 : 12;
  const innerRadius = isZine || isChrono ? 6 : 10;
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  const defaultGoalDate = useMemo(() => addDaysIso(formatIsoDate(new Date()), 84), []);
  const [raceName, setRaceName] = useState(
    locale === 'zh-CN' ? '秋季城市半程马拉松' : 'Autumn Waterfront Half Marathon',
  );
  const [raceDate, setRaceDate] = useState(defaultGoalDate);
  const [distanceKey, setDistanceKey] = useState<(typeof DISTANCE_PRESETS)[number]['key']>('HM');
  const [targetTimeStr, setTargetTimeStr] = useState('1:34:00');
  const [daysPerWeek, setDaysPerWeek] = useState<number>(5);
  const [notes, setNotes] = useState(
    locale === 'zh-CN'
      ? '周二操场间歇、周日长距离、遇雨切室内跑步机 Plan B'
      : 'Tuesday track intervals, Sunday long run, treadmill Plan B',
  );
  const [promptMode, setPromptMode] = useState<'generate' | 'extract'>('extract');
  const [showGoalEditor, setShowGoalEditor] = useState(false);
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

  const selectedDistance =
    DISTANCE_PRESETS.find((d) => d.key === distanceKey) ?? DISTANCE_PRESETS[2];

  const goalInput: PlanGoalInput = useMemo(
    () => ({
      goalRaceName: raceName.trim() || 'Target Race',
      goalDate: raceDate.trim() || defaultGoalDate,
      goalDistanceMeters: selectedDistance.meters,
      goalDistanceLabel: selectedDistance.label,
      goalTimeSec: parseGoalTimeToSec(targetTimeStr),
      daysPerWeek,
      totalWeeks: 12,
      longRunDay: 'Sunday',
      notes: notes.trim(),
    }),
    [raceName, raceDate, defaultGoalDate, selectedDistance, targetTimeStr, daysPerWeek, notes],
  );

  const generatedPrompt = useMemo(
    () =>
      promptMode === 'extract'
        ? buildExtractPlanFromTablePrompt(athleteContext)
        : buildExternalCopyPastePrompt(athleteContext, goalInput),
    [promptMode, athleteContext, goalInput],
  );

  const latestFit = athleteContext.latestFitness;
  const compactPromptSnippet =
    promptMode === 'extract'
      ? `System: Strict extraction agent for openRunner. Auto-detect columns/rows from any spreadsheet, CSV, table, or document (incl. shoe roster + mileage + per-workout shoes) and return valid OpenRunnerPlanV1 JSON...`
      : `System: Elite running coach. VDOT=${profile.fitnessVdot.toFixed(1)}${
          latestFit
            ? `, CTL=${latestFit.ctl.toFixed(1)}, TSB=${latestFit.tsb >= 0 ? '+' : ''}${latestFit.tsb.toFixed(1)}`
            : ''
        }. Goal: ${selectedDistance.key} (${targetTimeStr}, ${daysPerWeek}d/wk). Return valid OpenRunnerPlanV1 JSON with Plan A/B & shoes...`;

  const flashCopied = (label: string) => {
    setCopiedBanner(label);
    setTimeout(() => {
      setCopiedBanner((prev) => (prev === label ? null : prev));
    }, 2600);
  };

  const handleCopyPrompt = async (): Promise<void> => {
    await Clipboard.setStringAsync(generatedPrompt);
    flashCopied(
      isZh
        ? `已复制完整提示词（${generatedPrompt.length} 字符）`
        : `Copied full Prompt + Schema (${generatedPrompt.length} chars)`,
    );
  };

  const handleCopyPatchPrompt = async (): Promise<void> => {
    const planSummary = activePlan
      ? buildActivePlanSummary(activePlan)
      : 'No active training plan currently loaded.';
    const patchPrompt = buildConversationalPatchPrompt(
      athleteContext,
      planSummary,
      notes.trim() || 'Reduce this week volume by 20% and switch next quality workout to Plan B.',
    );
    await Clipboard.setStringAsync(patchPrompt);
    flashCopied(isZh ? '已复制微调补丁 Prompt' : 'Copied Plan Patch Prompt');
  };

  const handleCopyContextJson = async (): Promise<void> => {
    await Clipboard.setStringAsync(JSON.stringify(athleteContext, null, 2));
    flashCopied(isZh ? '已复制档案 JSON' : 'Copied Athlete Context JSON');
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
          ? '已应用 JSON 调整补丁到当前训练计划'
          : 'Applied JSON patch to active training plan',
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
        ? '已复制自动修复 Prompt，发回任意 AI 即可修正'
        : 'Copied Repair Prompt — paste back to your LLM to fix',
    );
  };

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {copiedBanner ? (
        <View
          style={[
            styles.toastBar,
            {
              backgroundColor: colors.emeraldSoft,
              borderRadius: blockRadius,
            },
          ]}
        >
          <Text style={[styles.toastText, { color: colors.success }]}>
            ✓ {copiedBanner}
          </Text>
        </View>
      ) : null}

      {/* Card 1: Zero-Config External AI Flow (Generate OR Extract from Table/Document) */}
      <View style={[surface.cardStyle, styles.card]}>
        <View style={styles.cardHeader}>
          <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
            {isZh ? '零配置外部 AI / Agent 提示词' : 'Zero-Config AI / Agent Prompts'}
          </Text>
          <View style={styles.inlineTools}>
            <Pressable
              onPress={() => setShowFullPrompt((v) => !v)}
              hitSlop={6}
            >
              <Text style={[styles.actionLink, { color: colors.textSecondary }]}>
                {showFullPrompt
                  ? isZh
                    ? '收起'
                    : 'Hide'
                  : isZh
                    ? '预览'
                    : 'Preview'}
              </Text>
            </Pressable>
            {promptMode === 'generate' ? (
              <>
                <Text style={{ color: colors.textMuted, fontSize: 11 }}>·</Text>
                <Pressable
                  onPress={() => setShowGoalEditor((v) => !v)}
                  hitSlop={6}
                >
                  <Text style={[styles.actionLink, { color: colors.accent }]}>
                    {showGoalEditor
                      ? isZh
                        ? '收起目标'
                        : 'Hide Goal'
                      : isZh
                        ? '自定义目标'
                        : 'Edit Goal'}
                  </Text>
                </Pressable>
              </>
            ) : null}
          </View>
        </View>

        {/* Brand-Neutral Mode Switcher: Extract from Table/Doc vs Generate New Plan */}
        <View
          style={[
            styles.segTrack,
            { backgroundColor: colors.surfaceMuted, borderRadius: innerRadius },
          ]}
        >
          {(
            [
              ['extract', isZh ? '从表格 / 文档提取' : 'Extract Table / Doc'],
              ['generate', isZh ? '从零生成新计划' : 'Generate New Plan'],
            ] as const
          ).map(([modeKey, label]) => {
            const active = promptMode === modeKey;
            return (
              <Pressable
                key={modeKey}
                onPress={() => setPromptMode(modeKey)}
                style={[
                  styles.segBtn,
                  {
                    backgroundColor: active ? colors.surface : 'transparent',
                    borderRadius: Math.max(4, innerRadius - 2),
                  },
                ]}
              >
                <Text
                  style={[
                    styles.segText,
                    { color: active ? colors.textPrimary : colors.textSecondary },
                  ]}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* On-Demand Full Prompt Preview (collapsed by default) */}
        {showFullPrompt ? (
          <View
            style={[
              styles.snippetBox,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: innerRadius,
              },
            ]}
          >
            <Text
              selectable
              style={[
                styles.snippetText,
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

        {/* Collapsible Goal Parameters */}
        {promptMode === 'generate' && showGoalEditor ? (
          <View
            style={[
              styles.goalEditor,
              { borderTopColor: hairlineColor },
            ]}
          >
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '目标赛事' : 'RACE NAME'}
              </Text>
              <TextInput
                value={raceName}
                onChangeText={setRaceName}
                placeholder={isZh ? '如：城市半程马拉松' : 'City Half Marathon'}
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.textInput,
                  {
                    backgroundColor: colors.surfaceMuted,
                    color: colors.textPrimary,
                    borderRadius: innerRadius,
                  },
                ]}
              />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '比赛距离' : 'DISTANCE'}
              </Text>
              <View
                style={[
                  styles.segTrack,
                  { backgroundColor: colors.surfaceMuted, borderRadius: innerRadius },
                ]}
              >
                {DISTANCE_PRESETS.map((preset) => {
                  const active = preset.key === distanceKey;
                  return (
                    <Pressable
                      key={preset.key}
                      onPress={() => {
                        setDistanceKey(preset.key);
                        setTargetTimeStr(preset.defaultTime);
                      }}
                      style={[
                        styles.segBtn,
                        {
                          backgroundColor: active ? colors.surface : 'transparent',
                          borderRadius: Math.max(4, innerRadius - 2),
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segText,
                          {
                            color: active ? colors.textPrimary : colors.textSecondary,
                          },
                        ]}
                      >
                        {preset.key}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.twoCol}>
              <View style={[styles.fieldGroup, { flex: 1 }]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '比赛日期' : 'RACE DATE'}
                </Text>
                <TextInput
                  value={raceDate}
                  onChangeText={setRaceDate}
                  placeholder={isZh ? '例：2026-11-15' : 'YYYY-MM-DD'}
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.textInput,
                    {
                      backgroundColor: colors.surfaceMuted,
                      color: colors.textPrimary,
                      borderRadius: innerRadius,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                />
              </View>
              <View style={[styles.fieldGroup, { flex: 1 }]}>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                  {isZh ? '目标时间' : 'TARGET TIME'}
                </Text>
                <TextInput
                  value={targetTimeStr}
                  onChangeText={setTargetTimeStr}
                  placeholder="1:34:00"
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.textInput,
                    {
                      backgroundColor: colors.surfaceMuted,
                      color: colors.textPrimary,
                      borderRadius: innerRadius,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                />
              </View>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '每周训练天数' : 'DAYS / WEEK'}
              </Text>
              <View
                style={[
                  styles.segTrack,
                  { backgroundColor: colors.surfaceMuted, borderRadius: innerRadius },
                ]}
              >
                {DAYS_OPTIONS.map((d) => {
                  const active = daysPerWeek === d;
                  return (
                    <Pressable
                      key={d}
                      onPress={() => setDaysPerWeek(d)}
                      style={[
                        styles.segBtn,
                        {
                          backgroundColor: active ? colors.surface : 'transparent',
                          borderRadius: Math.max(4, innerRadius - 2),
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segText,
                          {
                            color: active ? colors.textPrimary : colors.textSecondary,
                            fontFamily: surface.numericFontFamily,
                          },
                        ]}
                      >
                        {d}d
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {isZh ? '偏好与备注' : 'NOTES'}
              </Text>
              <TextInput
                value={notes}
                onChangeText={setNotes}
                placeholder={
                  isZh
                    ? '周几可练、场地偏好、跑鞋轮换要求...'
                    : 'Schedule preferences, surfaces...'
                }
                placeholderTextColor={colors.textMuted}
                multiline
                style={[
                  styles.textInput,
                  {
                    backgroundColor: colors.surfaceMuted,
                    color: colors.textPrimary,
                    borderRadius: innerRadius,
                    minHeight: 48,
                    textAlignVertical: 'top',
                  },
                ]}
              />
            </View>
          </View>
        ) : null}

        {/* Full-Width Primary Copy CTA */}
        <Pressable
          onPress={() => {
            void handleCopyPrompt();
          }}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: pressed ? colors.accentPressed : colors.accent,
              borderRadius: blockRadius,
              borderWidth: isZine ? 1.5 : 0,
              borderColor: '#0D0D0D',
            },
          ]}
        >
          <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
            {isZh
              ? '一键复制完整 Prompt + Schema'
              : 'Copy Full Prompt + Schema'}
          </Text>
        </Pressable>

        {/* Quiet Secondary Copy Row */}
        <View style={styles.secondaryRow}>
          <Pressable
            onPress={() => {
              void handleCopyPatchPrompt();
            }}
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: blockRadius,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
              {isZh ? '复制微调 Prompt' : 'Copy Patch Prompt'}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void handleCopyContextJson();
            }}
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: blockRadius,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
              {isZh ? '复制档案 JSON' : 'Copy Context JSON'}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Card 2: Bulk JSON Paste, Validate & Auto-Repair */}
      <View style={[surface.cardStyle, styles.card]}>
        <View style={styles.cardHeader}>
          <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
            {isZh ? '粘贴 JSON 批量校验并导入' : 'Paste & Repair Bulk JSON'}
          </Text>
          <View style={styles.inlineTools}>
            <Pressable
              onPress={() => {
                void handlePasteFromClipboard();
              }}
              hitSlop={6}
            >
              <Text style={[styles.actionLink, { color: colors.accent }]}>
                {isZh ? '粘贴' : 'Paste'}
              </Text>
            </Pressable>
            <Text style={{ color: colors.textMuted, fontSize: 11 }}>·</Text>
            <Pressable
              onPress={() => {
                const sample = buildSampleFencedPlanJson();
                setRawJsonInput(sample);
                runValidation(sample);
              }}
              hitSlop={6}
            >
              <Text style={[styles.actionLink, { color: colors.textSecondary }]}>
                {isZh ? '示例' : 'Sample'}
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
                  <Text style={[styles.actionLink, { color: colors.textMuted }]}>
                    {isZh ? '清空' : 'Clear'}
                  </Text>
                </Pressable>
              </>
            ) : null}
          </View>
        </View>

        <TextInput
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
              borderRadius: innerRadius,
              fontFamily: typography.mono.fontFamily,
            },
          ]}
        />

        <Pressable
          onPress={() => runValidation(rawJsonInput)}
          disabled={rawJsonInput.trim().length === 0}
          style={({ pressed }) => [
            styles.secondaryFullBtn,
            {
              backgroundColor:
                rawJsonInput.trim().length === 0
                  ? colors.surfaceMuted
                  : pressed
                    ? colors.accentPressed
                    : colors.accent,
              borderRadius: blockRadius,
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
              { backgroundColor: colors.emeraldSoft, borderRadius: innerRadius },
            ]}
          >
            <Text style={[styles.toastText, { color: colors.success }]}>
              ✓ {importSuccessText}
            </Text>
          </View>
        ) : null}

        {/* Invalid JSON Feedback + Auto-Repair Prompt */}
        {previewState.kind === 'invalid' ? (
          <View
            style={[
              styles.resultBlock,
              {
                backgroundColor: colors.dangerSoft,
                borderRadius: innerRadius,
              },
            ]}
          >
            <Text style={[styles.resultTitle, { color: colors.danger }]}>
              {t('coach.validationFailed', { count: previewState.errors.length })}
            </Text>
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
                  borderRadius: blockRadius,
                },
              ]}
            >
              <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
                {isZh ? '复制自动修复 Prompt' : 'Copy Repair Prompt'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* Valid Plan Preview */}
        {previewState.kind === 'valid_plan'
          ? (() => {
              const stats = estimatePlanStats(previewState.plan);
              const detectedShoes = extractPlanShoeSpecs(previewState.plan);
              const existingNames = new Set(shoes.map((s) => s.name.trim().toLowerCase()));
              const newShoes = detectedShoes.filter(
                (s) => !existingNames.has(s.name.trim().toLowerCase()),
              );
              return (
                <View
                  style={[
                    styles.resultBlock,
                    {
                      backgroundColor: colors.surfaceMuted,
                      borderRadius: innerRadius,
                    },
                  ]}
                >
                  <View style={styles.cardHeader}>
                    <Text style={[styles.eyebrow, { color: colors.success }]}>
                      {isZh ? '校验通过' : 'VALID PLAN'}
                    </Text>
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

                  <Text style={[styles.validTitle, { color: colors.textPrimary }]}>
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
                    {stats.totalWeeks}w · {stats.totalWorkouts}{' '}
                    {isZh ? '节训练' : 'runs'} ·{' '}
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
                    onPress={() => {
                      void handleImportPlan(previewState.plan);
                    }}
                    disabled={isImporting}
                    style={({ pressed }) => [
                      styles.primaryBtn,
                      {
                        backgroundColor: pressed ? colors.accentPressed : colors.accent,
                        borderRadius: blockRadius,
                      },
                    ]}
                  >
                    {isImporting ? (
                      <ActivityIndicator size="small" color={colors.accentText} />
                    ) : (
                      <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
                        {isZh ? '导入并激活该训练计划' : 'Import & Activate Plan'}
                      </Text>
                    )}
                  </Pressable>
                </View>
              );
            })()
          : null}

        {/* Valid Patch Preview */}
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
    gap: 14,
  },
  toastBar: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  toastText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  card: {
    padding: 14,
    gap: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  actionLink: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
  },
  inlineTools: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  snippetBox: {
    padding: 10,
    gap: 6,
  },
  snippetText: {
    fontSize: 11,
    lineHeight: 16,
  },
  snippetHint: {
    fontSize: 10,
    lineHeight: 13,
  },
  goalEditor: {
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  fieldGroup: {
    gap: 4,
  },
  fieldLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  textInput: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12,
    lineHeight: 16,
  },
  twoCol: {
    flexDirection: 'row',
    gap: 8,
  },
  segTrack: {
    flexDirection: 'row',
    padding: 2,
  },
  segBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 6,
  },
  segText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  primaryBtn: {
    width: '100%',
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  secondaryRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  secondaryFullBtn: {
    width: '100%',
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  jsonInput: {
    padding: 10,
    minHeight: 112,
    maxHeight: 220,
    fontSize: 11,
    lineHeight: 16,
    textAlignVertical: 'top',
  },
  resultBlock: {
    padding: 10,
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
    fontSize: 10.5,
    lineHeight: 15,
  },
  eyebrow: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  metaMono: {
    fontSize: 10,
    lineHeight: 13,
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
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
});
