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
import { Ionicons } from '@expo/vector-icons';
import {
  buildAutoRepairPrompt,
  buildConversationalPatchPrompt,
  buildExternalCopyPastePrompt,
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
import { getPhaseTypeToken } from '../../theme/tokens';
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
  // Intentionally includes markdown fences + "4:15" pace strings + trailing comma to showcase deterministic auto-repair!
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
    activePlan,
    savePlan,
    theme,
    themeMode,
    unitSystem,
    locale,
    t,
  } = useApp();
  const { colors, spacing, radius, typography } = theme;
  const isZh = locale === 'zh-CN';

  // Section 1: Zero-Config Prompt Export Form State
  const defaultGoalDate = useMemo(() => addDaysIso(formatIsoDate(new Date()), 84), []);
  const [raceName, setRaceName] = useState('Autumn Waterfront Half Marathon');
  const [raceDate, setRaceDate] = useState(defaultGoalDate);
  const [distanceKey, setDistanceKey] = useState<(typeof DISTANCE_PRESETS)[number]['key']>('HM');
  const [targetTimeStr, setTargetTimeStr] = useState('1:34:00');
  const [daysPerWeek, setDaysPerWeek] = useState<number>(5);
  const [notes, setNotes] = useState('Tuesday track intervals, Sunday long run, treadmill Plan B');
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [copiedBanner, setCopiedBanner] = useState<string | null>(null);

  // Section 2: Bulk JSON Paste & Import State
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
      }),
    [profile, prs, activities, dailyFitness],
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
    () => buildExternalCopyPastePrompt(athleteContext, goalInput),
    [athleteContext, goalInput],
  );

  const flashCopied = (label: string) => {
    setCopiedBanner(label);
    setTimeout(() => {
      setCopiedBanner((prev) => (prev === label ? null : prev));
    }, 2600);
  };

  const handleCopyPrompt = async (): Promise<void> => {
    await Clipboard.setStringAsync(generatedPrompt);
    flashCopied(isZh ? '已复制完整训练计划提示词' : 'Copied full plan prompt to clipboard');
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
    flashCopied(isZh ? '已复制微调补丁提示词' : 'Copied plan patch prompt to clipboard');
  };

  const handleCopyContextJson = async (): Promise<void> => {
    await Clipboard.setStringAsync(JSON.stringify(athleteContext, null, 2));
    flashCopied(isZh ? '已复制跑者上下文 JSON' : 'Copied Athlete Context JSON');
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

    // Detect if user pasted an OpenRunnerPatchV1 (contains "operations" and not "weeks")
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
        isZh ? '已成功应用 JSON 调整补丁到当前训练计划' : 'Applied JSON patch to active training plan',
      );
      setPreviewState({ kind: 'idle' });
      onPlanApplied?.();
    } finally {
      setIsImporting(false);
    }
  };

  const handleCopyRepairPrompt = async (repairPrompt: string): Promise<void> => {
    await Clipboard.setStringAsync(repairPrompt);
    flashCopied(isZh ? '已复制自动修复提示词，粘贴给任意 AI 即可修正' : 'Copied repair prompt — paste back to your LLM to auto-fix');
  };

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: 48 }}
      keyboardShouldPersistTaps="handled"
    >
      {/* Floating Copy Confirmation Banner */}
      {copiedBanner ? (
        <View
          style={[
            styles.toastBanner,
            {
              backgroundColor: colors.emeraldSoft,
              borderColor: colors.emerald,
              borderRadius: radius.sm,
            },
          ]}
        >
          <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
          <Text style={[typography.captionStrong, { color: colors.emerald, marginLeft: 8, flex: 1 }]}>
            {copiedBanner}
          </Text>
        </View>
      ) : null}

      {/* SECTION 1: ZERO-CONFIG PROMPT EXPORT */}
      <View
        style={[
          styles.sectionCard,
          {
            backgroundColor: colors.surface,
            borderColor: colors.border,
            borderRadius: radius.lg,
            padding: spacing.lg,
          },
          theme.shadows.card,
        ]}
      >
        <View style={styles.sectionHeader}>
          <View style={[styles.iconBadge, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="copy-outline" size={18} color={colors.accent} />
          </View>
          <View style={{ flex: 1, marginLeft: 10 }}>
            <Text style={[typography.h2, { color: colors.textPrimary }]}>
              {t('coach.promptExportTitle')}
            </Text>
            <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
              {t('coach.promptExportDesc')}
            </Text>
          </View>
        </View>

        {/* Goal Race Inputs */}
        <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
          <View style={styles.fieldGroup}>
            <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 4 }]}>
              {isZh ? '目标赛事名称' : 'RACE NAME'}
            </Text>
            <TextInput
              value={raceName}
              onChangeText={setRaceName}
              placeholder="e.g. City Half Marathon"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.textInput,
                typography.body,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: colors.border,
                  color: colors.textPrimary,
                  borderRadius: radius.sm,
                },
              ]}
            />
          </View>

          {/* Distance Chips */}
          <View style={styles.fieldGroup}>
            <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 6 }]}>
              {isZh ? '比赛距离' : 'DISTANCE'}
            </Text>
            <View style={styles.chipRow}>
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
                      styles.selectChip,
                      {
                        backgroundColor: active ? colors.accent : colors.surfaceMuted,
                        borderColor: active ? colors.accent : colors.border,
                        borderRadius: radius.sm,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        typography.captionStrong,
                        { color: active ? colors.textInverse : colors.textPrimary },
                      ]}
                    >
                      {preset.key}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Date + Target Time Row */}
          <View style={styles.twoCol}>
            <View style={{ flex: 1 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 4 }]}>
                {isZh ? '比赛日期' : 'RACE DATE'}
              </Text>
              <TextInput
                value={raceDate}
                onChangeText={setRaceDate}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.textInput,
                  typography.mono,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: colors.border,
                    color: colors.textPrimary,
                    borderRadius: radius.sm,
                  },
                ]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 4 }]}>
                {isZh ? '目标完赛时间' : 'TARGET TIME'}
              </Text>
              <TextInput
                value={targetTimeStr}
                onChangeText={setTargetTimeStr}
                placeholder="1:34:00"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.textInput,
                  typography.mono,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: colors.border,
                    color: colors.textPrimary,
                    borderRadius: radius.sm,
                  },
                ]}
              />
            </View>
          </View>

          {/* Days / Week */}
          <View style={styles.fieldGroup}>
            <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 6 }]}>
              {isZh ? '每周可训练天数' : 'DAYS / WEEK'}
            </Text>
            <View style={styles.chipRow}>
              {DAYS_OPTIONS.map((d) => {
                const active = daysPerWeek === d;
                return (
                  <Pressable
                    key={d}
                    onPress={() => setDaysPerWeek(d)}
                    style={[
                      styles.dayChip,
                      {
                        backgroundColor: active ? colors.skySoft : colors.surfaceMuted,
                        borderColor: active ? colors.sky : colors.border,
                        borderRadius: radius.sm,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        typography.monoStrong,
                        { color: active ? colors.sky : colors.textSecondary },
                      ]}
                    >
                      {d}d
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Notes */}
          <View style={styles.fieldGroup}>
            <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 4 }]}>
              {isZh ? '偏好与伤病备注' : 'CONSTRAINTS / NOTES'}
            </Text>
            <TextInput
              value={notes}
              onChangeText={setNotes}
              placeholder="Schedule preferences, injury history, surface..."
              placeholderTextColor={colors.textMuted}
              multiline
              style={[
                styles.textInput,
                typography.body,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: colors.border,
                  color: colors.textPrimary,
                  borderRadius: radius.sm,
                  minHeight: 56,
                  textAlignVertical: 'top',
                },
              ]}
            />
          </View>
        </View>

        {/* Primary Copy Prompt Action */}
        <Pressable
          onPress={() => {
            void handleCopyPrompt();
          }}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: pressed ? colors.accentPressed : colors.accent,
              borderRadius: radius.md,
              marginTop: spacing.md,
            },
          ]}
        >
          <Ionicons name="clipboard-outline" size={17} color={colors.textInverse} />
          <Text style={[typography.bodyStrong, { color: colors.textInverse, marginLeft: 8 }]}>
            {isZh ? '一键复制提示词（含 PR / VDOT / Schema）' : 'Copy Prompt (PRs + VDOT + Schema)'}
          </Text>
        </Pressable>

        {/* Secondary Copy Actions + Prompt Preview Toggle */}
        <View style={[styles.secondaryRow, { marginTop: spacing.sm }]}>
          <Pressable
            onPress={() => {
              void handleCopyPatchPrompt();
            }}
            style={({ pressed }) => [
              styles.outlineBtn,
              {
                borderColor: colors.borderStrong,
                backgroundColor: pressed ? colors.surfaceMuted : 'transparent',
                borderRadius: radius.sm,
              },
            ]}
          >
            <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
              {t('coach.copyPatchPrompt')}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void handleCopyContextJson();
            }}
            style={({ pressed }) => [
              styles.outlineBtn,
              {
                borderColor: colors.borderStrong,
                backgroundColor: pressed ? colors.surfaceMuted : 'transparent',
                borderRadius: radius.sm,
              },
            ]}
          >
            <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
              {isZh ? '复制档案 JSON' : 'Copy Context JSON'}
            </Text>
          </Pressable>
        </View>

        {/* Collapsible Live Prompt Preview */}
        <Pressable
          onPress={() => setShowPromptPreview((v) => !v)}
          style={[styles.previewToggle, { marginTop: spacing.sm }]}
        >
          <Ionicons
            name={showPromptPreview ? 'chevron-up' : 'chevron-down'}
            size={15}
            color={colors.textSecondary}
          />
          <Text style={[typography.caption, { color: colors.textSecondary, marginLeft: 4 }]}>
            {showPromptPreview
              ? isZh
                ? '收起实时生成的英文提示词预览'
                : 'Hide Live English-First Prompt Preview'
              : isZh
                ? `预览实时提示词（约 ${generatedPrompt.length} 字符）`
                : `Preview Live Prompt (~${generatedPrompt.length} chars)`}
          </Text>
        </Pressable>

        {showPromptPreview ? (
          <View
            style={[
              styles.promptPreviewBox,
              {
                backgroundColor: colors.surfaceMuted,
                borderColor: colors.border,
                borderRadius: radius.sm,
                marginTop: spacing.sm,
              },
            ]}
          >
            <Text
              selectable
              style={[typography.mono, { color: colors.textSecondary, fontSize: 11 }]}
            >
              {generatedPrompt}
            </Text>
          </View>
        ) : null}
      </View>

      {/* SECTION 2: BULK JSON PASTE & IMPORT VALIDATOR */}
      <View
        style={[
          styles.sectionCard,
          {
            backgroundColor: colors.surface,
            borderColor: colors.border,
            borderRadius: radius.lg,
            padding: spacing.lg,
          },
          theme.shadows.card,
        ]}
      >
        <View style={styles.sectionHeader}>
          <View style={[styles.iconBadge, { backgroundColor: colors.skySoft }]}>
            <Ionicons name="code-slash-outline" size={18} color={colors.sky} />
          </View>
          <View style={{ flex: 1, marginLeft: 10 }}>
            <Text style={[typography.h2, { color: colors.textPrimary }]}>
              {t('coach.jsonImportTitle')}
            </Text>
            <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
              {t('coach.jsonImportDesc')}
            </Text>
          </View>
        </View>

        {/* Utility Toolbar */}
        <View style={[styles.toolbarRow, { marginTop: spacing.md }]}>
          <Pressable
            onPress={() => {
              void handlePasteFromClipboard();
            }}
            style={({ pressed }) => [
              styles.toolChip,
              {
                backgroundColor: pressed ? colors.accentSoft : colors.surfaceMuted,
                borderColor: colors.borderStrong,
                borderRadius: radius.sm,
              },
            ]}
          >
            <Ionicons name="clipboard-outline" size={13} color={colors.accent} />
            <Text style={[typography.captionStrong, { color: colors.textPrimary, marginLeft: 5 }]}>
              {isZh ? '粘贴剪贴板' : 'Paste'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              const sample = buildSampleFencedPlanJson();
              setRawJsonInput(sample);
              runValidation(sample);
            }}
            style={({ pressed }) => [
              styles.toolChip,
              {
                backgroundColor: pressed ? colors.skySoft : colors.surfaceMuted,
                borderColor: colors.borderStrong,
                borderRadius: radius.sm,
              },
            ]}
          >
            <Ionicons name="flask-outline" size={13} color={colors.sky} />
            <Text style={[typography.captionStrong, { color: colors.textPrimary, marginLeft: 5 }]}>
              {isZh ? '载入示例（含 mm:ss 修复）' : 'Load Sample (mm:ss repair)'}
            </Text>
          </Pressable>

          {rawJsonInput.length > 0 ? (
            <Pressable
              onPress={() => {
                setRawJsonInput('');
                setPreviewState({ kind: 'idle' });
                setImportSuccessText(null);
              }}
              style={[
                styles.toolChip,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: colors.border,
                  borderRadius: radius.sm,
                },
              ]}
            >
              <Text style={[typography.caption, { color: colors.textMuted }]}>
                {isZh ? '清空' : 'Clear'}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {/* Monospace JSON Input */}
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
            typography.mono,
            {
              backgroundColor: colors.surfaceMuted,
              borderColor: colors.borderStrong,
              color: colors.textPrimary,
              borderRadius: radius.sm,
              marginTop: spacing.sm,
            },
          ]}
        />

        {/* Validate Button */}
        <Pressable
          onPress={() => runValidation(rawJsonInput)}
          disabled={rawJsonInput.trim().length === 0}
          style={({ pressed }) => [
            styles.validateBtn,
            {
              backgroundColor:
                rawJsonInput.trim().length === 0
                  ? colors.surfaceMuted
                  : pressed
                    ? colors.accentPressed
                    : colors.sky,
              borderRadius: radius.md,
              marginTop: spacing.sm,
            },
          ]}
        >
          <Ionicons
            name="shield-checkmark-outline"
            size={16}
            color={rawJsonInput.trim().length === 0 ? colors.textMuted : colors.textInverse}
          />
          <Text
            style={[
              typography.bodyStrong,
              {
                color: rawJsonInput.trim().length === 0 ? colors.textMuted : colors.textInverse,
                marginLeft: 6,
              },
            ]}
          >
            {t('coach.validatePreview')}
          </Text>
        </Pressable>

        {/* Success Message */}
        {importSuccessText ? (
          <View
            style={[
              styles.toastBanner,
              {
                backgroundColor: colors.emeraldSoft,
                borderColor: colors.emerald,
                borderRadius: radius.sm,
                marginTop: spacing.md,
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
            <Text style={[typography.captionStrong, { color: colors.emerald, marginLeft: 8, flex: 1 }]}>
              {importSuccessText}
            </Text>
          </View>
        ) : null}

        {/* INVALID RESULT + AUTO-REPAIR PROMPT COPY */}
        {previewState.kind === 'invalid' ? (
          <View
            style={[
              styles.resultBox,
              {
                backgroundColor: colors.dangerSoft,
                borderColor: colors.danger,
                borderRadius: radius.md,
                marginTop: spacing.md,
              },
            ]}
          >
            <View style={styles.resultHeaderRow}>
              <Ionicons name="alert-circle" size={18} color={colors.danger} />
              <Text style={[typography.bodyStrong, { color: colors.danger, marginLeft: 6, flex: 1 }]}>
                {t('coach.validationFailed', { count: previewState.errors.length })}
              </Text>
            </View>

            <View style={{ marginTop: spacing.sm, gap: 6 }}>
              {previewState.errors.slice(0, 12).map((err, idx) => (
                <View
                  key={`${err.path}-${idx}`}
                  style={[
                    styles.errorItem,
                    { backgroundColor: colors.surface, borderColor: colors.border },
                  ]}
                >
                  <Text style={[typography.monoStrong, { color: colors.danger, fontSize: 11 }]}>
                    {err.path}
                  </Text>
                  <Text style={[typography.caption, { color: colors.textPrimary, marginTop: 2 }]}>
                    {err.message}
                  </Text>
                </View>
              ))}
            </View>

            <Pressable
              onPress={() => {
                void handleCopyRepairPrompt(previewState.repairPrompt);
              }}
              style={({ pressed }) => [
                styles.repairCopyBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: radius.sm,
                  marginTop: spacing.md,
                },
              ]}
            >
              <Ionicons name="construct-outline" size={16} color={colors.textInverse} />
              <Text style={[typography.bodyStrong, { color: colors.textInverse, marginLeft: 6 }]}>
                {isZh ? '复制自动修复提示词（发回 AI 修正）' : 'Copy Repair Prompt'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* VALID PLAN PREVIEW + IMPORT */}
        {previewState.kind === 'valid_plan' ? (() => {
          const stats = estimatePlanStats(previewState.plan);
          return (
            <View
              style={[
                styles.resultBox,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: colors.emerald,
                  borderRadius: radius.md,
                  marginTop: spacing.md,
                },
              ]}
            >
              <View style={styles.resultHeaderRow}>
                <Ionicons name="checkmark-circle" size={18} color={colors.emerald} />
                <Text style={[typography.bodyStrong, { color: colors.emerald, marginLeft: 6, flex: 1 }]}>
                  {isZh ? '计划校验通过，可立即激活！' : 'Valid OpenRunnerPlanV1 — Ready to Import'}
                </Text>
              </View>

              <Text style={[typography.h3, { color: colors.textPrimary, marginTop: 8 }]}>
                {previewState.plan.meta.title}
              </Text>
              {previewState.plan.meta.description ? (
                <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                  {previewState.plan.meta.description}
                </Text>
              ) : null}

              <View style={[styles.summaryGrid, { marginTop: spacing.sm }]}>
                <View style={[styles.summaryCell, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  <Text style={[typography.micro, { color: colors.textMuted }]}>
                    {isZh ? '开始日期' : 'START'}
                  </Text>
                  <Text style={[typography.monoStrong, { color: colors.textPrimary, fontSize: 12 }]}>
                    {previewState.plan.meta.startDate}
                  </Text>
                </View>
                <View style={[styles.summaryCell, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  <Text style={[typography.micro, { color: colors.textMuted }]}>
                    {isZh ? '周数 / 课表' : 'WEEKS / RUNS'}
                  </Text>
                  <Text style={[typography.monoStrong, { color: colors.textPrimary, fontSize: 12 }]}>
                    {stats.totalWeeks}w · {stats.totalWorkouts}
                  </Text>
                </View>
                <View style={[styles.summaryCell, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  <Text style={[typography.micro, { color: colors.textMuted }]}>
                    {isZh ? '总跑量' : 'TOTAL VOL'}
                  </Text>
                  <Text style={[typography.monoStrong, { color: colors.textPrimary, fontSize: 12 }]}>
                    {formatDistance(stats.totalDistanceMeters, unitSystem, 0)}
                  </Text>
                </View>
              </View>

              {/* Phases */}
              <View style={[styles.chipRow, { marginTop: spacing.sm }]}>
                {previewState.plan.phases.map((p) => {
                  const tok = getPhaseTypeToken(p.type, themeMode);
                  return (
                    <View
                      key={p.id}
                      style={[
                        styles.phaseTag,
                        { backgroundColor: tok.bg, borderColor: tok.border },
                      ]}
                    >
                      <Text style={[typography.micro, { color: tok.fg }]}>
                        {p.name} · W{p.startWeek}–W{p.endWeek}
                      </Text>
                    </View>
                  );
                })}
              </View>

              {/* Deterministic Repair Warnings */}
              {previewState.warnings.length > 0 ? (
                <View
                  style={[
                    styles.repairNotesBox,
                    {
                      backgroundColor: colors.amberSoft,
                      borderColor: colors.amber,
                      borderRadius: radius.xs,
                      marginTop: spacing.sm,
                    },
                  ]}
                >
                  <Text style={[typography.captionStrong, { color: colors.amber, marginBottom: 3 }]}>
                    {t('coach.repairApplied')}
                  </Text>
                  {previewState.warnings.slice(0, 5).map((w, idx) => (
                    <Text key={idx} style={[typography.micro, { color: colors.textPrimary }]}>
                      • {w}
                    </Text>
                  ))}
                </View>
              ) : null}

              <Pressable
                onPress={() => {
                  void handleImportPlan(previewState.plan);
                }}
                disabled={isImporting}
                style={({ pressed }) => [
                  styles.importActivateBtn,
                  {
                    backgroundColor: pressed ? colors.accentPressed : colors.emerald,
                    borderRadius: radius.md,
                    marginTop: spacing.md,
                  },
                ]}
              >
                {isImporting ? (
                  <ActivityIndicator size="small" color={colors.textInverse} />
                ) : (
                  <Ionicons name="download-outline" size={17} color={colors.textInverse} />
                )}
                <Text style={[typography.bodyStrong, { color: colors.textInverse, marginLeft: 8 }]}>
                  {isZh ? '导入并激活该训练计划' : 'Import & Activate Plan'}
                </Text>
              </Pressable>
            </View>
          );
        })() : null}

        {/* VALID PATCH PREVIEW */}
        {previewState.kind === 'valid_patch' ? (
          <View style={{ marginTop: spacing.md }}>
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
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  sectionCard: {
    borderWidth: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fieldGroup: {},
  textInput: {
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  twoCol: {
    flexDirection: 'row',
    gap: 10,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  selectChip: {
    flex: 1,
    minWidth: 64,
    borderWidth: 1,
    paddingVertical: 8,
    alignItems: 'center',
  },
  dayChip: {
    flex: 1,
    borderWidth: 1,
    paddingVertical: 8,
    alignItems: 'center',
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  secondaryRow: {
    flexDirection: 'row',
    gap: 8,
  },
  outlineBtn: {
    flex: 1,
    borderWidth: 1,
    paddingVertical: 9,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
  },
  promptPreviewBox: {
    borderWidth: 1,
    padding: 10,
    maxHeight: 240,
  },
  toolbarRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  toolChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  jsonInput: {
    borderWidth: 1,
    padding: 10,
    minHeight: 150,
    maxHeight: 260,
    textAlignVertical: 'top',
    fontSize: 12,
  },
  validateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
  },
  resultBox: {
    borderWidth: 1,
    padding: 12,
  },
  resultHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  errorItem: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 8,
  },
  repairCopyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
  },
  summaryGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  summaryCell: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 8,
    padding: 8,
    alignItems: 'center',
  },
  phaseTag: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  repairNotesBox: {
    borderWidth: 1,
    padding: 8,
  },
  importActivateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
});
