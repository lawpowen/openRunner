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
  const expandedWorkouts = useMemo<Array<{ workout: PlannedWorkout; expanded: ExpandedWorkout }>>(() => {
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
            <View style={styles.topBarLeft}>
              <Text style={[theme.typography.h1, { color: theme.colors.textPrimary }]}>
                {t('plan.title')}
              </Text>
              <View
                style={[
                  styles.vdotChip,
                  {
                    backgroundColor: theme.colors.surface,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    theme.typography.monoStrong,
                    { color: theme.colors.emerald, fontSize: 12 },
                  ]}
                >
                  VDOT {profile.fitnessVdot.toFixed(1)}
                </Text>
              </View>
            </View>

            <Pressable
              onPress={() => setImportModalVisible(true)}
              style={({ pressed }) => [
                styles.importHeaderBtn,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.borderStrong,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={pl(locale, 'Import JSON', '导入 JSON')}
            >
              <Ionicons name="code-slash" size={14} color={theme.colors.accentText} />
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

          {/* Pending AI / Gemini Proposals Interactive Banner */}
          {pendingProposals.length > 0 && (
            <Pressable
              onPress={onOpenAiProposals}
              style={({ pressed }) => [
                styles.proposalBanner,
                theme.shadows.accentGlow,
                {
                  backgroundColor: theme.colors.accentSoft,
                  borderColor: theme.colors.accent,
                  borderRadius: theme.radius.lg,
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={t('coach.pendingProposals', {
                count: pendingProposals.length,
              })}
            >
              <View
                style={[
                  styles.proposalIconBox,
                  { backgroundColor: theme.colors.accent },
                ]}
              >
                <Ionicons name="sparkles" size={16} color="#FFFFFF" />
              </View>

              <View style={styles.proposalBody}>
                <View style={styles.proposalHeadlineRow}>
                  <Text
                    style={[
                      theme.typography.bodyStrong,
                      { color: theme.colors.textPrimary, flexShrink: 1 },
                    ]}
                  >
                    {pendingProposals.length === 1
                      ? pl(
                          locale,
                          '1 pending AI/Gemini proposal — Review',
                          '1 条待审核的 AI / Gemini 计划建议 — 去审核',
                        )
                      : pl(
                          locale,
                          `${pendingProposals.length} pending AI/Gemini proposals — Review`,
                          `${pendingProposals.length} 条待审核的 AI / Gemini 计划建议 — 去审核`,
                        )}
                  </Text>
                </View>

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
                  { backgroundColor: theme.colors.accent },
                ]}
              >
                <Text style={[theme.typography.micro, { color: '#FFFFFF' }]}>
                  {pl(locale, 'Review', '审核')}
                </Text>
                <Ionicons name="arrow-forward" size={12} color="#FFFFFF" />
              </View>
            </Pressable>
          )}

          {/* Empty State if no Active Plan */}
          {!activePlan || !selectedWeek || !weeklySummary ? (
            <View
              style={[
                styles.emptyCard,
                theme.shadows.card,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  borderRadius: theme.radius.lg,
                },
              ]}
            >
              <Ionicons name="calendar-outline" size={36} color={theme.colors.textMuted} />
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
                    { backgroundColor: theme.colors.accent, borderRadius: theme.radius.md },
                  ]}
                >
                  <Ionicons name="code-slash" size={15} color="#FFFFFF" />
                  <Text style={[theme.typography.bodyStrong, { color: '#FFFFFF' }]}>
                    {pl(locale, 'Import JSON', '导入 JSON')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={onOpenAiProposals}
                  style={[
                    styles.emptySecondaryBtn,
                    {
                      backgroundColor: theme.colors.surfaceMuted,
                      borderColor: theme.colors.border,
                      borderRadius: theme.radius.md,
                    },
                  ]}
                >
                  <Ionicons name="sparkles-outline" size={15} color={theme.colors.accentText} />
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
              {/* Plan Header, Periodization Phases, Week Selector & Volume / TSS Bar */}
              <PhaseTimelineBar
                plans={plans}
                activePlan={activePlan}
                selectedWeekNumber={selectedWeek.weekNumber}
                selectedWeek={selectedWeek}
                weeklySummary={weeklySummary}
                scheduledExpandedDistanceMeters={scheduledExpandedTotals.distanceMeters}
                scheduledExpandedTss={scheduledExpandedTotals.tss}
                onSelectPlan={(planId) => {
                  void setActivePlan(planId);
                }}
                onSelectWeek={(weekNum) => setSelectedWeekNumber(weekNum)}
              />

              {/* Expandable Pace Zones Strip (Dynamic vs Locked) */}
              <PaceZonesBanner plan={activePlan.plan} />

              {/* Weekly Schedule Header */}
              <View style={styles.scheduleHeader}>
                <View style={styles.scheduleHeaderLeft}>
                  <Ionicons
                    name="calendar-outline"
                    size={15}
                    color={theme.colors.accentText}
                  />
                  <Text style={[theme.typography.h3, { color: theme.colors.textPrimary }]}>
                    {t('plan.calendar')} · {t('common.week', { num: selectedWeek.weekNumber })}
                  </Text>
                </View>

                <Text
                  style={[
                    theme.typography.caption,
                    { color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] },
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

      {/* Workout Expansion Detail Modal */}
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
    flexWrap: 'wrap',
  },
  topBarLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  vdotChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  importHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  proposalBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderWidth: 1.5,
  },
  proposalIconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  proposalBody: {
    flex: 1,
    flexShrink: 1,
    gap: 2,
  },
  proposalHeadlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  reviewPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    flexShrink: 0,
  },
  emptyCard: {
    borderWidth: 1,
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
    borderWidth: 1,
  },
  scheduleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 4,
    paddingHorizontal: 2,
  },
  scheduleHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  workoutsList: {
    gap: 10,
  },
});
