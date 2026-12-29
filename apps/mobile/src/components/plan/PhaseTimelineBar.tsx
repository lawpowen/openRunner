import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { OpenRunnerPlanV1, PlanPhase, PlanWeek, WeeklyTrainingSummary } from '@openrunner/core';
import { formatDistance, formatDuration } from '@openrunner/core';
import { useApp, useTheme, type StoredTrainingPlan } from '../../store/AppContext';
import {
  daysBetweenIso,
  formatCompactDistance,
  formatShortDate,
  getPhaseTypeLabel,
  getTodayIso,
  getWeekDateRange,
  pl,
} from './planHelpers';

export interface PhaseTimelineBarProps {
  plans: StoredTrainingPlan[];
  activePlan: StoredTrainingPlan;
  selectedWeekNumber: number;
  selectedWeek: PlanWeek;
  weeklySummary: WeeklyTrainingSummary;
  scheduledExpandedDistanceMeters: number;
  scheduledExpandedTss: number;
  onSelectPlan: (planId: string) => void;
  onSelectWeek: (weekNumber: number) => void;
}

export function PhaseTimelineBar({
  plans,
  activePlan,
  selectedWeekNumber,
  selectedWeek,
  weeklySummary,
  scheduledExpandedDistanceMeters,
  scheduledExpandedTss,
  onSelectPlan,
  onSelectWeek,
}: PhaseTimelineBarProps): React.ReactElement {
  const { unitSystem, locale, t } = useApp();
  const { theme } = useTheme();
  const plan: OpenRunnerPlanV1 = activePlan.plan;
  const todayIso = getTodayIso();

  const phaseById = new Map<string, PlanPhase>();
  for (const p of plan.phases) {
    phaseById.set(p.id, p);
  }
  const activePhase = phaseById.get(selectedWeek.phaseId) ?? plan.phases[0];

  const goalRace = plan.meta.goalRace;
  const daysToRace = goalRace?.date ? daysBetweenIso(todayIso, goalRace.date) : null;

  // Volume progress math: normalize track scale against max(maxDistanceMeters, plannedDistance, actualDistance)
  const plannedDistance =
    weeklySummary.plannedDistanceMeters > 0
      ? weeklySummary.plannedDistanceMeters
      : scheduledExpandedDistanceMeters;
  const actualDistance = weeklySummary.actualDistanceMeters;
  const maxCap = weeklySummary.maxDistanceMeters;
  const scaleCeiling = Math.max(
    plannedDistance,
    actualDistance,
    maxCap ?? 0,
    1000,
  );

  const actualPct = Math.min(100, (actualDistance / scaleCeiling) * 100);
  const plannedPct = Math.min(100, (plannedDistance / scaleCeiling) * 100);
  const capPct = maxCap !== undefined ? Math.min(100, (maxCap / scaleCeiling) * 100) : null;
  const exceedsCap = weeklySummary.exceedsVolumeCap;

  const effectivePlannedTss =
    weeklySummary.plannedTss > 0 ? weeklySummary.plannedTss : scheduledExpandedTss;
  const actualTss = Math.round(weeklySummary.actualLoad);
  const plannedTssRounded = Math.round(effectivePlannedTss);

  const { startIso: weekStartIso, endIso: weekEndIso } = getWeekDateRange(
    plan.meta.startDate,
    selectedWeek,
  );

  const handlePhaseTap = (phase: PlanPhase) => {
    const firstWeekInPhase = plan.weeks.find(
      (w) => w.phaseId === phase.id || (w.weekNumber >= phase.startWeek && w.weekNumber <= phase.endWeek),
    );
    if (firstWeekInPhase) {
      onSelectWeek(firstWeekInPhase.weekNumber);
    }
  };

  return (
    <View
      style={[
        styles.card,
        theme.shadows.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          borderRadius: theme.radius.lg,
        },
      ]}
    >
      {/* Multi-plan switcher strip if user has imported multiple plans */}
      {plans.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.planSwitcherRow}
        >
          {plans.map((p) => {
            const isCurrent = p.id === activePlan.id;
            return (
              <Pressable
                key={p.id}
                onPress={() => onSelectPlan(p.id)}
                style={[
                  styles.planSwitchChip,
                  {
                    backgroundColor: isCurrent
                      ? theme.colors.accentSoft
                      : theme.colors.surfaceMuted,
                    borderColor: isCurrent ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <View
                  style={[
                    styles.planSwitchDot,
                    {
                      backgroundColor: isCurrent ? theme.colors.accent : theme.colors.textMuted,
                    },
                  ]}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    theme.typography.captionStrong,
                    {
                      color: isCurrent ? theme.colors.accentText : theme.colors.textSecondary,
                      maxWidth: 180,
                    },
                  ]}
                >
                  {p.plan.meta.title}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {/* Plan Title & Goal Race Badge */}
      <View style={styles.planHeaderBlock}>
        <Text
          style={[
            theme.typography.h2,
            { color: theme.colors.textPrimary },
          ]}
        >
          {plan.meta.title}
        </Text>

        {goalRace && (goalRace.name || goalRace.date || goalRace.targetTimeSec) && (
          <View
            style={[
              styles.goalRaceBadge,
              {
                backgroundColor: theme.colors.accentSoft,
                borderColor: theme.colors.accentBorder,
                borderRadius: theme.radius.sm,
              },
            ]}
          >
            <View style={styles.goalRaceLeft}>
              <Ionicons name="trophy" size={14} color={theme.colors.accent} />
              <Text
                numberOfLines={1}
                style={[
                  theme.typography.captionStrong,
                  { color: theme.colors.textPrimary, flexShrink: 1 },
                ]}
              >
                {goalRace.name ?? t('plan.goalRace')}
              </Text>
              {goalRace.targetTimeSec !== undefined && (
                <Text
                  style={[
                    theme.typography.monoStrong,
                    { color: theme.colors.accentText, fontSize: 12 },
                  ]}
                >
                  {formatDuration(goalRace.targetTimeSec)}
                </Text>
              )}
            </View>

            <View style={styles.goalRaceRight}>
              {daysToRace !== null && daysToRace >= 0 ? (
                <Text
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.accentText },
                  ]}
                >
                  {daysToRace === 0
                    ? t('workoutType.race')
                    : t('plan.daysToRace', { days: daysToRace })}
                </Text>
              ) : goalRace.date ? (
                <Text
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  {formatShortDate(goalRace.date, locale)}
                </Text>
              ) : null}
            </View>
          </View>
        )}
      </View>

      {/* Periodization Phase Pills */}
      {plan.phases.length > 0 && (
        <View style={styles.sectionBlock}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.phaseRow}
          >
            {plan.phases.map((phase) => {
              const token = theme.colors.phases[phase.type];
              const isSelected = activePhase?.id === phase.id;
              return (
                <Pressable
                  key={phase.id}
                  onPress={() => handlePhaseTap(phase)}
                  style={({ pressed }) => [
                    styles.phasePill,
                    {
                      backgroundColor: isSelected ? token.solid : token.bg,
                      borderColor: isSelected ? token.solid : token.border,
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      theme.typography.captionStrong,
                      {
                        color: isSelected ? '#FFFFFF' : token.fg,
                      },
                    ]}
                  >
                    {getPhaseTypeLabel(phase.type, t)}
                  </Text>
                  <Text
                    style={[
                      theme.typography.micro,
                      {
                        color: isSelected ? 'rgba(255,255,255,0.85)' : token.fg,
                      },
                    ]}
                  >
                    {phase.startWeek === phase.endWeek
                      ? `W${phase.startWeek}`
                      : `W${phase.startWeek}–${phase.endWeek}`}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {activePhase?.focus ? (
            <Text
              numberOfLines={2}
              style={[
                theme.typography.caption,
                { color: theme.colors.textSecondary },
              ]}
            >
              <Text
                style={{
                  color: theme.colors.phases[activePhase.type].fg,
                  fontWeight: '700',
                }}
              >
                {activePhase.name}:{' '}
              </Text>
              {activePhase.focus}
            </Text>
          ) : null}
        </View>
      )}

      {/* Week Selector Pills */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.weekRow}
      >
        {plan.weeks.map((week) => {
          const isSelected = week.weekNumber === selectedWeekNumber;
          const phase = phaseById.get(week.phaseId);
          const phaseColor = phase ? theme.colors.phases[phase.type] : theme.colors.phases.base;
          const range = getWeekDateRange(plan.meta.startDate, week);
          const isCurrentWeek = todayIso >= range.startIso && todayIso <= range.endIso;
          const runWorkouts = week.workouts.filter((w) => w.type !== 'rest');
          const allDone =
            runWorkouts.length > 0 &&
            runWorkouts.every((w) => w.status === 'completed' || Boolean(w.linkedActivityId));

          return (
            <Pressable
              key={week.weekNumber}
              onPress={() => onSelectWeek(week.weekNumber)}
              style={({ pressed }) => [
                styles.weekPill,
                {
                  backgroundColor: isSelected
                    ? theme.colors.surfaceElevated
                    : theme.colors.surfaceMuted,
                  borderColor: isSelected ? phaseColor.solid : theme.colors.border,
                  borderWidth: isSelected ? 1.5 : 1,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <View style={styles.weekPillTop}>
                <View
                  style={[
                    styles.weekPhaseDot,
                    { backgroundColor: phaseColor.solid },
                  ]}
                />
                <Text
                  style={[
                    theme.typography.monoStrong,
                    {
                      color: isSelected
                        ? theme.colors.textPrimary
                        : theme.colors.textSecondary,
                      fontSize: 13,
                    },
                  ]}
                >
                  W{week.weekNumber}
                </Text>
                {allDone ? (
                  <Ionicons name="checkmark-circle" size={12} color={theme.colors.emerald} />
                ) : isCurrentWeek ? (
                  <View
                    style={[
                      styles.nowDot,
                      { backgroundColor: theme.colors.accent },
                    ]}
                  />
                ) : null}
              </View>
              <Text
                style={[
                  theme.typography.micro,
                  {
                    color: isSelected ? theme.colors.textSecondary : theme.colors.textMuted,
                    fontVariant: ['tabular-nums'],
                  },
                ]}
              >
                {week.targetDistanceMeters
                  ? formatCompactDistance(week.targetDistanceMeters, unitSystem)
                  : `${runWorkouts.length}d`}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Weekly Volume & TSS Telemetry Panel */}
      <View
        style={[
          styles.telemetryBox,
          {
            backgroundColor: theme.colors.surfaceMuted,
            borderColor: theme.colors.border,
            borderRadius: theme.radius.md,
          },
        ]}
      >
        <View style={styles.telemetryHeader}>
          <View style={styles.telemetryTitleRow}>
            <Text style={[theme.typography.label, { color: theme.colors.textSecondary }]}>
              {t('common.week', { num: selectedWeek.weekNumber })} · {t('plan.weeklyVolume')}
            </Text>
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
              {formatShortDate(weekStartIso, locale)} – {formatShortDate(weekEndIso, locale)}
            </Text>
          </View>

          {exceedsCap ? (
            <View
              style={[
                styles.capAlertBadge,
                { backgroundColor: theme.colors.dangerSoft, borderColor: theme.colors.danger },
              ]}
            >
              <Ionicons name="warning" size={11} color={theme.colors.danger} />
              <Text style={[theme.typography.micro, { color: theme.colors.danger }]}>
                {t('plan.capExceeded')}
              </Text>
            </View>
          ) : maxCap !== undefined ? (
            <View
              style={[
                styles.capBadge,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
            >
              <Text
                style={[
                  theme.typography.micro,
                  { color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] },
                ]}
              >
                {t('plan.weeklyCap', { cap: formatCompactDistance(maxCap, unitSystem) })}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Numeric Volume & TSS KPI Row */}
        <View style={styles.kpiRow}>
          <View style={styles.kpiBlock}>
            <View style={styles.kpiValueLine}>
              <Text
                style={[
                  theme.typography.hudSubMetric,
                  {
                    color: exceedsCap ? theme.colors.danger : theme.colors.textPrimary,
                  },
                ]}
              >
                {formatDistance(actualDistance, unitSystem, 1)}
              </Text>
              <Text
                style={[
                  theme.typography.mono,
                  { color: theme.colors.textSecondary },
                ]}
              >
                / {formatDistance(plannedDistance, unitSystem, 1)}
              </Text>
            </View>
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
              {pl(locale, 'ACTUAL / PLANNED', '实际 / 计划跑量')}
              {Math.abs(scheduledExpandedDistanceMeters - plannedDistance) >= 800
                ? ` · ${pl(locale, 'Active A/B:', '当前方案:')} ${formatCompactDistance(scheduledExpandedDistanceMeters, unitSystem)}`
                : ''}
            </Text>
          </View>

          <View
            style={[
              styles.kpiDivider,
              { backgroundColor: theme.colors.border },
            ]}
          />

          <View style={styles.kpiRightBlock}>
            <View style={styles.kpiValueLine}>
              <Text
                style={[
                  theme.typography.hudSubMetric,
                  { color: theme.colors.sky, fontSize: 19, lineHeight: 24 },
                ]}
              >
                {actualTss}
              </Text>
              <Text style={[theme.typography.mono, { color: theme.colors.textSecondary }]}>
                / {plannedTssRounded}
              </Text>
            </View>
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
              {t('common.tss')} ·{' '}
              {t('plan.completedOf', {
                completed: weeklySummary.completedWorkoutsCount,
                target: weeklySummary.plannedWorkoutsCount,
              })}
            </Text>
          </View>
        </View>

        {/* Volume Progress Bar with Planned Fill, Actual Fill, and Cap Marker */}
        <View style={styles.progressTrackWrap}>
          <View
            style={[
              styles.progressTrack,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
            {/* Planned volume ghost bar */}
            <View
              style={[
                styles.plannedGhostFill,
                {
                  width: `${plannedPct}%`,
                  backgroundColor: theme.colors.skySoft,
                },
              ]}
            />
            {/* Actual logged volume solid fill */}
            <View
              style={[
                styles.actualSolidFill,
                {
                  width: `${actualPct}%`,
                  backgroundColor: exceedsCap
                    ? theme.colors.danger
                    : actualDistance >= plannedDistance && plannedDistance > 0
                      ? theme.colors.emerald
                      : theme.colors.accent,
                },
              ]}
            />
          </View>

          {/* Weekly Volume Cap Marker Line */}
          {capPct !== null && (
            <View
              pointerEvents="none"
              style={[
                styles.capMarker,
                {
                  left: `${Math.min(99, Math.max(2, capPct))}%`,
                  backgroundColor: exceedsCap ? theme.colors.danger : theme.colors.amber,
                },
              ]}
            />
          )}
        </View>

        {/* Legend + Coach Weekly Note */}
        <View style={styles.legendRow}>
          <View style={styles.legendItem}>
            <View
              style={[
                styles.legendDot,
                { backgroundColor: exceedsCap ? theme.colors.danger : theme.colors.accent },
              ]}
            />
            <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
              {pl(locale, 'Logged', '已完成')} ({Math.round(weeklySummary.volumeCompletionPct)}%)
            </Text>
          </View>
          <View style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: theme.colors.sky }]} />
            <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
              {pl(locale, 'Target', '目标')}
            </Text>
          </View>
          {maxCap !== undefined && (
            <View style={styles.legendItem}>
              <View style={[styles.legendLine, { backgroundColor: theme.colors.amber }]} />
              <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                {pl(locale, 'Cap', '上限')}
              </Text>
            </View>
          )}
        </View>

        {selectedWeek.notes ? (
          <View
            style={[
              styles.weekNoteBox,
              {
                borderTopColor: theme.colors.border,
              },
            ]}
          >
            <Ionicons
              name="chatbox-ellipses-outline"
              size={13}
              color={theme.colors.textMuted}
              style={{ marginTop: 2 }}
            />
            <Text
              style={[
                theme.typography.caption,
                { color: theme.colors.textSecondary, flex: 1 },
              ]}
            >
              {selectedWeek.notes}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    padding: 14,
    gap: 12,
  },
  planSwitcherRow: {
    flexDirection: 'row',
    gap: 8,
    paddingBottom: 2,
  },
  planSwitchChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  planSwitchDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  planHeaderBlock: {
    gap: 8,
  },
  goalRaceBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: 1,
    gap: 8,
  },
  goalRaceLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    flexShrink: 1,
  },
  goalRaceRight: {
    flexShrink: 0,
  },
  sectionBlock: {
    gap: 6,
  },
  phaseRow: {
    flexDirection: 'row',
    gap: 6,
  },
  phasePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  weekRow: {
    flexDirection: 'row',
    gap: 8,
  },
  weekPill: {
    minWidth: 66,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 12,
    alignItems: 'center',
    gap: 2,
  },
  weekPillTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  weekPhaseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  nowDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  telemetryBox: {
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  telemetryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  telemetryTitleRow: {
    gap: 1,
  },
  capBadge: {
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  capAlertBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  kpiRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  kpiBlock: {
    flex: 1,
    minWidth: 155,
    gap: 2,
  },
  kpiDivider: {
    width: 1,
    height: 28,
    backgroundColor: 'rgba(148,163,184,0.22)',
  },
  kpiRightBlock: {
    alignItems: 'flex-end',
    gap: 2,
  },
  kpiValueLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 5,
  },
  progressTrackWrap: {
    position: 'relative',
    height: 14,
    justifyContent: 'center',
  },
  progressTrack: {
    height: 10,
    borderRadius: 5,
    borderWidth: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  plannedGhostFill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: 4,
  },
  actualSolidFill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: 4,
  },
  capMarker: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2.5,
    borderRadius: 2,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flexWrap: 'wrap',
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  legendDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  legendLine: {
    width: 10,
    height: 2.5,
    borderRadius: 2,
  },
  weekNoteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
});
