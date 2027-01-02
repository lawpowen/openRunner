import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { OpenRunnerPatchV1, PlanDiffItem } from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';

export interface PlanDiffCardProps {
  patch: OpenRunnerPatchV1;
  diffs: PlanDiffItem[];
  errors?: string[];
  title?: string;
  originLabel?: string;
  status?: 'pending' | 'applied' | 'rejected' | 'reverted';
  isApplying?: boolean;
  onApply?: () => void;
  onReject?: () => void;
  applyLabel?: string;
}

interface CompactDiffDisplay {
  label: string;
  before: string;
  after: string;
}

function formatCompactDiff(diff: PlanDiffItem, isZh: boolean): CompactDiffDisplay {
  if (diff.op === 'scale_week_volume') {
    const wkMatch = /week-(\d+)/i.exec(diff.targetId);
    const wkNum = wkMatch?.[1] ?? '';
    const label = wkNum
      ? isZh
        ? `第 ${wkNum} 周跑量`
        : `Week ${wkNum} Vol`
      : isZh
        ? '周跑量调整'
        : 'Weekly Vol';

    const beforeKm = /(\d+(?:\.\d+)?\s*km)/i.exec(diff.beforeSummary)?.[1];
    const afterKm = /(\d+(?:\.\d+)?\s*km)/i.exec(diff.afterSummary)?.[1];
    if (beforeKm && afterKm) {
      return { label, before: beforeKm, after: afterKm };
    }
    return { label, before: diff.beforeSummary, after: diff.afterSummary };
  }

  if (diff.op === 'swap_variant') {
    const quoted = /"([^"]+)"/.exec(diff.description)?.[1];
    const label = quoted ?? (isZh ? '课表方案' : 'Session');

    const beforePlan = /^(Plan\s+[AB])\b/i.exec(diff.beforeSummary)?.[1];
    const afterPlan = /^(Plan\s+[AB])\b/i.exec(diff.afterSummary)?.[1];
    if (beforePlan && afterPlan) {
      return { label, before: beforePlan, after: afterPlan };
    }
    return { label, before: diff.beforeSummary, after: diff.afterSummary };
  }

  if (diff.op === 'reschedule') {
    const quoted = /"([^"]+)"/.exec(diff.description)?.[1];
    const label = quoted ?? (isZh ? '调整日期' : 'Reschedule');
    const beforeDate = /(\d{4}-\d{2}-\d{2})/.exec(diff.beforeSummary)?.[1];
    const afterDate = /(\d{4}-\d{2}-\d{2})/.exec(diff.afterSummary)?.[1];
    if (beforeDate && afterDate) {
      return { label, before: beforeDate.slice(5), after: afterDate.slice(5) };
    }
    return { label, before: diff.beforeSummary, after: diff.afterSummary };
  }

  return {
    label: diff.description,
    before: diff.beforeSummary,
    after: diff.afterSummary,
  };
}

export function PlanDiffCard({
  patch,
  diffs,
  errors = [],
  title,
  originLabel,
  status = 'pending',
  isApplying = false,
  onApply,
  onReject,
  applyLabel,
}: PlanDiffCardProps): React.ReactElement {
  const { theme, locale, t } = useCoreApp();
  const { colors, surface, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';

  const blockRadius = isZine || isChrono ? 6 : 12;

  const statusText =
    status === 'applied'
      ? isZh
        ? '已生效'
        : 'APPLIED'
      : status === 'rejected'
        ? isZh
          ? '已忽略'
          : 'REJECTED'
        : status === 'reverted'
          ? isZh
            ? '已撤销'
            : 'REVERTED'
          : isZh
            ? '待确认'
            : 'PENDING';

  const statusColor =
    status === 'applied'
      ? colors.success
      : status === 'rejected'
        ? colors.textMuted
        : colors.warning;

  const headline =
    patch.rationale?.trim() || title?.trim() || t('coach.diffPreviewTitle');

  return (
    <View style={[surface.cardStyle, styles.card]}>
      {/* Top Row: Origin (accent uppercase) + Status */}
      <View style={styles.topRow}>
        <Text
          numberOfLines={1}
          style={[styles.originText, { color: colors.accent }]}
        >
          {originLabel ?? (isZh ? 'AI 课表调整建议' : 'AI Coach Proposal')}
        </Text>
        <Text style={[styles.statusText, { color: statusColor }]}>
          {statusText}
        </Text>
      </View>

      {/* Bold Rationale Statement */}
      <Text style={[styles.rationale, { color: colors.textPrimary }]}>
        {headline}
      </Text>

      {/* Single Recessed Diff Block */}
      <View
        style={[
          styles.diffBlock,
          {
            backgroundColor: colors.surfaceMuted,
            borderRadius: blockRadius,
          },
        ]}
      >
        {diffs.length > 0 ? (
          diffs.map((diff, idx) => {
            const compact = formatCompactDiff(diff, isZh);
            return (
              <View key={`${diff.targetId}-${idx}`} style={styles.diffRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.diffLabel, { color: colors.textSecondary }]}
                >
                  {compact.label}
                </Text>
                <Text
                  style={[
                    styles.diffValues,
                    {
                      color: colors.textPrimary,
                      fontFamily: surface.numericFontFamily,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.beforeVal,
                      { color: colors.textSecondary },
                    ]}
                  >
                    {compact.before}
                  </Text>
                  <Text style={{ color: colors.textMuted }}>{' → '}</Text>
                  <Text style={[styles.afterVal, { color: colors.accent }]}>
                    {compact.after}
                  </Text>
                </Text>
              </View>
            );
          })
        ) : (
          <Text style={[styles.emptyDiffText, { color: colors.textSecondary }]}>
            {isZh
              ? '没有可匹配当前活跃计划的课表变更。'
              : 'No applicable changes matched workouts in the active plan.'}
          </Text>
        )}
      </View>

      {/* Non-fatal warnings (if any) */}
      {errors.length > 0 ? (
        <View style={styles.warningsWrap}>
          {errors.map((err, idx) => (
            <Text key={idx} style={[styles.warningText, { color: colors.warning }]}>
              • {err}
            </Text>
          ))}
        </View>
      ) : null}

      {/* Action / Status Footer */}
      {status === 'applied' ? (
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
            {isZh ? '✓ 已写入训练日历' : '✓ Applied to Calendar'}
          </Text>
        </View>
      ) : status === 'rejected' || status === 'reverted' ? (
        <View
          style={[
            styles.appliedBar,
            {
              backgroundColor: colors.surfaceMuted,
              borderRadius: blockRadius,
            },
          ]}
        >
          <Text style={[styles.appliedText, { color: colors.textMuted }]}>
            {status === 'rejected'
              ? isZh
                ? '已忽略该建议'
                : 'Proposal Dismissed'
              : isZh
                ? '已撤销该变更'
                : 'Proposal Reverted'}
          </Text>
        </View>
      ) : onApply ? (
        <View style={styles.ctaGroup}>
          <Pressable
            onPress={onApply}
            disabled={isApplying || diffs.length === 0}
            style={({ pressed }) => [
              styles.applyBtn,
              {
                backgroundColor:
                  diffs.length === 0
                    ? colors.surfaceMuted
                    : pressed
                      ? colors.accentPressed
                      : colors.accent,
                borderRadius: blockRadius,
                borderWidth: isZine ? 1.5 : 0,
                borderColor: '#0D0D0D',
                opacity: isApplying ? 0.8 : 1,
              },
            ]}
          >
            {isApplying ? (
              <ActivityIndicator size="small" color={colors.accentText} />
            ) : (
              <Text
                style={[
                  styles.applyBtnText,
                  {
                    color:
                      diffs.length === 0 ? colors.textMuted : colors.accentText,
                  },
                ]}
              >
                {applyLabel ??
                  (isZh ? '确认并写入训练日历' : 'Approve & Apply Diff')}
              </Text>
            )}
          </Pressable>

          {onReject ? (
            <Pressable
              onPress={onReject}
              disabled={isApplying}
              hitSlop={6}
              style={({ pressed }) => [
                styles.dismissLink,
                { opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Text style={[styles.dismissText, { color: colors.textMuted }]}>
                {isZh ? '忽略此提案' : 'Dismiss Proposal'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 14,
    gap: 11,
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
    flexShrink: 1,
  },
  statusText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  rationale: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '700',
  },
  diffBlock: {
    padding: 10,
    gap: 6,
  },
  diffRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  diffLabel: {
    fontSize: 12,
    lineHeight: 16,
    flexShrink: 1,
  },
  diffValues: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  beforeVal: {
    textDecorationLine: 'line-through',
    opacity: 0.55,
  },
  afterVal: {
    fontWeight: '700',
  },
  emptyDiffText: {
    fontSize: 12,
    lineHeight: 16,
  },
  warningsWrap: {
    gap: 2,
  },
  warningText: {
    fontSize: 11,
    lineHeight: 15,
  },
  ctaGroup: {
    gap: 6,
  },
  applyBtn: {
    width: '100%',
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: {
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
  appliedBar: {
    width: '100%',
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appliedText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
});
