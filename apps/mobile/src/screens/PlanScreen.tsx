import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { audioCoach } from '../services/audioCoach';
import type {
  ActivityRecord,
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
import { useCoreApp, useTheme } from '../store/AppContext';
import { PaceZonesBanner } from '../components/plan/PaceZonesBanner';
import { PhaseTimelineBar } from '../components/plan/PhaseTimelineBar';
import { QuickJsonImportModal } from '../components/plan/QuickJsonImportModal';
import { FreeRunCard } from '../components/plan/FreeRunCard';
import { WorkoutCard } from '../components/plan/WorkoutCard';
import { WorkoutDetailModal } from '../components/plan/WorkoutDetailModal';
import { WorkoutLogModal } from '../components/plan/WorkoutLogModal';
import { ActivityDetailModal } from '../components/stats/ActivityDetailModal';
import { WatchHrMergeModal } from '../components/stats/WatchHrMergeModal';
import { ShareRunCardModal } from '../components/stats/ShareRunCardModal';
import {
  findInitialWeekNumber,
  getTodayIso,
  getWeekActivities,
  getWeekCalendarDays,
  getWeekUnplannedActivities,
  isKeyQualityWorkout,
  pl,
  type UnplannedWeekActivityItem,
} from '../components/plan/planHelpers';

export function PlanScreen({
  onStartWorkout,
  onOpenAiProposals,
  onCreatePlanWithAi,
}: {
  onStartWorkout: (workout: PlannedWorkout) => void;
  onOpenAiProposals: () => void;
  onCreatePlanWithAi?: () => void;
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
  } = useCoreApp();
  const { theme } = useTheme();
  const { colors, surface, skinId } = theme;

  const todayIso = useMemo(() => getTodayIso(), []);
  const [selectedWeekNumber, setSelectedWeekNumber] = useState<number>(() =>
    activePlan ? findInitialWeekNumber(activePlan.plan, todayIso) : 1,
  );
  const [selectedDayOfWeek, setSelectedDayOfWeek] = useState<number>(2);
  const [expandedWorkoutId, setExpandedWorkoutId] = useState<string | null>(null);
  const [detailWorkoutId, setDetailWorkoutId] = useState<string | null>(null);
  const [logWorkoutId, setLogWorkoutId] = useState<string | null>(null);
  const [detailActivityId, setDetailActivityId] = useState<string | null>(null);
  const [mergeActivityId, setMergeActivityId] = useState<string | null>(null);
  const [shareActivity, setShareActivity] = useState<ActivityRecord | null>(null);
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [zonesExpanded, setZonesExpanded] = useState(false);
  const [planPickerOpen, setPlanPickerOpen] = useState(false);

  const prevPlanIdRef = useRef<string | null>(activePlan?.id ?? null);
  const prevWeekKeyRef = useRef<string | null>(null);
  const scrollViewRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const workoutsListYRef = useRef<number>(0);
  const workoutCardYRef = useRef<Record<string, number>>({});
  const freeRunCardYRef = useRef<Record<string, number>>({});
  const calendarSwipeX = useRef(new Animated.Value(0)).current;
  const swipeStateRef = useRef<{
    weeks: number[];
    currentWeek: number;
  }>({ weeks: [], currentWeek: selectedWeekNumber });

  const sortedWeekNumbers = useMemo(
    () =>
      activePlan
        ? activePlan.plan.weeks.map((w) => w.weekNumber).sort((a, b) => a - b)
        : [],
    [activePlan],
  );

  useEffect(() => {
    swipeStateRef.current = {
      weeks: sortedWeekNumbers,
      currentWeek: selectedWeekNumber,
    };
  }, [sortedWeekNumbers, selectedWeekNumber]);

  const animateWeekStep = useCallback(
    (direction: -1 | 1) => {
      const { weeks, currentWeek } = swipeStateRef.current;
      const curIdx = weeks.indexOf(currentWeek);
      if (curIdx === -1) {
        Animated.spring(calendarSwipeX, {
          toValue: 0,
          useNativeDriver: true,
          bounciness: 6,
          speed: 22,
        }).start();
        return;
      }
      const nextIdx = curIdx + direction;
      if (nextIdx < 0 || nextIdx >= weeks.length) {
        Animated.spring(calendarSwipeX, {
          toValue: 0,
          useNativeDriver: true,
          bounciness: 6,
          speed: 22,
        }).start();
        return;
      }
      const targetWeek = weeks[nextIdx]!;
      void audioCoach.triggerHaptic('light');
      Animated.timing(calendarSwipeX, {
        toValue: direction > 0 ? -44 : 44,
        duration: 90,
        useNativeDriver: true,
      }).start(() => {
        setSelectedWeekNumber(targetWeek);
        calendarSwipeX.setValue(direction > 0 ? 44 : -44);
        Animated.spring(calendarSwipeX, {
          toValue: 0,
          useNativeDriver: true,
          bounciness: 4,
          speed: 24,
        }).start();
      });
    },
    [calendarSwipeX],
  );

  const calendarPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_evt, gs) =>
          Math.abs(gs.dx) > 12 && Math.abs(gs.dx) > Math.abs(gs.dy) * 1.35,
        onPanResponderMove: (_evt, gs) => {
          const { weeks, currentWeek } = swipeStateRef.current;
          const idx = weeks.indexOf(currentWeek);
          const atStart = idx <= 0 && gs.dx > 0;
          const atEnd = idx >= weeks.length - 1 && gs.dx < 0;
          const damp = atStart || atEnd ? 0.25 : 0.65;
          calendarSwipeX.setValue(Math.max(-64, Math.min(64, gs.dx * damp)));
        },
        onPanResponderRelease: (_evt, gs) => {
          if (gs.dx <= -36 || gs.vx <= -0.45) {
            animateWeekStep(1);
          } else if (gs.dx >= 36 || gs.vx >= 0.45) {
            animateWeekStep(-1);
          } else {
            Animated.spring(calendarSwipeX, {
              toValue: 0,
              useNativeDriver: true,
              bounciness: 6,
              speed: 22,
            }).start();
          }
        },
        onPanResponderTerminate: () => {
          Animated.spring(calendarSwipeX, {
            toValue: 0,
            useNativeDriver: true,
            bounciness: 6,
            speed: 22,
          }).start();
        },
      }),
    [animateWeekStep, calendarSwipeX],
  );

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

  // 7-day horizontal calendar strip cells for the active week
  const weekDays = useMemo(() => {
    if (!activePlan || !selectedWeek) return [];
    return getWeekCalendarDays(activePlan.plan.meta.startDate, selectedWeek, locale);
  }, [activePlan, selectedWeek, locale]);

  // Default selected day + auto-expanded featured workout when plan or week changes
  useEffect(() => {
    if (!activePlan || !selectedWeek) return;
    const weekKey = `${activePlan.id}:${selectedWeek.weekNumber}`;
    if (prevWeekKeyRef.current === weekKey) return;
    prevWeekKeyRef.current = weekKey;

    const todayCell = weekDays.find((d) => d.dateIso === todayIso);
    const defaultDay =
      todayCell?.dayOfWeek ??
      selectedWeek.workouts.find((w) => isKeyQualityWorkout(w.type))?.dayOfWeek ??
      selectedWeek.workouts[0]?.dayOfWeek ??
      1;

    setSelectedDayOfWeek(defaultDay);
    const defaultWorkout = selectedWeek.workouts.find((w) => w.dayOfWeek === defaultDay);
    setExpandedWorkoutId(defaultWorkout?.id ?? null);
  }, [activePlan, selectedWeek, weekDays, todayIso]);

  // Expanded workouts for the selected week — strictly chronological (Mon → Sun)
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

  // Unplanned / free runs in this week (shown as separate multi-card entries with 自由跑 tag)
  const unplannedWeekActivities = useMemo<UnplannedWeekActivityItem[]>(() => {
    if (!activePlan || !selectedWeek) return [];
    return getWeekUnplannedActivities(activePlan.plan, selectedWeek, weekDays, activities);
  }, [activePlan, selectedWeek, weekDays, activities]);

  const unplannedByDay = useMemo(() => {
    const map = new Map<number, UnplannedWeekActivityItem[]>();
    for (const item of unplannedWeekActivities) {
      const list = map.get(item.dayOfWeek) ?? [];
      list.push(item);
      map.set(item.dayOfWeek, list);
    }
    return map;
  }, [unplannedWeekActivities]);

  type DailyTimelineItem =
    | { kind: 'workout'; workout: PlannedWorkout; expanded: ExpandedWorkout }
    | { kind: 'free_run'; item: UnplannedWeekActivityItem };

  const dailyTimelineItems = useMemo<DailyTimelineItem[]>(() => {
    const items: DailyTimelineItem[] = [];
    for (let dow = 1; dow <= 7; dow++) {
      for (const wo of expandedWorkouts) {
        if (wo.workout.dayOfWeek === dow) {
          items.push({ kind: 'workout', workout: wo.workout, expanded: wo.expanded });
        }
      }
      const extras = unplannedByDay.get(dow);
      if (extras) {
        for (const extra of extras) {
          items.push({ kind: 'free_run', item: extra });
        }
      }
    }
    return items;
  }, [expandedWorkouts, unplannedByDay]);

  // Live selected workout for WorkoutDetailModal
  const detailWorkout = useMemo<PlannedWorkout | null>(() => {
    if (!activePlan || !detailWorkoutId) return null;
    for (const week of activePlan.plan.weeks) {
      const found = week.workouts.find((w) => w.id === detailWorkoutId);
      if (found) return found;
    }
    return null;
  }, [activePlan, detailWorkoutId]);

  // Live selected workout for WorkoutLogModal
  const logWorkout = useMemo<PlannedWorkout | null>(() => {
    if (!activePlan || !logWorkoutId) return null;
    for (const week of activePlan.plan.weeks) {
      const found = week.workouts.find((w) => w.id === logWorkoutId);
      if (found) return found;
    }
    return null;
  }, [activePlan, logWorkoutId]);

  const detailActivity = useMemo(
    () => (detailActivityId ? activities.find((a) => a.id === detailActivityId) ?? null : null),
    [activities, detailActivityId],
  );
  const mergeActivity = useMemo(
    () => (mergeActivityId ? activities.find((a) => a.id === mergeActivityId) ?? null : null),
    [activities, mergeActivityId],
  );

  const findLinkedActivity = (wo: PlannedWorkout | null) => {
    if (!wo) return null;
    return (
      (wo.linkedActivityId
        ? activities.find((a) => a.id === wo.linkedActivityId)
        : undefined) ??
      activities.find((a) => a.plannedWorkoutId === wo.id) ??
      null
    );
  };

  const handleToggleVariant = (workoutId: string, choice: VariantChoice) => {
    if (!activePlan) return;
    void toggleWorkoutVariant(activePlan.id, workoutId, choice);
  };

  const handleUpdateStatus = (workoutId: string, status: WorkoutStatus) => {
    if (!activePlan) return;
    void updateWorkoutStatus(activePlan.id, workoutId, status);
  };

  const handleSelectCalendarDay = (dayOfWeek: number, workout?: PlannedWorkout) => {
    setSelectedDayOfWeek(dayOfWeek);
    if (workout) {
      setExpandedWorkoutId(workout.id);
      setTimeout(() => {
        const cardY = workoutCardYRef.current[workout.id];
        if (cardY !== undefined) {
          scrollViewRef.current?.scrollTo({
            y: Math.max(0, workoutsListYRef.current + cardY - 12),
            animated: true,
          });
        }
      }, 60);
    } else {
      setExpandedWorkoutId(null);
      const firstFree = unplannedByDay.get(dayOfWeek)?.[0];
      if (firstFree) {
        setTimeout(() => {
          const cardY = freeRunCardYRef.current[firstFree.activity.id];
          if (cardY !== undefined) {
            scrollViewRef.current?.scrollTo({
              y: Math.max(0, workoutsListYRef.current + cardY - 12),
              animated: true,
            });
          }
        }, 60);
      }
    }
  };

  const latestProposal = pendingProposals[0];
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const isHeritage = skinId === 'heritage';

  const selectedDayHasNoWorkout =
    Boolean(selectedWeek) &&
    !expandedWorkouts.some((item) => item.workout.dayOfWeek === selectedDayOfWeek) &&
    (unplannedByDay.get(selectedDayOfWeek)?.length ?? 0) === 0;

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScrollView
        ref={scrollViewRef}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* 1. Compact Clean Header */}
        <View style={styles.headerRow}>
          <Pressable
            disabled={plans.length <= 1}
            onPress={() => setPlanPickerOpen((v) => !v)}
            style={styles.headerTitleCol}
          >
            <Text style={[styles.eyebrow, { color: colors.textSecondary }]}>
              {pl(locale, 'TRAINING PLAN', '训练计划')}
            </Text>
            <View style={styles.headerTitleLine}>
              <Text
                numberOfLines={1}
                style={[
                  styles.planTitle,
                  {
                    color: colors.textPrimary,
                    fontFamily: isHeritage ? surface.displayFontFamily : undefined,
                  },
                ]}
              >
                {activePlan ? activePlan.plan.meta.title : t('plan.title')}
              </Text>
              {plans.length > 1 && (
                <Ionicons
                  name={planPickerOpen ? 'chevron-up' : 'chevron-down'}
                  size={15}
                  color={colors.textSecondary}
                />
              )}
            </View>
          </Pressable>

          <Pressable
            onPress={() => setImportModalVisible(true)}
            style={({ pressed }) => [
              styles.jsonPill,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: isZine || isChrono ? 6 : 10,
                borderWidth: isZine ? 1.5 : 0,
                borderColor: '#0D0D0D',
                opacity: pressed ? 0.78 : 1,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={pl(locale, 'Import Plan', '导入计划')}
          >
            <Text style={[styles.jsonPillText, { color: colors.textPrimary }]}>
              {pl(locale, '+ Import', '+ 导入')}
            </Text>
          </Pressable>
        </View>

        {/* Optional Compact Multi-Plan Switcher (ONLY when >1 plans and user taps title) */}
        {planPickerOpen && plans.length > 1 && activePlan && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.planSwitchScroll}
          >
            {plans.map((p) => {
              const current = p.id === activePlan.id;
              return (
                <Pressable
                  key={p.id}
                  onPress={() => {
                    void setActivePlan(p.id);
                    setPlanPickerOpen(false);
                  }}
                  style={[
                    styles.planSwitchPill,
                    {
                      backgroundColor: current ? colors.accent : colors.surfaceMuted,
                      borderRadius: isZine || isChrono ? 6 : 999,
                      borderWidth: isZine ? 1.5 : 0,
                      borderColor: '#0D0D0D',
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.planSwitchText,
                      { color: current ? colors.accentText : colors.textSecondary },
                    ]}
                  >
                    {p.plan.meta.title}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        {/* 2. Slim 1-Line AI Proposal Banner */}
        {pendingProposals.length > 0 && (
          <Pressable
            onPress={onOpenAiProposals}
            style={({ pressed }) => [
              styles.proposalBanner,
              {
                backgroundColor: colors.accentSoft,
                borderRadius: isZine ? 6 : isChrono ? 8 : 14,
                borderWidth: isZine ? 1.5 : 0,
                borderColor: '#0D0D0D',
                opacity: pressed ? 0.85 : 1,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={t('coach.pendingProposals', {
              count: pendingProposals.length,
            })}
          >
            <View style={styles.proposalLeft}>
              <View
                style={[
                  styles.proposalDot,
                  { backgroundColor: isZine ? '#FF3B1D' : colors.accent },
                ]}
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.proposalText,
                  { color: isZine ? '#0D0D0D' : colors.textPrimary },
                ]}
              >
                {latestProposal
                  ? `${pendingProposals.length > 1 ? `(${pendingProposals.length}) ` : ''}${latestProposal.summary}`
                  : t('coach.pendingProposals', { count: pendingProposals.length })}
              </Text>
            </View>
            <Text
              style={[
                styles.proposalLink,
                { color: isZine ? '#0D0D0D' : colors.accent },
              ]}
            >
              {pl(locale, 'Review →', '查看 →')}
            </Text>
          </Pressable>
        )}

        {/* Empty State if no Active Plan */}
        {!activePlan || !selectedWeek || !weeklySummary ? (
          <View style={[styles.emptyCard, surface.cardStyle]}>
            <Ionicons name="calendar-outline" size={32} color={colors.textMuted} />
            <Text style={[theme.typography.h3, { color: colors.textPrimary }]}>
              {pl(locale, 'No training plan yet', '暂无训练计划')}
            </Text>
            <View style={styles.emptyActionsRow}>
              <Pressable
                onPress={() => setImportModalVisible(true)}
                style={[
                  styles.emptyPrimaryBtn,
                  {
                    backgroundColor: colors.accent,
                    borderRadius: surface.buttonRadius,
                  },
                ]}
              >
                <Text style={[theme.typography.bodyStrong, { color: colors.accentText }]}>
                  {pl(locale, '+ Import Plan', '+ 导入计划')}
                </Text>
              </Pressable>
              <Pressable
                onPress={onCreatePlanWithAi ?? onOpenAiProposals}
                style={[
                  styles.emptySecondaryBtn,
                  surface.subtleWellStyle,
                  { borderRadius: surface.buttonRadius },
                ]}
              >
                <Text style={[theme.typography.bodyStrong, { color: colors.textPrimary }]}>
                  {t('plan.createWithAi')}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <>
            {/* 3. Skin-Exact Hero Volume Card + 1-Line Week Switcher & Zones Trigger */}
            <PhaseTimelineBar
              activePlan={activePlan}
              selectedWeekNumber={selectedWeek.weekNumber}
              selectedWeek={selectedWeek}
              weeklySummary={weeklySummary}
              scheduledExpandedDistanceMeters={scheduledExpandedTotals.distanceMeters}
              scheduledExpandedTss={scheduledExpandedTotals.tss}
              paceZones={paceZones}
              onSelectWeek={(weekNum) => setSelectedWeekNumber(weekNum)}
              zonesExpanded={zonesExpanded}
              onToggleZones={() => setZonesExpanded((v) => !v)}
            />

            {/* Collapsible Full Pace Zones Card (default collapsed) */}
            {zonesExpanded && (
              <PaceZonesBanner
                plan={activePlan.plan}
                onClose={() => setZonesExpanded(false)}
              />
            )}

            {/* 4. 7-Day Horizontal Calendar Strip (Swipe Left/Right to switch weeks smoothly) */}
            <Animated.View
              {...calendarPanResponder.panHandlers}
              style={[
                styles.calendarStrip,
                { transform: [{ translateX: calendarSwipeX }] },
              ]}
            >
              {weekDays.map((day) => {
                const active = selectedDayOfWeek === day.dayOfWeek;
                const w = day.workout;
                const hasFreeRun = (unplannedByDay.get(day.dayOfWeek)?.length ?? 0) > 0;
                const isDone =
                  (Boolean(w) &&
                    w!.type !== 'rest' &&
                    (w!.status === 'completed' || Boolean(w!.linkedActivityId))) ||
                  hasFreeRun;
                const isKey = Boolean(w) && isKeyQualityWorkout(w!.type);

                const dotColor = active
                  ? colors.accentText
                  : isDone
                    ? colors.success
                    : isKey
                      ? colors.accent
                      : 'transparent';

                return (
                  <Pressable
                    key={day.dayOfWeek}
                    onPress={() => handleSelectCalendarDay(day.dayOfWeek, day.workout)}
                    style={[
                      styles.calendarDayCell,
                      {
                        borderRadius: isZine || isChrono ? 6 : 10,
                        backgroundColor: active ? colors.accent : 'transparent',
                        borderWidth: active && isZine ? 1.5 : 0,
                        borderColor: '#0D0D0D',
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text
                      style={[
                        styles.calendarWeekday,
                        {
                          color: active ? colors.accentText : colors.textPrimary,
                          opacity: active ? 0.85 : 0.55,
                        },
                      ]}
                    >
                      {day.shortLabel}
                    </Text>
                    <Text
                      style={[
                        styles.calendarDateNum,
                        { color: active ? colors.accentText : colors.textPrimary },
                      ]}
                    >
                      {day.dayNumber}
                    </Text>
                    <View
                      style={[styles.calendarDot, { backgroundColor: dotColor }]}
                    />
                  </Pressable>
                );
              })}
            </Animated.View>

            {/* Quiet rest-day encouragement card if tapped day has no scheduled workout object */}
            {selectedDayHasNoWorkout && (
              <View style={[styles.restNoticeCard, surface.cardStyle]}>
                <Text style={[styles.restNoticeLabel, { color: colors.textSecondary }]}>
                  {pl(locale, 'REST DAY', '休息日')}
                </Text>
                <Text style={[styles.restNoticeText, { color: colors.textMuted }]}>
                  {t('plan.restDayTip')}
                </Text>
              </View>
            )}

            {/* 5. Clean Inline-Expandable Workout Cards (strictly Mon → Sun order) */}
            <View
              style={styles.workoutsList}
              onLayout={(e) => {
                workoutsListYRef.current = e.nativeEvent.layout.y;
              }}
            >
              {dailyTimelineItems.map((entry) =>
                entry.kind === 'workout' ? (
                  <View
                    key={entry.workout.id}
                    onLayout={(e) => {
                      workoutCardYRef.current[entry.workout.id] = e.nativeEvent.layout.y;
                    }}
                  >
                    <WorkoutCard
                      workout={entry.workout}
                      expanded={entry.expanded}
                      paceZones={paceZones}
                      linkedActivity={findLinkedActivity(entry.workout)}
                      isToday={entry.workout.date === todayIso}
                      isExpanded={expandedWorkoutId === entry.workout.id}
                      onToggleExpand={() =>
                        setExpandedWorkoutId((prev) =>
                          prev === entry.workout.id ? null : entry.workout.id,
                        )
                      }
                      onOpenDetails={() => setDetailWorkoutId(entry.workout.id)}
                      onOpenLogModal={() => setLogWorkoutId(entry.workout.id)}
                      onStartWorkout={() => onStartWorkout(entry.workout)}
                      onToggleVariant={(choice) => handleToggleVariant(entry.workout.id, choice)}
                      onUpdateStatus={(status) => handleUpdateStatus(entry.workout.id, status)}
                      onViewActivity={(act) => setDetailActivityId(act.id)}
                      onShareActivity={(act) => setShareActivity(act)}
                    />
                  </View>
                ) : (
                  <View
                    key={`free-${entry.item.activity.id}`}
                    onLayout={(e) => {
                      freeRunCardYRef.current[entry.item.activity.id] = e.nativeEvent.layout.y;
                    }}
                  >
                    <FreeRunCard
                      activity={entry.item.activity}
                      dayOfWeek={entry.item.dayOfWeek}
                      isToday={entry.item.dateIso === todayIso}
                      onPressDetails={() => setDetailActivityId(entry.item.activity.id)}
                      onShareActivity={(act) => setShareActivity(act)}
                    />
                  </View>
                ),
              )}
            </View>
          </>
        )}
      </ScrollView>

      {/* Full Details Modal (Complete Transit-Rail & Status Controls) */}
      <WorkoutDetailModal
        visible={detailWorkout !== null && detailActivity === null && mergeActivity === null && shareActivity === null}
        workout={detailWorkout}
        paceZones={paceZones}
        linkedActivity={findLinkedActivity(detailWorkout)}
        onClose={() => setDetailWorkoutId(null)}
        onToggleVariant={(choice) => {
          if (detailWorkout) {
            handleToggleVariant(detailWorkout.id, choice);
          }
        }}
        onUpdateStatus={(status) => {
          if (detailWorkout) {
            handleUpdateStatus(detailWorkout.id, status);
          }
        }}
        onOpenLogModal={() => {
          if (detailWorkout) {
            const targetId = detailWorkout.id;
            setDetailWorkoutId(null);
            setLogWorkoutId(targetId);
          }
        }}
        onStartWorkout={onStartWorkout}
        onViewActivity={(act) => setDetailActivityId(act.id)}
        onShareActivity={(act) => setShareActivity(act)}
      />

      {/* Activity Detail Modal when opening completed run directly from Plan */}
      <ActivityDetailModal
        visible={detailActivity !== null && mergeActivity === null && shareActivity === null}
        activity={detailActivity}
        onClose={() => setDetailActivityId(null)}
        onOpenWatchHrMerge={(act) => {
          setDetailActivityId(null);
          setMergeActivityId(act.id);
        }}
        onOpenShareCard={(act) => {
          setDetailActivityId(null);
          setShareActivity(act);
        }}
      />

      {/* Watch HR / Cadence Sensor Merge Modal */}
      <WatchHrMergeModal
        visible={mergeActivity !== null}
        activity={mergeActivity}
        onClose={() => setMergeActivityId(null)}
      />

      {/* Manual Log / File Import / Bind Existing Run Modal */}
      <WorkoutLogModal
        visible={logWorkout !== null}
        workout={logWorkout}
        paceZones={paceZones}
        linkedActivity={findLinkedActivity(logWorkout)}
        onClose={() => setLogWorkoutId(null)}
      />

      {/* Quick Plan Import Modal */}
      <QuickJsonImportModal
        visible={importModalVisible}
        onClose={() => setImportModalVisible(false)}
        onImported={(saved) => {
          setSelectedWeekNumber(findInitialWeekNumber(saved.plan, todayIso));
        }}
      />

      {/* Share Card Modal for Completed Workouts */}
      <ShareRunCardModal
        visible={shareActivity !== null}
        activity={shareActivity}
        initialVariant="card"
        onClose={() => setShareActivity(null)}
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
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 28,
    gap: 14,
  },

  // --- 1. Compact Header ---
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerTitleCol: {
    flex: 1,
    minWidth: 0,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.0,
    textTransform: 'uppercase',
  },
  headerTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 1,
  },
  planTitle: {
    fontSize: 20,
    lineHeight: 25,
    fontWeight: '800',
    letterSpacing: -0.4,
    flexShrink: 1,
  },
  jsonPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    flexShrink: 0,
  },
  jsonPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  planSwitchScroll: {
    flexDirection: 'row',
    gap: 6,
  },
  planSwitchPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    maxWidth: 200,
  },
  planSwitchText: {
    fontSize: 11,
    fontWeight: '700',
  },

  // --- 2. Slim 1-Line Proposal Banner ---
  proposalBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  proposalLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  proposalDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  proposalText: {
    fontSize: 12,
    fontWeight: '700',
    flex: 1,
  },
  proposalLink: {
    fontSize: 12,
    fontWeight: '800',
    marginLeft: 8,
    flexShrink: 0,
  },

  // --- Empty State ---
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
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  emptySecondaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
  },

  // --- 4. 7-Day Horizontal Calendar Strip ---
  calendarStrip: {
    flexDirection: 'row',
    gap: 4,
    paddingVertical: 2,
  },
  calendarDayCell: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 6,
  },
  calendarWeekday: {
    fontSize: 10,
    fontWeight: '600',
  },
  calendarDateNum: {
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  calendarDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginTop: 4,
  },

  // --- Rest Notice & Workouts ---
  restNoticeCard: {
    padding: 14,
    gap: 4,
  },
  restNoticeLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  restNoticeText: {
    fontSize: 12,
    lineHeight: 17,
  },
  workoutsList: {
    gap: 12,
  },
});
