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
import { RacePredictionCard } from '../components/stats/RacePredictionCard';
import { FitnessCurveChart } from '../components/stats/FitnessCurveChart';
import { ShoeTrackerSection } from '../components/stats/ShoeTrackerSection';
import { RouteSvg } from '../components/stats/RouteSvg';
import { ActivityDetailModal } from '../components/stats/ActivityDetailModal';
import { WatchHrMergeModal } from '../components/stats/WatchHrMergeModal';
import {
  CheckerboardBackdrop,
  ShareRunCardModal,
} from '../components/stats/ShareRunCardModal';
import { formatShortDate } from '../components/stats/statsHelpers';

type ActivityFilter = 'all' | 'missing_hr';

const DEFAULT_VISIBLE_RUNS = 2;

export function StatsScreen({
  initialActivityId,
  onClearInitialActivity,
}: {
  initialActivityId?: string | null;
  onClearInitialActivity?: () => void;
}): React.ReactElement {
  const { activities, profile, unitSystem, locale, theme, t } = useApp();
  const { colors, surface, typography } = theme;
  const isZine = theme.skinId === 'zine';
  const isChrono = theme.skinId === 'chrono';
  const softAccentFg = isZine ? colors.textPrimary : colors.accent;

  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [shareStickerMode, setShareStickerMode] = useState(false);
  const [anchorEditorOpen, setAnchorEditorOpen] = useState(false);

  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(
    initialActivityId ?? null,
  );
  const [mergeActivityId, setMergeActivityId] = useState<string | null>(null);
  const [shareActivityId, setShareActivityId] = useState<string | null>(null);
  const [shareInitialVariant, setShareInitialVariant] = useState<
    'dark_card' | 'transparent_sticker'
  >('dark_card');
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

  const visibleActivities = useMemo(() => {
    if (activityFilter === 'missing_hr' || showAllRuns) {
      return filteredActivities;
    }
    return filteredActivities.slice(0, DEFAULT_VISIBLE_RUNS);
  }, [activityFilter, filteredActivities, showAllRuns]);

  // Featured run for inline Transparent Overlay Sticker preview (latest GPS run)
  const featuredActivity = useMemo(
    () =>
      activities.find((a) => (a.trackpoints?.length ?? 0) >= 2) ??
      activities[0] ??
      null,
    [activities],
  );

  // Always resolve modal activities from live store state so updates appear immediately
  const selectedActivity = useMemo(
    () =>
      selectedActivityId
        ? activities.find((a) => a.id === selectedActivityId) ?? null
        : null,
    [activities, selectedActivityId],
  );
  const mergeActivity = useMemo(
    () =>
      mergeActivityId
        ? activities.find((a) => a.id === mergeActivityId) ?? null
        : null,
    [activities, mergeActivityId],
  );
  const shareActivity = useMemo(
    () =>
      shareActivityId
        ? activities.find((a) => a.id === shareActivityId) ?? null
        : null,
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
    setShareInitialVariant('dark_card');
    setShareActivityId(activity.id);
  }, []);

  const handleOpenStickerExport = useCallback((activity: ActivityRecord) => {
    setShareInitialVariant('transparent_sticker');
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

  const headerPillRadius = isZine || isChrono ? 6 : 10;
  const mergeBtnRadius = isZine || isChrono ? 6 : 10;

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* 1. Compact Clean Header (Eyebrow + VDOT 49.5 + Share Sticker Toggle) */}
        <View style={styles.screenHeader}>
          <Pressable
            onPress={() => setAnchorEditorOpen((prev) => !prev)}
            style={({ pressed }) => [
              styles.headerTitleBlock,
              { opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <Text style={[styles.eyebrow, { color: colors.textSecondary }]}>
              {locale === 'zh-CN' ? '荣誉与体能分析' : 'RECORDS & ANALYTICS'}
            </Text>
            <Text
              style={[
                styles.vdotHeadline,
                {
                  color: colors.textPrimary,
                  fontFamily: surface.displayFontFamily,
                },
              ]}
            >
              VDOT {profile.fitnessVdot.toFixed(1)}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setShareStickerMode((prev) => !prev)}
            style={({ pressed }) => [
              styles.shareStickerPill,
              {
                backgroundColor: colors.accentSoft,
                borderRadius: headerPillRadius,
                borderWidth: isZine ? 1.5 : 0,
                borderColor: isZine ? '#0D0D0D' : 'transparent',
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <Text style={[styles.shareStickerText, { color: softAccentFg }]}>
              {shareStickerMode
                ? locale === 'zh-CN'
                  ? '关闭贴纸'
                  : 'Close Card'
                : locale === 'zh-CN'
                  ? '透明分享卡'
                  : 'Share Sticker'}
            </Text>
          </Pressable>
        </View>

        {/* Inline Transparent Overlay Sticker Preview */}
        {shareStickerMode && featuredActivity && (
          <Pressable
            onPress={() => handleOpenStickerExport(featuredActivity)}
            style={({ pressed }) => [
              styles.stickerPreviewCard,
              {
                borderRadius: isZine ? 6 : 16,
                opacity: pressed ? 0.92 : 1,
              },
            ]}
          >
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <CheckerboardBackdrop width={380} height={148} />
            </View>
            <View style={styles.stickerTopRow}>
              <Text style={styles.stickerEyebrow}>
                {locale === 'zh-CN' ? '透明底轨迹贴纸' : 'TRANSPARENT STICKER'}
              </Text>
              <Text style={styles.stickerBrand}>openRunner</Text>
            </View>
            <View style={styles.stickerMainRow}>
              <View style={styles.stickerStatsCol}>
                <Text style={styles.stickerDistance}>
                  {formatDistance(featuredActivity.distanceMeters, unitSystem, 1)}
                </Text>
                <Text numberOfLines={1} style={styles.stickerSub}>
                  {formatPace(featuredActivity.avgPaceSecPerKm, unitSystem)}
                  {featuredActivity.avgGapSecPerKm !== undefined
                    ? ` · GAP ${formatPace(featuredActivity.avgGapSecPerKm, unitSystem, false)}`
                    : ''}
                  {featuredActivity.avgHr ? ` · ${featuredActivity.avgHr} bpm` : ''}
                </Text>
                <Text numberOfLines={1} style={styles.stickerMeta}>
                  {formatShortDate(featuredActivity.startedAt, locale)} ·{' '}
                  {featuredActivity.title || (locale === 'zh-CN' ? '跑步记录' : 'openRunner Run')}
                </Text>
              </View>
              <RouteSvg
                trackpoints={featuredActivity.trackpoints}
                width={96}
                height={64}
                padding={6}
                strokeWidth={3.2}
                strokeColor="#FF5A1F"
                glowColor="rgba(255, 90, 31, 0.36)"
                showMarkers={false}
              />
            </View>
          </Pressable>
        )}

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
            <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
            <Text style={[typography.captionStrong, { color: colors.emerald, flex: 1 }]}>
              {mergeToast}
            </Text>
          </View>
        )}

        {/* 2. Tight 2x2 Typographic PR Wall + Collapsible Fitness Anchor */}
        <PrWallSection
          onSelectActivity={(id) => setSelectedActivityId(id)}
          anchorEditorOpen={anchorEditorOpen}
          onToggleAnchorEditor={() => setAnchorEditorOpen((prev) => !prev)}
        />

        {/* 2b. Reality-Calibrated VDOT Detraining & 5K / 10K / HM / FM Finish Forecast */}
        <RacePredictionCard />

        {/* 3. Minimalist CTL / ATL / TSB Card */}
        <FitnessCurveChart />

        {/* 4. Sleek Recent Runs Rows */}
        <View style={styles.recentSection}>
          {activities.length > 0 && (
            <View style={styles.recentHeaderRow}>
              <Text style={[styles.recentSectionLabel, { color: colors.textSecondary }]}>
                {locale === 'zh-CN' ? '近期跑步' : 'RECENT RUNS'}
              </Text>
              <View style={styles.recentFilters}>
                <Pressable
                  hitSlop={6}
                  onPress={() => setActivityFilter('all')}
                >
                  <Text
                    style={[
                      styles.filterText,
                      {
                        color:
                          activityFilter === 'all' ? colors.textPrimary : colors.textMuted,
                        fontWeight: activityFilter === 'all' ? '700' : '500',
                      },
                    ]}
                  >
                    {locale === 'zh-CN'
                      ? `全部 (${activities.length})`
                      : `All (${activities.length})`}
                  </Text>
                </Pressable>
                {missingHrCount > 0 && (
                  <Pressable
                    hitSlop={6}
                    onPress={() =>
                      setActivityFilter((prev) =>
                        prev === 'missing_hr' ? 'all' : 'missing_hr',
                      )
                    }
                  >
                    <Text
                      style={[
                        styles.filterText,
                        {
                          color:
                            activityFilter === 'missing_hr'
                              ? colors.accent
                              : colors.textMuted,
                          fontWeight: activityFilter === 'missing_hr' ? '700' : '500',
                        },
                      ]}
                    >
                      {locale === 'zh-CN'
                        ? `待融合 (${missingHrCount})`
                        : `No HR (${missingHrCount})`}
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>
          )}

          {visibleActivities.length === 0 ? (
            <View style={[surface.cardStyle, styles.emptyCard]}>
              <Text style={[typography.caption, { color: colors.textSecondary }]}>
                {activityFilter === 'missing_hr'
                  ? locale === 'zh-CN'
                    ? '所有跑步记录均已包含心率数据'
                    : 'Every run already has heart-rate data'
                  : t('common.noData')}
              </Text>
            </View>
          ) : (
            <View style={styles.runsList}>
              {visibleActivities.map((act) => {
                const hasHr = act.avgHr !== undefined && act.avgHr > 0;
                return (
                  <Pressable
                    key={act.id}
                    onPress={() => setSelectedActivityId(act.id)}
                    style={({ pressed }) => [
                      surface.cardStyle,
                      styles.runCard,
                      { opacity: pressed ? 0.86 : 1 },
                    ]}
                  >
                    <View style={styles.runInfoCol}>
                      <Text
                        numberOfLines={1}
                        style={[styles.runTitle, { color: colors.textPrimary }]}
                      >
                        {act.title || (locale === 'zh-CN' ? '户外跑步' : 'Outdoor Run')}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[styles.runSubtitle, { color: colors.textSecondary }]}
                      >
                        {formatDistance(act.distanceMeters, unitSystem, 1)} ·{' '}
                        {formatPace(act.avgPaceSecPerKm, unitSystem)}
                        {act.avgGapSecPerKm !== undefined
                          ? ` · GAP ${formatPace(act.avgGapSecPerKm, unitSystem, false)}`
                          : ''}
                        {hasHr && (
                          <Text style={{ color: colors.success, fontWeight: '700' }}>
                            {` · ♥ ${act.avgHr} bpm`}
                          </Text>
                        )}
                      </Text>
                    </View>

                    {!hasHr ? (
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation();
                          handleOpenSensorHrMerge(act);
                        }}
                        style={({ pressed }) => [
                          styles.mergePillBtn,
                          {
                            backgroundColor: pressed
                              ? colors.accentPressed
                              : colors.accent,
                            borderRadius: mergeBtnRadius,
                          },
                        ]}
                      >
                        <Text
                          style={[styles.mergePillText, { color: colors.accentText }]}
                        >
                          {locale === 'zh-CN'
                            ? '融合 .gpx/.fit 心率'
                            : 'Merge .gpx/.fit HR'}
                        </Text>
                      </Pressable>
                    ) : (
                      <View style={styles.runRightVisual}>
                        <RouteSvg
                          trackpoints={act.trackpoints}
                          width={40}
                          height={26}
                          padding={3}
                          strokeWidth={2}
                          showMarkers={false}
                        />
                        <Ionicons
                          name="chevron-forward"
                          size={14}
                          color={colors.textMuted}
                        />
                      </View>
                    )}
                  </Pressable>
                );
              })}

              {activityFilter === 'all' &&
                filteredActivities.length > DEFAULT_VISIBLE_RUNS && (
                  <Pressable
                    onPress={() => setShowAllRuns((prev) => !prev)}
                    style={({ pressed }) => [
                      styles.expandRunsBtn,
                      { opacity: pressed ? 0.65 : 1 },
                    ]}
                  >
                    <Text
                      style={[styles.expandRunsText, { color: colors.textSecondary }]}
                    >
                      {showAllRuns
                        ? locale === 'zh-CN'
                          ? '收起历史记录 ▴'
                          : 'Show fewer ▴'
                        : locale === 'zh-CN'
                          ? `查看全部 ${filteredActivities.length} 条记录 ▾`
                          : `Show all ${filteredActivities.length} runs ▾`}
                    </Text>
                  </Pressable>
                )}
            </View>
          )}
        </View>

        {/* 5. Minimalist Shoe Rotation Card */}
        <ShoeTrackerSection />
      </ScrollView>

      {/* Modals (mutually exclusive visible flags prevent iOS dual-modal stacking glitches) */}
      <ActivityDetailModal
        visible={
          selectedActivity !== null &&
          mergeActivity === null &&
          shareActivity === null
        }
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
        initialVariant={shareInitialVariant}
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
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 32,
    gap: 14,
  },
  screenHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerTitleBlock: {
    flex: 1,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.0,
    textTransform: 'uppercase',
  },
  vdotHeadline: {
    fontSize: 20,
    lineHeight: 25,
    fontWeight: '800',
    letterSpacing: -0.4,
    fontVariant: ['tabular-nums'],
  },
  shareStickerPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  shareStickerText: {
    fontSize: 11,
    fontWeight: '700',
  },
  stickerPreviewCard: {
    padding: 16,
    overflow: 'hidden',
    position: 'relative',
  },
  stickerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  stickerEyebrow: {
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 1.1,
    textTransform: 'uppercase',
    color: 'rgba(255, 255, 255, 0.75)',
  },
  stickerBrand: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FF5A1F',
  },
  stickerMainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 12,
  },
  stickerStatsCol: {
    flex: 1,
    minWidth: 0,
  },
  stickerDistance: {
    fontSize: 28,
    lineHeight: 31,
    fontWeight: '900',
    color: '#FFFFFF',
    fontVariant: ['tabular-nums'],
  },
  stickerSub: {
    fontSize: 12,
    lineHeight: 16,
    color: 'rgba(255, 255, 255, 0.82)',
    fontVariant: ['tabular-nums'],
    marginTop: 4,
  },
  stickerMeta: {
    fontSize: 10,
    lineHeight: 14,
    color: 'rgba(255, 255, 255, 0.62)',
    marginTop: 7,
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  recentSection: {
    gap: 8,
  },
  recentHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  recentSectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  recentFilters: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  filterText: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  emptyCard: {
    padding: 14,
    alignItems: 'center',
  },
  runsList: {
    gap: 10,
  },
  runCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
    gap: 10,
  },
  runInfoCol: {
    flex: 1,
    minWidth: 0,
  },
  runTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  runSubtitle: {
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  mergePillBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexShrink: 0,
  },
  mergePillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  runRightVisual: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  expandRunsBtn: {
    alignItems: 'center',
    paddingVertical: 4,
  },
  expandRunsText: {
    fontSize: 11,
    fontWeight: '600',
  },
});
