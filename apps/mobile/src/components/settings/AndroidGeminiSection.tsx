import React, { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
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

export function AndroidGeminiSection(): React.ReactElement {
  const {
    profile,
    activePlan,
    pendingProposals,
    updateProfile,
    saveProposal,
    savePlan,
    theme,
    locale,
    t,
  } = useApp();
  const { colors, surface, spacing, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';

  const [isSimulating, setIsSimulating] = useState(false);
  const [simFeedback, setSimFeedback] = useState<string | null>(null);

  const handleToggleDirectWrite = async (next: boolean): Promise<void> => {
    await updateProfile({ allowOsAiDirectWrite: next });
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
          : `Android Gemini called getAthleteProfileAndPRs() and detected elevated short-term fatigue. Proposing a 15% volume trim for Week ${targetWeek}${candidateAlt ? ` plus toggling "${candidateAlt.workout.primary.title}" to its alternate variant` : ''}.`,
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
            ? '由于已开启「允许 Gemini 直接生效」，该调整已直接应用至活跃训练计划并记入提案日志。'
            : 'Direct Apply is ON — Gemini patch was applied straight to your active plan and logged in Proposals.',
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
            ? '已模拟收到 Android Gemini AppFunction 提案！请前往「AI 教练 → 待审提案」查看 Diff 对比并审批。'
            : 'Queued a live pending proposal! Open AI Coach → Proposals to inspect the visual Diff and Approve/Reject.',
        );
      }
    } finally {
      setIsSimulating(false);
    }
  };

  const switchThumbColor =
    theme.mode === 'dark'
      ? profile.allowOsAiDirectWrite
        ? '#09090B'
        : '#E4E4E7'
      : '#FFFFFF';

  return (
    <View style={[surface.cardStyle, { padding: spacing.lg }]}>
      {/* Header */}
      <View style={styles.headerRow}>
        <View
          style={[
            styles.iconBox,
            { backgroundColor: colors.purpleSoft, borderRadius: surface.buttonRadius },
          ]}
        >
          <Ionicons name="sparkles" size={18} color={colors.purple} />
        </View>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={[typography.h2, { color: colors.textPrimary }]}>
            {t('settings.androidAppFunctionsTitle')}
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
            {t('settings.androidAppFunctionsDesc')}
          </Text>
        </View>
      </View>

      {/* Deep Link & WAL Metadata Pills */}
      <View style={[styles.metaBar, { marginTop: spacing.md }]}>
        <View
          style={[
            styles.metaPill,
            surface.subtleWellStyle,
            { borderRadius: surface.pillRadius },
          ]}
        >
          <Ionicons name="link-outline" size={13} color={colors.sky} />
          <Text style={[typography.mono, { color: colors.textSecondary, fontSize: 11, marginLeft: 5 }]}>
            openrunner://import
          </Text>
        </View>
        <View
          style={[
            styles.metaPill,
            surface.subtleWellStyle,
            { borderRadius: surface.pillRadius },
          ]}
        >
          <Ionicons name="server-outline" size={13} color={colors.emerald} />
          <Text style={[typography.mono, { color: colors.textSecondary, fontSize: 11, marginLeft: 5 }]}>
            SQLite WAL · {pendingProposals.length} pending
          </Text>
        </View>
      </View>

      {/* Direct Write Safety Toggle (clean hairline-separated row) */}
      <View
        style={[
          styles.toggleRow,
          {
            borderTopColor: colors.border,
            borderBottomColor: colors.border,
            marginTop: spacing.md,
          },
        ]}
      >
        <View style={{ flex: 1, marginRight: 12 }}>
          <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
            {isZh
              ? '允许 Gemini 跳过确认直接写入计划'
              : 'Allow Gemini Direct Apply without confirmation'}
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
            {t('settings.allowOsAiDirectWriteDesc')}
          </Text>
        </View>
        <Switch
          value={profile.allowOsAiDirectWrite}
          onValueChange={(val) => {
            void handleToggleDirectWrite(val);
          }}
          trackColor={{ false: colors.borderStrong, true: colors.amber }}
          thumbColor={switchThumbColor}
        />
      </View>

      {/* 6 Exposed androidx.appfunctions Tools inside ONE clean subtleWellStyle container */}
      <View style={{ marginTop: spacing.md }}>
        <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 8 }]}>
          {isZh
            ? '已暴露的 6 项 ANDROIDX.APPFUNCTIONS 工具'
            : 'EXPOSED ANDROIDX.APPFUNCTIONS TOOLS (6)'}
        </Text>
        <View style={[surface.subtleWellStyle, styles.catalogWell]}>
          {ANDROID_APPFUNCTIONS.map((fn, idx) => {
            const isRead = fn.mode === 'read';
            const badgeColor = isRead
              ? colors.sky
              : profile.allowOsAiDirectWrite
                ? isZine
                  ? colors.textPrimary
                  : colors.amber
                : colors.purple;
            const badgeBg = isRead
              ? colors.skySoft
              : profile.allowOsAiDirectWrite
                ? colors.amberSoft
                : colors.purpleSoft;
            const badgeLabel = isRead
              ? 'READ'
              : profile.allowOsAiDirectWrite
                ? 'DIRECT'
                : 'PROPOSAL';

            return (
              <View
                key={fn.name}
                style={[
                  styles.fnRow,
                  idx < ANDROID_APPFUNCTIONS.length - 1
                    ? {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: colors.border,
                      }
                    : null,
                ]}
              >
                <View style={styles.fnTop}>
                  <Text
                    style={[
                      typography.monoStrong,
                      { color: colors.textPrimary, fontSize: 12, flex: 1 },
                    ]}
                  >
                    {fn.name}()
                  </Text>
                  <View
                    style={[
                      styles.fnBadge,
                      { backgroundColor: badgeBg, borderRadius: surface.pillRadius },
                    ]}
                  >
                    <Text style={[typography.micro, { color: badgeColor, fontSize: 10 }]}>
                      {badgeLabel}
                    </Text>
                  </View>
                </View>
                <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 3 }]}>
                  {isZh ? fn.descZh : fn.descEn}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      {/* Interactive Simulator Button */}
      <Pressable
        onPress={() => {
          void handleSimulateGeminiCall();
        }}
        disabled={isSimulating}
        style={({ pressed }) => [
          styles.simBtn,
          {
            backgroundColor: pressed ? colors.accentPressed : colors.purple,
            borderRadius: surface.buttonRadius,
            marginTop: spacing.md,
          },
        ]}
      >
        {isSimulating ? (
          <ActivityIndicator size="small" color={colors.textInverse} />
        ) : (
          <Ionicons name="flash-outline" size={16} color={colors.textInverse} />
        )}
        <Text style={[typography.bodyStrong, { color: colors.textInverse, marginLeft: 8 }]}>
          {isZh
            ? '模拟接收 Gemini AppFunction 提案调用'
            : 'Simulate Incoming Gemini AppFunction Call'}
        </Text>
      </Pressable>

      {simFeedback ? (
        <View
          style={[
            styles.feedbackBanner,
            {
              backgroundColor: colors.emeraldSoft,
              borderRadius: surface.buttonRadius,
              marginTop: spacing.sm,
            },
          ]}
        >
          <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
          <Text style={[typography.captionStrong, { color: colors.emerald, marginLeft: 8, flex: 1 }]}>
            {simFeedback}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  iconBox: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  metaPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  catalogWell: {
    paddingHorizontal: 12,
  },
  fnRow: {
    paddingVertical: 10,
  },
  fnTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fnBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  simBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  feedbackBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
  },
});
