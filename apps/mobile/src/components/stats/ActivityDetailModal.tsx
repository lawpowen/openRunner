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
  const { colors, surface, typography } = theme;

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

  const telemetryRows: Array<
    [
      { label: string; value: string; accentColor: string },
      { label: string; value: string; accentColor: string },
    ]
  > = [
    [
      {
        label: t('common.distance'),
        value: formatDistance(activity.distanceMeters, unitSystem, 2),
        accentColor: colors.textPrimary,
      },
      {
        label: t('run.avgPace'),
        value: formatPace(activity.avgPaceSecPerKm, unitSystem),
        accentColor: colors.accent,
      },
    ],
    [
      {
        label: t('common.gap'),
        value: activity.avgGapSecPerKm
          ? formatPace(activity.avgGapSecPerKm, unitSystem)
          : '--',
        accentColor: colors.emerald,
      },
      {
        label: `${t('run.movingTime')} / ${t('run.elapsedTime')}`,
        value: `${formatDuration(activity.movingSec)} / ${formatDuration(activity.elapsedSec)}`,
        accentColor: colors.textPrimary,
      },
    ],
    [
      {
        label: t('common.heartRate'),
        value: hasHr
          ? `${activity.avgHr} / ${activity.maxHr ?? '--'} ${t('common.bpm')}`
          : locale === 'zh-CN'
            ? '待融合'
            : 'Missing',
        accentColor: hasHr ? colors.danger : colors.textMuted,
      },
      {
        label: t('common.cadence'),
        value: activity.avgCadenceSpm
          ? `${activity.avgCadenceSpm} ${t('common.spm')}`
          : '--',
        accentColor: colors.sky,
      },
    ],
    [
      {
        label: t('common.elevation'),
        value: `+${formatElevation(activity.elevationGainMeters, unitSystem)} / -${formatElevation(activity.elevationLossMeters, unitSystem)}`,
        accentColor: colors.sky,
      },
      {
        label: t('common.tss'),
        value:
          activity.computedTrimp !== undefined && activity.computedRtss !== undefined
            ? `TRIMP ${Math.round(activity.computedTrimp)} · rTSS ${Math.round(activity.computedRtss)}`
            : primaryLoadLabel,
        accentColor: colors.purple,
      },
    ],
  ];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.container, { backgroundColor: colors.bg }]}>
        {/* Top Bar */}
        <View
          style={[
            styles.topBar,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text numberOfLines={1} style={[typography.h2, { color: colors.textPrimary }]}>
              {activity.title || (locale === 'zh-CN' ? '跑步记录' : 'Run Activity')}
            </Text>
            <View style={styles.subtitleRow}>
              <Text style={[typography.caption, { color: colors.textSecondary }]}>
                {formatShortDate(activity.startedAt, locale)} ·{' '}
                {formatActivitySourceLabel(activity.source, locale)}
              </Text>
              {activityPrs.map((pr) => (
                <View
                  key={pr.id}
                  style={[
                    styles.prChip,
                    {
                      backgroundColor: colors.emeraldSoft,
                      borderRadius: surface.pillRadius,
                    },
                  ]}
                >
                  <Ionicons name="trophy-outline" size={11} color={colors.emerald} />
                  <Text style={[typography.micro, { color: colors.emerald }]}>
                    {pr.distanceCategory} PR
                  </Text>
                </View>
              ))}
            </View>
          </View>

          <Pressable
            onPress={() => onOpenShareCard(activity)}
            style={({ pressed }) => [
              surface.subtleWellStyle,
              styles.iconActionBtn,
              { borderRadius: surface.buttonRadius, opacity: pressed ? 0.75 : 1 },
            ]}
            accessibilityLabel={t('common.share')}
          >
            <Ionicons name="share-social-outline" size={18} color={colors.accent} />
          </Pressable>

          <Pressable
            onPress={onClose}
            style={({ pressed }) => [
              surface.subtleWellStyle,
              styles.iconActionBtn,
              { borderRadius: surface.buttonRadius, opacity: pressed ? 0.75 : 1 },
            ]}
            accessibilityLabel={t('common.close')}
          >
            <Ionicons name="close" size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.scrollContent}>
          {/* Interactive Full SVG Route Map Card */}
          <View style={[surface.cardStyle, styles.sectionCard]}>
            <View style={styles.mapHeaderRow}>
              <Text style={[typography.h3, { color: colors.textPrimary }]}>
                {locale === 'zh-CN' ? 'GPS 路线轨迹' : 'Route Telemetry'}
              </Text>
              <View
                style={[
                  surface.subtleWellStyle,
                  styles.colorModeToggle,
                  { borderRadius: surface.buttonRadius },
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
                        {
                          borderRadius: Math.max(4, surface.buttonRadius - 2),
                          backgroundColor: active ? colors.accent : 'transparent',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.micro,
                          { color: active ? colors.accentText : colors.textSecondary },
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
                {
                  backgroundColor: colors.hudBg,
                  borderRadius: Math.max(8, surface.cardRadius - 4),
                },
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
                <View style={[styles.dot, { backgroundColor: colors.emerald }]} />
                <Text style={[typography.micro, { color: colors.textSecondary }]}>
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
                    <View style={[styles.dot, { backgroundColor: colors.sky }]} />
                    <Text style={[typography.micro, { color: colors.textSecondary }]}>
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
                    <View style={[styles.dot, { backgroundColor: colors.amber }]} />
                    <Text style={[typography.micro, { color: colors.textSecondary }]}>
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
                <View style={[styles.dot, { backgroundColor: colors.accent }]} />
                <Text style={[typography.micro, { color: colors.textSecondary }]}>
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

          {/* Open-Format Sensor HR Merge Card */}
          <Pressable
            onPress={() => onOpenWatchHrMerge(activity)}
            style={({ pressed }) => [
              surface.cardStyle,
              styles.hrMergeCard,
              { opacity: pressed ? 0.88 : 1 },
            ]}
          >
            <View
              style={[
                styles.hrAccentBar,
                { backgroundColor: hasHr ? colors.emerald : colors.accent },
              ]}
            />
            <View style={styles.hrCardInner}>
              <View style={styles.hrBannerLeft}>
                <Ionicons
                  name={hasHr ? 'checkmark-circle' : 'pulse-outline'}
                  size={20}
                  color={hasHr ? colors.emerald : colors.accent}
                />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                    {hasHr
                      ? activity.hrSource
                        ? formatHrSourceLabel(activity.hrSource, locale)
                        : t('stats.watchHrMergedBadge')
                      : locale === 'zh-CN'
                        ? '导入 .gpx / .fit / .tcx 传感器心率与步频'
                        : 'Import .gpx / .fit / .tcx Sensor Data'}
                  </Text>
                  <Text style={[typography.caption, { color: colors.textSecondary }]}>
                    {hasHr
                      ? locale === 'zh-CN'
                        ? `均心 ${activity.avgHr} bpm · 最高 ${activity.maxHr ?? '--'} bpm · 点击可重新对齐 .gpx/.fit/.tcx 传感器文件`
                        : `Avg ${activity.avgHr} bpm · Max ${activity.maxHr ?? '--'} bpm · Tap to re-merge .gpx/.fit/.tcx sensor data`
                      : t('stats.watchHrMergeDesc')}
                  </Text>
                </View>
              </View>

              <View
                style={[
                  styles.hrActionPill,
                  {
                    backgroundColor: hasHr ? colors.emeraldSoft : colors.accent,
                    borderRadius: surface.pillRadius,
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: hasHr ? colors.emerald : colors.accentText },
                  ]}
                >
                  {hasHr
                    ? locale === 'zh-CN'
                      ? '更新'
                      : 'Update'
                    : locale === 'zh-CN'
                      ? '融合 .gpx / .fit 心率'
                      : 'Merge .gpx / .fit HR'}
                </Text>
              </View>
            </View>
          </Pressable>

          {/* Summary Telemetry Typographic Ledger Card (Zero Nested Mini-Boxes) */}
          <View style={[surface.cardStyle, styles.sectionCard]}>
            <Text style={[typography.h3, { color: colors.textPrimary }]}>
              {locale === 'zh-CN' ? '核心运动数据' : 'Telemetry Summary'}
            </Text>

            <View
              style={[
                styles.telemetryLedger,
                { borderTopColor: colors.border },
              ]}
            >
              {telemetryRows.map(([left, right], rowIdx) => (
                <View
                  key={`trow-${rowIdx}`}
                  style={[
                    styles.telemetryRow,
                    rowIdx < telemetryRows.length - 1 && {
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderBottomColor: colors.border,
                    },
                  ]}
                >
                  <MetricLedgerCell
                    label={left.label}
                    value={left.value}
                    accentColor={left.accentColor}
                  />
                  <View
                    style={[
                      styles.telemetryVerticalRule,
                      { backgroundColor: colors.border },
                    ]}
                  />
                  <MetricLedgerCell
                    label={right.label}
                    value={right.value}
                    accentColor={right.accentColor}
                  />
                </View>
              ))}
            </View>

            {/* Shoe + RPE strip */}
            <View style={[styles.metaStrip, { borderTopColor: colors.border }]}>
              <View style={styles.metaChip}>
                <Ionicons name="footsteps-outline" size={14} color={colors.textSecondary} />
                <Text style={[typography.caption, { color: colors.textSecondary }]}>
                  {shoe ? shoe.name : locale === 'zh-CN' ? '未指定跑鞋' : 'No shoe tagged'}
                </Text>
              </View>
              {activity.rpe !== undefined && (
                <View style={styles.metaChip}>
                  <Ionicons name="flame-outline" size={14} color={colors.amber} />
                  <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
                    {t('common.rpe')} {activity.rpe}/10
                  </Text>
                </View>
              )}
            </View>
          </View>

          {/* Elevation Profile (+ optional HR curve) */}
          {activity.trackpoints && activity.trackpoints.length > 2 && (
            <View style={[surface.cardStyle, styles.sectionCard]}>
              <View style={styles.eleHeaderRow}>
                <Text style={[typography.h3, { color: colors.textPrimary }]}>
                  {locale === 'zh-CN'
                    ? hasHr
                      ? '海拔与心率剖面'
                      : '海拔剖面图'
                    : hasHr
                      ? 'Elevation & Heart Rate Profile'
                      : 'Elevation Profile'}
                </Text>
                <View style={styles.eleBadgesRow}>
                  <Text style={[typography.micro, { color: colors.charts.elevationStroke }]}>
                    ▲ +{formatElevation(activity.elevationGainMeters, unitSystem)}
                  </Text>
                  {hasHr && (
                    <Text style={[typography.micro, { color: colors.charts.hrLine }]}>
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
            <View style={[surface.cardStyle, styles.sectionCard]}>
              <Text style={[typography.h3, { color: colors.textPrimary }]}>
                {t('run.splits')} ({activity.laps.length})
              </Text>

              {/* Table Header */}
              <View style={[styles.splitHeaderRow, { borderBottomColor: colors.border }]}>
                <Text style={[styles.colSplit, typography.label, { color: colors.textMuted }]}>
                  {locale === 'zh-CN' ? '分段' : 'SPLIT'}
                </Text>
                <Text style={[styles.colPace, typography.label, { color: colors.textMuted }]}>
                  {t('common.pace')}
                </Text>
                <Text style={[styles.colGap, typography.label, { color: colors.textMuted }]}>
                  GAP
                </Text>
                <Text style={[styles.colHr, typography.label, { color: colors.textMuted }]}>
                  HR
                </Text>
                <Text style={[styles.colTime, typography.label, { color: colors.textMuted }]}>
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
                      idx < activity.laps.length - 1 && {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: colors.border,
                      },
                      idx % 2 === 1 && {
                        backgroundColor: colors.surfaceMuted,
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.colSplit, typography.captionStrong, { color: colors.textPrimary }]}
                    >
                      {lap.label}
                    </Text>

                    <View style={styles.colPace}>
                      <Text
                        style={[
                          typography.monoStrong,
                          { color: isFastest ? colors.accent : colors.textPrimary },
                        ]}
                      >
                        {formatPace(lap.avgPaceSecPerKm, unitSystem, false)}
                      </Text>
                      <View
                        style={[
                          styles.splitBarTrack,
                          { backgroundColor: colors.border },
                        ]}
                      >
                        <View
                          style={[
                            styles.splitBarFill,
                            {
                              width: `${barWidthPct}%`,
                              backgroundColor: isFastest ? colors.accent : colors.sky,
                            },
                          ]}
                        />
                      </View>
                    </View>

                    <Text style={[styles.colGap, typography.mono, { color: colors.emerald }]}>
                      {lap.avgGapSecPerKm
                        ? formatPace(lap.avgGapSecPerKm, unitSystem, false)
                        : '—'}
                    </Text>

                    <Text
                      style={[
                        styles.colHr,
                        typography.mono,
                        { color: lap.avgHr ? colors.danger : colors.textMuted },
                      ]}
                    >
                      {lap.avgHr ?? '—'}
                    </Text>

                    <Text
                      style={[styles.colTime, typography.mono, { color: colors.textSecondary }]}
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
            <View style={[surface.cardStyle, styles.sectionCard]}>
              <Text style={[typography.label, { color: colors.textMuted }]}>
                {t('common.notes')}
              </Text>
              <Text style={[typography.body, { color: colors.textPrimary }]}>
                {activity.notes}
              </Text>
            </View>
          )}

          {exportNotice && (
            <View
              style={[
                styles.noticePill,
                {
                  backgroundColor: colors.emeraldSoft,
                  borderRadius: surface.buttonRadius,
                },
              ]}
            >
              <Text style={[typography.captionStrong, { color: colors.emerald }]}>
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
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: surface.buttonRadius,
                },
              ]}
            >
              <Ionicons name="image-outline" size={18} color={colors.accentText} />
              <Text style={[typography.bodyStrong, { color: colors.accentText }]}>
                {locale === 'zh-CN' ? '生成分享卡片 / 透明贴纸' : 'Share Card / Sticker'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => void handleExportGpx()}
              style={({ pressed }) => [
                surface.cardStyle,
                styles.secondaryActionBtn,
                {
                  borderRadius: surface.buttonRadius,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Ionicons name="download-outline" size={18} color={colors.sky} />
              <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                {t('stats.exportGpx')}
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function MetricLedgerCell({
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
    <View style={styles.metricCell}>
      <Text numberOfLines={1} style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
        {label.toUpperCase()}
      </Text>
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[
          theme.typography.monoStrong,
          styles.metricValue,
          { color: accentColor },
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
    borderBottomWidth: StyleSheet.hairlineWidth,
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
  },
  iconActionBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 36,
    gap: 14,
  },
  sectionCard: {
    padding: 16,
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
    padding: 3,
    gap: 2,
  },
  colorModeBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  routeMapBox: {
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
    width: 7,
    height: 7,
    borderRadius: 9999,
  },
  hrMergeCard: {
    flexDirection: 'row',
    overflow: 'hidden',
  },
  hrAccentBar: {
    width: 4,
  },
  hrCardInner: {
    flex: 1,
    padding: 14,
    gap: 10,
  },
  hrBannerLeft: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  hrActionPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  telemetryLedger: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  telemetryRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  telemetryVerticalRule: {
    width: StyleSheet.hairlineWidth,
    marginVertical: 8,
  },
  metricCell: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 6,
    gap: 3,
  },
  metricValue: {
    fontSize: 15,
    lineHeight: 20,
    fontVariant: ['tabular-nums'],
  },
  metaStrip: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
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
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 4,
  },
  splitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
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
  },
  secondaryActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 13,
  },
});
