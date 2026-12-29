import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  formatDistance,
  formatPace,
  type ActivityRecord,
} from '@openrunner/core';
import { useApp } from '../store/AppContext';
import { PrWallSection } from '../components/stats/PrWallSection';
import { FitnessCurveChart } from '../components/stats/FitnessCurveChart';
import { ShoeTrackerSection } from '../components/stats/ShoeTrackerSection';
import { RouteSvg } from '../components/stats/RouteSvg';
import { ActivityDetailModal } from '../components/stats/ActivityDetailModal';
import { WatchHrMergeModal } from '../components/stats/WatchHrMergeModal';
import { ShareRunCardModal } from '../components/stats/ShareRunCardModal';
import { formatElevation, formatShortDate } from '../components/stats/statsHelpers';

type ActivityFilter = 'all' | 'missing_hr';

export function StatsScreen({
  initialActivityId,
  onClearInitialActivity,
}: {
  initialActivityId?: string | null;
  onClearInitialActivity?: () => void;
}): React.ReactElement {
  const { activities, prs, profile, unitSystem, locale, theme, t } = useApp();
  const { colors, surface, typography } = theme;
  const isZine = theme.skinId === 'zine';
  const softAccentFg = isZine ? colors.textPrimary : colors.accent;

  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(
    initialActivityId ?? null,
  );
  const [mergeActivityId, setMergeActivityId] = useState<string | null>(null);
  const [shareActivityId, setShareActivityId] = useState<string | null>(null);
  const [mergeToast, setMergeToast] = useState<string | null>(null);

  // Auto-open ActivityDetailModal whenever navigation passes initialActivityId
  useEffect(() => {
    if (initialActivityId) {
      setSelectedActivityId(initialActivityId);
    }
  }, [initialActivityId]);

  const missingHrCount = useMemo(
    () => activities.filter((a) => !a.avgHr || a.avgHr <= 0).length,
    [activities],
  );

  const filteredActivities = useMemo(() => {
    if (activityFilter === 'missing_hr') {
      return activities.filter((a) => !a.avgHr || a.avgHr <= 0);
    }
    return activities;
  }, [activities, activityFilter]);

  const prActivityIds = useMemo(() => {
    const set = new Set<string>();
    for (const pr of prs) {
      if (pr.activityId) set.add(pr.activityId);
    }
    return set;
  }, [prs]);

  // Always resolve modal activities from live store state so updates appear immediately
  const selectedActivity = useMemo(
    () => (selectedActivityId ? activities.find((a) => a.id === selectedActivityId) ?? null : null),
    [activities, selectedActivityId],
  );
  const mergeActivity = useMemo(
    () => (mergeActivityId ? activities.find((a) => a.id === mergeActivityId) ?? null : null),
    [activities, mergeActivityId],
  );
  const shareActivity = useMemo(
    () => (shareActivityId ? activities.find((a) => a.id === shareActivityId) ?? null : null),
    [activities, shareActivityId],
  );

  const handleCloseDetail = useCallback(() => {
    setSelectedActivityId(null);
    onClearInitialActivity?.();
  }, [onClearInitialActivity]);

  const handleOpenSensorHrMerge = useCallback((activity: ActivityRecord) => {
    setMergeActivityId(activity.id);
  }, []);

  const handleOpenShareCard = useCallback((activity: ActivityRecord) => {
    setShareActivityId(activity.id);
  }, []);

  const handleHrMerged = useCallback(
    (updated: ActivityRecord) => {
      const tpCount = (updated.trackpoints ?? []).filter(
        (tp) => tp.hrBpm !== undefined && tp.hrBpm > 0,
      ).length;
      setMergeToast(
        t('stats.watchHrSuccess', {
          count: tpCount,
          avgHr: updated.avgHr ?? 0,
          maxHr: updated.maxHr ?? 0,
        }),
      );
      setTimeout(() => setMergeToast(null), 4000);
    },
    [t],
  );

  const totalDistanceMeters = useMemo(
    () => activities.reduce((acc, a) => acc + a.distanceMeters, 0),
    [activities],
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Top Athletic Header */}
        <View style={styles.screenHeader}>
          <View style={styles.headerTitleBlock}>
            <Text style={[typography.h1, { color: colors.textPrimary }]}>
              {t('stats.title')}
            </Text>
            <Text style={[typography.caption, { color: colors.textSecondary }]}>
              {profile.displayName} · {activities.length}{' '}
              {locale === 'zh-CN' ? '次记录' : 'runs'} ·{' '}
              {formatDistance(totalDistanceMeters, unitSystem, 1)}
            </Text>
          </View>

          {missingHrCount > 0 && (
            <Pressable
              onPress={() =>
                setActivityFilter((prev) => (prev === 'missing_hr' ? 'all' : 'missing_hr'))
              }
              style={({ pressed }) => [
                styles.missingHrHeaderPill,
                {
                  backgroundColor:
                    activityFilter === 'missing_hr' ? colors.accent : colors.accentSoft,
                  borderRadius: surface.pillRadius,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Ionicons
                name="pulse-outline"
                size={13}
                color={activityFilter === 'missing_hr' ? colors.accentText : softAccentFg}
              />
              <Text
                style={[
                  typography.captionStrong,
                  {
                    color: activityFilter === 'missing_hr' ? colors.accentText : softAccentFg,
                  },
                ]}
              >
                {missingHrCount} {locale === 'zh-CN' ? '待融合心率' : 'No HR'}
              </Text>
            </Pressable>
          )}
        </View>

        {/* Merge Confirmation Toast */}
        {mergeToast && (
          <View
            style={[
              styles.toastBanner,
              {
                backgroundColor: colors.emeraldSoft,
                borderRadius: surface.buttonRadius,
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={18} color={colors.emerald} />
            <Text style={[typography.captionStrong, { color: colors.emerald, flex: 1 }]}>
              {mergeToast}
            </Text>
          </View>
        )}

        {/* 1. PR Wall + Fitness Anchor */}
        <PrWallSection onSelectActivity={(id) => setSelectedActivityId(id)} />

        {/* 2. Fitness / Fatigue / Form Chart (CTL / ATL / TSB) */}
        <FitnessCurveChart />

        {/* 3. Recent Activities Feed */}
        <View style={styles.sectionBlock}>
          <View style={styles.feedHeaderRow}>
            <View style={styles.feedTitleBlock}>
              <Text style={[typography.h2, { color: colors.textPrimary }]}>
                {t('stats.recentActivities')}
              </Text>
              <Text style={[typography.caption, { color: colors.textSecondary }]}>
                {locale === 'zh-CN'
                  ? '点击查看轨迹、分段、.gpx/.fit 心率融合与分享卡片'
                  : 'Tap any run for route map, splits, .gpx/.fit HR merge & share cards'}
              </Text>
            </View>

            <View
              style={[
                surface.subtleWellStyle,
                styles.filterBar,
                { borderRadius: surface.buttonRadius },
              ]}
            >
              <Pressable
                onPress={() => setActivityFilter('all')}
                style={[
                  styles.filterBtn,
                  {
                    borderRadius: Math.max(4, surface.buttonRadius - 2),
                    backgroundColor: activityFilter === 'all' ? colors.accent : 'transparent',
                  },
                ]}
              >
                <Text
                  style={[
                    typography.micro,
                    {
                      color:
                        activityFilter === 'all' ? colors.accentText : colors.textSecondary,
                    },
                  ]}
                >
                  {locale === 'zh-CN' ? `全部 (${activities.length})` : `All (${activities.length})`}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setActivityFilter('missing_hr')}
                style={[
                  styles.filterBtn,
                  {
                    borderRadius: Math.max(4, surface.buttonRadius - 2),
                    backgroundColor:
                      activityFilter === 'missing_hr' ? colors.accent : 'transparent',
                  },
                ]}
              >
                <Text
                  style={[
                    typography.micro,
                    {
                      color:
                        activityFilter === 'missing_hr'
                          ? colors.accentText
                          : colors.textSecondary,
                    },
                  ]}
                >
                  {locale === 'zh-CN'
                    ? `缺心率 (${missingHrCount})`
                    : `No HR (${missingHrCount})`}
                </Text>
              </Pressable>
            </View>
          </View>

          {filteredActivities.length === 0 ? (
            <View style={[surface.cardStyle, styles.emptyCard]}>
              <Ionicons name="checkmark-done-circle-outline" size={24} color={colors.emerald} />
              <Text style={[typography.body, { color: colors.textSecondary }]}>
                {activityFilter === 'missing_hr'
                  ? locale === 'zh-CN'
                    ? '所有跑步记录均已包含心率数据！'
                    : 'Every run already has heart-rate telemetry!'
                  : t('common.noData')}
              </Text>
            </View>
          ) : (
            filteredActivities.map((act) => {
              const hasHr = act.avgHr !== undefined && act.avgHr > 0;
              const isPrRun = prActivityIds.has(act.id);

              return (
                <Pressable
                  key={act.id}
                  onPress={() => setSelectedActivityId(act.id)}
                  style={({ pressed }) => [
                    surface.cardStyle,
                    styles.activityRow,
                    { opacity: pressed ? 0.88 : 1 },
                  ]}
                >
                  {/* Compact Route SVG Preview */}
                  <View style={[surface.subtleWellStyle, styles.miniRouteBox]}>
                    <RouteSvg
                      trackpoints={act.trackpoints}
                      width={66}
                      height={54}
                      padding={7}
                      strokeWidth={2.2}
                      showMarkers={false}
                    />
                  </View>

                  {/* Center Info & Telemetry */}
                  <View style={styles.activityBody}>
                    <View style={styles.activityTopLine}>
                      <Text
                        numberOfLines={1}
                        style={[typography.h3, { color: colors.textPrimary, flex: 1 }]}
                      >
                        {act.title || (locale === 'zh-CN' ? '户外跑步' : 'Outdoor Run')}
                      </Text>
                      <Text style={[typography.micro, { color: colors.textMuted }]}>
                        {formatShortDate(act.startedAt, locale)}
                      </Text>
                    </View>

                    {/* Primary Distance + Pace + Elev */}
                    <View style={styles.activityPrimaryStats}>
                      <Text style={[typography.monoStrong, { color: colors.textPrimary }]}>
                        {formatDistance(act.distanceMeters, unitSystem, 2)}
                      </Text>
                      <Text style={[typography.micro, { color: colors.textMuted }]}>·</Text>
                      <Text style={[typography.monoStrong, { color: colors.accent }]}>
                        {formatPace(act.avgPaceSecPerKm, unitSystem)}
                      </Text>
                      <Text style={[typography.micro, { color: colors.textMuted }]}>·</Text>
                      <Text style={[typography.micro, { color: colors.textSecondary }]}>
                        ▲ {formatElevation(act.elevationGainMeters, unitSystem)}
                      </Text>
                    </View>

                    {/* Compact Metadata & Merge Action Pill Row */}
                    <View style={styles.pillsRow}>
                      {act.avgGapSecPerKm !== undefined && (
                        <View
                          style={[
                            styles.miniPill,
                            {
                              backgroundColor: colors.emeraldSoft,
                              borderRadius: surface.pillRadius,
                            },
                          ]}
                        >
                          <Text style={[typography.micro, { color: colors.emerald }]}>
                            GAP {formatPace(act.avgGapSecPerKm, unitSystem, false)}
                          </Text>
                        </View>
                      )}

                      {hasHr ? (
                        <View
                          style={[
                            styles.miniPill,
                            {
                              backgroundColor: colors.dangerSoft,
                              borderRadius: surface.pillRadius,
                            },
                          ]}
                        >
                          <Ionicons name="heart" size={10} color={colors.danger} />
                          <Text style={[typography.micro, { color: colors.danger }]}>
                            {act.avgHr} {t('common.bpm')}
                          </Text>
                        </View>
                      ) : (
                        <Pressable
                          onPress={(e) => {
                            e.stopPropagation();
                            handleOpenSensorHrMerge(act);
                          }}
                          style={({ pressed }) => [
                            styles.mergeActionPill,
                            {
                              backgroundColor: pressed ? colors.accent : colors.accentSoft,
                              borderRadius: surface.pillRadius,
                            },
                          ]}
                        >
                          {({ pressed }) => (
                            <>
                              <Ionicons
                                name="pulse-outline"
                                size={11}
                                color={pressed ? colors.accentText : softAccentFg}
                              />
                              <Text
                                style={[
                                  typography.micro,
                                  { color: pressed ? colors.accentText : softAccentFg },
                                ]}
                              >
                                {locale === 'zh-CN'
                                  ? '融合 .gpx / .fit 心率'
                                  : 'Merge .gpx / .fit HR'}
                              </Text>
                            </>
                          )}
                        </Pressable>
                      )}

                      {isPrRun && (
                        <View
                          style={[
                            styles.miniPill,
                            {
                              backgroundColor: colors.purpleSoft,
                              borderRadius: surface.pillRadius,
                            },
                          ]}
                        >
                          <Ionicons name="trophy" size={10} color={colors.purple} />
                          <Text style={[typography.micro, { color: colors.purple }]}>
                            PR
                          </Text>
                        </View>
                      )}
                    </View>
                  </View>

                  <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
                </Pressable>
              );
            })
          )}
        </View>

        {/* 4. Running Shoes & Gear Mileage Tracker */}
        <ShoeTrackerSection />
      </ScrollView>

      {/* Modals (mutually exclusive visible flags prevent iOS dual-modal stacking glitches) */}
      <ActivityDetailModal
        visible={selectedActivity !== null && mergeActivity === null && shareActivity === null}
        activity={selectedActivity}
        onClose={handleCloseDetail}
        onOpenWatchHrMerge={handleOpenSensorHrMerge}
        onOpenShareCard={handleOpenShareCard}
      />

      <WatchHrMergeModal
        visible={mergeActivity !== null}
        activity={mergeActivity}
        onClose={() => setMergeActivityId(null)}
        onMerged={handleHrMerged}
      />

      <ShareRunCardModal
        visible={shareActivity !== null}
        activity={shareActivity}
        onClose={() => setShareActivityId(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 42,
    gap: 20,
  },
  screenHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerTitleBlock: {
    flex: 1,
    gap: 2,
  },
  missingHrHeaderPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  sectionBlock: {
    gap: 10,
  },
  feedHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
  },
  feedTitleBlock: {
    flex: 1,
    minWidth: 180,
    gap: 2,
  },
  filterBar: {
    flexDirection: 'row',
    padding: 3,
    gap: 2,
  },
  filterBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  emptyCard: {
    padding: 20,
    alignItems: 'center',
    gap: 6,
  },
  activityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    gap: 12,
  },
  miniRouteBox: {
    width: 68,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  activityBody: {
    flex: 1,
    gap: 4,
  },
  activityTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  activityPrimaryStats: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  pillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  miniPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  mergeActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
});
