import React, { useMemo } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  formatDistance,
  formatDuration,
  type MacroOutline,
  type PlanPhase,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';

export interface MacroOutlineCardProps {
  outline: MacroOutline;
  onApproveAndExpand?: () => void;
  onReject?: () => void;
  isExpanding?: boolean;
  isExpanded?: boolean;
  hasActivePlan?: boolean;
}

export function MacroOutlineCard({
  outline,
  onApproveAndExpand,
  onReject,
  isExpanding = false,
  isExpanded = false,
  hasActivePlan = false,
}: MacroOutlineCardProps): React.ReactElement {
  const { theme, unitSystem, locale, t } = useCoreApp();
  const { colors, surface, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const blockRadius = isZine || isChrono ? 6 : 12;
  const hairlineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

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
    <View style={[surface.cardStyle, styles.card]}>
      {/* Top Row */}
      <View style={styles.topRow}>
        <Text style={[styles.eyebrow, { color: colors.accent }]}>
          {isZh
            ? '阶段 1/2 · 周期蓝图（未写入计划页）'
            : 'Stage 1/2 · Blueprint Draft (not saved yet)'}
        </Text>
        <Text
          style={[
            styles.metaRight,
            {
              color: colors.textSecondary,
              fontFamily: surface.numericFontFamily,
            },
          ]}
        >
          {outline.weekOutlines.length}w · {formatDistance(totalMeters, unitSystem, 0)}
        </Text>
      </View>

      {/* Plan Title & Goal */}
      <View>
        <Text style={[styles.title, { color: colors.textPrimary }]}>
          {outline.meta.title}
        </Text>
        {outline.meta.goalRace ? (
          <Text
            style={[
              styles.goalLine,
              {
                color: colors.textSecondary,
                fontFamily: surface.numericFontFamily,
              },
            ]}
          >
            {outline.meta.goalRace.name || t('plan.goalRace')}
            {outline.meta.goalRace.distanceMeters
              ? ` · ${formatDistance(outline.meta.goalRace.distanceMeters, unitSystem, 1)}`
              : ''}
            {outline.meta.goalRace.targetTimeSec
              ? ` · ${formatDuration(outline.meta.goalRace.targetTimeSec)}`
              : ''}
          </Text>
        ) : null}
      </View>

      {/* Weekly Progression Recessed Block */}
      <View
        style={[
          styles.weeksBlock,
          {
            backgroundColor: colors.surfaceMuted,
            borderRadius: blockRadius,
          },
        ]}
      >
        {outline.weekOutlines.map((wk, idx) => {
          const phase = phaseById.get(wk.phaseId);
          const token = colors.phases[phase?.type ?? 'build'];
          const targetPct = Math.max(
            10,
            Math.min(100, Math.round((wk.targetDistanceMeters / peakMeters) * 100)),
          );

          return (
            <View
              key={wk.weekNumber}
              style={[
                styles.weekRow,
                idx > 0
                  ? {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: hairlineColor,
                    }
                  : null,
              ]}
            >
              <View style={styles.weekTopLine}>
                <Text style={[styles.weekTitle, { color: colors.textPrimary }]}>
                  {t('common.week', { num: wk.weekNumber })}
                  {phase ? (
                    <Text style={{ color: colors.textSecondary, fontWeight: '500' }}>
                      {` · ${phase.name}`}
                    </Text>
                  ) : null}
                </Text>
                <Text
                  style={[
                    styles.weekVol,
                    {
                      color: colors.accent,
                      fontFamily: surface.numericFontFamily,
                    },
                  ]}
                >
                  {formatDistance(wk.targetDistanceMeters, unitSystem, 1)}
                  {wk.targetTss !== undefined ? ` · ${Math.round(wk.targetTss)} TSS` : ''}
                </Text>
              </View>

              <View style={[styles.barTrack, { backgroundColor: colors.border }]}>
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

              <Text
                numberOfLines={2}
                style={[styles.weekSummary, { color: colors.textSecondary }]}
              >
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
            styles.expandedBar,
            {
              backgroundColor: colors.surfaceMuted,
              borderRadius: blockRadius,
            },
          ]}
        >
          <Text style={[styles.expandedText, { color: colors.success }]}>
            {isZh ? '✓ 已展开每日结构化课表' : '✓ Stage 2 Workouts Expanded Below'}
          </Text>
        </View>
      ) : onApproveAndExpand ? (
        <View style={styles.ctaGroup}>
          <Pressable
            onPress={onApproveAndExpand}
            disabled={isExpanding}
            style={({ pressed }) => [
              styles.primaryBtn,
              {
                backgroundColor: pressed ? colors.accentPressed : colors.accent,
                borderRadius: blockRadius,
                borderWidth: isZine ? 1.5 : 0,
                borderColor: '#0D0D0D',
                opacity: isExpanding ? 0.85 : 1,
              },
            ]}
          >
            {isExpanding ? (
              <ActivityIndicator size="small" color={colors.accentText} />
            ) : (
              <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
                {hasActivePlan
                  ? isZh
                    ? '展开每日课表预览'
                    : 'Expand Daily Workouts'
                  : isZh
                    ? '展开每日课表并写入计划页'
                    : 'Expand & Save to Plan'}
              </Text>
            )}
          </Pressable>

          {onReject ? (
            <Pressable
              onPress={onReject}
              disabled={isExpanding}
              hitSlop={6}
              style={({ pressed }) => [
                styles.dismissLink,
                { opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Text style={[styles.dismissText, { color: colors.textMuted }]}>
                {t('common.reject')}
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
    gap: 10,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  eyebrow: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.4,
    flexShrink: 1,
  },
  metaRight: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  title: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '700',
  },
  goalLine: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  weeksBlock: {
    paddingHorizontal: 10,
  },
  weekRow: {
    paddingVertical: 8,
    gap: 5,
  },
  weekTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  weekTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    flexShrink: 1,
  },
  weekVol: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  barTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    borderRadius: 2,
  },
  weekSummary: {
    fontSize: 11,
    lineHeight: 15,
  },
  ctaGroup: {
    gap: 6,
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
  expandedBar: {
    width: '100%',
    paddingVertical: 9,
    alignItems: 'center',
  },
  expandedText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
});
