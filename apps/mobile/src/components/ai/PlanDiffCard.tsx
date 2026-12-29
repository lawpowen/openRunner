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
  isZine: boolean,
): { label: string; fg: string; bg: string } {
  switch (op) {
    case 'swap_variant':
      return { label: 'PLAN A/B', fg: colors.sky, bg: colors.skySoft };
    case 'scale_week_volume':
      return {
        label: 'VOLUME',
        fg: isZine ? colors.textPrimary : colors.amber,
        bg: colors.amberSoft,
      };
    case 'reschedule':
      return { label: 'RESCHEDULE', fg: colors.purple, bg: colors.purpleSoft };
    case 'replace_workout':
      return {
        label: 'REPLACE',
        fg: isZine ? colors.textPrimary : colors.accent,
        bg: colors.accentSoft,
      };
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
  const { colors, surface, spacing, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const amberSoftFg = isZine ? colors.textPrimary : colors.amber;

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
              color: amberSoftFg,
              bg: colors.amberSoft,
            }
          : null;

  return (
    <View style={[surface.cardStyle, { padding: spacing.md }]}>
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
                borderRadius: surface.pillRadius,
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
              borderLeftColor: colors.accent,
              marginTop: spacing.sm,
            },
          ]}
        >
          <Text style={[typography.label, { color: colors.textSecondary, marginBottom: 3 }]}>
            {t('coach.diffRationale')}
          </Text>
          <Text style={[typography.body, { color: colors.textPrimary }]}>{patch.rationale}</Text>
        </View>
      ) : null}

      {/* Unified Before -> After Diff Block inside a SINGLE subtleWellStyle */}
      <View style={[surface.subtleWellStyle, styles.diffWell, { marginTop: spacing.md }]}>
        {diffs.length > 0 ? (
          diffs.map((diff, idx) => {
            const badge = getOpBadgeStyle(diff.op, colors, isZine);
            return (
              <View
                key={`${diff.targetId}-${idx}`}
                style={[
                  styles.diffRow,
                  idx < diffs.length - 1
                    ? {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: colors.border,
                      }
                    : null,
                ]}
              >
                <View style={styles.diffTopRow}>
                  <View
                    style={[
                      styles.opBadge,
                      { backgroundColor: badge.bg, borderRadius: surface.pillRadius },
                    ]}
                  >
                    <Text style={[typography.micro, { color: badge.fg, fontSize: 9 }]}>
                      {badge.label}
                    </Text>
                  </View>
                  <Text
                    style={[
                      typography.captionStrong,
                      { color: colors.textPrimary, flex: 1, marginLeft: 8 },
                    ]}
                  >
                    {diff.description}
                  </Text>
                </View>

                {/* Crisp Monospace Before -> After lines */}
                <View style={styles.diffLinesWrap}>
                  <View
                    style={[
                      styles.diffLine,
                      {
                        backgroundColor: colors.dangerSoft,
                        borderRadius: Math.max(4, surface.buttonRadius - 4),
                      },
                    ]}
                  >
                    <Text style={[typography.monoStrong, { color: colors.danger, fontSize: 11, width: 52 }]}>
                      − {t('coach.diffBefore')}
                    </Text>
                    <Text
                      style={[
                        typography.mono,
                        { color: colors.textSecondary, fontSize: 11.5, flex: 1 },
                      ]}
                    >
                      {diff.beforeSummary}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.diffLine,
                      {
                        backgroundColor: colors.emeraldSoft,
                        borderRadius: Math.max(4, surface.buttonRadius - 4),
                      },
                    ]}
                  >
                    <Text style={[typography.monoStrong, { color: colors.emerald, fontSize: 11, width: 52 }]}>
                      + {t('coach.diffAfter')}
                    </Text>
                    <Text
                      style={[
                        typography.monoStrong,
                        { color: colors.textPrimary, fontSize: 11.5, flex: 1 },
                      ]}
                    >
                      {diff.afterSummary}
                    </Text>
                  </View>
                </View>
              </View>
            );
          })
        ) : (
          <View style={styles.emptyBox}>
            <Text style={[typography.caption, { color: colors.textSecondary }]}>
              {isZh
                ? '没有可匹配当前活跃计划的课表变更。'
                : 'No applicable changes matched workouts in the active plan.'}
            </Text>
          </View>
        )}
      </View>

      {/* Non-fatal patch preview errors/warnings */}
      {errors.length > 0 ? (
        <View
          style={[
            styles.warningBox,
            {
              backgroundColor: colors.amberSoft,
              borderRadius: surface.buttonRadius,
              marginTop: spacing.sm,
            },
          ]}
        >
          <Ionicons name="warning-outline" size={15} color={amberSoftFg} />
          <View style={{ flex: 1, marginLeft: 8, gap: 2 }}>
            {errors.map((err, i) => (
              <Text key={i} style={[typography.caption, { color: amberSoftFg }]}>
                • {err}
              </Text>
            ))}
          </View>
        </View>
      ) : null}

      {/* Status Banner OR Clean Primary/Secondary Action Buttons */}
      {statusMeta ? (
        <View
          style={[
            styles.statusBanner,
            {
              backgroundColor: statusMeta.bg,
              borderRadius: surface.buttonRadius,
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
                surface.subtleWellStyle,
                {
                  borderRadius: surface.buttonRadius,
                  opacity: isApplying ? 0.5 : pressed ? 0.72 : 1,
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
                        : colors.accent,
                  borderRadius: surface.buttonRadius,
                  opacity: isApplying ? 0.8 : 1,
                },
              ]}
            >
              {isApplying ? (
                <ActivityIndicator size="small" color={colors.accentText} />
              ) : (
                <Ionicons
                  name="checkmark-done"
                  size={16}
                  color={diffs.length === 0 ? colors.textMuted : colors.accentText}
                />
              )}
              <Text
                style={[
                  typography.bodyStrong,
                  {
                    color: diffs.length === 0 ? colors.textMuted : colors.accentText,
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
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  rationaleBox: {
    borderLeftWidth: 2,
    paddingLeft: 10,
    paddingVertical: 2,
  },
  diffWell: {
    paddingHorizontal: 12,
  },
  diffRow: {
    paddingVertical: 10,
    gap: 8,
  },
  diffTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  opBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  diffLinesWrap: {
    gap: 4,
  },
  diffLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 5,
    gap: 6,
  },
  emptyBox: {
    paddingVertical: 14,
    alignItems: 'center',
  },
  warningBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: 10,
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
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
