import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  formatPace,
  formatPaceRange,
  paceUnitLabel,
  type PaceRangeSecPerKm,
  type PaceZone,
  type UnitSystem,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';
import { DARK_PACE_ZONES } from '../../theme/tokens';

export type PaceZoneStatus = 'in_zone' | 'too_fast' | 'too_slow' | 'free' | 'paused' | 'waiting';

export interface PaceZoneGaugeProps {
  /** Primary evaluated pace in sec/km (GAP when GAP alerts active and available, else smoothed pace) */
  activePaceSecPerKm?: number;
  /** Raw GPS smoothed pace in sec/km */
  rawPaceSecPerKm?: number;
  /** Live Grade Adjusted Pace in sec/km */
  gapSecPerKm?: number;
  /** Live smoothed elevation grade in percent (e.g. +4.2) */
  gradePercent?: number;
  /** Whether GAP is currently driving the hero pace & alert zone */
  usingGapMetric?: boolean;
  /** Target pace range [fastestSecPerKm, slowestSecPerKm] */
  targetRangeSecPerKm?: PaceRangeSecPerKm;
  /** Tolerance margin matching PaceAlertPolicy (default 5s/km) */
  toleranceSecPerKm?: number;
  /** Current step's pace zone */
  paceZone?: PaceZone;
  /** Unit system */
  unitSystem: UnitSystem;
  /** Whether run is paused (manual or auto-paused) */
  isPaused: boolean;
  /** Distinguish manual pause vs GPS auto-pause for badge copy */
  isAutoPaused?: boolean;
  /** True for indoor treadmill mode */
  isTreadmill?: boolean;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function PaceZoneGauge({
  activePaceSecPerKm,
  rawPaceSecPerKm,
  gapSecPerKm,
  gradePercent = 0,
  usingGapMetric = false,
  targetRangeSecPerKm,
  toleranceSecPerKm = 5,
  paceZone,
  unitSystem,
  isPaused,
  isAutoPaused = false,
  isTreadmill = false,
}: PaceZoneGaugeProps): React.ReactElement {
  const { theme, t, locale } = useApp();
  const { colors, spacing, radius, typography } = theme;

  const hasValidPace =
    activePaceSecPerKm !== undefined &&
    Number.isFinite(activePaceSecPerKm) &&
    activePaceSecPerKm > 0;

  let status: PaceZoneStatus = 'waiting';
  let deltaSec: number | null = null;
  const fastBound = targetRangeSecPerKm
    ? Math.min(targetRangeSecPerKm[0], targetRangeSecPerKm[1])
    : 0;
  const slowBound = targetRangeSecPerKm
    ? Math.max(targetRangeSecPerKm[0], targetRangeSecPerKm[1])
    : 0;

  if (isPaused) {
    status = 'paused';
  } else if (!targetRangeSecPerKm) {
    status = hasValidPace ? 'free' : 'waiting';
  } else if (!hasValidPace) {
    status = 'waiting';
  } else if (activePaceSecPerKm < fastBound - toleranceSecPerKm) {
    status = 'too_fast';
    deltaSec = Math.round(fastBound - activePaceSecPerKm);
  } else if (activePaceSecPerKm > slowBound + toleranceSecPerKm) {
    status = 'too_slow';
    deltaSec = Math.round(activePaceSecPerKm - slowBound);
  } else {
    status = 'in_zone';
    deltaSec = 0;
  }

  const statusColor =
    status === 'in_zone'
      ? colors.emerald
      : status === 'too_fast'
        ? colors.danger
        : status === 'too_slow' || status === 'paused'
          ? colors.amber
          : status === 'free'
            ? colors.sky
            : colors.hudTextSecondary;

  const statusBg =
    status === 'in_zone'
      ? 'rgba(16, 185, 129, 0.18)'
      : status === 'too_fast'
        ? 'rgba(239, 68, 68, 0.22)'
        : status === 'too_slow' || status === 'paused'
          ? 'rgba(245, 158, 11, 0.20)'
          : status === 'free'
            ? 'rgba(56, 189, 248, 0.16)'
            : 'rgba(148, 163, 184, 0.14)';

  const statusLabel =
    status === 'in_zone'
      ? t('run.inZone')
      : status === 'too_fast'
        ? t('run.tooFast')
        : status === 'too_slow'
          ? t('run.tooSlow')
          : status === 'paused'
            ? isAutoPaused
              ? t('run.autoPaused')
              : locale === 'zh-CN'
                ? '已暂停'
                : 'PAUSED'
            : status === 'free'
              ? t('zone.FREE')
              : locale === 'zh-CN'
                ? '等待配速'
                : 'READY';

  // Gauge geometry: Left (0%) = slower pace (larger sec/km), Right (100%) = faster pace (smaller sec/km)
  let leftEdgePace = 360;
  let rightEdgePace = 240;
  let bandLeftPct = 35;
  let bandWidthPct = 30;
  let tolLeftPct = 30;
  let tolWidthPct = 40;
  let needlePct = 50;

  if (targetRangeSecPerKm) {
    const bandSpan = Math.max(8, slowBound - fastBound);
    const margin = Math.max(35, Math.round(bandSpan * 1.5));
    leftEdgePace = slowBound + margin;
    rightEdgePace = Math.max(120, fastBound - margin);
    const totalSpan = Math.max(1, leftEdgePace - rightEdgePace);

    const toPct = (paceSec: number) => clamp(((leftEdgePace - paceSec) / totalSpan) * 100, 2, 98);

    bandLeftPct = toPct(slowBound);
    const bandRightPct = toPct(fastBound);
    bandWidthPct = Math.max(6, bandRightPct - bandLeftPct);

    tolLeftPct = toPct(slowBound + toleranceSecPerKm);
    const tolRightPct = toPct(fastBound - toleranceSecPerKm);
    tolWidthPct = Math.max(bandWidthPct, tolRightPct - tolLeftPct);

    if (hasValidPace) {
      needlePct = toPct(activePaceSecPerKm);
    } else {
      needlePct = (bandLeftPct + bandRightPct) / 2;
    }
  } else if (hasValidPace) {
    // Free run visual reference scale: 7:00/km (left) to 3:00/km (right)
    leftEdgePace = 420;
    rightEdgePace = 180;
    needlePct = clamp(((leftEdgePace - activePaceSecPerKm) / (leftEdgePace - rightEdgePace)) * 100, 3, 97);
  }

  const heroPaceFormatted = hasValidPace
    ? formatPace(activePaceSecPerKm, unitSystem, false)
    : '--:--';

  const unitSuffix = paceUnitLabel(unitSystem);
  const gradeFormatted = `${gradePercent >= 0 ? '+' : ''}${gradePercent.toFixed(1)}%`;

  const heroMetricTitle = isTreadmill
    ? locale === 'zh-CN'
      ? '跑步机目标配速'
      : 'TREADMILL BELT PACE'
    : usingGapMetric && gapSecPerKm
      ? `${t('run.gapPace').toUpperCase()} (GAP)`
      : t('run.currentPace').toUpperCase();

  const zoneToken = paceZone ? DARK_PACE_ZONES[paceZone] : undefined;

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.hudSurface,
          borderColor:
            status === 'too_fast'
              ? 'rgba(239, 68, 68, 0.55)'
              : status === 'too_slow'
                ? 'rgba(245, 158, 11, 0.50)'
                : status === 'in_zone'
                  ? 'rgba(16, 185, 129, 0.45)'
                  : colors.hudBorder,
          borderRadius: radius.lg,
          padding: spacing.lg,
        },
      ]}
    >
      {/* Top Label + Status Pill */}
      <View style={styles.headerRow}>
        <View style={styles.metricTitleRow}>
          <Text style={[typography.label, { color: colors.hudTextSecondary }]}>
            {heroMetricTitle}
          </Text>
          {!isTreadmill && Math.abs(gradePercent) >= 0.4 && (
            <View
              style={[
                styles.gradeBadge,
                {
                  backgroundColor:
                    gradePercent > 0
                      ? 'rgba(245, 158, 11, 0.16)'
                      : 'rgba(56, 189, 248, 0.16)',
                  borderRadius: radius.pill,
                },
              ]}
            >
              <Ionicons
                name={gradePercent > 0 ? 'trending-up' : 'trending-down'}
                size={11}
                color={gradePercent > 0 ? colors.amber : colors.sky}
              />
              <Text
                style={[
                  typography.micro,
                  {
                    color: gradePercent > 0 ? colors.amber : colors.sky,
                    marginLeft: 3,
                  },
                ]}
              >
                {gradeFormatted}
              </Text>
            </View>
          )}
        </View>

        <View
          style={[
            styles.statusPill,
            {
              backgroundColor: statusBg,
              borderColor: statusColor,
              borderRadius: radius.pill,
            },
          ]}
        >
          <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
          <Text style={[typography.label, { color: statusColor, fontSize: 10 }]}>
            {statusLabel}
          </Text>
        </View>
      </View>

      {/* Hero Pace Value */}
      <View style={styles.heroValueRow}>
        <Text
          style={[
            typography.hudHero,
            {
              color:
                status === 'too_fast'
                  ? '#FCA5A5'
                  : status === 'too_slow'
                    ? '#FDE68A'
                    : colors.hudTextPrimary,
            },
          ]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {heroPaceFormatted}
        </Text>
        <View style={styles.unitCol}>
          <Text style={[typography.h2, { color: colors.hudTextSecondary }]}>
            {unitSuffix}
          </Text>
          {!isTreadmill && usingGapMetric && rawPaceSecPerKm ? (
            <Text style={[typography.mono, { color: colors.hudTextSecondary, fontSize: 12 }]}>
              {locale === 'zh-CN' ? '实时' : 'Raw'} {formatPace(rawPaceSecPerKm, unitSystem, false)}
            </Text>
          ) : !isTreadmill && !usingGapMetric && gapSecPerKm ? (
            <Text style={[typography.mono, { color: colors.emerald, fontSize: 12 }]}>
              GAP {formatPace(gapSecPerKm, unitSystem, false)}
            </Text>
          ) : null}
        </View>
      </View>

      {/* Visual Pace Zone Gauge Bar */}
      <View style={styles.gaugeWrapper}>
        <View style={styles.gaugeTrack}>
          {/* Left slow segment tint */}
          <View
            style={[
              styles.trackSegment,
              {
                left: '0%',
                width: `${targetRangeSecPerKm ? tolLeftPct : 33}%`,
                backgroundColor: 'rgba(245, 158, 11, 0.22)',
              },
            ]}
          />
          {/* Right fast segment tint */}
          <View
            style={[
              styles.trackSegment,
              {
                left: `${targetRangeSecPerKm ? tolLeftPct + tolWidthPct : 67}%`,
                right: 0,
                backgroundColor: 'rgba(239, 68, 68, 0.22)',
              },
            ]}
          />

          {/* Soft tolerance halo around target zone */}
          {targetRangeSecPerKm && (
            <View
              style={[
                styles.toleranceBand,
                {
                  left: `${tolLeftPct}%`,
                  width: `${tolWidthPct}%`,
                  backgroundColor: 'rgba(16, 185, 129, 0.22)',
                },
              ]}
            />
          )}

          {/* Core Target Zone Emerald Band */}
          {targetRangeSecPerKm ? (
            <View
              style={[
                styles.targetBand,
                {
                  left: `${bandLeftPct}%`,
                  width: `${bandWidthPct}%`,
                  backgroundColor: colors.emerald,
                },
              ]}
            />
          ) : (
            <View
              style={[
                styles.targetBand,
                {
                  left: '33%',
                  width: '34%',
                  backgroundColor: zoneToken?.solid ?? colors.sky,
                  opacity: 0.5,
                },
              ]}
            />
          )}

          {/* Live Pace Needle / Glowing Dot */}
          {hasValidPace && !isPaused && (
            <View
              style={[
                styles.needleAnchor,
                {
                  left: `${needlePct}%`,
                },
              ]}
            >
              <View
                style={[
                  styles.needleRing,
                  {
                    borderColor: statusColor,
                    backgroundColor: colors.hudBg,
                  },
                ]}
              >
                <View style={[styles.needleCore, { backgroundColor: statusColor }]} />
              </View>
            </View>
          )}
        </View>

        {/* Gauge Scale Legend */}
        <View style={styles.scaleRow}>
          <Text style={[typography.mono, { color: colors.amber, fontSize: 11 }]}>
            {locale === 'zh-CN' ? '偏慢' : 'SLOW'} {formatPace(leftEdgePace, unitSystem, false)}
          </Text>

          <View style={styles.targetCenterLabel}>
            {targetRangeSecPerKm ? (
              <Text style={[typography.monoStrong, { color: colors.emerald, fontSize: 12 }]}>
                {t('run.targetZone')}: {formatPaceRange(targetRangeSecPerKm, unitSystem, false)}
              </Text>
            ) : (
              <Text style={[typography.captionStrong, { color: colors.sky }]}>
                {t('zone.FREE')}
              </Text>
            )}
          </View>

          <Text style={[typography.mono, { color: colors.danger, fontSize: 11 }]}>
            {formatPace(rightEdgePace, unitSystem, false)} {locale === 'zh-CN' ? '偏快' : 'FAST'}
          </Text>
        </View>

        {/* Delta Guidance Pill */}
        {targetRangeSecPerKm && hasValidPace && !isPaused && deltaSec !== null && (
          <View style={styles.deltaRow}>
            {(() => {
              const displayDelta =
                unitSystem === 'imperial' ? Math.round(deltaSec * 1.609344) : deltaSec;
              const unitStr = unitSystem === 'imperial' ? 'mi' : 'km';
              const unitZh = unitSystem === 'imperial' ? '英里' : '公里';
              return (
                <Text style={[typography.captionStrong, { color: statusColor }]}>
                  {status === 'in_zone'
                    ? locale === 'zh-CN'
                      ? '配速精准落在目标区间内'
                      : 'Locked inside target pace band'
                    : status === 'too_fast'
                      ? locale === 'zh-CN'
                        ? `比目标上限快 ${displayDelta}秒/${unitZh} · 适当收力`
                        : `${displayDelta}s/${unitStr} faster than target · ease back`
                      : locale === 'zh-CN'
                        ? `比目标下限慢 ${displayDelta}秒/${unitZh} · 略微提速`
                        : `${displayDelta}s/${unitStr} slower than target · pick it up`}
                </Text>
              );
            })()}
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: 1.5,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  metricTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  gradeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    gap: 5,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  heroValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    marginVertical: 4,
    gap: 10,
  },
  unitCol: {
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  gaugeWrapper: {
    marginTop: 10,
  },
  gaugeTrack: {
    height: 14,
    borderRadius: 999,
    backgroundColor: '#1E293B',
    position: 'relative',
    justifyContent: 'center',
    overflow: 'visible',
  },
  trackSegment: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 999,
  },
  toleranceBand: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 6,
  },
  targetBand: {
    position: 'absolute',
    top: 1,
    bottom: 1,
    borderRadius: 6,
  },
  needleAnchor: {
    position: 'absolute',
    top: -5,
    marginLeft: -12,
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  needleRing: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  needleCore: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
  },
  scaleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  targetCenterLabel: {
    alignItems: 'center',
    flex: 1,
    paddingHorizontal: 6,
  },
  deltaRow: {
    alignItems: 'center',
    marginTop: 6,
  },
});
