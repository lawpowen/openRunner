import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type {
  ExpandedWorkout,
  PlannedWorkout,
  VariantChoice,
  WorkoutStatus,
} from '@openrunner/core';
import { formatDistance, formatDuration, formatPaceRange } from '@openrunner/core';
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
  const isModified = status === 'modified';
  const isRest = workout.type === 'rest';

  const activeChoice: VariantChoice =
    workout.activeVariant === 'B' && workout.alternative ? 'B' : 'A';
  const activeVariantObj =
    activeChoice === 'B' && workout.alternative ? workout.alternative : workout.primary;
  const surfaceLabel = getSurfaceLabel(activeVariantObj.surface, locale);

  const typeZone = getWorkoutTypePaceZone(workout.type);
  const typeToken = theme.colors.paceZones[typeZone];

  const displayedTss = Math.round(
    expanded.estimatedTss > 0 ? expanded.estimatedTss : (workout.estimatedTss ?? 0),
  );

  // Compact primary work pace readout for the distance/pace telemetry line
  const primaryPaceStep =
    expanded.steps.find((s) => s.role === 'work' && s.resolvedPaceRangeSecPerKm) ??
    expanded.steps.find((s) => s.resolvedPaceRangeSecPerKm);
  const primaryPaceText = primaryPaceStep?.resolvedPaceRangeSecPerKm
    ? formatPaceRange(primaryPaceStep.resolvedPaceRangeSecPerKm, unitSystem)
    : null;

  const segRadius = Math.max(4, theme.surface.buttonRadius - 2);
  const showAlpineLeftBar = theme.skinId === 'alpine';

  return (
    <View
      style={[
        styles.card,
        showAlpineLeftBar && styles.cardWithLeftBar,
        theme.surface.cardStyle,
        isSkipped && styles.cardSkipped,
      ]}
    >
      {/* Alpine Topo Slate tactical 3px left accent bar */}
      {showAlpineLeftBar && (
        <View
          style={[
            styles.alpineLeftBar,
            {
              backgroundColor: isToday
                ? theme.colors.accent
                : isCompleted
                  ? theme.colors.emerald
                  : typeToken.solid,
            },
          ]}
        />
      )}

      <View style={styles.cardBody}>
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
        {/* 1. Small Uppercase Day / Type Label + Quiet Status */}
        <View style={styles.topRow}>
          <View style={styles.dayTypeCluster}>
            <Text
              style={[
                theme.typography.label,
                {
                  color: isToday ? theme.colors.accent : theme.colors.textMuted,
                },
              ]}
            >
              {getWeekdayLabel(workout.dayOfWeek, t)}
              {workout.date ? ` · ${formatShortDate(workout.date, locale)}` : ''}
            </Text>

            {isToday && (
              <View
                style={[
                  styles.todayPill,
                  {
                    backgroundColor: theme.colors.accent,
                    borderRadius: theme.surface.pillRadius,
                  },
                ]}
              >
                <Text
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.accentText, fontSize: 9, lineHeight: 12 },
                  ]}
                >
                  {t('common.today').toUpperCase()}
                </Text>
              </View>
            )}

            <Text style={[theme.typography.label, { color: theme.colors.borderStrong }]}>
              /
            </Text>

            <View style={styles.typeInline}>
              <View style={[styles.typeDot, { backgroundColor: typeToken.solid }]} />
              <Text
                style={[
                  theme.typography.label,
                  { color: theme.colors.textSecondary },
                ]}
              >
                {getWorkoutTypeLabel(workout.type, t)}
              </Text>
            </View>
          </View>

          {/* Quiet Status Indicator */}
          <View style={styles.statusCluster}>
            {isCompleted ? (
              <View style={styles.statusInline}>
                <Ionicons name="checkmark-circle" size={14} color={theme.colors.emerald} />
                <Text style={[theme.typography.micro, { color: theme.colors.emerald }]}>
                  {getWorkoutStatusLabel(status, t)}
                </Text>
              </View>
            ) : isSkipped ? (
              <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                {getWorkoutStatusLabel(status, t)}
              </Text>
            ) : isModified ? (
              <Text style={[theme.typography.micro, { color: theme.colors.amber }]}>
                {getWorkoutStatusLabel(status, t)}
              </Text>
            ) : null}

            <Ionicons
              name="chevron-forward"
              size={15}
              color={theme.colors.textMuted}
            />
          </View>
        </View>

        {/* 2. Bold Workout Title */}
        <View style={styles.titleBlock}>
          <Text
            numberOfLines={2}
            style={[
              theme.typography.h3,
              {
                color: theme.colors.textPrimary,
                textDecorationLine: isSkipped ? 'line-through' : 'none',
              },
            ]}
          >
            {expanded.title}
          </Text>

          {activeVariantObj.summary ? (
            <Text
              numberOfLines={1}
              style={[
                theme.typography.caption,
                { color: theme.colors.textSecondary },
              ]}
            >
              {activeVariantObj.summary}
            </Text>
          ) : null}
        </View>

        {/* 3. Compact Distance / Pace / Duration / TSS Line */}
        {(!isRest || expanded.totalEstimatedDurationSec > 0) && (
          <View style={styles.metricsRow}>
            {expanded.totalEstimatedDistanceMeters > 0 && (
              <Text
                style={[
                  theme.typography.monoStrong,
                  { color: theme.colors.textPrimary, fontSize: 13 },
                ]}
              >
                {formatDistance(expanded.totalEstimatedDistanceMeters, unitSystem, 1)}
              </Text>
            )}

            {primaryPaceText && (
              <View style={styles.inlineMetric}>
                <View style={[styles.metricSep, { backgroundColor: theme.colors.borderStrong }]} />
                <Text
                  style={[
                    theme.typography.mono,
                    { color: theme.colors.textSecondary, fontSize: 12 },
                  ]}
                >
                  {primaryPaceText}
                </Text>
              </View>
            )}

            {expanded.totalEstimatedDurationSec > 0 && (
              <View style={styles.inlineMetric}>
                <View style={[styles.metricSep, { backgroundColor: theme.colors.borderStrong }]} />
                <Text
                  style={[
                    theme.typography.mono,
                    { color: theme.colors.textMuted, fontSize: 12 },
                  ]}
                >
                  {formatDuration(expanded.totalEstimatedDurationSec)}
                </Text>
              </View>
            )}

            {displayedTss > 0 && (
              <View style={styles.inlineMetric}>
                <View style={[styles.metricSep, { backgroundColor: theme.colors.borderStrong }]} />
                <Text
                  style={[
                    theme.typography.mono,
                    { color: theme.colors.textMuted, fontSize: 12 },
                  ]}
                >
                  {displayedTss} {t('common.tss')}
                </Text>
              </View>
            )}

            {surfaceLabel && (
              <View
                style={[
                  styles.quietTag,
                  {
                    backgroundColor: theme.colors.surfaceMuted,
                    borderRadius: Math.max(4, theme.surface.buttonRadius - 4),
                  },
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
                  styles.quietTag,
                  {
                    backgroundColor: theme.colors.emeraldSoft,
                    borderRadius: Math.max(4, theme.surface.buttonRadius - 4),
                  },
                ]}
              >
                <Ionicons name="link" size={10} color={theme.colors.emerald} />
                <Text style={[theme.typography.micro, { color: theme.colors.emerald }]}>
                  {t('plan.linkedActivity')}
                </Text>
              </View>
            )}
          </View>
        )}

        {/* 4. Minimalist WorkoutStepBar (or quiet Rest Day line) */}
        {expanded.steps.length > 0 ? (
          <View style={styles.stepPreviewWrap}>
            <WorkoutStepBar steps={expanded.steps} height={13} />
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
          <View style={styles.restLine}>
            <Ionicons name="leaf-outline" size={13} color={theme.colors.emerald} />
            <Text
              numberOfLines={2}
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

      {/* Quiet Segmented A | B Hardware Toggle (isolated from card modal press) */}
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
                theme.typography.caption,
                { color: theme.colors.textSecondary, flex: 1, fontSize: 11 },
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
              theme.surface.subtleWellStyle,
              { borderRadius: segRadius + 2 },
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
                    { borderRadius: segRadius },
                    selected && {
                      backgroundColor: theme.colors.accent,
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
                        color: selected
                          ? theme.colors.accentText
                          : theme.colors.textSecondary,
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
    overflow: 'hidden',
  },
  cardWithLeftBar: {
    flexDirection: 'row',
  },
  alpineLeftBar: {
    width: 3,
  },
  cardBody: {
    flex: 1,
  },
  cardSkipped: {
    opacity: 0.65,
  },
  mainPressable: {
    padding: 14,
    gap: 7,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  dayTypeCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
    flex: 1,
  },
  todayPill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  typeInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  typeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  statusInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  titleBlock: {
    gap: 2,
  },
  metricsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexWrap: 'wrap',
  },
  inlineMetric: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  metricSep: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
  },
  quietTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  stepPreviewWrap: {
    gap: 4,
    paddingTop: 3,
  },
  restLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 2,
  },
  variantFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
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
    padding: 3,
    gap: 2,
    flexShrink: 0,
  },
  segmentBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    minWidth: 54,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
