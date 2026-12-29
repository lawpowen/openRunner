import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type {
  ExpandedWorkout,
  PlannedWorkout,
  VariantChoice,
  WorkoutStatus,
} from '@openrunner/core';
import {
  computeWeeklySummary,
  expandWorkout,
  resolvePlanPaceZones,
} from '@openrunner/core';
import { useApp, useTheme } from '../store/AppContext';
import { PaceZonesBanner } from '../components/plan/PaceZonesBanner';
import { PhaseTimelineBar } from '../components/plan/PhaseTimelineBar';
import { QuickJsonImportModal } from '../components/plan/QuickJsonImportModal';
import { WorkoutCard } from '../components/plan/WorkoutCard';
import { WorkoutDetailModal } from '../components/plan/WorkoutDetailModal';
import {
  findInitialWeekNumber,
  getProposalOriginLabel,
  getTodayIso,
  getWeekActivities,
  pl,
} from '../components/plan/planHelpers';

export function PlanScreen({
  onStartWorkout,
  onOpenAiProposals,
}: {
  onStartWorkout: (workout: PlannedWorkout) => void;
  onOpenAiProposals: () => void;
}): React.ReactElement {
  const {
    profile,
    plans,
    activePlan,
    activities,
    pendingProposals,
    locale,
    t,
    setActivePlan,
    toggleWorkoutVariant,
    updateWorkoutStatus,
  } = useApp();
  const { theme } = useTheme();

  const todayIso = useMemo(() => getTodayIso(), []);
  const [selectedWeekNumber, setSelectedWeekNumber] = useState<number>(() =>
    activePlan ? findInitialWeekNumber(activePlan.plan, todayIso) : 1,
  );
  const [selectedWorkoutId, setSelectedWorkoutId] = useState<string | null>(null);
  const [importModalVisible, setImportModalVisible] = useState(false);

  const prevPlanIdRef = useRef<string | null>(activePlan?.id ?? null);

  // Sync selected week whenever activePlan switches (e.g. after importing or switching plans)
  useEffect(() => {
    if (!activePlan) {
      prevPlanIdRef.current = null;
      return;
    }
    const switchedPlan = prevPlanIdRef.current !== activePlan.id;
    prevPlanIdRef.current = activePlan.id;
    const weekStillExists = activePlan.plan.weeks.some(
      (w) => w.weekNumber === selectedWeekNumber,
    );
    if (switchedPlan || !weekStillExists) {
      setSelectedWeekNumber(findInitialWeekNumber(activePlan.plan, todayIso));
    }
  }, [activePlan, selectedWeekNumber, todayIso]);

  // Resolve plan pace zones dynamically via @openrunner/core
  const paceZones = useMemo(() => {
    if (!activePlan) return null;
    return resolvePlanPaceZones(
      activePlan.plan,
      profile.fitnessVdot,
      profile.thresholdPaceSecPerKm,
    );
  }, [activePlan, profile.fitnessVdot, profile.thresholdPaceSecPerKm]);

  // Selected week object
  const selectedWeek = useMemo(() => {
    if (!activePlan) return null;
    return (
      activePlan.plan.weeks.find((w) => w.weekNumber === selectedWeekNumber) ??
      activePlan.plan.weeks[0] ??
      null
    );
  }, [activePlan, selectedWeekNumber]);

  // Sorted workouts for selected week + live expanded metadata
  const expandedWorkouts = useMemo<
    Array<{ workout: PlannedWorkout; expanded: ExpandedWorkout }>
  >(() => {
    if (!selectedWeek || !paceZones) return [];
    const sorted = [...selectedWeek.workouts].sort((a, b) => a.dayOfWeek - b.dayOfWeek);
    return sorted.map((workout) => ({
      workout,
      expanded: expandWorkout(workout, paceZones),
    }));
  }, [selectedWeek, paceZones]);

  // Live scheduled distance & TSS sums reflecting active A/B variant choices
  const scheduledExpandedTotals = useMemo(() => {
    let distanceMeters = 0;
    let tss = 0;
    for (const item of expandedWorkouts) {
      if (item.workout.type === 'rest') continue;
      distanceMeters += item.expanded.totalEstimatedDistanceMeters;
      tss +=
        item.expanded.estimatedTss > 0
          ? item.expanded.estimatedTss
          : (item.workout.estimatedTss ?? 0);
    }
    return { distanceMeters, tss };
  }, [expandedWorkouts]);

  // Weekly actual vs planned summary from @openrunner/core
  const weeklySummary = useMemo(() => {
    if (!activePlan || !selectedWeek) return null;
    const weekActivities = getWeekActivities(activePlan.plan, selectedWeek, activities);
    return computeWeeklySummary(selectedWeek, weekActivities);
  }, [activePlan, selectedWeek, activities]);

  // Derive live selected workout for modal so A/B switches and status updates reflect immediately
  const selectedWorkout = useMemo<PlannedWorkout | null>(() => {
    if (!activePlan || !selectedWorkoutId) return null;
    for (const week of activePlan.plan.weeks) {
      const found = week.workouts.find((w) => w.id === selectedWorkoutId);
      if (found) return found;
    }
    return null;
  }, [activePlan, selectedWorkoutId]);

  const handleToggleVariant = (workoutId: string, choice: VariantChoice) => {
    if (!activePlan) return;
    void toggleWorkoutVariant(activePlan.id, workoutId, choice);
  };

  const handleUpdateStatus = (workoutId: string, status: WorkoutStatus) => {
    if (!activePlan) return;
    void updateWorkoutStatus(activePlan.id, workoutId, status);
  };

  const latestProposal = pendingProposals[0];

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.bg }]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.innerContainer}>
          {/* Screen Top Bar */}
          <View style={styles.topBar}>
            <Text style={[theme.typography.h1, { color: theme.colors.textPrimary }]}>
              {t('plan.title')}
            </Text>

            <Pressable
              onPress={() => setImportModalVisible(true)}
              style={({ pressed }) => [
                styles.importHeaderBtn,
                theme.surface.cardStyle,
                {
                  borderRadius: theme.surface.buttonRadius,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={pl(locale, 'Import JSON', '导入 JSON')}
            >
              <Ionicons name="code-slash" size={14} color={theme.colors.accent} />
              <Text
                style={[
                  theme.typography.captionStrong,
                  { color: theme.colors.textPrimary },
                ]}
              >
                {pl(locale, 'Import JSON', '导入 JSON')}
              </Text>
            </Pressable>
          </View>

          {/* Pending AI / Gemini Proposals Interactive Banner (Clean Card, Zero Neon Outline) */}
          {pendingProposals.length > 0 && (
            <Pressable
              onPress={onOpenAiProposals}
              style={({ pressed }) => [
                styles.proposalBanner,
                theme.surface.cardStyle,
                { opacity: pressed ? 0.86 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={t('coach.pendingProposals', {
                count: pendingProposals.length,
              })}
            >
              <View
                style={[
                  styles.proposalIconBox,
                  {
                    backgroundColor: theme.colors.accent,
                    borderRadius: Math.max(6, theme.surface.buttonRadius - 2),
                  },
                ]}
              >
                <Ionicons name="sparkles" size={15} color={theme.colors.accentText} />
              </View>

              <View style={styles.proposalBody}>
                <Text
                  style={[
                    theme.typography.bodyStrong,
                    { color: theme.colors.textPrimary },
                  ]}
                >
                  {pendingProposals.length === 1
                    ? pl(
                        locale,
                        '1 pending AI/Gemini proposal',
                        '1 条待审核的 AI / Gemini 计划建议',
                      )
                    : pl(
                        locale,
                        `${pendingProposals.length} pending AI/Gemini proposals`,
                        `${pendingProposals.length} 条待审核的 AI / Gemini 计划建议`,
                      )}
                </Text>

                {latestProposal && (
                  <Text
                    numberOfLines={1}
                    style={[
                      theme.typography.caption,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    {getProposalOriginLabel(latestProposal.origin, t)} · {latestProposal.summary}
                  </Text>
                )}
              </View>

              <View
                style={[
                  styles.reviewPill,
                  {
                    backgroundColor: theme.colors.accent,
                    borderRadius: theme.surface.pillRadius,
                  },
                ]}
              >
                <Text style={[theme.typography.micro, { color: theme.colors.accentText }]}>
                  {pl(locale, 'Review', '审核')}
                </Text>
                <Ionicons
                  name="arrow-forward"
                  size={11}
                  color={theme.colors.accentText}
                />
              </View>
            </Pressable>
          )}

          {/* Empty State if no Active Plan */}
          {!activePlan || !selectedWeek || !weeklySummary ? (
            <View style={[styles.emptyCard, theme.surface.cardStyle]}>
              <Ionicons name="calendar-outline" size={34} color={theme.colors.textMuted} />
              <Text style={[theme.typography.h3, { color: theme.colors.textPrimary }]}>
                {t('plan.noActivePlan')}
              </Text>
              <Text
                style={[
                  theme.typography.body,
                  { color: theme.colors.textSecondary, textAlign: 'center' },
                ]}
              >
                {pl(
                  locale,
                  'Import an OpenRunnerPlanV1 JSON template or generate a periodized block with AI Coach.',
                  '导入一份 OpenRunnerPlanV1 JSON 课表模板，或通过 AI 教练生成周期化训练计划。',
                )}
              </Text>
              <View style={styles.emptyActionsRow}>
                <Pressable
                  onPress={() => setImportModalVisible(true)}
                  style={[
                    styles.emptyPrimaryBtn,
                    {
                      backgroundColor: theme.colors.accent,
                      borderRadius: theme.surface.buttonRadius,
                    },
                  ]}
                >
                  <Ionicons name="code-slash" size={15} color={theme.colors.accentText} />
                  <Text
                    style={[
                      theme.typography.bodyStrong,
                      { color: theme.colors.accentText },
                    ]}
                  >
                    {pl(locale, 'Import JSON', '导入 JSON')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={onOpenAiProposals}
                  style={[
                    styles.emptySecondaryBtn,
                    theme.surface.subtleWellStyle,
                    { borderRadius: theme.surface.buttonRadius },
                  ]}
                >
                  <Ionicons name="sparkles-outline" size={15} color={theme.colors.accent} />
                  <Text
                    style={[
                      theme.typography.bodyStrong,
                      { color: theme.colors.textPrimary },
                    ]}
                  >
                    {t('plan.createWithAi')}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <>
              {/* Skin-Distinct Plan Hero + Compact Phase & Week Selector */}
              <PhaseTimelineBar
                plans={plans}
                activePlan={activePlan}
                selectedWeekNumber={selectedWeek.weekNumber}
                selectedWeek={selectedWeek}
                weeklySummary={weeklySummary}
                scheduledExpandedDistanceMeters={scheduledExpandedTotals.distanceMeters}
                scheduledExpandedTss={scheduledExpandedTotals.tss}
                paceZones={paceZones}
                onSelectPlan={(planId) => {
                  void setActivePlan(planId);
                }}
                onSelectWeek={(weekNum) => setSelectedWeekNumber(weekNum)}
              />

              {/* Collapsible Pace Zones Strip (Borderless Dot + Monospace Chips) */}
              <PaceZonesBanner plan={activePlan.plan} />

              {/* Weekly Schedule Section Header */}
              <View style={styles.scheduleHeader}>
                <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                  {t('plan.calendar')} · {t('common.week', { num: selectedWeek.weekNumber })}
                </Text>

                <Text
                  style={[
                    theme.typography.mono,
                    { color: theme.colors.textSecondary, fontSize: 12 },
                  ]}
                >
                  {t('plan.completedOf', {
                    completed: weeklySummary.completedWorkoutsCount,
                    target: weeklySummary.plannedWorkoutsCount,
                  })}{' '}
                  {pl(locale, 'sessions', '次课表')}
                </Text>
              </View>

              {/* Weekly Workout Day Cards */}
              <View style={styles.workoutsList}>
                {expandedWorkouts.map(({ workout, expanded }) => (
                  <WorkoutCard
                    key={workout.id}
                    workout={workout}
                    expanded={expanded}
                    isToday={workout.date === todayIso}
                    onPress={() => setSelectedWorkoutId(workout.id)}
                    onToggleVariant={(choice) => handleToggleVariant(workout.id, choice)}
                  />
                ))}
              </View>
            </>
          )}
        </View>
      </ScrollView>

      {/* Workout Expansion Detail Modal (Vertical Transit-Rail Timeline) */}
      <WorkoutDetailModal
        visible={selectedWorkout !== null}
        workout={selectedWorkout}
        paceZones={paceZones}
        onClose={() => setSelectedWorkoutId(null)}
        onToggleVariant={(choice) => {
          if (selectedWorkout) {
            handleToggleVariant(selectedWorkout.id, choice);
          }
        }}
        onUpdateStatus={(status) => {
          if (selectedWorkout) {
            handleUpdateStatus(selectedWorkout.id, status);
          }
        }}
        onStartWorkout={onStartWorkout}
      />

      {/* Quick JSON Plan Import Modal */}
      <QuickJsonImportModal
        visible={importModalVisible}
        onClose={() => setImportModalVisible(false)}
        onImported={(saved) => {
          setSelectedWeekNumber(findInitialWeekNumber(saved.plan, todayIso));
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 96,
  },
  innerContainer: {
    width: '100%',
    maxWidth: 880,
    alignSelf: 'center',
    gap: 12,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  importHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  proposalBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
  },
  proposalIconBox: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  proposalBody: {
    flex: 1,
    flexShrink: 1,
    gap: 2,
  },
  reviewPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexShrink: 0,
  },
  emptyCard: {
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
  emptyActionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  emptyPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  emptySecondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  scheduleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 4,
    paddingHorizontal: 2,
  },
  workoutsList: {
    gap: 10,
  },
});
