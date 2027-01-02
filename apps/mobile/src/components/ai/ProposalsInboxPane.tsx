import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  formatDistance,
  parseAndRepairPatchJson,
  parseAndRepairPlanJson,
  previewPlanPatch,
  type AiProposal,
} from '@openrunner/core';
import { useCoreApp, type StoredTrainingPlan } from '../../store/AppContext';
import { syncChatProposalStatus } from '../../services/aiChatStore';
import { estimatePlanStats } from './athleteContext';
import { PlanDiffCard } from './PlanDiffCard';

export interface ProposalsInboxPaneProps {
  onPlanApplied?: () => void;
  onOpenPlanBuilder?: () => void;
  onGoToChat?: () => void;
}

function getOriginTitle(origin: AiProposal['origin'], isZh: boolean): string {
  switch (origin) {
    case 'android_appfunction':
      return isZh ? 'Android Gemini 系统调用' : 'Android Gemini AppFunction';
    case 'ios_app_intent':
      return isZh ? 'iOS 系统快捷指令' : 'iOS App Intent';
    case 'manual_import':
      return isZh ? '外部导入' : 'External Import';
    case 'in_app_chat':
    default:
      return isZh ? 'AI 教练建议' : 'AI Coach Proposal';
  }
}

export function ProposalsInboxPane({
  onPlanApplied,
  onOpenPlanBuilder,
  onGoToChat,
}: ProposalsInboxPaneProps): React.ReactElement {
  const handleCreateNewPlan = onOpenPlanBuilder ?? onGoToChat;
  const {
    proposals,
    plans,
    activePlan,
    savePlan,
    resolveProposal,
    theme,
    unitSystem,
    locale,
    t,
  } = useCoreApp();
  const { colors, surface, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const blockRadius = isZine || isChrono ? 6 : 12;

  const [busyId, setBusyId] = useState<string | null>(null);
  const [userToggledResolved, setUserToggledResolved] = useState<boolean | null>(null);

  const pendingList = useMemo(
    () => proposals.filter((p) => p.status === 'pending'),
    [proposals],
  );
  const resolvedList = useMemo(
    () => proposals.filter((p) => p.status !== 'pending'),
    [proposals],
  );
  const autoExpandResolved = pendingList.length === 0 && resolvedList.length > 0;
  const isResolvedExpanded = userToggledResolved ?? autoExpandResolved;

  const handleApprovePatchProposal = async (
    proposal: AiProposal,
    targetPlan: StoredTrainingPlan,
    updatedPlan: StoredTrainingPlan['plan'],
  ): Promise<void> => {
    setBusyId(proposal.id);
    try {
      await savePlan(
        {
          ...targetPlan,
          plan: updatedPlan,
          rawSourceJson: JSON.stringify(updatedPlan, null, 2),
          updatedAt: new Date().toISOString(),
        },
        { setActive: true },
      );
      await resolveProposal(proposal.id, 'applied');
      syncChatProposalStatus(proposal.id, 'applied');
      onPlanApplied?.();
    } finally {
      setBusyId(null);
    }
  };

  const handleApprovePlanProposal = async (
    proposal: AiProposal,
    plan: StoredTrainingPlan['plan'],
  ): Promise<void> => {
    setBusyId(proposal.id);
    try {
      const nowIso = new Date().toISOString();
      await savePlan(
        {
          id: `plan-prop-${Date.now()}`,
          status: 'active',
          plan,
          rawSourceJson: JSON.stringify(plan, null, 2),
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        { setActive: true },
      );
      await resolveProposal(proposal.id, 'applied');
      syncChatProposalStatus(proposal.id, 'applied');
      onPlanApplied?.();
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (proposalId: string): Promise<void> => {
    setBusyId(proposalId);
    try {
      await resolveProposal(proposalId, 'rejected');
      syncChatProposalStatus(proposalId, 'rejected');
    } finally {
      setBusyId(null);
    }
  };

  const renderProposalCard = (proposal: AiProposal): React.ReactElement => {
    const originTitle = getOriginTitle(proposal.origin, isZh);
    const isPending = proposal.status === 'pending';

    if (proposal.proposalType === 'plan_patch') {
      const targetPlan =
        (proposal.targetPlanId
          ? plans.find((p) => p.id === proposal.targetPlanId)
          : undefined) ?? activePlan;
      const parsedPatch = parseAndRepairPatchJson(
        proposal.payloadJson,
        targetPlan ? { basePlan: targetPlan.plan, defaultPlanId: targetPlan.id } : undefined,
      );

      if (parsedPatch.ok && targetPlan) {
        const preview = previewPlanPatch(targetPlan.plan, parsedPatch.data);
        return (
          <PlanDiffCard
            key={proposal.id}
            patch={parsedPatch.data}
            diffs={preview.diffs}
            errors={preview.errors}
            title={proposal.summary}
            originLabel={originTitle}
            status={proposal.status}
            isApplying={busyId === proposal.id}
            onApply={
              isPending
                ? () => {
                    void handleApprovePatchProposal(
                      proposal,
                      targetPlan,
                      preview.updatedPlan,
                    );
                  }
                : undefined
            }
            onReject={
              isPending
                ? () => {
                    void handleReject(proposal.id);
                  }
                : undefined
            }
          />
        );
      }

      return (
        <View key={proposal.id} style={[surface.cardStyle, styles.card]}>
          <View style={styles.topRow}>
            <Text style={[styles.originText, { color: colors.accent }]}>
              {originTitle}
            </Text>
            <Text style={[styles.statusText, { color: colors.danger }]}>
              {isZh ? '错误' : 'ERROR'}
            </Text>
          </View>
          <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
            {proposal.summary}
          </Text>
          <Text style={[styles.subText, { color: colors.danger }]}>
            {!targetPlan
              ? isZh
                ? '未找到目标活跃训练计划。'
                : 'No active training plan found to apply this patch.'
              : isZh
                ? '该提案的调整内容无法通过校验。'
                : 'Proposal patch failed schema validation.'}
          </Text>
          {isPending ? (
            <Pressable
              onPress={() => {
                void handleReject(proposal.id);
              }}
              style={styles.dismissLink}
            >
              <Text style={[styles.dismissText, { color: colors.textMuted }]}>
                {t('common.reject')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      );
    }

    // Full Plan Proposal
    const parsedPlan = parseAndRepairPlanJson(proposal.payloadJson);
    if (parsedPlan.ok) {
      const stats = estimatePlanStats(parsedPlan.data);
      const statusText =
        proposal.status === 'applied'
          ? isZh
            ? '已生效'
            : 'APPLIED'
          : proposal.status === 'rejected'
            ? isZh
              ? '已忽略'
              : 'REJECTED'
            : isZh
              ? '待确认'
              : 'PENDING';
      const statusColor =
        proposal.status === 'applied'
          ? colors.success
          : proposal.status === 'rejected'
            ? colors.textMuted
            : colors.warning;

      return (
        <View key={proposal.id} style={[surface.cardStyle, styles.card]}>
          <View style={styles.topRow}>
            <Text style={[styles.originText, { color: colors.accent }]}>
              {originTitle}
            </Text>
            <Text style={[styles.statusText, { color: statusColor }]}>
              {statusText}
            </Text>
          </View>

          <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
            {parsedPlan.data.meta.title}
          </Text>

          <View
            style={[
              styles.metricsWell,
              { backgroundColor: colors.surfaceMuted, borderRadius: blockRadius },
            ]}
          >
            <View style={styles.metricRow}>
              <Text style={[styles.metricLabel, { color: colors.textSecondary }]}>
                {isZh ? '周期与课表' : 'Schedule'}
              </Text>
              <Text
                style={[
                  styles.metricVal,
                  {
                    color: colors.textPrimary,
                    fontFamily: surface.numericFontFamily,
                  },
                ]}
              >
                {stats.totalWeeks}w · {stats.totalWorkouts}{' '}
                {isZh ? '节' : 'runs'}
              </Text>
            </View>
            <View style={styles.metricRow}>
              <Text style={[styles.metricLabel, { color: colors.textSecondary }]}>
                {isZh ? '总跑量' : 'Volume'}
              </Text>
              <Text
                style={[
                  styles.metricVal,
                  {
                    color: colors.accent,
                    fontFamily: surface.numericFontFamily,
                  },
                ]}
              >
                {formatDistance(stats.totalDistanceMeters, unitSystem, 0)}
              </Text>
            </View>
          </View>

          {isPending ? (
            <View style={styles.ctaGroup}>
              <Pressable
                onPress={() => {
                  void handleApprovePlanProposal(proposal, parsedPlan.data);
                }}
                disabled={busyId === proposal.id}
                style={({ pressed }) => [
                  styles.approveBtn,
                  {
                    backgroundColor: pressed ? colors.accentPressed : colors.accent,
                    borderRadius: blockRadius,
                    borderWidth: isZine ? 1.5 : 0,
                    borderColor: '#0D0D0D',
                  },
                ]}
              >
                {busyId === proposal.id ? (
                  <ActivityIndicator size="small" color={colors.accentText} />
                ) : (
                  <Text style={[styles.approveBtnText, { color: colors.accentText }]}>
                    {isZh ? '确认并激活该训练计划' : 'Approve & Activate Plan'}
                  </Text>
                )}
              </Pressable>
              <Pressable
                onPress={() => {
                  void handleReject(proposal.id);
                }}
                disabled={busyId === proposal.id}
                hitSlop={6}
                style={styles.dismissLink}
              >
                <Text style={[styles.dismissText, { color: colors.textMuted }]}>
                  {isZh ? '忽略此提案' : 'Dismiss Proposal'}
                </Text>
              </Pressable>
            </View>
          ) : (
            <View
              style={[
                styles.resolvedBar,
                { backgroundColor: colors.surfaceMuted, borderRadius: blockRadius },
              ]}
            >
              <Text
                style={[
                  styles.resolvedText,
                  {
                    color:
                      proposal.status === 'applied'
                        ? colors.success
                        : colors.textMuted,
                  },
                ]}
              >
                {proposal.status === 'applied'
                  ? isZh
                    ? '✓ 已写入训练日历'
                    : '✓ Applied to Calendar'
                  : isZh
                    ? '已忽略该建议'
                    : 'Proposal Dismissed'}
              </Text>
            </View>
          )}
        </View>
      );
    }

    return (
      <View key={proposal.id} style={[surface.cardStyle, styles.card]}>
        <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
          {proposal.summary}
        </Text>
        <Text style={[styles.subText, { color: colors.danger }]}>
          {isZh ? '无法解析该计划提案。' : 'Unable to parse proposal plan.'}
        </Text>
      </View>
    );
  };

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.purposeBar}>
        <Ionicons name="shield-checkmark-outline" size={14} color={colors.textMuted} />
        <Text style={[styles.purposeText, { color: colors.textSecondary }]}>
          {isZh
            ? '统一审核与留档所有 AI 生成的新计划与课表微调'
            : 'Review & apply all AI-generated plans and schedule adjustments'}
        </Text>
      </View>

      {pendingList.length === 0 && resolvedList.length === 0 ? (
        <View style={[surface.cardStyle, styles.emptyCard]}>
          <View
            style={[
              styles.emptyIconWrap,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: isZine || isChrono ? 6 : 10,
              },
            ]}
          >
            <Ionicons name="sparkles-outline" size={20} color={colors.textSecondary} />
          </View>
          <Text style={[styles.cardTitle, { color: colors.textPrimary, textAlign: 'center' }]}>
            {t('coach.noPendingProposals')}
          </Text>
          <Text style={[styles.subText, { color: colors.textSecondary, textAlign: 'center' }]}>
            {isZh
              ? '前往「生成/导入」填入目标与周期参数，由 App 内 AI 或外部 AI 生成新计划。'
              : 'Head to Plan Builder to enter your goal parameters and generate a plan with in-app or external AI.'}
          </Text>
          {handleCreateNewPlan ? (
            <Pressable
              testID="proposals-empty-create-btn"
              onPress={handleCreateNewPlan}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '去生成新计划' : 'Create New Plan'}
              style={({ pressed }) => [
                styles.emptyPrimaryBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: isZine || isChrono ? 6 : 10,
                  borderWidth: isZine ? 1.5 : 0,
                  borderColor: '#0D0D0D',
                },
              ]}
            >
              <Ionicons name="add-circle-outline" size={15} color={colors.accentText} />
              <Text style={[styles.emptyPrimaryBtnText, { color: colors.accentText }]}>
                {isZh ? '去生成新计划' : 'Create New Plan'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : pendingList.length > 0 ? (
        pendingList.map((proposal) => renderProposalCard(proposal))
      ) : null}

      {resolvedList.length > 0 ? (
        <View style={styles.historySection}>
          <View style={styles.historyHeaderRow}>
            <Pressable
              onPress={() => setUserToggledResolved(!isResolvedExpanded)}
              style={[
                styles.historyBar,
                {
                  flex: 1,
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: blockRadius,
                },
              ]}
            >
              <Text style={[styles.historyLabel, { color: colors.textSecondary }]}>
                {isZh
                  ? `已处理提案 (${resolvedList.length})`
                  : `Resolved Proposals (${resolvedList.length})`}
              </Text>
              <Text style={[styles.historyToggle, { color: colors.textMuted }]}>
                {isResolvedExpanded ? '▾' : '▸'}
              </Text>
            </Pressable>
            {autoExpandResolved && handleCreateNewPlan ? (
              <Pressable
                testID="proposals-new-plan-btn"
                onPress={handleCreateNewPlan}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '生成新计划' : 'New Plan'}
                style={({ pressed }) => [
                  styles.newPlanLinkBtn,
                  {
                    backgroundColor: colors.accentSoft,
                    borderRadius: blockRadius,
                    opacity: pressed ? 0.72 : 1,
                  },
                ]}
              >
                <Text style={[styles.newPlanLinkText, { color: isZine ? colors.textPrimary : colors.accent }]}>
                  {isZh ? '+ 生成新计划' : '+ New Plan'}
                </Text>
              </Pressable>
            ) : null}
          </View>

          {isResolvedExpanded ? (
            <View style={styles.historyList}>
              {resolvedList.map((proposal) => renderProposalCard(proposal))}
            </View>
          ) : null}
        </View>
      ) : null}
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
    gap: 12,
  },
  purposeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  purposeText: {
    fontSize: 12,
    lineHeight: 16,
    flex: 1,
  },
  card: {
    padding: 14,
    gap: 10,
  },
  emptyCard: {
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
  emptyIconWrap: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  emptyPrimaryBtn: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  emptyPrimaryBtnText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: '700',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  originText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  statusText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  cardTitle: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '700',
  },
  subText: {
    fontSize: 12,
    lineHeight: 17,
  },
  metricsWell: {
    padding: 10,
    gap: 5,
  },
  metricRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  metricLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  metricVal: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  ctaGroup: {
    gap: 6,
  },
  approveBtn: {
    width: '100%',
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  approveBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  dismissLink: {
    alignSelf: 'center',
    paddingVertical: 2,
    paddingHorizontal: 8,
  },
  dismissText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  resolvedBar: {
    width: '100%',
    paddingVertical: 9,
    alignItems: 'center',
  },
  resolvedText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  historySection: {
    gap: 10,
  },
  historyHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  newPlanLinkBtn: {
    paddingHorizontal: 10,
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  newPlanLinkText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
  },
  historyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  historyLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
  },
  historyToggle: {
    fontSize: 12,
  },
  historyList: {
    gap: 12,
  },
});
