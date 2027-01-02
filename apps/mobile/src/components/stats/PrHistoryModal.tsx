import React, { useEffect, useMemo, useState } from 'react';
import {
  LayoutChangeEvent,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import {
  STANDARD_DISTANCES,
  calculateVdotFromRace,
  computePrProgression,
  formatDuration,
  formatPace,
  formatPrDeltaSec,
  toActivityDayKey,
  type DistanceCategory,
  type PersonalRecord,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import {
  formatDigitsAsDuration,
  formatDigitsAsIsoDate,
  formatSecondsToDurationInput,
  parseDurationInput,
  parseIsoDateInput,
} from '../../utils/digitTimeInput';

export interface PrHistoryModalProps {
  visible: boolean;
  initialCategory: DistanceCategory;
  onClose: () => void;
  onOpenLogPr: (category: DistanceCategory) => void;
  onSelectActivity?: (activityId: string) => void;
}

const PR_CATEGORIES: readonly DistanceCategory[] = ['5K', '10K', 'HM', 'FM'];
const CHART_HEIGHT = 112;
const CHART_PAD_X = 12;
const CHART_PAD_Y = 14;

function getShortSource(source: PersonalRecord['source'], isZh: boolean): string {
  switch (source) {
    case 'manual_race':
      return isZh ? '赛事' : 'Race';
    case 'manual_training':
      return isZh ? '自测' : 'Self';
    case 'imported_gpx':
      return isZh ? '导入' : 'Import';
    default:
      return 'GPS';
  }
}

function getDefaultRacePlaceholder(category: DistanceCategory, raceName?: string): boolean {
  if (!raceName || !raceName.trim()) return true;
  const trimmed = raceName.trim();
  return (
    trimmed === `${category} 正式赛事` ||
    trimmed === `${category} 个人自测` ||
    trimmed === `Official ${category} Race` ||
    trimmed === `${category} Self-Timed`
  );
}

export function PrHistoryModal({
  visible,
  initialCategory,
  onClose,
  onOpenLogPr,
  onSelectActivity,
}: PrHistoryModalProps): React.ReactElement {
  const { prs, unitSystem, locale, theme, upsertPr, deletePr } = useCoreApp();
  const { colors, surface, typography } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = theme.skinId === 'zine';
  const isChrono = theme.skinId === 'chrono';
  const hairline = isZine ? 'rgba(13, 13, 13, 0.16)' : colors.border;

  const [activeCategory, setActiveCategory] = useState<DistanceCategory>(initialCategory);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingPrId, setEditingPrId] = useState<string | null>(null);
  const [editDuration, setEditDuration] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editRaceName, setEditRaceName] = useState('');
  const [editSource, setEditSource] = useState<PersonalRecord['source']>('manual_race');
  const [editOriginalSource, setEditOriginalSource] = useState<PersonalRecord['source']>('manual_race');
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [chartWidth, setChartWidth] = useState(300);

  useEffect(() => {
    if (visible) {
      setActiveCategory(initialCategory);
      setConfirmDeleteId(null);
      setEditingPrId(null);
      setEditError(null);
      setSavingEdit(false);
    }
  }, [visible, initialCategory]);

  useEffect(() => {
    setConfirmDeleteId(null);
    setEditingPrId(null);
    setEditError(null);
  }, [activeCategory]);

  const startEditPr = (pr: PersonalRecord) => {
    setConfirmDeleteId(null);
    setEditingPrId(pr.id);
    setEditDuration(formatSecondsToDurationInput(pr.durationSec));
    setEditDate(toActivityDayKey(pr.achievedAt));
    setEditRaceName(pr.raceName ?? '');
    setEditSource(pr.source);
    setEditOriginalSource(pr.source);
    setEditError(null);
  };

  const cancelEditPr = () => {
    setEditingPrId(null);
    setEditError(null);
  };

  const handleSaveEditPr = async (pr: PersonalRecord) => {
    if (savingEdit) return;
    const durRes = parseDurationInput(editDuration);
    if (!durRes.seconds) {
      setEditError(
        durRes.error === 'seconds_overflow' || durRes.error === 'minutes_overflow'
          ? isZh
            ? '分或秒需小于 60'
            : 'Minutes and seconds must be under 60.'
          : isZh
            ? '请输入有效用时数字（如 2230 自动变为 22:30）'
            : 'Enter valid duration digits (e.g. 2230 -> 22:30).',
      );
      return;
    }
    const distanceMeters = pr.distanceMeters || STANDARD_DISTANCES[pr.distanceCategory];
    const avgPaceSecPerKm = Math.round(durRes.seconds / (distanceMeters / 1000));
    if (avgPaceSecPerKm < 130 || avgPaceSecPerKm > 900) {
      setEditError(
        isZh ? '配速超出合理范围（2:10–15:00/km）' : 'Pace is out of range (2:10–15:00/km).',
      );
      return;
    }
    const dateRes = parseIsoDateInput(editDate);
    if (!dateRes.isoDate) {
      setEditError(
        isZh
          ? '请输入有效日期数字（如 20261018）'
          : 'Enter valid date digits (e.g. 20261018).',
      );
      return;
    }
    const [y, m, d] = dateRes.isoDate.split('-').map(Number);
    const achievedAt = new Date(y!, m! - 1, d!, 8, 0, 0).toISOString();
    let estimatedVdot = pr.estimatedVdot;
    try {
      estimatedVdot = Math.round(calculateVdotFromRace(distanceMeters, durRes.seconds) * 10) / 10;
    } catch {
      estimatedVdot = pr.estimatedVdot;
    }

    setSavingEdit(true);
    setEditError(null);
    try {
      await upsertPr({
        ...pr,
        distanceMeters,
        durationSec: durRes.seconds,
        avgPaceSecPerKm,
        estimatedVdot,
        achievedAt,
        raceName: editRaceName.trim() || undefined,
        source: editSource,
      });
      setEditingPrId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const progression = useMemo(
    () => computePrProgression(prs, activeCategory),
    [prs, activeCategory],
  );

  const chartGeometry = useMemo(() => {
    const items = progression.chronological;
    if (items.length < 2) return null;

    const times = items.map((e) => {
      const ms = Date.parse(e.pr.achievedAt);
      return Number.isFinite(ms) ? ms : 0;
    });
    const minT = Math.min(...times);
    const maxT = Math.max(...times);
    const spanT = maxT - minT;

    const durations = items.map((e) => e.pr.durationSec);
    const fastest = Math.min(...durations);
    const slowest = Math.max(...durations);
    const spanD = slowest - fastest;

    const plotW = Math.max(80, chartWidth - CHART_PAD_X * 2);
    const plotH = CHART_HEIGHT - CHART_PAD_Y * 2;

    const pts = items.map((entry, idx) => {
      const xRatio = spanT > 0 ? (times[idx]! - minT) / spanT : idx / (items.length - 1);
      // Invert Y: faster (smaller duration) plots HIGHER
      const yRatio = spanD > 0 ? (entry.pr.durationSec - fastest) / spanD : 0.5;
      return {
        id: entry.pr.id,
        x: CHART_PAD_X + xRatio * plotW,
        y: CHART_PAD_Y + yRatio * plotH,
        isBest: entry.pr.id === progression.best?.id,
      };
    });

    const linePath = pts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    const bottomY = CHART_HEIGHT - 6;
    const areaPath = `${linePath} L${last.x.toFixed(1)} ${bottomY} L${first.x.toFixed(1)} ${bottomY} Z`;

    return {
      pts,
      linePath,
      areaPath,
      fastest,
      slowest,
      startDate: toActivityDayKey(items[0]!.pr.achievedAt),
      endDate: toActivityDayKey(items[items.length - 1]!.pr.achievedAt),
    };
  }, [progression.chronological, progression.best?.id, chartWidth]);

  const handleChartLayout = (e: LayoutChangeEvent) => {
    const w = Math.floor(e.nativeEvent.layout.width);
    if (w > 100 && w !== chartWidth) {
      setChartWidth(w);
    }
  };

  const trackRadius = isZine || isChrono ? 8 : 10;
  const thumbRadius = isZine || isChrono ? 5 : 7;
  const btnRadius = isZine || isChrono ? 6 : 10;
  const tagRadius = isZine || isChrono ? 4 : 6;

  const formatDaysLabel = (days: number): string => {
    if (days === 0) return isZh ? '同日' : 'Same day';
    return isZh ? `隔 ${days} 天` : `+${days}d`;
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardSafeView isModal style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <View style={[surface.cardStyle, styles.sheet]}>
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: hairline }]}>
            <Text style={[typography.h2, { color: colors.textPrimary }]}>
              {isZh ? 'PR 历史' : 'PR History'}
            </Text>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={isZh ? '关闭' : 'Close'}
              style={({ pressed }) => [
                surface.subtleWellStyle,
                styles.closeShell,
                { borderRadius: btnRadius, opacity: pressed ? 0.72 : 1 },
              ]}
            >
              <Ionicons name="close" size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.body}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {/* 4-Way Concentric Distance Switcher */}
            <View
              style={[
                styles.segTrack,
                { backgroundColor: colors.surfaceMuted, borderRadius: trackRadius },
              ]}
            >
              {PR_CATEGORIES.map((cat) => {
                const active = activeCategory === cat;
                return (
                  <Pressable
                    key={cat}
                    onPress={() => setActiveCategory(cat)}
                    style={[
                      styles.segItem,
                      {
                        borderRadius: thumbRadius,
                        backgroundColor: active ? colors.surface : 'transparent',
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.segText,
                        {
                          color: active ? colors.textPrimary : colors.textSecondary,
                          fontWeight: active ? '700' : '500',
                        },
                      ]}
                    >
                      {cat}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {progression.recordCount === 0 || !progression.best ? (
              <View style={styles.emptyWrap}>
                <Ionicons name="trophy-outline" size={24} color={colors.textMuted} />
                <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                  {isZh ? `暂无 ${activeCategory} 记录` : `No ${activeCategory} records`}
                </Text>
              </View>
            ) : (
              <>
                {/* Asymmetric Hero Summary */}
                <View style={styles.heroRow}>
                  <View style={styles.heroPrimary}>
                    <Text style={[styles.heroLabel, { color: colors.textSecondary }]}>
                      {isZh ? '当前最佳' : 'BEST'}
                    </Text>
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      style={[
                        styles.heroTime,
                        {
                          color: colors.textPrimary,
                          fontFamily: surface.numericFontFamily,
                          fontStyle: surface.numericFontStyle,
                        },
                      ]}
                    >
                      {formatDuration(progression.best.durationSec)}
                    </Text>
                    <Text style={[styles.heroPace, { color: colors.textSecondary }]}>
                      {formatPace(progression.best.avgPaceSecPerKm, unitSystem)}
                    </Text>
                    {progression.recordCount >= 2 && progression.totalImprovementSec > 0 ? (
                      <View
                        style={[
                          styles.deltaBadge,
                          { backgroundColor: colors.emeraldSoft, borderRadius: tagRadius },
                        ]}
                      >
                        <Ionicons name="arrow-up" size={12} color={colors.emerald} />
                        <Text style={[styles.deltaBadgeText, { color: colors.emerald }]}>
                          {isZh
                            ? `累计快 ${formatPrDeltaSec(progression.totalImprovementSec)}`
                            : `-${formatPrDeltaSec(progression.totalImprovementSec)} total`}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <View style={[styles.heroDivider, { backgroundColor: hairline }]} />

                  <View style={styles.heroMeta}>
                    {progression.recordCount >= 2 ? (
                      <>
                        <Text style={[styles.metaLine, { color: colors.textSecondary }]}>
                          {isZh ? '跨度' : 'Span'}{' '}
                          <Text style={[styles.metaVal, { color: colors.textPrimary }]}>
                            {progression.totalSpanDays === 0
                              ? isZh
                                ? '同日'
                                : '0d'
                              : isZh
                                ? `${progression.totalSpanDays} 天`
                                : `${progression.totalSpanDays}d`}
                          </Text>
                        </Text>
                        <Text style={[styles.metaLine, { color: colors.textSecondary }]}>
                          {isZh ? '配速' : 'Pace'}{' '}
                          <Text style={[styles.metaVal, { color: colors.textPrimary }]}>
                            {progression.totalPaceImprovementSecPerKm > 0
                              ? `-${progression.totalPaceImprovementSecPerKm}s`
                              : '0s'}
                          </Text>
                        </Text>
                        <Text style={[styles.metaLine, { color: colors.textSecondary }]}>
                          VDOT{' '}
                          <Text style={[styles.metaVal, { color: colors.textPrimary }]}>
                            {progression.totalVdotGain >= 0 ? '+' : ''}
                            {progression.totalVdotGain.toFixed(1)}
                          </Text>
                        </Text>
                      </>
                    ) : (
                      <>
                        <Text style={[styles.metaLine, { color: colors.textSecondary }]}>
                          VDOT{' '}
                          <Text style={[styles.metaVal, { color: colors.textPrimary }]}>
                            {progression.best.estimatedVdot.toFixed(1)}
                          </Text>
                        </Text>
                        <Text style={[styles.metaLine, { color: colors.textSecondary }]}>
                          {toActivityDayKey(progression.best.achievedAt)}
                        </Text>
                      </>
                    )}
                  </View>
                </View>

                {/* Date-Proportional SVG Progression Curve (>= 2 records only) */}
                {chartGeometry ? (
                  <View style={styles.chartSection} onLayout={handleChartLayout}>
                    <View style={styles.chartAxisRow}>
                      <Text style={[styles.axisLabel, { color: colors.textMuted }]}>
                        {formatDuration(chartGeometry.fastest)}
                      </Text>
                    </View>
                    <Svg width={chartWidth} height={CHART_HEIGHT}>
                      <Defs>
                        <LinearGradient id="prAreaGrad" x1="0" y1="0" x2="0" y2="1">
                          <Stop offset="0%" stopColor={colors.accent} stopOpacity={0.18} />
                          <Stop offset="100%" stopColor={colors.accent} stopOpacity={0} />
                        </LinearGradient>
                      </Defs>
                      <Line
                        x1={CHART_PAD_X}
                        y1={CHART_PAD_Y}
                        x2={chartWidth - CHART_PAD_X}
                        y2={CHART_PAD_Y}
                        stroke={colors.charts.gridLine}
                        strokeWidth={1}
                        strokeDasharray="3 3"
                      />
                      <Line
                        x1={CHART_PAD_X}
                        y1={CHART_HEIGHT - CHART_PAD_Y}
                        x2={chartWidth - CHART_PAD_X}
                        y2={CHART_HEIGHT - CHART_PAD_Y}
                        stroke={colors.charts.gridLine}
                        strokeWidth={1}
                        strokeDasharray="3 3"
                      />
                      <Path d={chartGeometry.areaPath} fill="url(#prAreaGrad)" />
                      <Path
                        d={chartGeometry.linePath}
                        fill="none"
                        stroke={colors.accent}
                        strokeWidth={2.2}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                      {chartGeometry.pts.map((pt) => (
                        <React.Fragment key={pt.id}>
                          {pt.isBest ? (
                            <Circle
                              cx={pt.x}
                              cy={pt.y}
                              r={7}
                              fill={colors.accent}
                              fillOpacity={0.2}
                            />
                          ) : null}
                          <Circle
                            cx={pt.x}
                            cy={pt.y}
                            r={pt.isBest ? 4 : 3}
                            fill={pt.isBest ? colors.accent : colors.surface}
                            stroke={colors.accent}
                            strokeWidth={2}
                          />
                        </React.Fragment>
                      ))}
                    </Svg>
                    <View style={styles.chartAxisRow}>
                      <Text style={[styles.axisLabel, { color: colors.textMuted }]}>
                        {formatDuration(chartGeometry.slowest)}
                      </Text>
                    </View>
                    <View style={styles.chartDateRow}>
                      <Text style={[styles.axisLabel, { color: colors.textMuted }]}>
                        {chartGeometry.startDate}
                      </Text>
                      <Text style={[styles.axisLabel, { color: colors.textMuted }]}>
                        {chartGeometry.endDate}
                      </Text>
                    </View>
                  </View>
                ) : null}

                {/* Chronological Hairline-Divided Timeline (Newest First) */}
                <View style={[styles.timelineWrap, { borderTopColor: hairline }]}>
                  {progression.entries.map((entry, idx) => {
                    const isBest = entry.pr.isAllTimeBest;
                    const isFirst = entry.chronologicalRank === 1;
                    const isConfirming = confirmDeleteId === entry.pr.id;
                    const isEditing = editingPrId === entry.pr.id;
                    const showCustomNote = !getDefaultRacePlaceholder(
                      activeCategory,
                      entry.pr.raceName,
                    );
                    const sourceOptions: PersonalRecord['source'][] =
                      editOriginalSource === 'gps_auto' || editOriginalSource === 'imported_gpx'
                        ? [editOriginalSource, 'manual_race', 'manual_training']
                        : ['manual_race', 'manual_training'];
                    const previewDur = isEditing ? parseDurationInput(editDuration).seconds : null;
                    const previewDist =
                      entry.pr.distanceMeters || STANDARD_DISTANCES[entry.pr.distanceCategory];
                    const previewPace =
                      previewDur && previewDist > 0
                        ? Math.round(previewDur / (previewDist / 1000))
                        : null;
                    const previewVdot =
                      previewDur && previewPace && previewPace >= 130 && previewPace <= 900
                        ? (() => {
                            try {
                              return (
                                Math.round(calculateVdotFromRace(previewDist, previewDur) * 10) / 10
                              );
                            } catch {
                              return null;
                            }
                          })()
                        : null;

                    return (
                      <View
                        key={entry.pr.id}
                        style={[
                          styles.timelineRow,
                          idx > 0
                            ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: hairline }
                            : null,
                        ]}
                      >
                        {/* Top line: rank badge + date + source | edit & delete */}
                        <View style={styles.timelineTopRow}>
                          <View style={styles.timelineMetaLeft}>
                            <View
                              style={[
                                styles.rankBadge,
                                {
                                  backgroundColor: isBest
                                    ? colors.accentSoft
                                    : colors.surfaceMuted,
                                  borderRadius: tagRadius,
                                },
                              ]}
                            >
                              {isBest ? (
                                <Ionicons
                                  name="trophy-outline"
                                  size={11}
                                  color={isZine ? colors.textPrimary : colors.accent}
                                />
                              ) : null}
                              <Text
                                style={[
                                  styles.rankBadgeText,
                                  {
                                    color: isBest
                                      ? isZine
                                        ? colors.textPrimary
                                        : colors.accent
                                      : colors.textSecondary,
                                  },
                                ]}
                              >
                                {isBest
                                  ? isZh
                                    ? '当前最佳'
                                    : 'Best'
                                  : isFirst
                                    ? isZh
                                      ? '首录'
                                      : 'First'
                                    : `#${entry.chronologicalRank}`}
                              </Text>
                            </View>
                            <Text style={[styles.dateText, { color: colors.textSecondary }]}>
                              {toActivityDayKey(entry.pr.achievedAt)} ·{' '}
                              {getShortSource(entry.pr.source, isZh)}
                            </Text>
                          </View>

                          <View style={styles.rowActions}>
                            {isConfirming ? (
                              <Pressable
                                onPress={() => {
                                  setConfirmDeleteId(null);
                                  void deletePr(entry.pr.id);
                                }}
                                style={[
                                  styles.confirmDelBtn,
                                  { backgroundColor: colors.dangerSoft, borderRadius: tagRadius },
                                ]}
                              >
                                <Ionicons name="alert-circle-outline" size={12} color={colors.danger} />
                                <Text style={[styles.confirmDelText, { color: colors.danger }]}>
                                  {isZh ? '确认删除' : 'Delete?'}
                                </Text>
                              </Pressable>
                            ) : (
                              <>
                                <Pressable
                                  onPress={() =>
                                    isEditing ? cancelEditPr() : startEditPr(entry.pr)
                                  }
                                  hitSlop={6}
                                  accessibilityRole="button"
                                  accessibilityLabel={isZh ? '编辑记录' : 'Edit PR'}
                                  style={styles.delIconBtn}
                                >
                                  <Ionicons
                                    name={isEditing ? 'close-outline' : 'create-outline'}
                                    size={15}
                                    color={isEditing ? colors.accent : colors.textMuted}
                                  />
                                </Pressable>
                                <Pressable
                                  onPress={() => {
                                    setEditingPrId(null);
                                    setConfirmDeleteId(entry.pr.id);
                                  }}
                                  hitSlop={6}
                                  accessibilityRole="button"
                                  accessibilityLabel={isZh ? '删除记录' : 'Delete PR'}
                                  style={styles.delIconBtn}
                                >
                                  <Ionicons name="trash-outline" size={15} color={colors.textMuted} />
                                </Pressable>
                              </>
                            )}
                          </View>
                        </View>

                        {isEditing ? (
                          <View
                            style={[
                              styles.inlineEditPanel,
                              {
                                backgroundColor: colors.surfaceMuted,
                                borderRadius: trackRadius,
                              },
                            ]}
                          >
                            <View style={styles.inlineEditGrid}>
                              <View style={styles.inlineEditField}>
                                <Text style={[styles.editFieldLabel, { color: colors.textMuted }]}>
                                  {isZh ? '用时（纯数字）' : 'Duration (digits)'}
                                </Text>
                                <TextInput
                                  value={editDuration}
                                  onChangeText={(txt) => {
                                    setEditDuration(formatDigitsAsDuration(txt));
                                    setEditError(null);
                                  }}
                                  keyboardType="number-pad"
                                  placeholder="2230"
                                  placeholderTextColor={colors.textMuted}
                                  style={[
                                    styles.editInput,
                                    {
                                      backgroundColor: colors.surface,
                                      color: colors.textPrimary,
                                      borderRadius: 8,
                                      fontFamily: surface.numericFontFamily,
                                    },
                                  ]}
                                />
                              </View>
                              <View style={styles.inlineEditField}>
                                <Text style={[styles.editFieldLabel, { color: colors.textMuted }]}>
                                  {isZh ? '日期（纯数字）' : 'Date (digits)'}
                                </Text>
                                <TextInput
                                  value={editDate}
                                  onChangeText={(txt) => {
                                    setEditDate(formatDigitsAsIsoDate(txt));
                                    setEditError(null);
                                  }}
                                  keyboardType="number-pad"
                                  maxLength={10}
                                  placeholder="20261018"
                                  placeholderTextColor={colors.textMuted}
                                  style={[
                                    styles.editInput,
                                    {
                                      backgroundColor: colors.surface,
                                      color: colors.textPrimary,
                                      borderRadius: 8,
                                      fontFamily: surface.numericFontFamily,
                                    },
                                  ]}
                                />
                              </View>
                            </View>

                            <View style={styles.inlineEditField}>
                              <Text style={[styles.editFieldLabel, { color: colors.textMuted }]}>
                                {isZh ? '赛事 / 备注名称' : 'Race / Event Name'}
                              </Text>
                              <TextInput
                                value={editRaceName}
                                onChangeText={setEditRaceName}
                                placeholder={
                                  isZh
                                    ? `例如：上海半马`
                                    : 'e.g. City Half Marathon'
                                }
                                placeholderTextColor={colors.textMuted}
                                style={[
                                  styles.editInput,
                                  {
                                    backgroundColor: colors.surface,
                                    color: colors.textPrimary,
                                    borderRadius: 8,
                                  },
                                ]}
                              />
                            </View>

                            <View style={styles.editSourceRow}>
                              {sourceOptions.map((srcOpt) => {
                                const active = editSource === srcOpt;
                                return (
                                  <Pressable
                                    key={srcOpt}
                                    onPress={() => setEditSource(srcOpt)}
                                    accessibilityRole="button"
                                    accessibilityState={{ selected: active }}
                                    style={[
                                      styles.editSourceChip,
                                      {
                                        backgroundColor: active ? colors.accent : colors.surface,
                                        borderRadius: 8,
                                      },
                                    ]}
                                  >
                                    {active ? (
                                      <Ionicons
                                        name="checkmark"
                                        size={12}
                                        color={colors.accentText}
                                      />
                                    ) : null}
                                    <Text
                                      style={[
                                        styles.editSourceChipText,
                                        {
                                          color: active ? colors.accentText : colors.textSecondary,
                                        },
                                      ]}
                                    >
                                      {getShortSource(srcOpt, isZh)}
                                    </Text>
                                  </Pressable>
                                );
                              })}
                            </View>

                            {previewPace && previewVdot !== null ? (
                              <Text style={[styles.editPreviewText, { color: colors.textSecondary }]}>
                                {isZh ? '重算预览：' : 'Preview: '}
                                {formatPace(previewPace, unitSystem)} · VDOT{' '}
                                {previewVdot.toFixed(1)}
                              </Text>
                            ) : null}

                            {editError ? (
                              <Text style={[styles.editErrorText, { color: colors.danger }]}>
                                {editError}
                              </Text>
                            ) : null}

                            <View style={styles.inlineEditActions}>
                              <Pressable
                                onPress={cancelEditPr}
                                disabled={savingEdit}
                                style={[
                                  styles.editActionBtn,
                                  {
                                    backgroundColor: colors.surface,
                                    borderRadius: 8,
                                  },
                                ]}
                              >
                                <Text style={[styles.editActionText, { color: colors.textSecondary }]}>
                                  {isZh ? '取消' : 'Cancel'}
                                </Text>
                              </Pressable>
                              <Pressable
                                onPress={() => void handleSaveEditPr(entry.pr)}
                                disabled={savingEdit}
                                style={[
                                  styles.editActionBtn,
                                  {
                                    flex: 1,
                                    backgroundColor: colors.accent,
                                    borderRadius: 8,
                                    opacity: savingEdit ? 0.65 : 1,
                                  },
                                ]}
                              >
                                <Text style={[styles.editActionText, { color: colors.accentText }]}>
                                  {savingEdit
                                    ? isZh
                                      ? '保存中...'
                                      : 'Saving...'
                                    : isZh
                                      ? '保存修改'
                                      : 'Save Changes'}
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                        ) : null}

                        {/* Middle line: duration + pace + VDOT | jump to run */}
                        <View style={styles.timelineMidRow}>
                          <View style={styles.timeLineGroup}>
                            <Text
                              style={[
                                styles.entryTime,
                                {
                                  color: colors.textPrimary,
                                  fontFamily: surface.numericFontFamily,
                                },
                              ]}
                            >
                              {formatDuration(entry.pr.durationSec)}
                            </Text>
                            <Text style={[styles.entryStats, { color: colors.textSecondary }]}>
                              · {formatPace(entry.pr.avgPaceSecPerKm, unitSystem)} · VDOT{' '}
                              {entry.pr.estimatedVdot.toFixed(1)}
                            </Text>
                          </View>

                          {entry.pr.activityId && onSelectActivity ? (
                            <Pressable
                              onPress={() => {
                                onClose();
                                onSelectActivity(entry.pr.activityId!);
                              }}
                              hitSlop={6}
                            >
                              <Text style={[styles.runLinkText, { color: colors.accent }]}>
                                {isZh ? '查看 ›' : 'Run ›'}
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>

                        {/* Adjacent progression delta */}
                        {entry.daysSincePrevious !== null && entry.improvementSec !== null ? (
                          <View style={styles.deltaRow}>
                            <Ionicons
                              name={
                                entry.improvementSec > 0
                                  ? 'arrow-up'
                                  : entry.improvementSec === 0
                                    ? 'remove'
                                    : 'arrow-down'
                              }
                              size={12}
                              color={
                                entry.improvementSec > 0 ? colors.emerald : colors.textMuted
                              }
                            />
                            <Text
                              style={[
                                styles.deltaText,
                                {
                                  color:
                                    entry.improvementSec > 0 ? colors.emerald : colors.textMuted,
                                },
                              ]}
                            >
                              {formatDaysLabel(entry.daysSincePrevious)} ·{' '}
                              {entry.improvementSec > 0
                                ? isZh
                                  ? `快 ${formatPrDeltaSec(entry.improvementSec)}${
                                      entry.paceImprovementSecPerKm &&
                                      entry.paceImprovementSecPerKm > 0
                                        ? ` (-${entry.paceImprovementSecPerKm}s/km)`
                                        : ''
                                    }`
                                  : `-${formatPrDeltaSec(entry.improvementSec)}${
                                      entry.paceImprovementSecPerKm &&
                                      entry.paceImprovementSecPerKm > 0
                                        ? ` (-${entry.paceImprovementSecPerKm}s/km)`
                                        : ''
                                    }`
                                : entry.improvementSec === 0
                                  ? isZh
                                    ? '持平'
                                    : 'Same'
                                  : isZh
                                    ? `慢 ${formatPrDeltaSec(Math.abs(entry.improvementSec))}`
                                    : `+${formatPrDeltaSec(Math.abs(entry.improvementSec))}`}
                            </Text>
                          </View>
                        ) : null}

                        {showCustomNote ? (
                          <Text
                            numberOfLines={1}
                            style={[styles.noteText, { color: colors.textMuted }]}
                          >
                            {entry.pr.raceName}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </>
            )}
          </ScrollView>

          {/* Footer CTA */}
          <View style={[styles.footer, { borderTopColor: hairline }]}>
            <Pressable
              onPress={() => {
                onClose();
                onOpenLogPr(activeCategory);
              }}
              style={({ pressed }) => [
                styles.primaryBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: btnRadius,
                },
              ]}
            >
              <Ionicons name="add" size={17} color={colors.accentText} />
              <Text style={[styles.primaryBtnText, { color: colors.accentText }]}>
                {isZh ? `录入 ${activeCategory}` : `Log ${activeCategory}`}
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 16,
  },
  sheet: {
    maxHeight: '88%',
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  closeShell: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flexShrink: 1,
  },
  body: {
    padding: 16,
    gap: 16,
  },
  segTrack: {
    flexDirection: 'row',
    padding: 3,
    gap: 3,
  },
  segItem: {
    flex: 1,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segText: {
    fontSize: 13,
    lineHeight: 16,
  },
  emptyWrap: {
    paddingVertical: 36,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  heroPrimary: {
    flex: 1,
    gap: 2,
  },
  heroLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  heroTime: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.6,
  },
  heroPace: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  deltaBadge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    height: 22,
    marginTop: 4,
  },
  deltaBadgeText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  heroDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    marginVertical: 4,
  },
  heroMeta: {
    alignItems: 'flex-end',
    gap: 6,
  },
  metaLine: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
  },
  metaVal: {
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  chartSection: {
    gap: 2,
  },
  chartAxisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  chartDateRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    marginTop: 4,
  },
  axisLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  timelineWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  timelineRow: {
    paddingVertical: 12,
    gap: 4,
  },
  timelineTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  timelineMetaLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  rankBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    height: 20,
  },
  rankBadgeText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
  },
  dateText: {
    fontSize: 11,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  delIconBtn: {
    width: 30,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineEditPanel: {
    padding: 10,
    gap: 8,
    marginTop: 4,
    marginBottom: 4,
  },
  inlineEditGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  inlineEditField: {
    flex: 1,
    gap: 4,
  },
  editFieldLabel: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
  },
  editInput: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  editSourceRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  editSourceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 28,
  },
  editSourceChipText: {
    fontSize: 11,
    fontWeight: '600',
  },
  editPreviewText: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  editErrorText: {
    fontSize: 11,
    lineHeight: 15,
  },
  inlineEditActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  editActionBtn: {
    height: 34,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editActionText: {
    fontSize: 12,
    fontWeight: '600',
  },
  confirmDelBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    height: 26,
  },
  confirmDelText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  timelineMidRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 8,
  },
  timeLineGroup: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
    flex: 1,
    flexWrap: 'wrap',
  },
  entryTime: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  entryStats: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  runLinkText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  deltaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 1,
  },
  deltaText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  noteText: {
    fontSize: 11,
    lineHeight: 15,
  },
  footer: {
    padding: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  primaryBtn: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
