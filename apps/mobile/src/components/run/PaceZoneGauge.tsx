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
import { getHudSemanticPalette, getHudZoneToken } from './hudPalette';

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
  const { colors, surface, typography } = theme;
  const hud = getHudSemanticPalette(theme);

  const hasValidPace =
    activePaceSecPerKm !== undefined &&
    Number.isFinite(activePaceSecPerKm) &&
    activePaceSecPerKm > 0;

  // ALWAYS compute target bounds before checking isPaused so gauge labels stay accurate during Auto-Pause.
  const fastBound = targetRangeSecPerKm
    ? Math.min(targetRangeSecPerKm[0], targetRangeSecPerKm[1])
    : 0;
  const slowBound = targetRangeSecPerKm
    ? Math.max(targetRangeSecPerKm[0], targetRangeSecPerKm[1])
    : 0;

  let status: PaceZoneStatus = 'waiting';
  let deltaSec: number | null = null;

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
      ? hud.good
      : status === 'too_fast'
        ? hud.danger
        : status === 'too_slow' || status === 'paused'
          ? hud.warn
          : status === 'free'
            ? hud.info
            : colors.hudTextSecondary;

  const statusPillFg =
    status === 'in_zone'
      ? hud.goodPillFg
      : status === 'too_fast'
        ? hud.dangerPillFg
        : status === 'too_slow' || status === 'paused'
          ? hud.warnPillFg
          : status === 'free'
            ? hud.infoPillFg
            : colors.hudTextSecondary;

  const statusBg =
    status === 'in_zone'
      ? hud.goodBg
      : status === 'too_fast'
        ? hud.dangerBg
        : status === 'too_slow' || status === 'paused'
          ? hud.warnBg
          : status === 'free'
            ? hud.infoBg
            : hud.neutralBg;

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
    needlePct = clamp(
      ((leftEdgePace - activePaceSecPerKm) / (leftEdgePace - rightEdgePace)) * 100,
      3,
      97,
    );
  }

  const heroPaceFormatted = hasValidPace
    ? formatPace(activePaceSecPerKm, unitSystem, false)
    : '--:--';

  const unitSuffix = paceUnitLabel(unitSystem);
  const gradeFormatted = `${gradePercent >= 0 ? '+' : ''}${gradePercent.toFixed(1)}%`;

  const heroMetricTitle = isTreadmill
    ? locale === 'zh-CN'
      ? '跑步机配速'
      : 'TREADMILL PACE'
    : usingGapMetric && gapSecPerKm
      ? `${t('run.gapPace').toUpperCase()} (GAP)`
      : t('run.currentPace').toUpperCase();

  const heroColor =
    status === 'too_fast'
      ? hud.danger
      : status === 'too_slow'
        ? hud.warn
        : status === 'paused'
          ? colors.hudTextSecondary
          : status === 'in_zone' || status === 'free'
            ? hud.heroActiveColor
            : colors.hudTextPrimary;

  const secondaryPaceNote =
    !isTreadmill && usingGapMetric && rawPaceSecPerKm
      ? `${locale === 'zh-CN' ? '平路' : 'Raw'} ${formatPace(rawPaceSecPerKm, unitSystem, false)}`
      : !isTreadmill && !usingGapMetric && gapSecPerKm
        ? `GAP ${formatPace(gapSecPerKm, unitSystem, false)}`
        : null;

  const zoneToken = paceZone ? getHudZoneToken(theme, paceZone) : undefined;

  return (
    <View style={styles.container}>
      {/* Centered Status Pill + Optional Live Grade Badge */}
      <View style={styles.statusCluster}>
        <View
          style={[
            styles.statusPill,
            {
              backgroundColor: statusBg,
              borderRadius: surface.pillRadius,
              borderWidth: hud.isZine ? 1.5 : 0,
              borderColor: hud.isZine ? colors.hudBorder : 'transparent',
            },
          ]}
        >
          <View style={[styles.statusDot, { backgroundColor: statusPillFg }]} />
          <Text style={[typography.label, { color: statusPillFg, fontSize: 10 }]}>
            {statusLabel}
          </Text>
        </View>

        {!isTreadmill && Math.abs(gradePercent) >= 0.4 && (
          <View
            style={[
              styles.gradePill,
              {
                backgroundColor: gradePercent > 0 ? hud.warnBg : hud.infoBg,
                borderRadius: surface.pillRadius,
              },
            ]}
          >
            <Ionicons
              name={gradePercent > 0 ? 'trending-up' : 'trending-down'}
              size={11}
              color={gradePercent > 0 ? hud.warnPillFg : hud.infoPillFg}
            />
            <Text
              style={[
                typography.micro,
                {
                  color: gradePercent > 0 ? hud.warnPillFg : hud.infoPillFg,
                },
              ]}
            >
              {gradeFormatted}
            </Text>
          </View>
        )}
      </View>

      {/* Giant Unboxed Hero Pace Directly on hudBg */}
      <View style={styles.heroValueBlock}>
        <View style={styles.heroNumberRow}>
          <Text
            style={[
              typography.hudHero,
              styles.heroDigits,
              { color: heroColor },
            ]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {heroPaceFormatted}
          </Text>
          <Text style={[typography.h2, styles.unitText, { color: colors.hudTextSecondary }]}>
            {unitSuffix}
          </Text>
        </View>

        <View style={styles.heroMetaLine}>
          <Text style={[typography.label, { color: colors.hudTextSecondary, fontSize: 10 }]}>
            {heroMetricTitle}
          </Text>
          {secondaryPaceNote && (
            <>
              <Text style={[typography.caption, { color: colors.hudTextSecondary }]}>·</Text>
              <Text style={[typography.monoStrong, { color: colors.hudTextSecondary, fontSize: 12 }]}>
                {secondaryPaceNote}
              </Text>
            </>
          )}
        </View>
      </View>

      {/* Sleek Borderless Linear Pace Gauge Track */}
      <View style={styles.gaugeWrapper}>
        <View
          style={[
            styles.gaugeTrack,
            {
              backgroundColor: hud.trackBg,
              borderRadius: surface.pillRadius,
            },
          ]}
        >
          {/* Subtle slow / fast outer zone tints */}
          <View
            style={[
              styles.trackSegmentLeft,
              {
                width: `${targetRangeSecPerKm ? tolLeftPct : 33}%`,
                backgroundColor: hud.warnBg,
                borderTopLeftRadius: surface.pillRadius,
                borderBottomLeftRadius: surface.pillRadius,
              },
            ]}
          />
          <View
            style={[
              styles.trackSegmentRight,
              {
                left: `${targetRangeSecPerKm ? tolLeftPct + tolWidthPct : 67}%`,
                backgroundColor: hud.dangerBg,
                borderTopRightRadius: surface.pillRadius,
                borderBottomRightRadius: surface.pillRadius,
              },
            ]}
          />

          {/* Soft tolerance cushion around target band */}
          {targetRangeSecPerKm && (
            <View
              style={[
                styles.toleranceBand,
                {
                  left: `${tolLeftPct}%`,
                  width: `${tolWidthPct}%`,
                  backgroundColor: hud.goodBg,
                },
              ]}
            />
          )}

          {/* Crisp Target Pace Band */}
          {targetRangeSecPerKm ? (
            <View
              style={[
                styles.targetBand,
                {
                  left: `${bandLeftPct}%`,
                  width: `${bandWidthPct}%`,
                  backgroundColor: hud.goodSolid,
                  borderRadius: surface.pillRadius,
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
                  backgroundColor: zoneToken?.solid ?? hud.info,
                  opacity: 0.45,
                  borderRadius: surface.pillRadius,
                },
              ]}
            />
          )}

          {/* Precision Live Pace Needle */}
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
                    borderColor: colors.hudBg,
                    backgroundColor: statusColor,
                  },
                ]}
              />
            </View>
          )}
        </View>

        {/* Scale Legend */}
        <View style={styles.scaleRow}>
          <Text style={[typography.mono, { color: colors.hudTextSecondary, fontSize: 11 }]}>
            {locale === 'zh-CN' ? '慢' : 'SLOW'} {formatPace(leftEdgePace, unitSystem, false)}
          </Text>

          <View style={styles.targetCenterLabel}>
            {targetRangeSecPerKm ? (
              <Text style={[typography.monoStrong, { color: colors.hudTextPrimary, fontSize: 12 }]}>
                {formatPaceRange(targetRangeSecPerKm, unitSystem, false)}
              </Text>
            ) : (
              <Text style={[typography.captionStrong, { color: colors.hudTextSecondary }]}>
                {t('zone.FREE')}
              </Text>
            )}
          </View>

          <Text style={[typography.mono, { color: colors.hudTextSecondary, fontSize: 11 }]}>
            {formatPace(rightEdgePace, unitSystem, false)} {locale === 'zh-CN' ? '快' : 'FAST'}
          </Text>
        </View>

        {/* Delta Guidance Whisper */}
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
                      ? '配速稳定在目标区间'
                      : 'Locked inside target pace band'
                    : status === 'too_fast'
                      ? locale === 'zh-CN'
                        ? `快于目标 ${displayDelta}秒/${unitZh} · 适当收力`
                        : `${displayDelta}s/${unitStr} faster than target · ease back`
                      : locale === 'zh-CN'
                        ? `慢于目标 ${displayDelta}秒/${unitZh} · 略微提速`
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
    paddingVertical: 6,
    paddingHorizontal: 4,
    alignItems: 'center',
  },
  statusCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 8,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 11,
    paddingVertical: 5,
    gap: 6,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  gradePill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    gap: 3,
  },
  heroValueBlock: {
    alignItems: 'center',
    gap: 4,
  },
  heroNumberRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    gap: 6,
  },
  heroDigits: {
    paddingHorizontal: 6,
  },
  unitText: {
    opacity: 0.9,
  },
  heroMetaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  gaugeWrapper: {
    width: '100%',
    marginTop: 18,
  },
  gaugeTrack: {
    height: 8,
    position: 'relative',
    justifyContent: 'center',
    overflow: 'visible',
  },
  trackSegmentLeft: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
  },
  trackSegmentRight: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
  },
  toleranceBand: {
    position: 'absolute',
    top: 0,
    bottom: 0,
  },
  targetBand: {
    position: 'absolute',
    top: 0,
    bottom: 0,
  },
  needleAnchor: {
    position: 'absolute',
    top: -6,
    marginLeft: -10,
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  needleRing: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 3,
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
