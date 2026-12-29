import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type {
  ExpandedWorkout,
  PlannedWorkout,
  VariantChoice,
  WorkoutStatus,
} from '@openrunner/core';
import { formatDistance, formatDuration } from '@openrunner/core';
import { useApp, useTheme } from '../../store/AppContext';
import { getWorkoutTypePaceZone } from '../../theme/tokens';
import {
  formatShortDate,
  getSurfaceLabel,
  getWeekdayLabel,
  getWorkoutStatusLabel,
  getWorkoutTypeLabel,
  pl,
} from './planHelpers';
import { WorkoutStepBar } from './WorkoutStepBar';

export interface WorkoutCardProps {
  workout: PlannedWorkout;
  expanded: ExpandedWorkout;
  isToday: boolean;
  onPress: () => void;
  onToggleVariant: (choice: VariantChoice) => void;
}

export function WorkoutCard({
  workout,
  expanded,
  isToday,
  onPress,
  onToggleVariant,
}: WorkoutCardProps): React.ReactElement {
  const { unitSystem, locale, t } = useApp();
  const { theme } = useTheme();

  const status: WorkoutStatus = workout.status ?? 'planned';
  const isCompleted = status === 'completed';
  const isSkipped = status === 'skipped';
  const isRest = workout.type === 'rest';

  const activeChoice: VariantChoice =
    workout.activeVariant === 'B' && workout.alternative ? 'B' : 'A';
  const activeVariantObj =
    activeChoice === 'B' && workout.alternative ? workout.alternative : workout.primary;
  const surfaceLabel = getSurfaceLabel(activeVariantObj.surface, locale);

  const typeZone = getWorkoutTypePaceZone(workout.type);
  const typeToken = theme.colors.paceZones[typeZone];

  const statusVisual = (() => {
    switch (status) {
      case 'completed':
        return {
          bg: theme.colors.emeraldSoft,
          fg: theme.colors.emerald,
          border: theme.colors.emerald,
          icon: 'checkmark-circle' as const,
        };
      case 'skipped':
        return {
          bg: theme.colors.surfaceMuted,
          fg: theme.colors.textMuted,
          border: theme.colors.border,
          icon: 'remove-circle-outline' as const,
        };
      case 'modified':
        return {
          bg: theme.colors.amberSoft,
          fg: theme.colors.amber,
          border: theme.colors.amber,
          icon: 'create-outline' as const,
        };
      case 'planned':
      default:
        return {
          bg: theme.colors.skySoft,
          fg: theme.colors.sky,
          border: theme.colors.border,
          icon: 'ellipse-outline' as const,
        };
    }
  })();

  const displayedTss = Math.round(
    expanded.estimatedTss > 0 ? expanded.estimatedTss : (workout.estimatedTss ?? 0),
  );

  return (
    <View
      style={[
        styles.card,
        theme.shadows.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: isToday ? theme.colors.accent : theme.colors.border,
          borderWidth: isToday ? 1.5 : 1,
          borderRadius: theme.radius.lg,
          opacity: isSkipped ? 0.72 : 1,
        },
      ]}
    >
      {/* Left accent stripe */}
      <View
        style={[
          styles.leftStripe,
          {
            backgroundColor: isToday
              ? theme.colors.accent
              : isCompleted
                ? theme.colors.emerald
                : typeToken.solid,
          },
        ]}
      />

      <View style={styles.cardInner}>
        {/* Main Tappable Body -> Opens Workout Detail Modal */}
        <Pressable
          onPress={onPress}
          style={({ pressed }) => [
            styles.mainPressable,
            { opacity: pressed ? 0.82 : 1 },
          ]}
          accessibilityRole="button"
          accessibilityLabel={expanded.title}
        >
          {/* Top Metadata Row: Day/Date + Type Pill + Status Pill */}
          <View style={styles.topRow}>
            <View style={styles.dateCluster}>
              <Text
                style={[
                  theme.typography.captionStrong,
                  { color: isToday ? theme.colors.accentText : theme.colors.textPrimary },
                ]}
              >
                {getWeekdayLabel(workout.dayOfWeek, t)}
              </Text>
              {workout.date ? (
                <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                  {formatShortDate(workout.date, locale)}
                </Text>
              ) : null}
              {isToday && (
                <View
                  style={[
                    styles.todayBadge,
                    { backgroundColor: theme.colors.accent },
                  ]}
                >
                  <Text style={[theme.typography.micro, { color: '#FFFFFF', fontSize: 9 }]}>
                    {t('common.today').toUpperCase()}
                  </Text>
                </View>
              )}
            </View>

            <View style={styles.badgesCluster}>
              <View
                style={[
                  styles.typePill,
                  {
                    backgroundColor: typeToken.bg,
                    borderColor: typeToken.border,
                  },
                ]}
              >
                <Text
                  style={[
                    theme.typography.micro,
                    { color: typeToken.fg },
                  ]}
                >
                  {getWorkoutTypeLabel(workout.type, t)}
                </Text>
              </View>

              <View
                style={[
                  styles.statusPill,
                  {
                    backgroundColor: statusVisual.bg,
                    borderColor: statusVisual.border,
                  },
                ]}
              >
                <Ionicons name={statusVisual.icon} size={11} color={statusVisual.fg} />
                <Text
                  style={[
                    theme.typography.micro,
                    { color: statusVisual.fg },
                  ]}
                >
                  {getWorkoutStatusLabel(status, t)}
                </Text>
              </View>
            </View>
          </View>

          {/* Workout Title & Surface */}
          <View style={styles.titleBlock}>
            <View style={styles.titleRow}>
              <Text
                numberOfLines={2}
                style={[
                  theme.typography.h3,
                  {
                    color: theme.colors.textPrimary,
                    flex: 1,
                    textDecorationLine: isSkipped ? 'line-through' : 'none',
                  },
                ]}
              >
                {expanded.title}
              </Text>
              <Ionicons
                name="chevron-forward"
                size={16}
                color={theme.colors.textMuted}
                style={{ marginTop: 2 }}
              />
            </View>

            {activeVariantObj.summary ? (
              <Text
                numberOfLines={2}
                style={[
                  theme.typography.caption,
                  { color: theme.colors.textSecondary },
                ]}
              >
                {activeVariantObj.summary}
              </Text>
            ) : null}
          </View>

          {/* Metrics Row */}
          {!isRest || expanded.totalEstimatedDurationSec > 0 ? (
            <View style={styles.metricsRow}>
              {expanded.totalEstimatedDistanceMeters > 0 && (
                <View style={styles.metricChip}>
                  <Ionicons name="navigate-outline" size={12} color={theme.colors.textMuted} />
                  <Text
                    style={[
                      theme.typography.monoStrong,
                      { color: theme.colors.textPrimary, fontSize: 13 },
                    ]}
                  >
                    {formatDistance(expanded.totalEstimatedDistanceMeters, unitSystem, 1)}
                  </Text>
                </View>
              )}

              {expanded.totalEstimatedDurationSec > 0 && (
                <View style={styles.metricChip}>
                  <Ionicons name="time-outline" size={12} color={theme.colors.textMuted} />
                  <Text
                    style={[
                      theme.typography.mono,
                      { color: theme.colors.textSecondary, fontSize: 12 },
                    ]}
                  >
                    {formatDuration(expanded.totalEstimatedDurationSec)}
                  </Text>
                </View>
              )}

              {displayedTss > 0 && (
                <View style={styles.metricChip}>
                  <Ionicons name="flame-outline" size={12} color={theme.colors.sky} />
                  <Text
                    style={[
                      theme.typography.mono,
                      { color: theme.colors.sky, fontSize: 12 },
                    ]}
                  >
                    {displayedTss} {t('common.tss')}
                  </Text>
                </View>
              )}

              {surfaceLabel && (
                <View
                  style={[
                    styles.metaTag,
                    { backgroundColor: theme.colors.surfaceMuted },
                  ]}
                >
                  <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                    {surfaceLabel}
                  </Text>
                </View>
              )}

              {workout.linkedActivityId && (
                <View
                  style={[
                    styles.metaTag,
                    { backgroundColor: theme.colors.emeraldSoft },
                  ]}
                >
                  <Ionicons name="link" size={10} color={theme.colors.emerald} />
                  <Text style={[theme.typography.micro, { color: theme.colors.emerald }]}>
                    {t('plan.linkedActivity')}
                  </Text>
                </View>
              )}
            </View>
          ) : null}

          {/* Visual Step Profile Preview or Rest Day Tip */}
          {expanded.steps.length > 0 ? (
            <View style={styles.stepPreviewWrap}>
              <WorkoutStepBar steps={expanded.steps} height={16} />
              {expanded.steps.length > 1 && (
                <Text
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.textMuted, fontVariant: ['tabular-nums'] },
                  ]}
                >
                  {pl(
                    locale,
                    `${expanded.steps.length} structured steps`,
                    `${expanded.steps.length} 个结构化分段`,
                  )}
                </Text>
              )}
            </View>
          ) : isRest ? (
            <View
              style={[
                styles.restTipBox,
                { backgroundColor: theme.colors.surfaceMuted, borderRadius: theme.radius.sm },
              ]}
            >
              <Ionicons name="leaf-outline" size={13} color={theme.colors.emerald} />
              <Text
                style={[
                  theme.typography.caption,
                  { color: theme.colors.textSecondary, flex: 1 },
                ]}
              >
                {t('plan.restDayTip')}
              </Text>
            </View>
          ) : null}
        </Pressable>

        {/* Interactive Plan A / Plan B Segmented Toggle (isolated from card modal press) */}
        {workout.alternative && (
          <View
            style={[
              styles.variantFooter,
              { borderTopColor: theme.colors.border },
            ]}
          >
            <View style={styles.variantHintWrap}>
              <Ionicons name="swap-horizontal" size={13} color={theme.colors.textMuted} />
              <Text
                numberOfLines={1}
                style={[
                  theme.typography.micro,
                  { color: theme.colors.textSecondary, flex: 1 },
                ]}
              >
                {activeChoice === 'A'
                  ? `${t('plan.variantB')}: ${workout.alternative.title}`
                  : `${t('plan.variantA')}: ${workout.primary.title}`}
              </Text>
            </View>

            <View
              style={[
                styles.segmentedTrack,
                {
                  backgroundColor: theme.colors.surfaceMuted,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              {(['A', 'B'] as const).map((choice) => {
                const selected = activeChoice === choice;
                return (
                  <Pressable
                    key={choice}
                    onPress={() => {
                      if (!selected) {
                        onToggleVariant(choice);
                      }
                    }}
                    style={[
                      styles.segmentBtn,
                      selected && {
                        backgroundColor:
                          choice === 'A' ? theme.colors.accent : theme.colors.purple,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={
                      choice === 'A' ? t('plan.variantA') : t('plan.variantB')
                    }
                  >
                    <Text
                      style={[
                        theme.typography.captionStrong,
                        {
                          color: selected ? '#FFFFFF' : theme.colors.textSecondary,
                          fontSize: 11,
                        },
                      ]}
                    >
                      {choice === 'A' ? t('plan.variantA') : t('plan.variantB')}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    overflow: 'hidden',
  },
  leftStripe: {
    width: 4,
  },
  cardInner: {
    flex: 1,
  },
  mainPressable: {
    padding: 13,
    gap: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  dateCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  todayBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  badgesCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  typePill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  titleBlock: {
    gap: 3,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  metricsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  metricChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  metaTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  stepPreviewWrap: {
    gap: 4,
    paddingTop: 2,
  },
  restTipBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  variantFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  variantHintWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flex: 1,
    flexShrink: 1,
  },
  segmentedTrack: {
    flexDirection: 'row',
    borderRadius: 10,
    borderWidth: 1,
    padding: 2,
    gap: 2,
    flexShrink: 0,
  },
  segmentBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    minWidth: 56,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
