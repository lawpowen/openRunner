import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  formatDistance,
  formatDuration,
  formatPace,
  type ActivityRecord,
} from '@openrunner/core';
import { useCoreApp, useTheme } from '../../store/AppContext';
import { getWeekdayLabel, pl } from './planHelpers';

export interface FreeRunCardProps {
  activity: ActivityRecord;
  dayOfWeek: number;
  isToday: boolean;
  onPressDetails: () => void;
  onShareActivity?: (activity: ActivityRecord) => void;
}

export function FreeRunCard({
  activity,
  dayOfWeek,
  isToday,
  onPressDetails,
  onShareActivity,
}: FreeRunCardProps): React.ReactElement {
  const { unitSystem, locale, t } = useCoreApp();
  const { theme } = useTheme();
  const { colors, surface, skinId } = theme;

  const isZine = skinId === 'zine';
  const isHeritage = skinId === 'heritage';
  const isAlpine = skinId === 'alpine';

  const dayPrefix = isToday
    ? pl(locale, 'TODAY', '今日')
    : getWeekdayLabel(dayOfWeek, t).toUpperCase();

  const tagFg = isZine ? colors.textPrimary : colors.accent;

  const roundedTrimp =
    activity.computedTrimp !== undefined ? Math.round(activity.computedTrimp) : 0;
  const roundedRtss =
    activity.computedRtss !== undefined ? Math.round(activity.computedRtss) : 0;
  const loadText =
    roundedTrimp > 0 ? `TRIMP ${roundedTrimp}` : roundedRtss > 0 ? `TSS ${roundedRtss}` : null;

  const title =
    activity.title?.trim() || pl(locale, 'Free Run', '自由跑');

  const durationSec = activity.movingSec > 0 ? activity.movingSec : activity.elapsedSec;
  const metricsParts: string[] = [];
  if (activity.distanceMeters > 0) {
    metricsParts.push(formatDistance(activity.distanceMeters, unitSystem, 2));
  }
  if (activity.avgPaceSecPerKm > 0) {
    metricsParts.push(formatPace(activity.avgPaceSecPerKm, unitSystem));
  }
  if (durationSec > 0) {
    metricsParts.push(formatDuration(durationSec));
  }
  if (activity.avgHr !== undefined && activity.avgHr > 0) {
    metricsParts.push(`♥ ${activity.avgHr}`);
  }
  const metricsLine = metricsParts.join(' · ');

  return (
    <View
      style={[
        styles.card,
        surface.cardStyle,
        isAlpine && styles.cardAlpineRow,
      ]}
    >
      {isAlpine && (
        <View style={[styles.alpineBar, { backgroundColor: colors.success }]} />
      )}

      <View style={styles.cardInner}>
        <View style={styles.headerRow}>
          <Pressable
            onPress={onPressDetails}
            style={({ pressed }) => [styles.headerLeft, { opacity: pressed ? 0.84 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel={title}
          >
            <View style={styles.microRow}>
              <Text
                numberOfLines={1}
                style={[
                  styles.microLabel,
                  { color: isToday ? colors.accent : colors.textSecondary },
                ]}
              >
                {dayPrefix}
              </Text>

              <View
                style={[
                  styles.freeRunTag,
                  {
                    backgroundColor: colors.accentSoft,
                    borderWidth: isZine ? 1.5 : 0,
                    borderColor: isZine ? '#0D0D0D' : 'transparent',
                  },
                ]}
              >
                <Ionicons name="flash-outline" size={10} color={tagFg} />
                <Text style={[styles.freeRunTagText, { color: tagFg }]}>
                  {pl(locale, 'FREE RUN', '自由跑')}
                </Text>
              </View>

              {loadText ? (
                <Text style={[styles.loadMicro, { color: colors.textMuted }]}>
                  {loadText}
                </Text>
              ) : null}

              <Ionicons name="checkmark-circle" size={12} color={colors.success} />
            </View>

            <Text
              numberOfLines={1}
              style={[
                styles.title,
                {
                  color: colors.textPrimary,
                  fontFamily: isHeritage ? surface.displayFontFamily : undefined,
                },
              ]}
            >
              {title}
            </Text>

            {metricsLine ? (
              <Text
                numberOfLines={1}
                style={[
                  styles.subtitle,
                  { color: colors.textSecondary, fontVariant: ['tabular-nums'] },
                ]}
              >
                {metricsLine}
              </Text>
            ) : null}
          </Pressable>

          {onShareActivity ? (
            <Pressable
              onPress={() => onShareActivity(activity)}
              hitSlop={4}
              style={[
                styles.cardChip,
                {
                  backgroundColor: colors.accentSoft,
                  borderRadius: 6,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={pl(locale, 'Card view', '卡片视图')}
            >
              <Text style={[styles.cardChipText, { color: tagFg }]}>
                {pl(locale, 'Card', '卡片')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: 'hidden',
  },
  cardAlpineRow: {
    flexDirection: 'row',
  },
  alpineBar: {
    width: 3,
  },
  cardInner: {
    flex: 1,
    padding: 16,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
  },
  microRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  microLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  freeRunTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  freeRunTagText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  loadMicro: {
    fontSize: 10,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  title: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
    marginTop: 4,
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 3,
  },
  cardChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    flexShrink: 0,
  },
  cardChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
});
