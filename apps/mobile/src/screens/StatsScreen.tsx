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

  const handleOpenWatchHrMerge = useCallback((activity: ActivityRecord) => {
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
    <View style={[styles.screen, { backgroundColor: theme.colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Top Athletic Header */}
        <View style={styles.screenHeader}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[theme.typography.h1, { color: theme.colors.textPrimary }]}>
              {t('stats.title')}
            </Text>
            <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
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
              style={[
                styles.missingHrHeaderPill,
                {
                  backgroundColor: theme.colors.amberSoft,
                  borderColor: theme.colors.amber,
                },
              ]}
            >
              <Ionicons name="watch-outline" size={14} color={theme.colors.amber} />
              <Text style={[theme.typography.captionStrong, { color: theme.colors.amber }]}>
                {missingHrCount} {locale === 'zh-CN' ? '待合并心率' : 'HR Merge'}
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
                backgroundColor: theme.colors.emeraldSoft,
                borderColor: theme.colors.emerald,
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={18} color={theme.colors.emerald} />
            <Text style={[theme.typography.captionStrong, { color: theme.colors.emerald, flex: 1 }]}>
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
            <View style={{ flex: 1 }}>
              <Text style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
                {t('stats.recentActivities')}
              </Text>
              <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                {locale === 'zh-CN'
                  ? '点击查看轨迹、分段、手表心率回填与分享卡片'
                  : 'Tap any run for route map, splits, Watch HR merge & share cards'}
              </Text>
            </View>

            <View
              style={[
                styles.filterBar,
                { backgroundColor: theme.colors.surfaceMuted, borderColor: theme.colors.border },
              ]}
            >
              <Pressable
                onPress={() => setActivityFilter('all')}
                style={[
                  styles.filterBtn,
                  activityFilter === 'all' && {
                    backgroundColor: theme.colors.surfaceElevated,
                    borderColor: theme.colors.borderStrong,
                  },
                ]}
              >
                <Text
                  style={[
                    theme.typography.micro,
                    {
                      color:
                        activityFilter === 'all'
                          ? theme.colors.textPrimary
                          : theme.colors.textMuted,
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
                  activityFilter === 'missing_hr' && {
                    backgroundColor: theme.colors.amberSoft,
                    borderColor: theme.colors.amber,
                  },
                ]}
              >
                <Text
                  style={[
                    theme.typography.micro,
                    {
                      color:
                        activityFilter === 'missing_hr'
                          ? theme.colors.amber
                          : missingHrCount > 0
                            ? theme.colors.amber
                            : theme.colors.textMuted,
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
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
            >
              <Ionicons name="checkmark-done-circle-outline" size={24} color={theme.colors.emerald} />
              <Text style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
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
                    styles.activityRow,
                    theme.shadows.card,
                    {
                      backgroundColor: theme.colors.surface,
                      borderColor: !hasHr ? theme.colors.amber : theme.colors.border,
                      borderRadius: theme.radius.md,
                      opacity: pressed ? 0.9 : 1,
                    },
                  ]}
                >
                  {/* Mini Route SVG Outline */}
                  <View
                    style={[
                      styles.miniRouteBox,
                      {
                        backgroundColor: theme.colors.surfaceMuted,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <RouteSvg
                      trackpoints={act.trackpoints}
                      width={66}
                      height={54}
                      padding={7}
                      strokeWidth={2.2}
                      showMarkers={false}
                    />
                  </View>

                  {/* Center Info & Telemetry Pills */}
                  <View style={styles.activityBody}>
                    <View style={styles.activityTopLine}>
                      <Text
                        numberOfLines={1}
                        style={[theme.typography.h3, { color: theme.colors.textPrimary, flex: 1 }]}
                      >
                        {act.title || (locale === 'zh-CN' ? '户外跑步' : 'Outdoor Run')}
                      </Text>
                      <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                        {formatShortDate(act.startedAt, locale)}
                      </Text>
                    </View>

                    {/* Primary Distance + Pace + Elev */}
                    <View style={styles.activityPrimaryStats}>
                      <Text
                        style={[
                          theme.typography.monoStrong,
                          { color: theme.colors.textPrimary },
                        ]}
                      >
                        {formatDistance(act.distanceMeters, unitSystem, 2)}
                      </Text>
                      <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                        ·
                      </Text>
                      <Text
                        style={[
                          theme.typography.monoStrong,
                          { color: theme.colors.accentText },
                        ]}
                      >
                        {formatPace(act.avgPaceSecPerKm, unitSystem)}
                      </Text>
                      <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                        ·
                      </Text>
                      <Text style={[theme.typography.micro, { color: theme.colors.sky }]}>
                        ▲ {formatElevation(act.elevationGainMeters, unitSystem)}
                      </Text>
                    </View>

                    {/* Bottom Pills Row: GAP, HR or Amber Merge Watch HR Badge, PR */}
                    <View style={styles.pillsRow}>
                      {act.avgGapSecPerKm !== undefined && (
                        <View
                          style={[
                            styles.miniPill,
                            { backgroundColor: theme.colors.emeraldSoft },
                          ]}
                        >
                          <Text style={[theme.typography.micro, { color: theme.colors.emerald }]}>
                            GAP {formatPace(act.avgGapSecPerKm, unitSystem, false)}
                          </Text>
                        </View>
                      )}

                      {hasHr ? (
                        <View
                          style={[
                            styles.miniPill,
                            {
                              backgroundColor: theme.colors.dangerSoft,
                            },
                          ]}
                        >
                          <Ionicons name="heart" size={10} color={theme.colors.danger} />
                          <Text style={[theme.typography.micro, { color: theme.colors.danger }]}>
                            {act.avgHr} {t('common.bpm')}
                          </Text>
                        </View>
                      ) : (
                        <Pressable
                          onPress={(e) => {
                            e.stopPropagation();
                            handleOpenWatchHrMerge(act);
                          }}
                          style={({ pressed }) => [
                            styles.mergeBadgePill,
                            {
                              backgroundColor: pressed
                                ? theme.colors.amber
                                : theme.colors.amberSoft,
                              borderColor: theme.colors.amber,
                            },
                          ]}
                        >
                          <Ionicons name="watch-outline" size={11} color={theme.colors.amber} />
                          <Text style={[theme.typography.micro, { color: theme.colors.amber }]}>
                            {t('stats.watchHrMergeAction')}
                          </Text>
                        </Pressable>
                      )}

                      {isPrRun && (
                        <View
                          style={[
                            styles.miniPill,
                            { backgroundColor: theme.colors.purpleSoft },
                          ]}
                        >
                          <Ionicons name="trophy" size={10} color={theme.colors.purple} />
                          <Text style={[theme.typography.micro, { color: theme.colors.purple }]}>
                            PR
                          </Text>
                        </View>
                      )}
                    </View>
                  </View>

                  <Ionicons name="chevron-forward" size={16} color={theme.colors.textMuted} />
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
        onOpenWatchHrMerge={handleOpenWatchHrMerge}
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
  missingHrHeaderPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9999,
    borderWidth: 1,
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  sectionBlock: {
    gap: 11,
  },
  feedHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
  },
  filterBar: {
    flexDirection: 'row',
    borderRadius: 10,
    borderWidth: 1,
    padding: 2,
    gap: 2,
  },
  filterBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  emptyCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 20,
    alignItems: 'center',
    gap: 6,
  },
  activityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    padding: 11,
    gap: 11,
  },
  miniRouteBox: {
    width: 68,
    height: 56,
    borderRadius: 11,
    borderWidth: 1,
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
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 9999,
  },
  mergeBadgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 9999,
    borderWidth: 1,
  },
});
