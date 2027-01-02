import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  formatPace,
  formatPaceRange,
  paceUnitLabel,
  type PaceConfidence,
  type PaceRangeSecPerKm,
  type PaceVelocitySource,
  type PaceZone,
  type UnitSystem,
} from '@openrunner/core';
import { useI18n, useTheme } from '../../store/AppContext';
import { getHudSemanticPalette } from './hudPalette';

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
  /** Sensor fusion confidence (warming / high / medium / low / imu_bridge) */
  paceConfidence?: PaceConfidence;
  /** Velocity backing source (gnss_imu_fusion / gnss_doppler / imu_cadence / ...) */
  velocitySource?: PaceVelocitySource;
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
  unitSystem,
  isPaused,
  isAutoPaused = false,
  isTreadmill = false,
  paceConfidence,
}: PaceZoneGaugeProps): React.ReactElement {
  const { theme } = useTheme();
  const { locale } = useI18n();
  const { colors, surface, typography } = theme;
  const hud = getHudSemanticPalette(theme);

  const hasValidPace =
    activePaceSecPerKm !== undefined &&
    Number.isFinite(activePaceSecPerKm) &&
    activePaceSecPerKm > 0;

  // Always compute fastBound/slowBound BEFORE pause checks so gauge bounds stay accurate while paused.
  const fastBound = targetRangeSecPerKm
    ? Math.min(targetRangeSecPerKm[0], targetRangeSecPerKm[1])
    : 0;
  const slowBound = targetRangeSecPerKm
    ? Math.max(targetRangeSecPerKm[0], targetRangeSecPerKm[1])
    : 0;

  let status: PaceZoneStatus = 'waiting';
  if (isPaused) {
    status = 'paused';
  } else if (!targetRangeSecPerKm) {
    status = hasValidPace ? 'free' : 'waiting';
  } else if (!hasValidPace) {
    status = 'waiting';
  } else if (activePaceSecPerKm < fastBound - toleranceSecPerKm) {
    status = 'too_fast';
  } else if (activePaceSecPerKm > slowBound + toleranceSecPerKm) {
    status = 'too_slow';
  } else {
    status = 'in_zone';
  }

  const statusColor =
    status === 'in_zone'
      ? hud.good
      : status === 'too_fast'
        ? hud.danger
        : status === 'too_slow' || status === 'paused'
          ? hud.warn
          : status === 'free'
            ? hud.good
            : colors.hudTextSecondary;

  const statusLabel =
    status === 'in_zone'
      ? locale === 'zh-CN'
        ? '精准在目标区间'
        : 'IN TARGET ZONE'
      : status === 'too_fast'
        ? locale === 'zh-CN'
          ? '配速偏快 · 稍降速'
          : 'TOO FAST · EASE UP'
        : status === 'too_slow'
          ? locale === 'zh-CN'
            ? '配速偏慢 · 提步频'
            : 'TOO SLOW · PICK UP'
          : status === 'paused'
            ? isAutoPaused
              ? locale === 'zh-CN'
                ? '自动暂停'
                : 'AUTO-PAUSED'
              : locale === 'zh-CN'
                ? '已暂停'
                : 'PAUSED'
            : status === 'free'
              ? locale === 'zh-CN'
                ? '自由跑进行中'
                : 'FREE PACE'
              : paceConfidence === 'warming' && !isTreadmill
                ? locale === 'zh-CN'
                  ? '定位中'
                  : 'LOCKING'
                : locale === 'zh-CN'
                  ? '等待配速'
                  : 'READY';

  // Gauge geometry: Left (0%) = slower pace (larger sec/km), Right (100%) = faster pace (smaller sec/km)
  let leftEdgePace = 390;
  let rightEdgePace = 210;
  let bandLeftPct = 36;
  let bandWidthPct = 28;
  let needlePct = 50;

  if (targetRangeSecPerKm) {
    const bandSpan = Math.max(8, slowBound - fastBound);
    const margin = Math.max(35, Math.round(bandSpan * 1.5));
    leftEdgePace = slowBound + margin;
    rightEdgePace = Math.max(120, fastBound - margin);
    const totalSpan = Math.max(1, leftEdgePace - rightEdgePace);

    const toPct = (paceSec: number) => clamp(((leftEdgePace - paceSec) / totalSpan) * 100, 4, 96);

    bandLeftPct = toPct(slowBound);
    const bandRightPct = toPct(fastBound);
    bandWidthPct = Math.max(10, bandRightPct - bandLeftPct);

    if (isPaused) {
      needlePct = (bandLeftPct + bandRightPct) / 2;
    } else if (hasValidPace) {
      needlePct = toPct(activePaceSecPerKm);
    } else {
      needlePct = (bandLeftPct + bandRightPct) / 2;
    }
  } else if (hasValidPace && !isPaused) {
    leftEdgePace = 420;
    rightEdgePace = 180;
    needlePct = clamp(
      ((leftEdgePace - activePaceSecPerKm) / (leftEdgePace - rightEdgePace)) * 100,
      4,
      96,
    );
  }

  const heroPaceFormatted = hasValidPace
    ? formatPace(activePaceSecPerKm, unitSystem, false)
    : '--:--';

  const unitSuffix = paceUnitLabel(unitSystem);
  const metricPrefix = isTreadmill
    ? locale === 'zh-CN'
      ? '跑步机'
      : 'BELT'
    : usingGapMetric
      ? 'GAP'
      : locale === 'zh-CN'
        ? '配速'
        : 'PACE';

  const gradeTag =
    !isTreadmill && Math.abs(gradePercent) >= 0.8
      ? ` ${gradePercent >= 0 ? '+' : ''}${gradePercent.toFixed(1)}%`
      : '';
  const fusionBridgeTag =
    !isTreadmill && paceConfidence === 'imu_bridge'
      ? locale === 'zh-CN'
        ? ' · 步频估算'
        : ' · CADENCE'
      : '';

  const subtitleText =
    (targetRangeSecPerKm
      ? `${metricPrefix}${gradeTag} ${unitSuffix} · ${locale === 'zh-CN' ? '目标' : 'TARGET'} ${formatPaceRange(targetRangeSecPerKm, unitSystem, false)}`
      : !isTreadmill && usingGapMetric && rawPaceSecPerKm
        ? `${metricPrefix}${gradeTag} ${unitSuffix} · ${locale === 'zh-CN' ? '平路' : 'RAW'} ${formatPace(rawPaceSecPerKm, unitSystem, false)}`
        : !isTreadmill && !usingGapMetric && gapSecPerKm
          ? `${metricPrefix} ${unitSuffix} · GAP ${formatPace(gapSecPerKm, unitSystem, false)}`
          : `${metricPrefix} ${unitSuffix}`) + fusionBridgeTag;

  const leftScaleLabel = `${formatPace(leftEdgePace, unitSystem, false)} ${locale === 'zh-CN' ? '慢' : 'SLOW'}`;
  const centerScaleLabel = targetRangeSecPerKm
    ? formatPaceRange(targetRangeSecPerKm, unitSystem, false)
    : locale === 'zh-CN'
      ? '目标'
      : 'TARGET';
  const rightScaleLabel = `${locale === 'zh-CN' ? '快' : 'FAST'} ${formatPace(rightEdgePace, unitSystem, false)}`;

  const statusIcon: keyof typeof Ionicons.glyphMap =
    status === 'in_zone'
      ? 'checkmark-circle'
      : status === 'too_fast'
        ? 'arrow-up-circle'
        : status === 'too_slow'
          ? 'arrow-down-circle'
          : status === 'paused'
            ? 'pause-circle'
            : status === 'free'
              ? 'radio-button-on'
              : paceConfidence === 'warming'
                ? 'radio-outline'
                : 'time-outline';

  return (
    <View style={styles.container}>
      {/* Centered Status Tag (6px radius + explicit semantic icon per interface-craft-25 Rules 1, 3, 21) */}
      <View
        style={[
          styles.statusPill,
          {
            backgroundColor: hud.pillBg,
            borderRadius: hud.statusTagRadius,
            borderWidth: hud.isZine ? 1.5 : 0,
            borderColor: hud.isZine ? colors.hudBorder : 'transparent',
          },
        ]}
      >
        <Ionicons name={statusIcon} size={14} color={statusColor} />
        <Text style={[styles.statusText, { color: statusColor }]} numberOfLines={1}>
          {statusLabel}
        </Text>
      </View>

      {/* Massive 72px Bold Tabular Hero Pace Numeral in hudTextPrimary */}
      <Text
        style={[
          styles.heroPace,
          {
            color: hud.heroActiveColor,
            fontFamily: surface.numericFontFamily,
            fontStyle: surface.numericFontStyle,
            opacity: isPaused ? 0.65 : 1,
          },
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {heroPaceFormatted}
      </Text>

      {/* Clean 11px Uppercase Subtitle */}
      <Text style={[styles.subtitle, { color: colors.hudTextSecondary }]} numberOfLines={1}>
        {subtitleText}
      </Text>

      {/* Ultra-Clean Borderless Inline Linear Pace Gauge */}
      <View style={styles.gaugeWrap}>
        <View style={[styles.gaugeTrack, { backgroundColor: hud.pillBg }]}>
          <View
            style={[
              styles.targetBand,
              {
                left: `${bandLeftPct}%`,
                width: `${bandWidthPct}%`,
                backgroundColor: statusColor,
              },
            ]}
          />
          <View
            style={[
              styles.needleDot,
              {
                left: `${needlePct}%`,
                backgroundColor: statusColor,
                borderColor: colors.hudBg,
              },
            ]}
          />
        </View>

        <View style={styles.scaleRow}>
          <Text
            style={[
              styles.scaleText,
              {
                color: colors.hudTextSecondary,
                fontFamily: typography.mono.fontFamily,
              },
            ]}
          >
            {leftScaleLabel}
          </Text>
          <Text
            style={[
              styles.scaleText,
              {
                color: colors.hudTextSecondary,
                fontFamily: typography.mono.fontFamily,
              },
            ]}
          >
            {centerScaleLabel}
          </Text>
          <Text
            style={[
              styles.scaleText,
              {
                color: colors.hudTextSecondary,
                fontFamily: typography.mono.fontFamily,
              },
            ]}
          >
            {rightScaleLabel}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    paddingVertical: 12,
    width: '100%',
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 28,
    paddingHorizontal: 12,
    borderRadius: 6,
  },
  statusText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  heroPace: {
    fontSize: 72,
    lineHeight: 78,
    fontWeight: '900',
    letterSpacing: -2.8,
    fontVariant: ['tabular-nums'],
    marginTop: 8,
    paddingHorizontal: 8,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 4,
    textAlign: 'center',
  },
  gaugeWrap: {
    width: '100%',
    marginTop: 16,
  },
  gaugeTrack: {
    width: '100%',
    height: 8,
    borderRadius: 4,
    position: 'relative',
    justifyContent: 'center',
    overflow: 'visible',
  },
  targetBand: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 4,
    opacity: 0.35,
  },
  needleDot: {
    position: 'absolute',
    top: -4,
    marginLeft: -8,
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 2,
  },
  scaleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  scaleText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
});
