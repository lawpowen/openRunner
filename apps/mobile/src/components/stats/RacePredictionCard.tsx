import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  estimateRealisticFitnessAndRaces,
  estimateThresholdPaceFromVdot,
  formatDuration,
  formatPace,
  type DistanceCategory,
  type RaceReadinessTier,
} from '@openrunner/core';
import { useApp } from '../../store/AppContext';

const FORECAST_ORDER: readonly DistanceCategory[] = ['5K', '10K', 'HM', 'FM'];

export function RacePredictionCard(): React.ReactElement {
  const { prs, activities, profile, dailyFitness, unitSystem, locale, theme, updateProfile } =
    useApp();
  const { colors, surface, typography } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = theme.skinId === 'zine';
  const isChrono = theme.skinId === 'chrono';
  const dividerColor = isZine ? 'rgba(13, 13, 13, 0.16)' : colors.border;
  const tagRadius = isZine || isChrono ? 4 : 6;
  const btnRadius = isZine || isChrono ? 6 : 10;

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [syncSaved, setSyncSaved] = useState(false);

  const forecast = useMemo(
    () =>
      estimateRealisticFitnessAndRaces({
        prs,
        activities,
        anchorVdot: profile.fitnessVdot,
        maxHr: profile.maxHr,
        dailyFitness,
      }),
    [prs, activities, profile.fitnessVdot, profile.maxHr, dailyFitness],
  );

  const anchorGap = Math.round((forecast.effectiveVdot - profile.fitnessVdot) * 10) / 10;
  const shouldOfferCalibration = Math.abs(anchorGap) >= 0.6;

  const handleSyncRealisticAnchor = async () => {
    await updateProfile({
      fitnessVdot: forecast.effectiveVdot,
      thresholdPaceSecPerKm: estimateThresholdPaceFromVdot(forecast.effectiveVdot),
    });
    setSyncSaved(true);
    setTimeout(() => setSyncSaved(false), 2600);
  };

  const getReadinessMeta = (
    tier: RaceReadinessTier,
  ): {
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    color: string;
  } => {
    if (tier === 'ready') {
      return {
        label: isZh ? '跑量达标' : 'Ready',
        icon: 'checkmark-circle',
        color: colors.success,
      };
    }
    if (tier === 'building') {
      return {
        label: isZh ? '耐力建设中' : 'Building',
        icon: 'trending-up-outline',
        color: colors.warning,
      };
    }
    return {
      label: isZh ? '跑量待积累' : 'Low Vol',
      icon: 'alert-circle-outline',
      color: colors.textMuted,
    };
  };

  const isDetrained = forecast.detrainingPct >= 2.0;
  const hasNoRuns = forecast.daysSinceLastRun === null;
  const isLowMaint = !hasNoRuns && forecast.maintenanceScorePct < 45;

  const badgeBg = isDetrained || isLowMaint
    ? colors.amberSoft
    : hasNoRuns
      ? colors.surfaceMuted
      : colors.emeraldSoft;
  const badgeFg = isDetrained || isLowMaint
    ? colors.warning
    : hasNoRuns
      ? colors.textSecondary
      : colors.success;
  const badgeIcon: keyof typeof Ionicons.glyphMap = isDetrained
    ? 'trending-down-outline'
    : hasNoRuns
      ? 'information-circle-outline'
      : isLowMaint
        ? 'alert-circle-outline'
        : 'checkmark-circle';
  const badgeText = isDetrained
    ? isZh
      ? `衰减 -${forecast.detrainingPct.toFixed(1)}%`
      : `-${forecast.detrainingPct.toFixed(1)}%`
    : hasNoRuns
      ? isZh
        ? '基准估算'
        : 'Baseline'
      : isZh
        ? `保持 ${forecast.maintenanceScorePct}%`
        : `${forecast.maintenanceScorePct}% Kept`;

  return (
    <View style={[surface.cardStyle, styles.card]}>
      {/* 1. Header Row */}
      <View style={styles.headerRow}>
        <Text style={[styles.eyebrow, { color: colors.textSecondary }]}>
          {isZh ? '现实跑力与完赛预估' : 'REALISTIC FITNESS & RACE FORECAST'}
        </Text>
        <Pressable
          onPress={() => setDetailsOpen((v) => !v)}
          hitSlop={8}
          accessibilityRole="button"
          style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
        >
          <Text style={[styles.detailsToggle, { color: colors.accent }]}>
            {detailsOpen
              ? isZh
                ? '收起依据 ▴'
                : 'Hide Model ▴'
              : isZh
                ? '算法依据 ▾'
                : 'Model Info ▾'}
          </Text>
        </Pressable>
      </View>

      {/* 2. Asymmetric Hero: Effective Realistic VDOT vs Peak PR + Maintenance Status */}
      <View style={styles.heroRow}>
        <View style={styles.heroPrimaryCol}>
          <Text style={[styles.heroMicroLabel, { color: colors.textMuted }]}>
            {isZh ? '当前现实 VDOT' : 'EFFECTIVE VDOT'}
          </Text>
          <View style={styles.heroNumberLine}>
            <Text
              style={[
                styles.heroVdotValue,
                {
                  color: colors.textPrimary,
                  fontFamily: surface.numericFontFamily,
                  fontStyle: surface.numericFontStyle,
                },
              ]}
            >
              {forecast.effectiveVdot.toFixed(1)}
            </Text>
            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor: badgeBg,
                  borderRadius: tagRadius,
                },
              ]}
            >
              <Ionicons name={badgeIcon} size={13} color={badgeFg} />
              <Text style={[styles.statusBadgeText, { color: badgeFg }]}>{badgeText}</Text>
            </View>
          </View>
        </View>

        <View style={styles.heroMetaCol}>
          <Text style={[styles.metaStatLine, { color: colors.textSecondary }]}>
            {isZh ? '峰值 PR' : 'Peak'}{' '}
            <Text
              style={[
                styles.metaStatNum,
                { color: colors.textPrimary, fontFamily: typography.mono.fontFamily },
              ]}
            >
              {forecast.peakVdot.toFixed(1)}
            </Text>
          </Text>
          <Text style={[styles.metaStatLine, { color: colors.textSecondary }]}>
            {isZh ? '6周均量' : '6w Vol'}{' '}
            <Text
              style={[
                styles.metaStatNum,
                { color: colors.textPrimary, fontFamily: typography.mono.fontFamily },
              ]}
            >
              {forecast.weeklyKm42d.toFixed(0)} km/w
            </Text>
          </Text>
          <Text style={[styles.metaStatLine, { color: colors.textSecondary }]}>
            {isZh ? '耐力系数' : 'Decay k'}{' '}
            <Text
              style={[
                styles.metaStatNum,
                { color: colors.textPrimary, fontFamily: typography.mono.fontFamily },
              ]}
            >
              {forecast.enduranceExponent.toFixed(3)}
            </Text>
          </Text>
        </View>
      </View>

      {/* 3. Concise Reality Explanation */}
      <Text style={[styles.summaryCopy, { color: colors.textSecondary }]}>
        {forecast.summary[locale]}
      </Text>

      {/* 4. Hairline-Divided 5K / 10K / HM / FM Forecast Table (Zero Nested Borders!) */}
      <View style={[styles.tableWrap, { borderTopColor: dividerColor }]}>
        {FORECAST_ORDER.map((cat, idx) => {
          const pred = forecast.predictions[cat];
          const readiness = getReadinessMeta(pred.readiness);
          return (
            <View
              key={cat}
              style={[
                styles.tableRow,
                idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor },
              ]}
            >
              {/* Left: Category + Readiness Icon & Label */}
              <View style={styles.catCol}>
                <Text style={[styles.catLabel, { color: colors.accent }]}>{cat}</Text>
                <View style={styles.readinessLine}>
                  <Ionicons name={readiness.icon} size={12} color={readiness.color} />
                  <Text
                    numberOfLines={1}
                    style={[styles.readinessText, { color: readiness.color }]}
                  >
                    {readiness.label}
                  </Text>
                </View>
              </View>

              {/* Center: Predicted Finish Time + Realistic Range */}
              <View style={styles.timeCol}>
                <Text
                  style={[
                    styles.predTime,
                    {
                      color: colors.textPrimary,
                      fontFamily: surface.numericFontFamily,
                    },
                  ]}
                >
                  {formatDuration(pred.predictedSec)}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.rangeText,
                    { color: colors.textMuted, fontFamily: typography.mono.fontFamily },
                  ]}
                >
                  {formatDuration(pred.optimisticSec)} – {formatDuration(pred.conservativeSec)}
                </Text>
              </View>

              {/* Right: Predicted Pace + Confidence % */}
              <View style={styles.paceCol}>
                <Text
                  style={[
                    styles.predPace,
                    {
                      color: colors.textPrimary,
                      fontFamily: typography.mono.fontFamily,
                    },
                  ]}
                >
                  {formatPace(pred.predictedPaceSecPerKm, unitSystem)}
                </Text>
                <Text style={[styles.confText, { color: colors.textMuted }]}>
                  {isZh ? `置信 ${pred.confidencePct}%` : `${pred.confidencePct}% conf`}
                </Text>
              </View>
            </View>
          );
        })}
      </View>

      {/* 5. One-Tap Realistic Training Anchor Calibration CTA (only when anchor differs >= 0.6) */}
      {(shouldOfferCalibration || syncSaved) && (
        <Pressable
          onPress={() => void handleSyncRealisticAnchor()}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.calibrateBtn,
            {
              backgroundColor: syncSaved ? colors.emeraldSoft : colors.accentSoft,
              borderRadius: btnRadius,
              opacity: pressed ? 0.78 : 1,
            },
          ]}
        >
          <Ionicons
            name={syncSaved ? 'checkmark-circle' : 'sync-outline'}
            size={16}
            color={syncSaved ? colors.success : colors.accent}
          />
          <Text
            style={[
              styles.calibrateBtnText,
              { color: syncSaved ? colors.success : colors.accent },
            ]}
          >
            {syncSaved
              ? isZh
                ? `训练锚点已校准至 VDOT ${forecast.effectiveVdot.toFixed(1)}`
                : `Anchor calibrated to VDOT ${forecast.effectiveVdot.toFixed(1)}`
              : isZh
                ? `按现实 VDOT ${forecast.effectiveVdot.toFixed(1)} 校准训练配速（当前 ${profile.fitnessVdot.toFixed(1)}）`
                : `Sync training paces to realistic VDOT ${forecast.effectiveVdot.toFixed(1)}`}
          </Text>
        </Pressable>
      )}

      {/* 6. Collapsible Scientific Provenance Drawer */}
      {detailsOpen && (
        <View
          style={[
            styles.modelDrawer,
            {
              backgroundColor: colors.surfaceMuted,
              borderRadius: isZine || isChrono ? 6 : 12,
            },
          ]}
        >
          <Text style={[styles.modelTitle, { color: colors.textPrimary }]}>
            {isZh ? '模型依据（同行评审运动生理论文）' : 'Peer-Reviewed Physiology Basis'}
          </Text>
          <Text style={[styles.modelBody, { color: colors.textSecondary }]}>
            {isZh
              ? '• 停训衰减：Coyle (1984, J Appl Physiol) + Mujika & Padilla (2000, Sports Med) + Zheng (2022 Meta分析) 双室指数模型（21天无练约降 6–7%，56–84天趋稳于 14–16%）；近期保持频率与强度可大幅阻断衰减。\n• 全马/半马现实折减：Vickers & Vertosick (2016, BMC Sports Sci, n=2,303) 周跑量回归方程 + Emig & Peltonen (2020, Nature Commun, n=14,000+) 个人耐力衰减指数 k。'
              : '• Detraining decay: Coyle (1984) + Mujika & Padilla (2000) + Zheng (2022) two-compartment exponential curve (~6-7% loss at 21d idle, plateau ~14-16% at 56-84d), buffered by logged frequency & intensity.\n• HM/FM realism: Vickers & Vertosick (2016, n=2,303) weekly-mileage regression + Emig & Peltonen (2020, Nature Commun, n=14,000+) individual durability exponent k.'}
          </Text>
          {forecast.prAssessments.length > 0 && (
            <View style={[styles.prAuditWrap, { borderTopColor: dividerColor }]}>
              {forecast.prAssessments.map((item) => (
                <Text
                  key={item.category}
                  style={[
                    styles.prAuditRow,
                    { color: colors.textMuted, fontFamily: typography.mono.fontFamily },
                  ]}
                >
                  {item.category}: VDOT {item.rawVdot.toFixed(1)} → {item.decayedVdot.toFixed(1)} (
                  {isZh ? `${item.ageDays}天前` : `${item.ageDays}d ago`}
                  {item.decayPct > 0 ? `, -${item.decayPct.toFixed(1)}%` : ''})
                </Text>
              ))}
            </View>
          )}
        </View>
      )}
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
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  eyebrow: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  detailsToggle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  heroPrimaryCol: {
    flex: 1,
    gap: 4,
  },
  heroMicroLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
  },
  heroNumberLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  heroVdotValue: {
    fontSize: 32,
    lineHeight: 36,
    fontWeight: '800',
    letterSpacing: -0.8,
    fontVariant: ['tabular-nums'],
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 24,
    paddingHorizontal: 8,
  },
  statusBadgeText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heroMetaCol: {
    alignItems: 'flex-end',
    gap: 2,
  },
  metaStatLine: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '500',
  },
  metaStatNum: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  summaryCopy: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '400',
  },
  tableWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    gap: 8,
  },
  catCol: {
    width: 82,
    gap: 2,
  },
  catLabel: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  readinessLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  readinessText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    flexShrink: 1,
  },
  timeCol: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  predTime: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  rangeText: {
    fontSize: 11,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  paceCol: {
    width: 86,
    alignItems: 'flex-end',
    gap: 2,
  },
  predPace: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  confText: {
    fontSize: 11,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  calibrateBtn: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  calibrateBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  modelDrawer: {
    padding: 12,
    gap: 8,
  },
  modelTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  modelBody: {
    fontSize: 11,
    lineHeight: 17,
    fontWeight: '400',
  },
  prAuditWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
    gap: 4,
  },
  prAuditRow: {
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
});
