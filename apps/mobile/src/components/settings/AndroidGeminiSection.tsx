import React, { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  previewPlanPatch,
  type AiProposal,
  type OpenRunnerPatchV1,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { formatIsoDate } from '../../db/seedData';

interface AppFunctionSpec {
  name: string;
  mode: 'read' | 'write';
  descEn: string;
  descZh: string;
}

const ANDROID_APPFUNCTIONS: readonly AppFunctionSpec[] = [
  {
    name: 'getAthleteProfileAndPRs',
    mode: 'read',
    descEn: 'Reads 5K/10K/HM/FM PRs, VDOT pace zones & CTL/ATL/TSB form',
    descZh: '读取 5K/10K/半马/全马 PR、VDOT 配速带与 CTL/ATL/TSB 状态',
  },
  {
    name: 'getTodayWorkout',
    mode: 'read',
    descEn: "Returns today's structured steps, target paces & Plan A/B",
    descZh: '返回今日结构化课表步骤、目标配速及 A/B 方案',
  },
  {
    name: 'getWeekSchedule',
    mode: 'read',
    descEn: 'Inspects current/upcoming week schedule & mileage cap',
    descZh: '查询本周或下周课表安排、跑量上限及完成进度',
  },
  {
    name: 'getRecentActivities',
    mode: 'read',
    descEn: 'Exposes recent runs with distance, pace/GAP, HR & RPE',
    descZh: '提供近期跑步距离、配速/GAP、心率与主观疲劳度 RPE',
  },
  {
    name: 'importTrainingPlanJson',
    mode: 'write',
    descEn: 'Pushes a schema-validated OpenRunnerPlanV1 into openRunner',
    descZh: '推送通过 Schema 校验的 OpenRunnerPlanV1 新训练计划',
  },
  {
    name: 'applyPlanAdjustment',
    mode: 'write',
    descEn: 'Reschedules workouts, swaps Plan A/B, or scales weekly mileage',
    descZh: '微调课表日期、切换 A/B 方案或按比例缩放周跑量',
  },
];

export interface AndroidGeminiSectionProps {
  embedded?: boolean;
  hairlineColor?: string;
}

export function AndroidGeminiSection({
  embedded = true,
  hairlineColor: hairlineProp,
}: AndroidGeminiSectionProps): React.ReactElement {
  const {
    profile,
    activePlan,
    pendingProposals,
    updateProfile,
    saveProposal,
    savePlan,
    theme,
    locale,
  } = useApp();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const lineColor = hairlineProp ?? (isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border);

  const [expanded, setExpanded] = useState(false);
  const [isSimulating, setIsSimulating] = useState(false);
  const [simFeedback, setSimFeedback] = useState<string | null>(null);

  const handleToggleDirectWrite = async (): Promise<void> => {
    await updateProfile({ allowOsAiDirectWrite: !profile.allowOsAiDirectWrite });
  };

  const handleSimulateGeminiCall = async (): Promise<void> => {
    if (!activePlan) {
      setSimFeedback(
        isZh
          ? '请先激活一份训练计划后再模拟 Gemini 提案调用。'
          : 'Activate a training plan first to simulate a Gemini adjustment.',
      );
      return;
    }

    setIsSimulating(true);
    setSimFeedback(null);
    try {
      const todayIso = formatIsoDate(new Date());
      const allEntries = activePlan.plan.weeks.flatMap((w) =>
        w.workouts.map((wo) => ({ weekNumber: w.weekNumber, workout: wo })),
      );

      const candidateAlt =
        allEntries.find(
          (e) =>
            e.workout.status !== 'completed' &&
            e.workout.status !== 'skipped' &&
            Boolean(e.workout.alternative) &&
            (e.workout.date ?? '') >= todayIso,
        ) ??
        allEntries.find(
          (e) =>
            e.workout.status !== 'completed' && Boolean(e.workout.alternative),
        );

      const targetWeek =
        candidateAlt?.weekNumber ??
        activePlan.plan.weeks[Math.min(2, activePlan.plan.weeks.length - 1)]?.weekNumber ??
        1;

      const operations: OpenRunnerPatchV1['operations'] = [];
      if (candidateAlt) {
        const nextVariant = candidateAlt.workout.activeVariant === 'B' ? 'A' : 'B';
        operations.push({
          op: 'swap_variant',
          workoutId: candidateAlt.workout.id,
          variant: nextVariant,
        });
      }
      operations.push({
        op: 'scale_week_volume',
        weekNumber: targetWeek,
        scaleFactor: 0.85,
      });

      const patch: OpenRunnerPatchV1 = {
        schemaVersion: '1.0.0',
        planId: activePlan.id,
        rationale: isZh
          ? `Android Gemini 通过 getAthleteProfileAndPRs() 检测到近期负荷偏高，建议将第 ${targetWeek} 周跑量调整为 85%${candidateAlt ? `，并将「${candidateAlt.workout.primary.title}」切换为备选方案` : ''}。`
          : `Android Gemini called getAthleteProfileAndPRs() and detected elevated fatigue. Proposing -15% volume for Week ${targetWeek}${candidateAlt ? ` & swapping "${candidateAlt.workout.primary.title}" to alternate` : ''}.`,
        operations,
      };

      const nowIso = new Date().toISOString();
      const summaryText = candidateAlt
        ? isZh
          ? `Gemini 建议：切换「${candidateAlt.workout.primary.title}」并缩减第 ${targetWeek} 周跑量 15%`
          : `Gemini Proposal: Swap "${candidateAlt.workout.primary.title}" & trim Week ${targetWeek} by 15%`
        : isZh
          ? `Gemini 建议：第 ${targetWeek} 周疲劳保护减量 15%`
          : `Gemini Proposal: Fatigue-shield Week ${targetWeek} by -15%`;

      if (profile.allowOsAiDirectWrite) {
        const preview = previewPlanPatch(activePlan.plan, patch);
        await savePlan(
          {
            ...activePlan,
            plan: preview.updatedPlan,
            rawSourceJson: JSON.stringify(preview.updatedPlan, null, 2),
            updatedAt: nowIso,
          },
          { setActive: true },
        );
        const appliedProposal: AiProposal = {
          id: `proposal-gemini-sim-${Date.now()}`,
          origin: 'android_appfunction',
          proposalType: 'plan_patch',
          targetPlanId: activePlan.id,
          summary: summaryText,
          payloadJson: JSON.stringify(patch, null, 2),
          status: 'applied',
          createdAt: nowIso,
          resolvedAt: nowIso,
        };
        await saveProposal(appliedProposal);
        setSimFeedback(
          isZh
            ? '已直接生效至活跃训练计划并记入提案历史。'
            : 'Applied directly to active plan and logged in Inbox.',
        );
      } else {
        const pendingProposal: AiProposal = {
          id: `proposal-gemini-sim-${Date.now()}`,
          origin: 'android_appfunction',
          proposalType: 'plan_patch',
          targetPlanId: activePlan.id,
          summary: summaryText,
          payloadJson: JSON.stringify(patch, null, 2),
          status: 'pending',
          createdAt: nowIso,
        };
        await saveProposal(pendingProposal);
        setSimFeedback(
          isZh
            ? '已模拟接收 Gemini 提案！前往「教练 → 提案」即可审批 Diff。'
            : 'Queued live proposal! Open AI Coach → Inbox to review Diff.',
        );
      }
    } finally {
      setIsSimulating(false);
    }
  };

  const rightSummary = `6 Tools · ${
    profile.allowOsAiDirectWrite ? 'Direct' : 'Confirm'
  }`;

  const content = (
    <View>
      {/* Crisp 12px Hairline Trigger Row */}
      <Pressable
        onPress={() => setExpanded((v) => !v)}
        style={({ pressed }) => [
          styles.triggerRow,
          embedded
            ? {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: lineColor,
              }
            : null,
          { opacity: pressed ? 0.72 : 1 },
        ]}
      >
        <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
          {isZh ? 'Android Gemini 接入' : 'Gemini AppFunctions'}
        </Text>
        <Text
          style={[
            styles.rowValue,
            { color: expanded ? colors.accent : colors.textSecondary },
          ]}
        >
          {rightSummary} {expanded ? '▾' : '▸'}
        </Text>
      </Pressable>

      {/* Clean Minimal Expanded Drawer */}
      {expanded ? (
        <View
          style={[
            styles.drawer,
            {
              backgroundColor: colors.surfaceMuted,
              borderTopColor: lineColor,
            },
          ]}
        >
          {/* Metadata Line */}
          <Text
            style={[
              styles.metaLine,
              {
                color: colors.textMuted,
                fontFamily: typography.mono.fontFamily,
              },
            ]}
          >
            openrunner://import · SQLite WAL · {pendingProposals.length} pending
          </Text>

          {/* Direct Write Safety Toggle (typographic row, no chunky switch) */}
          <Pressable
            onPress={() => {
              void handleToggleDirectWrite();
            }}
            style={({ pressed }) => [
              styles.subToggleRow,
              {
                borderTopColor: lineColor,
                borderBottomColor: lineColor,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Text style={[styles.subLabel, { color: colors.textPrimary }]}>
              {isZh
                ? '允许跳过确认直接写入'
                : 'Direct Apply (skip confirm)'}
            </Text>
            <Text
              style={[
                styles.subValue,
                {
                  color: profile.allowOsAiDirectWrite
                    ? colors.warning
                    : colors.textMuted,
                },
              ]}
            >
              {profile.allowOsAiDirectWrite ? 'ON' : 'OFF'}
            </Text>
          </Pressable>

          {/* 6 Exposed androidx.appfunctions Tools */}
          <View style={styles.toolsList}>
            {ANDROID_APPFUNCTIONS.map((fn, idx) => {
              const isRead = fn.mode === 'read';
              const tagLabel = isRead
                ? 'READ'
                : profile.allowOsAiDirectWrite
                  ? 'DIRECT'
                  : 'PROPOSAL';
              const tagColor = isRead
                ? colors.textSecondary
                : profile.allowOsAiDirectWrite
                  ? colors.warning
                  : colors.accent;

              return (
                <View
                  key={fn.name}
                  style={[
                    styles.toolRow,
                    idx > 0
                      ? {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: lineColor,
                        }
                      : null,
                  ]}
                >
                  <View style={styles.toolTop}>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.toolName,
                        {
                          color: colors.textPrimary,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    >
                      {fn.name}()
                    </Text>
                    <Text style={[styles.toolTag, { color: tagColor }]}>
                      {tagLabel}
                    </Text>
                  </View>
                  <Text style={[styles.toolDesc, { color: colors.textSecondary }]}>
                    {isZh ? fn.descZh : fn.descEn}
                  </Text>
                </View>
              );
            })}
          </View>

          {/* Subtle Text-Style Simulate Action (NO giant loud purple button) */}
          <Pressable
            onPress={() => {
              void handleSimulateGeminiCall();
            }}
            disabled={isSimulating}
            style={({ pressed }) => [
              styles.simRow,
              {
                borderTopColor: lineColor,
                opacity: pressed || isSimulating ? 0.65 : 1,
              },
            ]}
          >
            <Text style={[styles.simLinkText, { color: colors.accent }]}>
              {isZh
                ? '模拟接收 Gemini AppFunction 提案 →'
                : 'Simulate Incoming Call →'}
            </Text>
            {isSimulating ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Text style={[styles.simHint, { color: colors.textMuted }]}>
                {isZh ? '生成测试 Diff' : 'Test Diff'}
              </Text>
            )}
          </Pressable>

          {simFeedback ? (
            <Text style={[styles.feedbackText, { color: colors.success }]}>
              ✓ {simFeedback}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );

  if (!embedded) {
    return (
      <View style={surface.cardStyle}>
        <View
          style={{
            borderRadius: Math.max(0, surface.cardRadius - surface.cardBorderWidth),
            overflow: 'hidden',
          }}
        >
          {content}
        </View>
      </View>
    );
  }

  return content;
}

const styles = StyleSheet.create({
  triggerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
  },
  rowLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  rowValue: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  drawer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
  },
  metaLine: {
    fontSize: 10,
    lineHeight: 14,
  },
  subToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  subLabel: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '500',
  },
  subValue: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  toolsList: {
    gap: 0,
  },
  toolRow: {
    paddingVertical: 6,
  },
  toolTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  toolName: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
    flex: 1,
  },
  toolTag: {
    fontSize: 9.5,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  toolDesc: {
    fontSize: 10.5,
    lineHeight: 14,
    marginTop: 1,
  },
  simRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 9,
    paddingBottom: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  simLinkText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  simHint: {
    fontSize: 10,
    lineHeight: 14,
  },
  feedbackText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
});
