import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { OpenRunnerPatchV1, PatchOperation, PlanDiffItem } from '@openrunner/core';
import { useApp } from '../../store/AppContext';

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

function getOpBadgeStyle(
  op: PatchOperation['op'],
  colors: ReturnType<typeof useApp>['theme']['colors'],
): { label: string; fg: string; bg: string } {
  switch (op) {
    case 'swap_variant':
      return { label: 'PLAN A/B', fg: colors.sky, bg: colors.skySoft };
    case 'scale_week_volume':
      return { label: 'VOLUME', fg: colors.amber, bg: colors.amberSoft };
    case 'reschedule':
      return { label: 'RESCHEDULE', fg: colors.purple, bg: colors.purpleSoft };
    case 'replace_workout':
      return { label: 'REPLACE', fg: colors.accentText, bg: colors.accentSoft };
    case 'set_status':
      return { label: 'STATUS', fg: colors.danger, bg: colors.dangerSoft };
  }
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
  const { theme, locale, t } = useApp();
  const { colors, spacing, radius, typography } = theme;
  const isZh = locale === 'zh-CN';

  const statusMeta =
    status === 'applied'
      ? {
          icon: 'checkmark-circle' as const,
          label: isZh ? '已应用至计划' : 'Applied to Plan',
          color: colors.emerald,
          bg: colors.emeraldSoft,
        }
      : status === 'rejected'
        ? {
            icon: 'close-circle' as const,
            label: isZh ? '已拒绝' : 'Rejected',
            color: colors.textMuted,
            bg: colors.surfaceMuted,
          }
        : status === 'reverted'
          ? {
              icon: 'arrow-undo-circle' as const,
              label: isZh ? '已撤销' : 'Reverted',
              color: colors.amber,
              bg: colors.amberSoft,
            }
          : null;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: status === 'applied' ? colors.emerald : colors.borderStrong,
          borderRadius: radius.md,
          padding: spacing.md,
        },
        theme.shadows.card,
      ]}
    >
      {/* Header */}
      <View style={styles.headerRow}>
        <View style={styles.titleGroup}>
          <Ionicons name="git-compare-outline" size={16} color={colors.accent} />
          <Text style={[typography.h3, { color: colors.textPrimary, marginLeft: 6, flexShrink: 1 }]}>
            {title ?? t('coach.diffPreviewTitle')}
          </Text>
        </View>
        {originLabel ? (
          <View
            style={[
              styles.originPill,
              {
                backgroundColor: colors.purpleSoft,
                borderColor: colors.purple,
                borderRadius: radius.pill,
              },
            ]}
          >
            <Text style={[typography.micro, { color: colors.purple }]}>{originLabel}</Text>
          </View>
        ) : null}
      </View>

      {/* Rationale Callout */}
      {patch.rationale ? (
        <View
          style={[
            styles.rationaleBox,
            {
              backgroundColor: colors.surfaceMuted,
              borderLeftColor: colors.accent,
              borderRadius: radius.xs,
              marginTop: spacing.sm,
            },
          ]}
        >
          <Text style={[typography.label, { color: colors.accentText, marginBottom: 3 }]}>
            {t('coach.diffRationale')}
          </Text>
          <Text style={[typography.body, { color: colors.textPrimary }]}>{patch.rationale}</Text>
        </View>
      ) : null}

      {/* Diffs List */}
      <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
        {diffs.map((diff, idx) => {
          const badge = getOpBadgeStyle(diff.op, colors);
          return (
            <View
              key={`${diff.targetId}-${idx}`}
              style={[
                styles.diffItem,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: colors.border,
                  borderRadius: radius.sm,
                },
              ]}
            >
              <View style={styles.diffTopRow}>
                <View style={[styles.opBadge, { backgroundColor: badge.bg }]}>
                  <Text style={[typography.micro, { color: badge.fg }]}>{badge.label}</Text>
                </View>
                <Text
                  style={[typography.captionStrong, { color: colors.textPrimary, flex: 1, marginLeft: 8 }]}
                >
                  {diff.description}
                </Text>
              </View>

              <View style={styles.beforeAfterContainer}>
                <View
                  style={[
                    styles.stateBox,
                    {
                      backgroundColor: colors.dangerSoft,
                      borderColor: colors.border,
                      borderRadius: radius.xs,
                    },
                  ]}
                >
                  <Text style={[typography.micro, { color: colors.danger, marginBottom: 2 }]}>
                    {t('coach.diffBefore').toUpperCase()}
                  </Text>
                  <Text style={[typography.caption, { color: colors.textSecondary }]}>
                    {diff.beforeSummary}
                  </Text>
                </View>

                <Ionicons
                  name="arrow-forward"
                  size={15}
                  color={colors.textMuted}
                  style={{ marginHorizontal: 4 }}
                />

                <View
                  style={[
                    styles.stateBox,
                    {
                      backgroundColor: colors.emeraldSoft,
                      borderColor: colors.emerald,
                      borderRadius: radius.xs,
                    },
                  ]}
                >
                  <Text style={[typography.micro, { color: colors.emerald, marginBottom: 2 }]}>
                    {t('coach.diffAfter').toUpperCase()}
                  </Text>
                  <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
                    {diff.afterSummary}
                  </Text>
                </View>
              </View>
            </View>
          );
        })}

        {diffs.length === 0 ? (
          <View
            style={[
              styles.emptyBox,
              {
                backgroundColor: colors.surfaceMuted,
                borderColor: colors.border,
                borderRadius: radius.sm,
              },
            ]}
          >
            <Text style={[typography.caption, { color: colors.textSecondary }]}>
              {isZh
                ? '没有可匹配当前活跃计划的课表变更。'
                : 'No applicable changes matched workouts in the active plan.'}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Non-fatal patch preview errors/warnings */}
      {errors.length > 0 ? (
        <View
          style={[
            styles.warningBox,
            {
              backgroundColor: colors.amberSoft,
              borderColor: colors.amber,
              borderRadius: radius.sm,
              marginTop: spacing.sm,
            },
          ]}
        >
          <Ionicons name="warning-outline" size={15} color={colors.amber} />
          <View style={{ flex: 1, marginLeft: 8, gap: 2 }}>
            {errors.map((err, i) => (
              <Text key={i} style={[typography.caption, { color: colors.amber }]}>
                • {err}
              </Text>
            ))}
          </View>
        </View>
      ) : null}

      {/* Status Banner OR Action Buttons */}
      {statusMeta ? (
        <View
          style={[
            styles.statusBanner,
            {
              backgroundColor: statusMeta.bg,
              borderColor: statusMeta.color,
              borderRadius: radius.sm,
              marginTop: spacing.md,
            },
          ]}
        >
          <Ionicons name={statusMeta.icon} size={16} color={statusMeta.color} />
          <Text style={[typography.captionStrong, { color: statusMeta.color, marginLeft: 6 }]}>
            {statusMeta.label}
          </Text>
        </View>
      ) : onApply || onReject ? (
        <View style={[styles.actionsRow, { marginTop: spacing.md }]}>
          {onReject ? (
            <Pressable
              onPress={onReject}
              disabled={isApplying}
              style={({ pressed }) => [
                styles.rejectBtn,
                {
                  borderColor: colors.borderStrong,
                  backgroundColor: pressed ? colors.surfaceMuted : 'transparent',
                  borderRadius: radius.sm,
                  opacity: isApplying ? 0.5 : 1,
                },
              ]}
            >
              <Ionicons name="close" size={15} color={colors.textSecondary} />
              <Text style={[typography.captionStrong, { color: colors.textSecondary, marginLeft: 4 }]}>
                {t('common.reject')}
              </Text>
            </Pressable>
          ) : null}

          {onApply ? (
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
                        : colors.emerald,
                  borderRadius: radius.sm,
                  opacity: isApplying ? 0.8 : 1,
                },
              ]}
            >
              {isApplying ? (
                <ActivityIndicator size="small" color={colors.textInverse} />
              ) : (
                <Ionicons
                  name="checkmark-done"
                  size={16}
                  color={diffs.length === 0 ? colors.textMuted : colors.textInverse}
                />
              )}
              <Text
                style={[
                  typography.bodyStrong,
                  {
                    color: diffs.length === 0 ? colors.textMuted : colors.textInverse,
                    marginLeft: 6,
                  },
                ]}
              >
                {applyLabel ?? t('coach.applyPatch')}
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
    borderWidth: 1,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  titleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  originPill: {
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  rationaleBox: {
    borderLeftWidth: 3,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  diffItem: {
    borderWidth: 1,
    padding: 10,
    gap: 8,
  },
  diffTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  opBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  beforeAfterContainer: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  stateBox: {
    flex: 1,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  emptyBox: {
    borderWidth: 1,
    padding: 12,
    alignItems: 'center',
  },
  warningBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderWidth: 1,
    padding: 10,
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  rejectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  applyBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
});
