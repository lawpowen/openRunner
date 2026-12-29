import React, { useMemo } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  formatDistance,
  formatDuration,
  type MacroOutline,
  type PlanPhase,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { getPhaseTypeToken } from '../../theme/tokens';

export interface MacroOutlineCardProps {
  outline: MacroOutline;
  onApproveAndExpand?: () => void;
  onReject?: () => void;
  isExpanding?: boolean;
  isExpanded?: boolean;
}

export function MacroOutlineCard({
  outline,
  onApproveAndExpand,
  onReject,
  isExpanding = false,
  isExpanded = false,
}: MacroOutlineCardProps): React.ReactElement {
  const { theme, themeMode, unitSystem, locale, t } = useApp();
  const { colors, spacing, radius, typography } = theme;
  const isZh = locale === 'zh-CN';

  const phaseById = useMemo(() => {
    const map = new Map<string, PlanPhase>();
    for (const p of outline.phases) {
      map.set(p.id, p);
    }
    return map;
  }, [outline.phases]);

  const peakMeters = useMemo(() => {
    let maxVal = 1;
    for (const w of outline.weekOutlines) {
      maxVal = Math.max(maxVal, w.targetDistanceMeters, w.maxDistanceMeters ?? 0);
    }
    return maxVal;
  }, [outline.weekOutlines]);

  const totalMeters = useMemo(
    () => outline.weekOutlines.reduce((sum, w) => sum + w.targetDistanceMeters, 0),
    [outline.weekOutlines],
  );

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: colors.borderStrong,
          borderRadius: radius.md,
          padding: spacing.md,
        },
        theme.shadows.card,
      ]}
    >
      {/* Header badge */}
      <View style={styles.headerRow}>
        <View
          style={[
            styles.stagePill,
            {
              backgroundColor: colors.skySoft,
              borderColor: colors.sky,
              borderRadius: radius.pill,
            },
          ]}
        >
          <Ionicons name="layers-outline" size={12} color={colors.sky} />
          <Text style={[typography.micro, { color: colors.sky, marginLeft: 4 }]}>
            {isZh ? '阶段 1 · 宏观周期蓝图' : 'STAGE 1 · MACRO BLUEPRINT'}
          </Text>
        </View>
        <Text style={[typography.mono, { color: colors.textSecondary, fontSize: 11 }]}>
          {outline.weekOutlines.length}w · {formatDistance(totalMeters, unitSystem, 0)}
        </Text>
      </View>

      {/* Plan Title & Meta */}
      <Text style={[typography.h3, { color: colors.textPrimary, marginTop: spacing.sm }]}>
        {outline.meta.title}
      </Text>
      {outline.meta.description ? (
        <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 4 }]}>
          {outline.meta.description}
        </Text>
      ) : null}

      {/* Goal Race Meta Row */}
      {outline.meta.goalRace ? (
        <View
          style={[
            styles.metaStrip,
            {
              backgroundColor: colors.surfaceMuted,
              borderColor: colors.border,
              borderRadius: radius.sm,
              marginTop: spacing.sm,
            },
          ]}
        >
          <Ionicons name="flag-outline" size={14} color={colors.accent} />
          <Text
            style={[typography.captionStrong, { color: colors.textPrimary, flex: 1, marginLeft: 6 }]}
            numberOfLines={1}
          >
            {outline.meta.goalRace.name || t('plan.goalRace')}
          </Text>
          {outline.meta.goalRace.distanceMeters ? (
            <Text style={[typography.mono, { color: colors.textSecondary, fontSize: 11 }]}>
              {formatDistance(outline.meta.goalRace.distanceMeters, unitSystem, 1)}
            </Text>
          ) : null}
          {outline.meta.goalRace.targetTimeSec ? (
            <Text style={[typography.monoStrong, { color: colors.accentText, fontSize: 11, marginLeft: 6 }]}>
              {formatDuration(outline.meta.goalRace.targetTimeSec)}
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* Periodization Phase Chips */}
      <View style={[styles.phaseChipsWrap, { marginTop: spacing.md }]}>
        {outline.phases.map((phase) => {
          const token = getPhaseTypeToken(phase.type, themeMode);
          const weekRange =
            phase.startWeek === phase.endWeek
              ? `W${phase.startWeek}`
              : `W${phase.startWeek}–W${phase.endWeek}`;
          return (
            <View
              key={phase.id}
              style={[
                styles.phaseChip,
                {
                  backgroundColor: token.bg,
                  borderColor: token.border,
                  borderRadius: radius.pill,
                },
              ]}
            >
              <View style={[styles.dot, { backgroundColor: token.solid }]} />
              <Text style={[typography.captionStrong, { color: token.fg }]}>
                {phase.name}
              </Text>
              <Text style={[typography.micro, { color: token.fg, opacity: 0.85, marginLeft: 4 }]}>
                {weekRange}
              </Text>
            </View>
          );
        })}
      </View>

      {/* Weekly Mileage Target Bars */}
      <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
        {outline.weekOutlines.map((wk) => {
          const phase = phaseById.get(wk.phaseId);
          const token = getPhaseTypeToken(phase?.type ?? 'build', themeMode);
          const targetPct = Math.max(8, Math.min(100, Math.round((wk.targetDistanceMeters / peakMeters) * 100)));
          const capPct = wk.maxDistanceMeters
            ? Math.max(targetPct, Math.min(100, Math.round((wk.maxDistanceMeters / peakMeters) * 100)))
            : targetPct;

          return (
            <View
              key={wk.weekNumber}
              style={[
                styles.weekRow,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderColor: colors.border,
                  borderRadius: radius.sm,
                },
              ]}
            >
              <View style={styles.weekTopLine}>
                <View style={styles.weekLabelGroup}>
                  <View style={[styles.dot, { backgroundColor: token.solid }]} />
                  <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
                    {t('common.week', { num: wk.weekNumber })}
                  </Text>
                  {phase ? (
                    <Text style={[typography.micro, { color: token.fg, marginLeft: 6 }]}>
                      {phase.type.toUpperCase()}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.weekMetricsGroup}>
                  <Text style={[typography.monoStrong, { color: colors.textPrimary, fontSize: 12 }]}>
                    {formatDistance(wk.targetDistanceMeters, unitSystem, 1)}
                  </Text>
                  {wk.maxDistanceMeters ? (
                    <Text style={[typography.mono, { color: colors.textMuted, fontSize: 11, marginLeft: 4 }]}>
                      / {formatDistance(wk.maxDistanceMeters, unitSystem, 0)}
                    </Text>
                  ) : null}
                  {wk.targetTss !== undefined ? (
                    <View
                      style={[
                        styles.tssBadge,
                        { backgroundColor: colors.surface, borderColor: colors.border },
                      ]}
                    >
                      <Text style={[typography.micro, { color: colors.textSecondary }]}>
                        {Math.round(wk.targetTss)} TSS
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>

              {/* Mileage Bar Track */}
              <View style={[styles.barTrack, { backgroundColor: colors.border }]}>
                {capPct > targetPct ? (
                  <View
                    style={[
                      styles.barCap,
                      {
                        width: `${capPct}%`,
                        backgroundColor: token.bg,
                        borderColor: token.border,
                      },
                    ]}
                  />
                ) : null}
                <View
                  style={[
                    styles.barFill,
                    {
                      width: `${targetPct}%`,
                      backgroundColor: token.solid,
                    },
                  ]}
                />
              </View>

              <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 4 }]}>
                {wk.keySessionsSummary}
              </Text>
            </View>
          );
        })}
      </View>

      {/* Action Footer */}
      {isExpanded ? (
        <View
          style={[
            styles.expandedBanner,
            {
              backgroundColor: colors.emeraldSoft,
              borderColor: colors.emerald,
              borderRadius: radius.sm,
              marginTop: spacing.md,
            },
          ]}
        >
          <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
          <Text style={[typography.captionStrong, { color: colors.emerald, marginLeft: 6 }]}>
            {isZh ? '已展开每日结构化课表（见下方）' : 'Stage 2 Weeks Expanded Below'}
          </Text>
        </View>
      ) : onApproveAndExpand ? (
        <View style={[styles.actionsRow, { marginTop: spacing.md }]}>
          {onReject ? (
            <Pressable
              onPress={onReject}
              disabled={isExpanding}
              style={({ pressed }) => [
                styles.secondaryBtn,
                {
                  borderColor: colors.borderStrong,
                  backgroundColor: pressed ? colors.surfaceMuted : 'transparent',
                  borderRadius: radius.sm,
                  opacity: isExpanding ? 0.5 : 1,
                },
              ]}
            >
              <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
                {t('common.reject')}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={onApproveAndExpand}
            disabled={isExpanding}
            style={({ pressed }) => [
              styles.primaryBtn,
              {
                backgroundColor: pressed ? colors.accentPressed : colors.accent,
                borderRadius: radius.sm,
                opacity: isExpanding ? 0.85 : 1,
              },
            ]}
          >
            {isExpanding ? (
              <ActivityIndicator size="small" color={colors.textInverse} />
            ) : (
              <Ionicons name="sparkles" size={15} color={colors.textInverse} />
            )}
            <Text style={[typography.bodyStrong, { color: colors.textInverse, marginLeft: 6 }]}>
              {isExpanding
                ? isZh
                  ? '正在展开结构化课表...'
                  : 'Expanding Weeks...'
                : t('coach.approveAndExpand')}
            </Text>
          </Pressable>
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
  stagePill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  metaStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  phaseChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  phaseChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    marginRight: 6,
  },
  weekRow: {
    borderWidth: 1,
    padding: 10,
  },
  weekTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 6,
  },
  weekLabelGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
  },
  weekMetricsGroup: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  tssBadge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginLeft: 6,
  },
  barTrack: {
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
    position: 'relative',
  },
  barCap: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: 4,
    borderRightWidth: 1,
  },
  barFill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: 4,
  },
  expandedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  secondaryBtn: {
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
});
