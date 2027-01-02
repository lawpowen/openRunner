import React, { useMemo, useState } from 'react';
import {
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import {
  computeFitnessCurve,
  toActivityDayKey,
  type DailyFitnessMetric,
} from '@openrunner/core';
import { useCoreApp } from '../../store/AppContext';
import { addDaysIsoDate, formatIsoDateLocal, formatShortDate } from './statsHelpers';

type RangeDays = 28 | 42 | 90;

interface ChartPoint {
  x: number;
  y: number;
}

/**
 * Generates a smooth quadratic-Bezier SVG spline through ordered (x, y) points.
 */
function buildSmoothSplinePath(pts: readonly ChartPoint[]): string {
  if (pts.length === 0) return '';
  const first = pts[0];
  if (!first) return '';
  if (pts.length === 1) return `M${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  if (pts.length === 2) {
    const second = pts[1]!;
    return `M${first.x.toFixed(1)} ${first.y.toFixed(1)} L${second.x.toFixed(1)} ${second.y.toFixed(1)}`;
  }

  let d = `M${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const curr = pts[i]!;
    const next = pts[i + 1]!;
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    d += ` Q${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }
  const last = pts[pts.length - 1]!;
  d += ` L${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function FitnessCurveChart(): React.ReactElement {
  const { activities, dailyFitness: storedFitness, theme, locale, t } = useCoreApp();
  const { colors, surface } = theme;

  const [rangeDays, setRangeDays] = useState<RangeDays>(28);
  const [chartWidth, setChartWidth] = useState(320);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  // Dynamically recompute CTL / ATL / TSB via @openrunner/core computeFitnessCurve
  const series = useMemo<DailyFitnessMetric[]>(() => {
    const todayIso = formatIsoDateLocal(new Date());
    const startIso = addDaysIsoDate(todayIso, -(rangeDays - 1));

    const earliestActivityIso = activities.reduce<string | null>((earliest, act) => {
      const d = toActivityDayKey(act.startedAt);
      if (!earliest || d < earliest) return d;
      return earliest;
    }, null);

    const hasPreWindowHistory = earliestActivityIso !== null && earliestActivityIso < startIso;
    const fallbackInitCtl = storedFitness[0]?.ctl ?? 0;
    const fallbackInitAtl = storedFitness[0]?.atl ?? 0;

    return computeFitnessCurve(
      activities.map((a) => ({
        startedAt: a.startedAt,
        distanceMeters: a.distanceMeters,
        computedTrimp: a.computedTrimp,
        computedRtss: a.computedRtss,
      })),
      startIso,
      todayIso,
      hasPreWindowHistory || activities.length === 0
        ? {}
        : { initialCtl: fallbackInitCtl, initialAtl: fallbackInitAtl },
    );
  }, [activities, rangeDays, storedFitness]);

  const activeIndex = useMemo(() => {
    if (series.length === 0) return -1;
    if (selectedIndex !== null && selectedIndex >= 0 && selectedIndex < series.length) {
      return selectedIndex;
    }
    return series.length - 1;
  }, [series.length, selectedIndex]);

  const activePoint = activeIndex >= 0 ? series[activeIndex] : undefined;
  const isInspectingPast = selectedIndex !== null && selectedIndex !== series.length - 1;

  const formStatus = useMemo(() => {
    const tsb = activePoint?.tsb ?? 0;
    if (tsb >= 5) {
      return {
        label: locale === 'zh-CN' ? '状态充沛' : 'Fresh',
        color: colors.success,
      };
    }
    if (tsb >= -10) {
      return {
        label: locale === 'zh-CN' ? '状态极佳' : 'Optimal',
        color: colors.success,
      };
    }
    if (tsb >= -20) {
      return {
        label: locale === 'zh-CN' ? '累积疲劳' : 'Fatigued',
        color: colors.warning,
      };
    }
    return {
      label: locale === 'zh-CN' ? '高负荷' : 'High Load',
      color: colors.danger,
    };
  }, [activePoint?.tsb, locale, colors]);

  const chartHeight = 80;
  const padX = 3;
  const curveTop = 8;
  const curveBottom = 58;
  const tsbMidY = 70;
  const tsbMaxHalfH = 7;
  const plotW = Math.max(80, chartWidth - padX * 2);
  const curveH = curveBottom - curveTop;

  const geometry = useMemo(() => {
    if (series.length === 0) return null;

    let minCurve = Infinity;
    let maxCurve = -Infinity;
    let maxAbsTsb = 8;

    for (const d of series) {
      if (d.ctl < minCurve) minCurve = d.ctl;
      if (d.ctl > maxCurve) maxCurve = d.ctl;
      if (d.atl < minCurve) minCurve = d.atl;
      if (d.atl > maxCurve) maxCurve = d.atl;
      const absTsb = Math.abs(d.tsb);
      if (absTsb > maxAbsTsb) maxAbsTsb = absTsb;
    }

    if (!Number.isFinite(minCurve) || !Number.isFinite(maxCurve)) {
      minCurve = 0;
      maxCurve = 50;
    }

    const rawSpan = maxCurve - minCurve;
    const padVal = Math.max(2, rawSpan * 0.14);
    const yMin = minCurve - padVal;
    const yMax = maxCurve + padVal;
    const ySpan = Math.max(6, yMax - yMin);

    const xAt = (idx: number): number =>
      series.length <= 1
        ? padX + plotW / 2
        : padX + (idx / (series.length - 1)) * plotW;
    const yCurveAt = (val: number): number =>
      curveTop + curveH - ((val - yMin) / ySpan) * curveH;

    const ctlPts: ChartPoint[] = series.map((d, idx) => ({
      x: xAt(idx),
      y: yCurveAt(d.ctl),
    }));
    const atlPts: ChartPoint[] = series.map((d, idx) => ({
      x: xAt(idx),
      y: yCurveAt(d.atl),
    }));

    const ctlPath = buildSmoothSplinePath(ctlPts);
    const atlPath = buildSmoothSplinePath(atlPts);

    const tickW = Math.max(1.8, Math.min(4.5, (plotW / Math.max(1, series.length)) * 0.44));
    const tsbTicks = series.map((d, idx) => {
      const cx = xAt(idx);
      const ratio = Math.min(1, Math.abs(d.tsb) / maxAbsTsb);
      const h = Math.max(1.5, ratio * tsbMaxHalfH);
      const positive = d.tsb >= 0;
      return {
        x: cx - tickW / 2,
        y: positive ? tsbMidY - h : tsbMidY,
        width: tickW,
        height: h,
        positive,
        date: d.date,
      };
    });

    return {
      xAt,
      ctlPts,
      atlPts,
      ctlPath,
      atlPath,
      tsbTicks,
    };
  }, [series, plotW, curveH]);

  const handleLayout = (event: LayoutChangeEvent) => {
    const nextW = Math.floor(event.nativeEvent.layout.width);
    if (nextW > 80 && nextW !== chartWidth) {
      setChartWidth(nextW);
    }
  };

  const handleChartPress = (locationX: number | undefined, fallbackOffsetX?: number) => {
    if (series.length <= 1) return;
    const xPos =
      typeof locationX === 'number' && Number.isFinite(locationX)
        ? locationX
        : typeof fallbackOffsetX === 'number' && Number.isFinite(fallbackOffsetX)
          ? fallbackOffsetX
          : padX + plotW;
    const rel = Math.max(0, Math.min(1, (xPos - padX) / plotW));
    const idx = Math.round(rel * (series.length - 1));
    setSelectedIndex((prev) => (prev === idx ? null : idx));
  };

  const formatSigned = (val: number): string => {
    const rounded = Math.round(val * 10) / 10;
    return rounded > 0 ? `+${rounded.toFixed(1)}` : rounded.toFixed(1);
  };

  const selectedCtlPt =
    geometry && activeIndex >= 0 ? geometry.ctlPts[activeIndex] : undefined;
  const selectedAtlPt =
    geometry && activeIndex >= 0 ? geometry.atlPts[activeIndex] : undefined;
  const selectedX =
    geometry && activeIndex >= 0 ? geometry.xAt(activeIndex) : undefined;

  const tsbColor =
    (activePoint?.tsb ?? 0) >= 0 ? colors.success : colors.danger;

  return (
    <View style={[surface.cardStyle, styles.card]}>
      {/* Top Row: Label + Tiny Range Tabs + Optimal Status */}
      <View style={styles.headerRow}>
        <Text
          numberOfLines={1}
          style={[styles.headerTitle, { color: colors.textSecondary }]}
        >
          {locale === 'zh-CN'
            ? '体能与疲劳 (CTL/ATL/TSB)'
            : 'FITNESS & FORM (CTL/ATL/TSB)'}
        </Text>

        <View style={styles.headerRight}>
          <View style={styles.rangeRow}>
            {([28, 42, 90] as const).map((days) => {
              const active = rangeDays === days;
              return (
                <Pressable
                  key={days}
                  hitSlop={4}
                  onPress={() => {
                    setRangeDays(days);
                    setSelectedIndex(null);
                  }}
                >
                  <Text
                    style={[
                      styles.rangeTabText,
                      {
                        color: active ? colors.textPrimary : colors.textMuted,
                        fontWeight: active ? '800' : '600',
                      },
                    ]}
                  >
                    {days}d
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={[styles.statusText, { color: formStatus.color }]}>
            {formStatus.label}
          </Text>
        </View>
      </View>

      {/* Clean 3-Column Typographic Numbers (Zero Boxes) */}
      <View style={styles.kpiRow}>
        <View style={styles.kpiCol}>
          <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>CTL</Text>
          <Text
            style={[
              styles.kpiValue,
              {
                color: colors.textPrimary,
                fontFamily: surface.numericFontFamily,
                fontStyle: surface.numericFontStyle,
              },
            ]}
          >
            {activePoint ? activePoint.ctl.toFixed(1) : '0.0'}
          </Text>
        </View>

        <View style={styles.kpiCol}>
          <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>ATL</Text>
          <Text
            style={[
              styles.kpiValue,
              {
                color: colors.textPrimary,
                fontFamily: surface.numericFontFamily,
                fontStyle: surface.numericFontStyle,
              },
            ]}
          >
            {activePoint ? activePoint.atl.toFixed(1) : '0.0'}
          </Text>
        </View>

        <View style={styles.kpiCol}>
          <View style={styles.tsbLabelLine}>
            <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>TSB</Text>
            {isInspectingPast && activePoint && (
              <Pressable hitSlop={6} onPress={() => setSelectedIndex(null)}>
                <Text style={[styles.inspectDateText, { color: colors.accent }]}>
                  {formatShortDate(activePoint.date, locale)} ×
                </Text>
              </Pressable>
            )}
          </View>
          <Text
            style={[
              styles.kpiValue,
              {
                color: tsbColor,
                fontFamily: surface.numericFontFamily,
                fontStyle: surface.numericFontStyle,
              },
            ]}
          >
            {activePoint ? formatSigned(activePoint.tsb) : '0.0'}
          </Text>
        </View>
      </View>

      {/* Minimalist SVG Spline (Solid CTL Accent + Dashed ATL + Subtle TSB Ticks) */}
      <View style={styles.chartWrap} onLayout={handleLayout}>
        <Pressable
          onPress={(e) => {
            const nativeEv = e.nativeEvent as unknown as {
              locationX?: number;
              offsetX?: number;
            };
            handleChartPress(nativeEv.locationX, nativeEv.offsetX);
          }}
          accessibilityRole="button"
          accessibilityLabel={t('stats.fitnessCurveTitle')}
        >
          {geometry && (
            <Svg
              width={chartWidth}
              height={chartHeight}
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            >
              {/* Subtle TSB Ticks Strip */}
              {geometry.tsbTicks.map((bar, idx) => {
                const isSelected = isInspectingPast && idx === activeIndex;
                return (
                  <Rect
                    key={`tsb-${bar.date}`}
                    x={bar.x}
                    y={bar.y}
                    width={bar.width}
                    height={bar.height}
                    rx={1}
                    fill={bar.positive ? colors.success : colors.danger}
                    fillOpacity={isSelected ? 0.9 : 0.28}
                  />
                );
              })}

              {/* ATL Dashed Spline */}
              {geometry.atlPath.length > 0 && (
                <Path
                  d={geometry.atlPath}
                  fill="none"
                  stroke={colors.textSecondary}
                  strokeWidth={1.8}
                  strokeDasharray="4 3"
                  strokeLinecap="round"
                />
              )}

              {/* CTL Solid Accent Spline */}
              {geometry.ctlPath.length > 0 && (
                <Path
                  d={geometry.ctlPath}
                  fill="none"
                  stroke={colors.accent}
                  strokeWidth={2.5}
                  strokeLinecap="round"
                />
              )}

              {/* Active Inspection Hairline (only when tapping a historical day) */}
              {isInspectingPast && selectedX !== undefined && (
                <Line
                  x1={selectedX}
                  y1={curveTop}
                  x2={selectedX}
                  y2={chartHeight - 2}
                  stroke={colors.textMuted}
                  strokeWidth={1}
                  strokeDasharray="2 2"
                />
              )}
              {isInspectingPast && selectedCtlPt && (
                <Circle
                  cx={selectedCtlPt.x}
                  cy={selectedCtlPt.y}
                  r={3.5}
                  fill={colors.accent}
                  stroke={colors.surface}
                  strokeWidth={1.5}
                />
              )}
              {isInspectingPast && selectedAtlPt && (
                <Circle
                  cx={selectedAtlPt.x}
                  cy={selectedAtlPt.y}
                  r={3}
                  fill={colors.textSecondary}
                  stroke={colors.surface}
                  strokeWidth={1.5}
                />
              )}
            </Svg>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 14,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  headerTitle: {
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.35,
    textTransform: 'uppercase',
    flexShrink: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexShrink: 0,
  },
  rangeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  rangeTabText: {
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  statusText: {
    fontSize: 11,
    fontWeight: '700',
  },
  kpiRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
    marginBottom: 6,
  },
  kpiCol: {
    flex: 1,
  },
  tsbLabelLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  kpiLabel: {
    fontSize: 10,
    fontWeight: '600',
  },
  inspectDateText: {
    fontSize: 10,
    fontWeight: '700',
  },
  kpiValue: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  chartWrap: {
    width: '100%',
  },
});
