import React, { useMemo, useState } from 'react';
import {
  LayoutChangeEvent,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  formatDistance,
  formatDuration,
  formatPace,
  serializeActivityToGpx,
  type ActivityRecord,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { ElevationProfileSvg, RouteSvg, type RouteColorMode } from './RouteSvg';
import {
  exportOrShareTextFile,
  formatActivitySourceLabel,
  formatElevation,
  formatHrSourceLabel,
  formatShortDate,
  sanitizeFilenameSegment,
} from './statsHelpers';

export interface ActivityDetailModalProps {
  visible: boolean;
  activity: ActivityRecord | null;
  onClose: () => void;
  onOpenWatchHrMerge: (activity: ActivityRecord) => void;
  onOpenShareCard: (activity: ActivityRecord) => void;
}

export function ActivityDetailModal({
  visible,
  activity,
  onClose,
  onOpenWatchHrMerge,
  onOpenShareCard,
}: ActivityDetailModalProps): React.ReactElement | null {
  const { shoes, prs, unitSystem, locale, theme, t } = useApp();
  const [routeMode, setRouteMode] = useState<RouteColorMode>('pace');
  const [mapWidth, setMapWidth] = useState(320);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const shoe = useMemo(
    () => (activity?.shoeId ? shoes.find((s) => s.id === activity.shoeId) : undefined),
    [shoes, activity?.shoeId],
  );

  const activityPrs = useMemo(
    () => (activity ? prs.filter((p) => p.activityId === activity.id) : []),
    [prs, activity],
  );

  const lapPaceBounds = useMemo(() => {
    if (!activity || activity.laps.length === 0) return { fastest: 240, slowest: 360 };
    let fastest = Infinity;
    let slowest = 0;
    for (const lap of activity.laps) {
      if (lap.avgPaceSecPerKm > 0) {
        if (lap.avgPaceSecPerKm < fastest) fastest = lap.avgPaceSecPerKm;
        if (lap.avgPaceSecPerKm > slowest) slowest = lap.avgPaceSecPerKm;
      }
    }
    return {
      fastest: Number.isFinite(fastest) ? fastest : 240,
      slowest: Math.max(slowest, (Number.isFinite(fastest) ? fastest : 240) + 15),
    };
  }, [activity]);

  if (!activity) return null;

  const hasHr = activity.avgHr !== undefined && activity.avgHr > 0;
  const primaryLoadLabel =
    activity.computedTrimp !== undefined
      ? `TRIMP ${Math.round(activity.computedTrimp)}`
      : activity.computedRtss !== undefined
        ? `rTSS ${Math.round(activity.computedRtss)}`
        : '--';

  const handleMapLayout = (e: LayoutChangeEvent) => {
    const w = Math.floor(e.nativeEvent.layout.width);
    if (w > 100 && w !== mapWidth) {
      setMapWidth(w);
    }
  };

  const handleExportGpx = async () => {
    const gpx = serializeActivityToGpx(activity);
    const filename = `openrunner-${activity.startedAt.slice(0, 10)}-${sanitizeFilenameSegment(
      activity.title || 'run',
    )}.gpx`;
    const res = await exportOrShareTextFile({
      filename,
      content: gpx,
      mimeType: 'application/gpx+xml',
      dialogTitle: t('stats.exportGpx'),
    });
    setExportNotice(
      res.method === 'download'
        ? `Downloaded ${res.filename}`
        : res.method === 'share'
          ? 'Shared GPX 1.1'
          : t('common.copied'),
    );
    setTimeout(() => setExportNotice(null), 2600);
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.container, { backgroundColor: theme.colors.bg }]}>
        {/* Top Bar */}
        <View
          style={[
            styles.topBar,
            { backgroundColor: theme.colors.surface, borderBottomColor: theme.colors.border },
          ]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text numberOfLines={1} style={[theme.typography.h2, { color: theme.colors.textPrimary }]}>
              {activity.title || (locale === 'zh-CN' ? '跑步记录' : 'Run Activity')}
            </Text>
            <View style={styles.subtitleRow}>
              <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                {formatShortDate(activity.startedAt, locale)} ·{' '}
                {formatActivitySourceLabel(activity.source, locale)}
              </Text>
              {activityPrs.map((pr) => (
                <View
                  key={pr.id}
                  style={[styles.prChip, { backgroundColor: theme.colors.emeraldSoft }]}
                >
                  <Ionicons name="trophy-outline" size={11} color={theme.colors.emerald} />
                  <Text style={[theme.typography.micro, { color: theme.colors.emerald }]}>
                    {pr.distanceCategory} PR
                  </Text>
                </View>
              ))}
            </View>
          </View>

          <Pressable
            onPress={() => onOpenShareCard(activity)}
            style={[
              styles.iconActionBtn,
              { backgroundColor: theme.colors.surfaceElevated, borderColor: theme.colors.border },
            ]}
            accessibilityLabel={t('common.share')}
          >
            <Ionicons name="share-social-outline" size={18} color={theme.colors.accentText} />
          </Pressable>

          <Pressable
            onPress={onClose}
            style={[
              styles.iconActionBtn,
              { backgroundColor: theme.colors.surfaceElevated, borderColor: theme.colors.border },
            ]}
            accessibilityLabel={t('common.close')}
          >
            <Ionicons name="close" size={20} color={theme.colors.textPrimary} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.scrollContent}>
          {/* Interactive Full SVG Route Map Card */}
          <View
            style={[
              styles.sectionCard,
              theme.shadows.card,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                borderRadius: theme.radius.lg,
              },
            ]}
          >
            <View style={styles.mapHeaderRow}>
              <Text style={[theme.typography.h3, { color: theme.colors.textPrimary }]}>
                {locale === 'zh-CN' ? 'GPS 路线轨迹' : 'Route Telemetry'}
              </Text>
              <View
                style={[
                  styles.colorModeToggle,
                  { backgroundColor: theme.colors.surfaceMuted, borderColor: theme.colors.border },
                ]}
              >
                {(
                  [
                    { id: 'pace', label: t('common.pace') },
                    { id: 'elevation', label: t('common.elevation') },
                    { id: 'solid', label: locale === 'zh-CN' ? '经典' : 'Solid' },
                  ] as const
                ).map((mode) => {
                  const active = routeMode === mode.id;
                  return (
                    <Pressable
                      key={mode.id}
                      onPress={() => setRouteMode(mode.id)}
                      style={[
                        styles.colorModeBtn,
                        active && {
                          backgroundColor: theme.colors.surfaceElevated,
                          borderColor: theme.colors.borderStrong,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          theme.typography.micro,
                          { color: active ? theme.colors.textPrimary : theme.colors.textMuted },
                        ]}
                      >
                        {mode.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View
              onLayout={handleMapLayout}
              style={[
                styles.routeMapBox,
                { backgroundColor: theme.colors.hudBg, borderColor: theme.colors.hudBorder },
              ]}
            >
              <RouteSvg
                trackpoints={activity.trackpoints}
                width={mapWidth}
                height={208}
                padding={18}
                strokeWidth={3.4}
                colorMode={routeMode}
                showGrid
                showMarkers
              />
            </View>

            {/* Route Color Legend */}
            <View style={styles.legendRow}>
              <View style={styles.legendItem}>
                <View style={[styles.dot, { backgroundColor: theme.colors.emerald }]} />
                <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                  {routeMode === 'pace'
                    ? locale === 'zh-CN'
                      ? '轻松'
                      : 'Easy'
                    : routeMode === 'elevation'
                      ? locale === 'zh-CN'
                        ? '低海拔'
                        : 'Low'
                      : locale === 'zh-CN'
                        ? '起点'
                        : 'Start'}
                </Text>
              </View>
              {routeMode !== 'solid' && (
                <>
                  <View style={styles.legendItem}>
                    <View style={[styles.dot, { backgroundColor: theme.colors.sky }]} />
                    <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                      {routeMode === 'pace'
                        ? locale === 'zh-CN'
                          ? '巡航'
                          : 'Steady'
                        : locale === 'zh-CN'
                          ? '缓坡'
                          : 'Rolling'}
                    </Text>
                  </View>
                  <View style={styles.legendItem}>
                    <View style={[styles.dot, { backgroundColor: theme.colors.amber }]} />
                    <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                      {routeMode === 'pace'
                        ? locale === 'zh-CN'
                          ? '阈值'
                          : 'Tempo'
                        : locale === 'zh-CN'
                          ? '爬升'
                          : 'Climb'}
                    </Text>
                  </View>
                </>
              )}
              <View style={styles.legendItem}>
                <View style={[styles.dot, { backgroundColor: theme.colors.accent }]} />
                <Text style={[theme.typography.micro, { color: theme.colors.textSecondary }]}>
                  {routeMode === 'pace'
                    ? locale === 'zh-CN'
                      ? '最快'
                      : 'Fastest'
                    : routeMode === 'elevation'
                      ? locale === 'zh-CN'
                        ? '高点'
                        : 'Summit'
                      : locale === 'zh-CN'
                        ? '终点'
                        : 'Finish'}
                </Text>
              </View>
            </View>
          </View>

          {/* Watch HR Merge Banner / CTA */}
          <Pressable
            onPress={() => onOpenWatchHrMerge(activity)}
            style={({ pressed }) => [
              styles.hrMergeBanner,
              {
                backgroundColor: hasHr ? theme.colors.emeraldSoft : theme.colors.amberSoft,
                borderColor: hasHr ? theme.colors.emerald : theme.colors.amber,
                opacity: pressed ? 0.88 : 1,
              },
            ]}
          >
            <View style={styles.hrBannerLeft}>
              <Ionicons
                name={hasHr ? 'checkmark-circle' : 'watch-outline'}
                size={22}
                color={hasHr ? theme.colors.emerald : theme.colors.amber}
              />
              <View style={{ flex: 1, gap: 2 }}>
                <Text
                  style={[
                    theme.typography.bodyStrong,
                    { color: hasHr ? theme.colors.emerald : theme.colors.amber },
                  ]}
                >
                  {hasHr
                    ? activity.hrSource
                      ? formatHrSourceLabel(activity.hrSource, locale)
                      : t('stats.watchHrMergedBadge')
                    : locale === 'zh-CN'
                      ? '合并手表心率 (小米手表 / GPX / TCX / FIT)'
                      : 'Merge Watch HR (Xiaomi / GPX / TCX / FIT)'}
                </Text>
                <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                  {hasHr
                    ? locale === 'zh-CN'
                      ? `均心 ${activity.avgHr} bpm · 最高 ${activity.maxHr ?? '--'} bpm · 点击可重新对齐手表文件`
                      : `Avg ${activity.avgHr} bpm · Max ${activity.maxHr ?? '--'} bpm · Tap to re-merge watch sensors`
                    : t('stats.watchHrMergeDesc')}
                </Text>
              </View>
            </View>
            <View
              style={[
                styles.hrActionPill,
                { backgroundColor: hasHr ? theme.colors.surface : theme.colors.amber },
              ]}
            >
              <Text
                style={[
                  theme.typography.captionStrong,
                  { color: hasHr ? theme.colors.emerald : '#090D16' },
                ]}
              >
                {hasHr ? (locale === 'zh-CN' ? '更新' : 'Merge') : t('stats.watchHrMergeAction')}
              </Text>
            </View>
          </Pressable>

          {/* Summary Telemetry Metrics Grid */}
          <View
            style={[
              styles.sectionCard,
              theme.shadows.card,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
                borderRadius: theme.radius.lg,
              },
            ]}
          >
            <Text style={[theme.typography.h3, { color: theme.colors.textPrimary }]}>
              {locale === 'zh-CN' ? '核心运动数据' : 'Telemetry Summary'}
            </Text>

            <View style={styles.metricsGrid}>
              <MetricCell
                label={t('common.distance')}
                value={formatDistance(activity.distanceMeters, unitSystem, 2)}
                accentColor={theme.colors.textPrimary}
              />
              <MetricCell
                label={t('run.avgPace')}
                value={formatPace(activity.avgPaceSecPerKm, unitSystem)}
                accentColor={theme.colors.accentText}
              />
              <MetricCell
                label={t('common.gap')}
                value={
                  activity.avgGapSecPerKm
                    ? formatPace(activity.avgGapSecPerKm, unitSystem)
                    : '--'
                }
                accentColor={theme.colors.emerald}
              />
              <MetricCell
                label={`${t('run.movingTime')} / ${t('run.elapsedTime')}`}
                value={`${formatDuration(activity.movingSec)} / ${formatDuration(activity.elapsedSec)}`}
                accentColor={theme.colors.textPrimary}
              />
              <MetricCell
                label={t('common.heartRate')}
                value={
                  hasHr
                    ? `${activity.avgHr} / ${activity.maxHr ?? '--'} ${t('common.bpm')}`
                    : locale === 'zh-CN'
                      ? '待合并'
                      : 'Missing'
                }
                accentColor={hasHr ? theme.colors.danger : theme.colors.amber}
              />
              <MetricCell
                label={t('common.cadence')}
                value={
                  activity.avgCadenceSpm
                    ? `${activity.avgCadenceSpm} ${t('common.spm')}`
                    : '--'
                }
                accentColor={theme.colors.sky}
              />
              <MetricCell
                label={t('common.elevation')}
                value={`+${formatElevation(activity.elevationGainMeters, unitSystem)} / -${formatElevation(activity.elevationLossMeters, unitSystem)}`}
                accentColor={theme.colors.sky}
              />
              <MetricCell
                label={t('common.tss')}
                value={
                  activity.computedTrimp !== undefined && activity.computedRtss !== undefined
                    ? `TRIMP ${Math.round(activity.computedTrimp)} · rTSS ${Math.round(activity.computedRtss)}`
                    : primaryLoadLabel
                }
                accentColor={theme.colors.purple}
              />
            </View>

            {/* Shoe + RPE strip */}
            <View style={[styles.metaStrip, { borderTopColor: theme.colors.border }]}>
              <View style={styles.metaChip}>
                <Ionicons name="footsteps-outline" size={14} color={theme.colors.textSecondary} />
                <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
                  {shoe ? shoe.name : locale === 'zh-CN' ? '未指定跑鞋' : 'No shoe tagged'}
                </Text>
              </View>
              {activity.rpe !== undefined && (
                <View style={styles.metaChip}>
                  <Ionicons name="flame-outline" size={14} color={theme.colors.amber} />
                  <Text style={[theme.typography.captionStrong, { color: theme.colors.textPrimary }]}>
                    {t('common.rpe')} {activity.rpe}/10
                  </Text>
                </View>
              )}
            </View>
          </View>

          {/* Elevation Profile (+ optional HR curve) */}
          {activity.trackpoints && activity.trackpoints.length > 2 && (
            <View
              style={[
                styles.sectionCard,
                theme.shadows.card,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  borderRadius: theme.radius.lg,
                },
              ]}
            >
              <View style={styles.eleHeaderRow}>
                <Text style={[theme.typography.h3, { color: theme.colors.textPrimary }]}>
                  {locale === 'zh-CN'
                    ? hasHr
                      ? '海拔与心率剖面'
                      : '海拔剖面图'
                    : hasHr
                      ? 'Elevation & Heart Rate Profile'
                      : 'Elevation Profile'}
                </Text>
                <View style={styles.eleBadgesRow}>
                  <Text style={[theme.typography.micro, { color: theme.colors.charts.elevationStroke }]}>
                    ▲ +{formatElevation(activity.elevationGainMeters, unitSystem)}
                  </Text>
                  {hasHr && (
                    <Text style={[theme.typography.micro, { color: theme.colors.charts.hrLine }]}>
                      ♥ {activity.avgHr} {t('common.bpm')}
                    </Text>
                  )}
                </View>
              </View>
              <ElevationProfileSvg
                trackpoints={activity.trackpoints}
                width={Math.max(240, mapWidth)}
                height={114}
                unitSystem={unitSystem}
                showHrOverlay={hasHr}
              />
            </View>
          )}

          {/* Per-km / Lap Splits Table */}
          {activity.laps.length > 0 && (
            <View
              style={[
                styles.sectionCard,
                theme.shadows.card,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  borderRadius: theme.radius.lg,
                },
              ]}
            >
              <Text style={[theme.typography.h3, { color: theme.colors.textPrimary }]}>
                {t('run.splits')} ({activity.laps.length})
              </Text>

              {/* Table Header */}
              <View style={[styles.splitHeaderRow, { borderBottomColor: theme.colors.border }]}>
                <Text style={[styles.colSplit, theme.typography.label, { color: theme.colors.textMuted }]}>
                  {locale === 'zh-CN' ? '分段' : 'SPLIT'}
                </Text>
                <Text style={[styles.colPace, theme.typography.label, { color: theme.colors.textMuted }]}>
                  {t('common.pace')}
                </Text>
                <Text style={[styles.colGap, theme.typography.label, { color: theme.colors.textMuted }]}>
                  GAP
                </Text>
                <Text style={[styles.colHr, theme.typography.label, { color: theme.colors.textMuted }]}>
                  HR
                </Text>
                <Text style={[styles.colTime, theme.typography.label, { color: theme.colors.textMuted }]}>
                  {locale === 'zh-CN' ? '用时' : 'TIME'}
                </Text>
              </View>

              {activity.laps.map((lap, idx) => {
                // Faster splits get a wider bar (0.35 .. 1.0)
                const paceSpan = Math.max(10, lapPaceBounds.slowest - lapPaceBounds.fastest);
                const speedRatio =
                  1 - Math.max(0, Math.min(1, (lap.avgPaceSecPerKm - lapPaceBounds.fastest) / paceSpan));
                const barWidthPct = Math.round(35 + speedRatio * 65);
                const isFastest = lap.avgPaceSecPerKm <= lapPaceBounds.fastest + 1;

                return (
                  <View
                    key={`lap-${lap.lapIndex}-${idx}`}
                    style={[
                      styles.splitRow,
                      {
                        borderBottomColor: theme.colors.border,
                        backgroundColor:
                          idx % 2 === 1 ? theme.colors.surfaceMuted : 'transparent',
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.colSplit, theme.typography.captionStrong, { color: theme.colors.textPrimary }]}
                    >
                      {lap.label}
                    </Text>

                    <View style={styles.colPace}>
                      <Text
                        style={[
                          theme.typography.monoStrong,
                          { color: isFastest ? theme.colors.accentText : theme.colors.textPrimary },
                        ]}
                      >
                        {formatPace(lap.avgPaceSecPerKm, unitSystem, false)}
                      </Text>
                      <View
                        style={[
                          styles.splitBarTrack,
                          { backgroundColor: theme.colors.border },
                        ]}
                      >
                        <View
                          style={[
                            styles.splitBarFill,
                            {
                              width: `${barWidthPct}%`,
                              backgroundColor: isFastest
                                ? theme.colors.accent
                                : theme.colors.sky,
                            },
                          ]}
                        />
                      </View>
                    </View>

                    <Text
                      style={[styles.colGap, theme.typography.mono, { color: theme.colors.emerald }]}
                    >
                      {lap.avgGapSecPerKm
                        ? formatPace(lap.avgGapSecPerKm, unitSystem, false)
                        : '—'}
                    </Text>

                    <Text
                      style={[
                        styles.colHr,
                        theme.typography.mono,
                        { color: lap.avgHr ? theme.colors.danger : theme.colors.textMuted },
                      ]}
                    >
                      {lap.avgHr ?? '—'}
                    </Text>

                    <Text
                      style={[styles.colTime, theme.typography.mono, { color: theme.colors.textSecondary }]}
                    >
                      {formatDuration(lap.movingSec || lap.elapsedSec)}
                    </Text>
                  </View>
                );
              })}
            </View>
          )}

          {/* Notes */}
          {activity.notes && (
            <View
              style={[
                styles.sectionCard,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  borderRadius: theme.radius.lg,
                },
              ]}
            >
              <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
                {t('common.notes')}
              </Text>
              <Text style={[theme.typography.body, { color: theme.colors.textPrimary }]}>
                {activity.notes}
              </Text>
            </View>
          )}

          {exportNotice && (
            <View
              style={[
                styles.noticePill,
                { backgroundColor: theme.colors.emeraldSoft, borderColor: theme.colors.emerald },
              ]}
            >
              <Text style={[theme.typography.captionStrong, { color: theme.colors.emerald }]}>
                {exportNotice}
              </Text>
            </View>
          )}

          {/* Footer Action Buttons */}
          <View style={styles.footerActions}>
            <Pressable
              onPress={() => onOpenShareCard(activity)}
              style={({ pressed }) => [
                styles.primaryActionBtn,
                { backgroundColor: pressed ? theme.colors.accentPressed : theme.colors.accent },
              ]}
            >
              <Ionicons name="image-outline" size={18} color="#FFFFFF" />
              <Text style={[theme.typography.bodyStrong, { color: '#FFFFFF' }]}>
                {locale === 'zh-CN' ? '生成分享卡片 / 透明贴纸' : 'Share Card / Sticker'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => void handleExportGpx()}
              style={[
                styles.secondaryActionBtn,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.borderStrong },
              ]}
            >
              <Ionicons name="download-outline" size={18} color={theme.colors.sky} />
              <Text style={[theme.typography.bodyStrong, { color: theme.colors.textPrimary }]}>
                {t('stats.exportGpx')}
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function MetricCell({
  label,
  value,
  accentColor,
}: {
  label: string;
  value: string;
  accentColor: string;
}) {
  const { theme } = useApp();
  return (
    <View
      style={[
        styles.metricCell,
        { backgroundColor: theme.colors.surfaceMuted, borderColor: theme.colors.border },
      ]}
    >
      <Text numberOfLines={1} style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
        {label.toUpperCase()}
      </Text>
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[
          theme.typography.bodyStrong,
          { color: accentColor, fontVariant: ['tabular-nums'], marginTop: 2 },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    gap: 10,
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  prChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 9999,
  },
  iconActionBtn: {
    width: 36,
    height: 36,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 36,
    gap: 14,
  },
  sectionCard: {
    borderWidth: 1,
    padding: 14,
    gap: 12,
  },
  mapHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  colorModeToggle: {
    flexDirection: 'row',
    borderRadius: 9,
    borderWidth: 1,
    padding: 2,
    gap: 2,
  },
  colorModeBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  routeMapBox: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  legendRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 9999,
  },
  hrMergeBanner: {
    borderWidth: 1.5,
    borderRadius: 15,
    padding: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  hrBannerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  hrActionPill: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 9999,
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  metricCell: {
    width: '48.4%',
    flexGrow: 1,
    minWidth: 138,
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  metaStrip: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1,
    paddingTop: 10,
    gap: 10,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  eleHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  eleBadgesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  splitHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 7,
    borderBottomWidth: 1,
    paddingHorizontal: 4,
  },
  splitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  colSplit: {
    width: 58,
  },
  colPace: {
    flex: 1.35,
    paddingRight: 8,
    gap: 3,
  },
  colGap: {
    width: 50,
    textAlign: 'right',
  },
  colHr: {
    width: 42,
    textAlign: 'right',
  },
  colTime: {
    width: 52,
    textAlign: 'right',
  },
  splitBarTrack: {
    height: 4,
    borderRadius: 9999,
    overflow: 'hidden',
  },
  splitBarFill: {
    height: '100%',
    borderRadius: 9999,
  },
  noticePill: {
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  footerActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  primaryActionBtn: {
    flex: 1.35,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    borderRadius: 13,
  },
  secondaryActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 13,
    borderRadius: 13,
    borderWidth: 1,
  },
});
