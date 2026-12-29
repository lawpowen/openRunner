import React, { useMemo, useState } from 'react';
import {
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Svg, {
  Circle,
  Defs,
  Line,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from 'react-native-svg';
import {
  computeFitnessCurve,
  formatDistance,
  type DailyFitnessMetric,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { addDaysIsoDate, formatIsoDateLocal, formatShortDate } from './statsHelpers';

type RangeDays = 28 | 42 | 90;

interface FormStatusInfo {
  label: string;
  color: string;
  textColor: string;
  softBg: string;
}

export function FitnessCurveChart(): React.ReactElement {
  const { activities, dailyFitness: storedFitness, theme, unitSystem, locale, t } = useApp();
  const { colors, surface, typography } = theme;
  const isZine = theme.skinId === 'zine';
  const softAccentFg = isZine ? colors.textPrimary : colors.accent;

  const [rangeDays, setRangeDays] = useState<RangeDays>(28);
  const [chartWidth, setChartWidth] = useState(320);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  // Dynamically recompute CTL / ATL / TSB via @openrunner/core computeFitnessCurve
  const series = useMemo<DailyFitnessMetric[]>(() => {
    const todayIso = formatIsoDateLocal(new Date());
    const startIso = addDaysIsoDate(todayIso, -(rangeDays - 1));

    const earliestActivityIso = activities.reduce<string | null>((earliest, act) => {
      const d = act.startedAt.slice(0, 10);
      if (!earliest || d < earliest) return d;
      return earliest;
    }, null);

    // If athlete has historical runs predating the window (e.g. Strava ZIP import),
    // let computeFitnessCurve warm up organically from earliest activity.
    // Otherwise seed initialCtl/initialAtl from baseline so 28d view starts mid-block cleanly.
    const hasPreWindowHistory = earliestActivityIso !== null && earliestActivityIso < startIso;
    const fallbackInitCtl = storedFitness[0]?.ctl ?? 41.2;
    const fallbackInitAtl = storedFitness[0]?.atl ?? 37.8;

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

  const formStatus = useMemo<FormStatusInfo>(() => {
    const tsb = activePoint?.tsb ?? 0;
    if (tsb >= 5) {
      return {
        label: t('stats.formFresh'),
        color: colors.emerald,
        textColor: colors.emerald,
        softBg: colors.emeraldSoft,
      };
    }
    if (tsb >= -10) {
      return {
        label: t('stats.formOptimal'),
        color: colors.sky,
        textColor: colors.sky,
        softBg: colors.skySoft,
      };
    }
    if (tsb >= -20) {
      return {
        label: t('stats.formFatigued'),
        color: colors.amber,
        textColor: isZine ? colors.textPrimary : colors.amber,
        softBg: colors.amberSoft,
      };
    }
    return {
      label: t('stats.formOverreaching'),
      color: colors.danger,
      textColor: colors.danger,
      softBg: colors.dangerSoft,
    };
  }, [activePoint?.tsb, t, colors, isZine]);

  // 7-day rolling distance vs previous 7-day distance
  const rolling7d = useMemo(() => {
    if (series.length === 0) return { currentM: 0, prevM: 0 };
    const last7 = series.slice(-7);
    const prev7 = series.slice(-14, -7);
    const currentM = last7.reduce((sum, d) => sum + d.totalDistanceMeters, 0);
    const prevM = prev7.reduce((sum, d) => sum + d.totalDistanceMeters, 0);
    return { currentM, prevM };
  }, [series]);

  const chartHeight = 190;
  const padL = 30;
  const padR = 12;
  const padT = 14;
  const padB = 22;
  const plotW = Math.max(80, chartWidth - padL - padR);
  const plotH = Math.max(80, chartHeight - padT - padB);

  const geometry = useMemo(() => {
    if (series.length === 0) return null;

    let minVal = -15;
    let maxVal = 60;
    for (const d of series) {
      if (d.ctl > maxVal) maxVal = d.ctl;
      if (d.atl > maxVal) maxVal = d.atl;
      if (d.tsb > maxVal) maxVal = d.tsb;
      if (d.tsb < minVal) minVal = d.tsb;
      if (d.ctl < minVal) minVal = d.ctl;
      if (d.atl < minVal) minVal = d.atl;
    }

    maxVal = Math.ceil((maxVal + 8) / 10) * 10;
    minVal = Math.floor((minVal - 6) / 10) * 10;
    const span = Math.max(20, maxVal - minVal);

    const xAt = (idx: number): number =>
      series.length <= 1
        ? padL + plotW / 2
        : padL + (idx / (series.length - 1)) * plotW;
    const yAt = (val: number): number => padT + plotH - ((val - minVal) / span) * plotH;

    const zeroY = yAt(0);
    const barW = Math.max(2.5, Math.min(9, (plotW / Math.max(1, series.length)) * 0.56));

    const ctlPts = series.map((d, idx) => ({ x: xAt(idx), y: yAt(d.ctl) }));
    const atlPts = series.map((d, idx) => ({ x: xAt(idx), y: yAt(d.atl) }));

    const ctlPath = ctlPts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const atlPath = atlPts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');

    const firstCtl = ctlPts[0];
    const lastCtl = ctlPts[ctlPts.length - 1];
    const ctlAreaPath =
      firstCtl && lastCtl
        ? `${ctlPath} L${lastCtl.x.toFixed(1)} ${zeroY.toFixed(1)} L${firstCtl.x.toFixed(1)} ${zeroY.toFixed(1)} Z`
        : '';

    const tsbBars = series.map((d, idx) => {
      const cx = xAt(idx);
      const valY = yAt(d.tsb);
      const top = Math.min(zeroY, valY);
      const h = Math.max(1.5, Math.abs(valY - zeroY));
      return {
        x: cx - barW / 2,
        y: top,
        width: barW,
        height: h,
        positive: d.tsb >= 0,
        date: d.date,
      };
    });

    const yTicks = [maxVal, Math.round(maxVal / 2), 0, minVal].filter(
      (v, i, arr) => arr.indexOf(v) === i,
    );

    const xTickIndices = [
      0,
      Math.floor((series.length - 1) * 0.33),
      Math.floor((series.length - 1) * 0.66),
      series.length - 1,
    ].filter((v, i, arr) => v >= 0 && arr.indexOf(v) === i);

    return {
      xAt,
      yAt,
      zeroY,
      ctlPts,
      atlPts,
      ctlPath,
      atlPath,
      ctlAreaPath,
      tsbBars,
      yTicks,
      xTickIndices,
    };
  }, [series, plotW, plotH, padL, padT]);

  const handleLayout = (event: LayoutChangeEvent) => {
    const nextW = Math.floor(event.nativeEvent.layout.width);
    if (nextW > 100 && nextW !== chartWidth) {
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
          : padL + plotW;
    const rel = Math.max(0, Math.min(1, (xPos - padL) / plotW));
    const idx = Math.round(rel * (series.length - 1));
    setSelectedIndex(idx);
  };

  const stepSelectedDay = (delta: number) => {
    if (series.length === 0) return;
    const base = activeIndex >= 0 ? activeIndex : series.length - 1;
    const next = Math.max(0, Math.min(series.length - 1, base + delta));
    setSelectedIndex(next);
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
    (activePoint?.tsb ?? 0) >= 0 ? colors.charts.tsbPositive : colors.charts.tsbNegative;

  return (
    <View style={[surface.cardStyle, styles.card]}>
      {/* Header Row */}
      <View style={styles.headerRow}>
        <View style={styles.titleWrap}>
          <Text style={[typography.h2, { color: colors.textPrimary }]}>
            {t('stats.fitnessCurveTitle')}
          </Text>
          <Text style={[typography.caption, { color: colors.textSecondary }]}>
            {locale === 'zh-CN'
              ? `近7天跑量 ${formatDistance(rolling7d.currentM, unitSystem, 1)}`
              : `7d Volume ${formatDistance(rolling7d.currentM, unitSystem, 1)}`}
            {rolling7d.prevM > 0
              ? ` (${rolling7d.currentM >= rolling7d.prevM ? '+' : ''}${Math.round(
                  ((rolling7d.currentM - rolling7d.prevM) / rolling7d.prevM) * 100,
                )}%)`
              : ''}
          </Text>
        </View>

        {/* Window Range Selector (28d / 42d / 90d) */}
        <View
          style={[
            surface.subtleWellStyle,
            styles.rangeToggle,
            { borderRadius: surface.buttonRadius },
          ]}
        >
          {([28, 42, 90] as const).map((days) => {
            const active = rangeDays === days;
            return (
              <Pressable
                key={days}
                onPress={() => {
                  setRangeDays(days);
                  setSelectedIndex(null);
                }}
                style={[
                  styles.rangeBtn,
                  {
                    borderRadius: Math.max(4, surface.buttonRadius - 2),
                    backgroundColor: active ? colors.accent : 'transparent',
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: active ? colors.accentText : colors.textSecondary },
                  ]}
                >
                  {days}d
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Form Status Pill + Inspected Date */}
      <View style={styles.statusRow}>
        <View
          style={[
            styles.statusBadge,
            {
              backgroundColor: formStatus.softBg,
              borderRadius: surface.pillRadius,
            },
          ]}
        >
          <View style={[styles.statusDot, { backgroundColor: formStatus.color }]} />
          <Text style={[typography.captionStrong, { color: formStatus.textColor }]}>
            {formStatus.label}
          </Text>
        </View>
        {activePoint && (
          <Text style={[typography.mono, { color: colors.textSecondary }]}>
            {formatShortDate(activePoint.date, locale)}
            {activePoint.dailyLoad > 0
              ? ` · ${Math.round(activePoint.dailyLoad)} ${t('common.tss')}`
              : ''}
          </Text>
        )}
      </View>

      {/* Clean 3-Column Typographic KPI Strip (CTL | ATL | TSB) Directly Above Chart */}
      <View
        style={[
          styles.kpiStrip,
          {
            borderTopColor: colors.border,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <View style={styles.kpiCol}>
          <View style={styles.kpiLabelRow}>
            <View style={[styles.legendDot, { backgroundColor: colors.charts.ctl }]} />
            <Text style={[typography.micro, { color: colors.textSecondary }]}>
              {locale === 'zh-CN' ? 'CTL 体能' : 'CTL FITNESS'}
            </Text>
          </View>
          <Text style={[typography.hudSubMetric, styles.kpiValue, { color: colors.charts.ctl }]}>
            {activePoint ? activePoint.ctl.toFixed(1) : '0.0'}
          </Text>
        </View>

        <View style={[styles.kpiDivider, { backgroundColor: colors.border }]} />

        <View style={styles.kpiCol}>
          <View style={styles.kpiLabelRow}>
            <View style={[styles.legendDot, { backgroundColor: colors.charts.atl }]} />
            <Text style={[typography.micro, { color: colors.textSecondary }]}>
              {locale === 'zh-CN' ? 'ATL 疲劳' : 'ATL FATIGUE'}
            </Text>
          </View>
          <Text style={[typography.hudSubMetric, styles.kpiValue, { color: colors.charts.atl }]}>
            {activePoint ? activePoint.atl.toFixed(1) : '0.0'}
          </Text>
        </View>

        <View style={[styles.kpiDivider, { backgroundColor: colors.border }]} />

        <View style={styles.kpiCol}>
          <View style={styles.kpiLabelRow}>
            <View style={[styles.legendDot, { backgroundColor: tsbColor }]} />
            <Text style={[typography.micro, { color: colors.textSecondary }]}>
              {locale === 'zh-CN' ? 'TSB 状态' : 'TSB FORM'}
            </Text>
          </View>
          <Text style={[typography.hudSubMetric, styles.kpiValue, { color: tsbColor }]}>
            {activePoint ? formatSigned(activePoint.tsb) : '0.0'}
          </Text>
        </View>
      </View>

      {/* Interactive Pure SVG Chart */}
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
            <Svg width={chartWidth} height={chartHeight} viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
              <Defs>
                <LinearGradient id="ctlAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={colors.charts.ctl} stopOpacity="0.20" />
                  <Stop offset="1" stopColor={colors.charts.ctl} stopOpacity="0.01" />
                </LinearGradient>
              </Defs>

              {/* Horizontal Gridlines */}
              {geometry.yTicks.map((tick) => {
                const y = geometry.yAt(tick);
                const isZero = tick === 0;
                return (
                  <Line
                    key={`grid-${tick}`}
                    x1={padL}
                    y1={y}
                    x2={chartWidth - padR}
                    y2={y}
                    stroke={isZero ? colors.borderStrong : colors.charts.gridLine}
                    strokeWidth={isZero ? 1.2 : 1}
                    strokeDasharray={isZero ? undefined : '3 3'}
                  />
                );
              })}

              {/* TSB Bars */}
              {geometry.tsbBars.map((bar, idx) => {
                const isSelected = idx === activeIndex;
                return (
                  <Rect
                    key={`tsb-${bar.date}`}
                    x={bar.x}
                    y={bar.y}
                    width={bar.width}
                    height={bar.height}
                    rx={1.5}
                    fill={
                      bar.positive
                        ? colors.charts.tsbPositive
                        : colors.charts.tsbNegative
                    }
                    fillOpacity={isSelected ? 0.92 : 0.42}
                  />
                );
              })}

              {/* CTL Area Fill */}
              {geometry.ctlAreaPath.length > 0 && (
                <Path d={geometry.ctlAreaPath} fill="url(#ctlAreaGrad)" />
              )}

              {/* CTL Line (Fitness 42d) */}
              {geometry.ctlPath.length > 0 && (
                <Path
                  d={geometry.ctlPath}
                  fill="none"
                  stroke={colors.charts.ctl}
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* ATL Line (Fatigue 7d) */}
              {geometry.atlPath.length > 0 && (
                <Path
                  d={geometry.atlPath}
                  fill="none"
                  stroke={colors.charts.atl}
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Selected Day Hairline & Dots */}
              {selectedX !== undefined && (
                <Line
                  x1={selectedX}
                  y1={padT}
                  x2={selectedX}
                  y2={padT + plotH}
                  stroke={colors.textSecondary}
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
              )}
              {selectedCtlPt && (
                <Circle
                  cx={selectedCtlPt.x}
                  cy={selectedCtlPt.y}
                  r={4.5}
                  fill={colors.charts.ctl}
                  stroke={colors.surface}
                  strokeWidth={2}
                />
              )}
              {selectedAtlPt && (
                <Circle
                  cx={selectedAtlPt.x}
                  cy={selectedAtlPt.y}
                  r={4.5}
                  fill={colors.charts.atl}
                  stroke={colors.surface}
                  strokeWidth={2}
                />
              )}
            </Svg>
          )}
        </Pressable>

        {/* Y-Axis Labels Overlay */}
        {geometry &&
          geometry.yTicks.map((tick) => (
            <Text
              key={`ytick-${tick}`}
              pointerEvents="none"
              style={[
                styles.yTickLabel,
                typography.micro,
                {
                  top: Math.max(0, geometry.yAt(tick) - 7),
                  color: colors.textMuted,
                },
              ]}
            >
              {tick}
            </Text>
          ))}

        {/* X-Axis Date Labels */}
        {geometry && (
          <View style={[styles.xAxisRow, { paddingLeft: padL, paddingRight: padR }]}>
            {geometry.xTickIndices.map((idx) => {
              const item = series[idx];
              if (!item) return null;
              return (
                <Text
                  key={`xtick-${item.date}`}
                  style={[typography.micro, { color: colors.textMuted }]}
                >
                  {formatShortDate(item.date, locale)}
                </Text>
              );
            })}
          </View>
        )}
      </View>

      {/* Interactive Scrubber Controls + Hint Footer */}
      <View style={styles.footerRow}>
        <Text style={[typography.micro, { color: colors.textMuted, flex: 1 }]}>
          {locale === 'zh-CN'
            ? '点击图表或切换日期查看当日负荷'
            : 'Tap chart or step days to inspect load'}
        </Text>
        <View style={styles.dayStepRow}>
          <Pressable
            onPress={() => stepSelectedDay(-1)}
            disabled={activeIndex <= 0}
            style={[
              surface.subtleWellStyle,
              styles.dayStepBtn,
              {
                borderRadius: surface.buttonRadius,
                opacity: activeIndex <= 0 ? 0.35 : 1,
              },
            ]}
          >
            <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
              ‹
            </Text>
          </Pressable>
          {selectedIndex !== null && selectedIndex !== series.length - 1 && (
            <Pressable
              onPress={() => setSelectedIndex(null)}
              style={[
                styles.todayResetBtn,
                {
                  backgroundColor: colors.accentSoft,
                  borderRadius: surface.pillRadius,
                },
              ]}
            >
              <Text style={[typography.micro, { color: softAccentFg }]}>
                {t('common.today')}
              </Text>
            </Pressable>
          )}
          <Pressable
            onPress={() => stepSelectedDay(1)}
            disabled={activeIndex >= series.length - 1}
            style={[
              surface.subtleWellStyle,
              styles.dayStepBtn,
              {
                borderRadius: surface.buttonRadius,
                opacity: activeIndex >= series.length - 1 ? 0.35 : 1,
              },
            ]}
          >
            <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
              ›
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 16,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  titleWrap: {
    flex: 1,
    gap: 2,
  },
  rangeToggle: {
    flexDirection: 'row',
    padding: 3,
    gap: 2,
  },
  rangeBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 4,
    gap: 6,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 9999,
  },
  kpiStrip: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 11,
  },
  kpiCol: {
    flex: 1,
    alignItems: 'flex-start',
    paddingHorizontal: 4,
    gap: 3,
  },
  kpiDivider: {
    width: StyleSheet.hairlineWidth,
    marginHorizontal: 8,
    marginVertical: 2,
  },
  kpiLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 6,
    height: 6,
    borderRadius: 9999,
  },
  kpiValue: {
    fontSize: 22,
    lineHeight: 26,
    fontVariant: ['tabular-nums'],
  },
  chartWrap: {
    position: 'relative',
    marginTop: 2,
  },
  yTickLabel: {
    position: 'absolute',
    left: 0,
    width: 26,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  xAxisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: -14,
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  dayStepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dayStepBtn: {
    width: 28,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  todayResetBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
});
