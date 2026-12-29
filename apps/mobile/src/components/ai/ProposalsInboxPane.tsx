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
import { useApp, type StoredTrainingPlan } from '../../store/AppContext';
import { getPhaseTypeToken } from '../../theme/tokens';
import { estimatePlanStats } from './athleteContext';
import { PlanDiffCard } from './PlanDiffCard';

export interface ProposalsInboxPaneProps {
  onPlanApplied?: () => void;
}

function getOriginMeta(
  origin: AiProposal['origin'],
  t: ReturnType<typeof useApp>['t'],
): { label: string; icon: keyof typeof Ionicons.glyphMap } {
  switch (origin) {
    case 'android_appfunction':
      return { label: t('coach.origin.android_appfunction'), icon: 'sparkles' };
    case 'ios_app_intent':
      return { label: t('coach.origin.ios_app_intent'), icon: 'phone-portrait-outline' };
    case 'manual_import':
      return { label: t('coach.origin.manual_import'), icon: 'code-slash-outline' };
    case 'in_app_chat':
    default:
      return { label: t('coach.origin.in_app_chat'), icon: 'chatbubble-ellipses-outline' };
  }
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function ProposalsInboxPane({
  onPlanApplied,
}: ProposalsInboxPaneProps): React.ReactElement {
  const {
    proposals,
    plans,
    activePlan,
    savePlan,
    resolveProposal,
    theme,
    themeMode,
    unitSystem,
    locale,
    t,
  } = useApp();
  const { colors, spacing, radius, typography } = theme;
  const isZh = locale === 'zh-CN';

  const [busyId, setBusyId] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);

  const pendingList = useMemo(
    () => proposals.filter((p) => p.status === 'pending'),
    [proposals],
  );
  const resolvedList = useMemo(
    () => proposals.filter((p) => p.status !== 'pending'),
    [proposals],
  );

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
      onPlanApplied?.();
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (proposalId: string): Promise<void> => {
    setBusyId(proposalId);
    try {
      await resolveProposal(proposalId, 'rejected');
    } finally {
      setBusyId(null);
    }
  };

  const renderProposalCard = (proposal: AiProposal): React.ReactElement => {
    const originMeta = getOriginMeta(proposal.origin, t);
    const isPending = proposal.status === 'pending';

    if (proposal.proposalType === 'plan_patch') {
      const parsedPatch = parseAndRepairPatchJson(proposal.payloadJson);
      const targetPlan =
        (proposal.targetPlanId
          ? plans.find((p) => p.id === proposal.targetPlanId)
          : undefined) ?? activePlan;

      if (parsedPatch.ok && targetPlan) {
        const preview = previewPlanPatch(targetPlan.plan, parsedPatch.data);
        return (
          <View key={proposal.id} style={{ gap: 6 }}>
            <View style={styles.proposalMetaRow}>
              <View style={styles.originRow}>
                <Ionicons name={originMeta.icon} size={14} color={colors.purple} />
                <Text style={[typography.captionStrong, { color: colors.purple, marginLeft: 5 }]}>
                  {originMeta.label}
                </Text>
              </View>
              <Text style={[typography.mono, { color: colors.textMuted, fontSize: 11 }]}>
                {formatTimestamp(proposal.createdAt)}
              </Text>
            </View>

            <PlanDiffCard
              patch={parsedPatch.data}
              diffs={preview.diffs}
              errors={preview.errors}
              title={proposal.summary}
              status={proposal.status}
              isApplying={busyId === proposal.id}
              applyLabel={isZh ? '批准并应用' : 'Approve & Apply'}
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
          </View>
        );
      }

      // Fallback error card if patch JSON invalid or no target plan exists
      return (
        <View
          key={proposal.id}
          style={[
            styles.fallbackCard,
            {
              backgroundColor: colors.surface,
              borderColor: colors.danger,
              borderRadius: radius.md,
              padding: spacing.md,
            },
          ]}
        >
          <Text style={[typography.h3, { color: colors.textPrimary }]}>{proposal.summary}</Text>
          <Text style={[typography.caption, { color: colors.danger, marginTop: 4 }]}>
            {!targetPlan
              ? isZh
                ? '未找到目标活跃训练计划。'
                : 'No active training plan found to apply this patch.'
              : isZh
                ? '该提案的补丁 JSON 无法通过校验。'
                : 'Proposal patch JSON failed schema validation.'}
          </Text>
          {isPending ? (
            <Pressable
              onPress={() => {
                void handleReject(proposal.id);
              }}
              style={[
                styles.smallRejectBtn,
                { borderColor: colors.borderStrong, borderRadius: radius.sm, marginTop: 10 },
              ]}
            >
              <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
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
      return (
        <View
          key={proposal.id}
          style={[
            styles.planCard,
            {
              backgroundColor: colors.surface,
              borderColor: proposal.status === 'applied' ? colors.emerald : colors.borderStrong,
              borderRadius: radius.md,
              padding: spacing.md,
            },
            theme.shadows.card,
          ]}
        >
          <View style={styles.proposalMetaRow}>
            <View style={styles.originRow}>
              <Ionicons name={originMeta.icon} size={14} color={colors.purple} />
              <Text style={[typography.captionStrong, { color: colors.purple, marginLeft: 5 }]}>
                {originMeta.label}
              </Text>
            </View>
            <Text style={[typography.mono, { color: colors.textMuted, fontSize: 11 }]}>
              {formatTimestamp(proposal.createdAt)}
            </Text>
          </View>

          <Text style={[typography.h3, { color: colors.textPrimary, marginTop: 8 }]}>
            {parsedPlan.data.meta.title}
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
            {proposal.summary}
          </Text>

          <View style={[styles.planStatsRow, { marginTop: spacing.sm }]}>
            <View
              style={[
                styles.statPill,
                { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
              ]}
            >
              <Text style={[typography.monoStrong, { color: colors.textPrimary, fontSize: 12 }]}>
                {stats.totalWeeks}w · {stats.totalWorkouts} {isZh ? '课表' : 'runs'}
              </Text>
            </View>
            <View
              style={[
                styles.statPill,
                { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
              ]}
            >
              <Text style={[typography.monoStrong, { color: colors.textPrimary, fontSize: 12 }]}>
                {formatDistance(stats.totalDistanceMeters, unitSystem, 0)}
              </Text>
            </View>
          </View>

          <View style={styles.phaseWrap}>
            {parsedPlan.data.phases.map((phase) => {
              const tok = getPhaseTypeToken(phase.type, themeMode);
              return (
                <View
                  key={phase.id}
                  style={[styles.phaseChip, { backgroundColor: tok.bg, borderColor: tok.border }]}
                >
                  <Text style={[typography.micro, { color: tok.fg }]}>
                    {phase.name} (W{phase.startWeek}–W{phase.endWeek})
                  </Text>
                </View>
              );
            })}
          </View>

          {isPending ? (
            <View style={[styles.actionRow, { marginTop: spacing.md }]}>
              <Pressable
                onPress={() => {
                  void handleReject(proposal.id);
                }}
                disabled={busyId === proposal.id}
                style={[
                  styles.rejectBtn,
                  { borderColor: colors.borderStrong, borderRadius: radius.sm },
                ]}
              >
                <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
                  {t('common.reject')}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void handleApprovePlanProposal(proposal, parsedPlan.data);
                }}
                disabled={busyId === proposal.id}
                style={({ pressed }) => [
                  styles.approveBtn,
                  {
                    backgroundColor: pressed ? colors.accentPressed : colors.emerald,
                    borderRadius: radius.sm,
                  },
                ]}
              >
                {busyId === proposal.id ? (
                  <ActivityIndicator size="small" color={colors.textInverse} />
                ) : (
                  <Ionicons name="checkmark-done" size={16} color={colors.textInverse} />
                )}
                <Text style={[typography.bodyStrong, { color: colors.textInverse, marginLeft: 6 }]}>
                  {isZh ? '批准并激活计划' : 'Approve & Apply'}
                </Text>
              </Pressable>
            </View>
          ) : (
            <View
              style={[
                styles.resolvedPill,
                {
                  backgroundColor:
                    proposal.status === 'applied' ? colors.emeraldSoft : colors.surfaceMuted,
                  borderColor:
                    proposal.status === 'applied' ? colors.emerald : colors.border,
                  borderRadius: radius.sm,
                  marginTop: spacing.md,
                },
              ]}
            >
              <Text
                style={[
                  typography.captionStrong,
                  {
                    color:
                      proposal.status === 'applied' ? colors.emerald : colors.textMuted,
                  },
                ]}
              >
                {proposal.status.toUpperCase()}
              </Text>
            </View>
          )}
        </View>
      );
    }

    return (
      <View
        key={proposal.id}
        style={[
          styles.fallbackCard,
          {
            backgroundColor: colors.surface,
            borderColor: colors.danger,
            borderRadius: radius.md,
            padding: spacing.md,
          },
        ]}
      >
        <Text style={[typography.h3, { color: colors.textPrimary }]}>{proposal.summary}</Text>
        <Text style={[typography.caption, { color: colors.danger, marginTop: 4 }]}>
          {isZh ? '无法解析该计划提案 JSON。' : 'Unable to parse proposal plan JSON.'}
        </Text>
      </View>
    );
  };

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: 48 }}
    >
      {/* Pending Section Header */}
      <View style={styles.headerBlock}>
        <Text style={[typography.h2, { color: colors.textPrimary }]}>
          {t('coach.pendingProposals', { count: pendingList.length })}
        </Text>
        <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 3 }]}>
          {isZh
            ? '来自 Android Gemini AppFunctions 或外部导入的训练计划变更会先进入此队列，确保安全审阅后再修改日历。'
            : 'Proposals from Android Gemini AppFunctions and external agents queue here for visual diff review before mutating your schedule.'}
        </Text>
      </View>

      {pendingList.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              borderRadius: radius.lg,
              padding: spacing.xxl,
            },
          ]}
        >
          <View style={[styles.emptyIcon, { backgroundColor: colors.emeraldSoft }]}>
            <Ionicons name="checkmark-done-outline" size={26} color={colors.emerald} />
          </View>
          <Text style={[typography.h3, { color: colors.textPrimary, marginTop: 12 }]}>
            {t('coach.noPendingProposals')}
          </Text>
          <Text
            style={[
              typography.caption,
              { color: colors.textSecondary, textAlign: 'center', marginTop: 6 },
            ]}
          >
            {isZh
              ? '你可以在「设置 → Android Gemini AppFunctions」中点击模拟调用按钮，立即体验端到端提案审批流。'
              : 'Try "Simulate Incoming Gemini AppFunction Call" in Settings → Android Gemini AppFunctions to test a live review workflow.'}
          </Text>
        </View>
      ) : (
        <View style={{ gap: spacing.lg }}>
          {pendingList.map((proposal) => renderProposalCard(proposal))}
        </View>
      )}

      {/* Resolved History */}
      {resolvedList.length > 0 ? (
        <View style={{ marginTop: spacing.sm }}>
          <Pressable
            onPress={() => setShowResolved((v) => !v)}
            style={[
              styles.historyHeader,
              {
                borderColor: colors.border,
                backgroundColor: colors.surfaceMuted,
                borderRadius: radius.sm,
              },
            ]}
          >
            <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
              {isZh
                ? `已处理的历史提案 (${resolvedList.length})`
                : `Resolved History (${resolvedList.length})`}
            </Text>
            <Ionicons
              name={showResolved ? 'chevron-up' : 'chevron-down'}
              size={16}
              color={colors.textSecondary}
            />
          </Pressable>

          {showResolved ? (
            <View style={{ marginTop: spacing.md, gap: spacing.md }}>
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
  headerBlock: {},
  proposalMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  originRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  emptyCard: {
    borderWidth: 1,
    alignItems: 'center',
  },
  emptyIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackCard: {
    borderWidth: 1,
  },
  smallRejectBtn: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  planCard: {
    borderWidth: 1,
  },
  planStatsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  statPill: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  phaseWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 10,
  },
  phaseChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  rejectBtn: {
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  approveBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
  },
  resolvedPill: {
    borderWidth: 1,
    paddingVertical: 7,
    alignItems: 'center',
  },
  historyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
});
