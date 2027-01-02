import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import type {
  OpenRunnerPlanV1,
  PaceZoneTable,
  PlanPhase,
  PlanWeek,
  WeeklyTrainingSummary,
} from '@openrunner/core';
import {
  formatPace,
  METERS_PER_KM,
  METERS_PER_MILE,
  resolvePlanPaceZones,
} from '@openrunner/core';
import { useCoreApp, useTheme, type StoredTrainingPlan } from '../../store/AppContext';
import {
  daysBetweenIso,
  formatShortDate,
  getPhaseTypeLabel,
  getTodayIso,
  getWeekDateRange,
  getZoneMidpointPace,
  pl,
} from './planHelpers';

export interface PhaseTimelineBarProps {
  activePlan: StoredTrainingPlan;
  selectedWeekNumber: number;
  selectedWeek: PlanWeek;
  weeklySummary: WeeklyTrainingSummary;
  scheduledExpandedDistanceMeters: number;
  scheduledExpandedTss: number;
  paceZones?: PaceZoneTable | null;
  onSelectWeek: (weekNumber: number) => void;
  zonesExpanded: boolean;
  onToggleZones: () => void;
}

const CHRONO_SEGMENTS = 16;

export function PhaseTimelineBar({
  activePlan,
  selectedWeekNumber,
  selectedWeek,
  weeklySummary,
  scheduledExpandedDistanceMeters,
  scheduledExpandedTss,
  paceZones: paceZonesProp,
  onSelectWeek,
  zonesExpanded,
  onToggleZones,
}: PhaseTimelineBarProps): React.ReactElement {
  const { profile, unitSystem, locale, t } = useCoreApp();
  const { theme } = useTheme();
  const { colors, surface, skinId } = theme;
  const [weekPickerOpen, setWeekPickerOpen] = useState(false);

  const plan: OpenRunnerPlanV1 = activePlan.plan;
  const todayIso = getTodayIso();

  const phaseById = new Map<string, PlanPhase>();
  for (const p of plan.phases) {
    phaseById.set(p.id, p);
  }
  const activePhase = phaseById.get(selectedWeek.phaseId) ?? plan.phases[0];
  const activePhaseLabel = activePhase
    ? getPhaseTypeLabel(activePhase.type, t)
    : t('common.week', { num: selectedWeek.weekNumber });

  const resolvedZones =
    paceZonesProp ??
    resolvePlanPaceZones(plan, profile.fitnessVdot, profile.thresholdPaceSecPerKm);
  const vdotStr = resolvedZones.vdot.toFixed(1);
  const ePaceStr = formatPace(getZoneMidpointPace(resolvedZones.zones.E), unitSystem, false);
  const tPaceStr = formatPace(resolvedZones.thresholdPaceSecPerKm, unitSystem, false);
  const iPaceStr = formatPace(getZoneMidpointPace(resolvedZones.zones.I), unitSystem, false);
  const bibNumber = String(Math.round(resolvedZones.vdot * 10)).padStart(4, '0');

  const goalRace = plan.meta.goalRace;
  const daysToRace = goalRace?.date ? daysBetweenIso(todayIso, goalRace.date) : null;
  const raceCountdownShort =
    daysToRace !== null && daysToRace >= 0
      ? daysToRace === 0
        ? t('workoutType.race')
        : pl(locale, `${daysToRace}d to race`, `距比赛 ${daysToRace} 天`)
      : null;
  const raceCountdownUpper =
    daysToRace !== null && daysToRace >= 0
      ? daysToRace === 0
        ? pl(locale, 'RACE DAY', '比赛日')
        : pl(locale, `${daysToRace}D TO RACE`, `距赛 ${daysToRace} 天`)
      : null;

  // Volume math
  const plannedDistance =
    weeklySummary.plannedDistanceMeters > 0
      ? weeklySummary.plannedDistanceMeters
      : scheduledExpandedDistanceMeters;
  const actualDistance = weeklySummary.actualDistanceMeters;
  const maxCap = weeklySummary.maxDistanceMeters;
  const exceedsCap = weeklySummary.exceedsVolumeCap;

  const divisor = unitSystem === 'imperial' ? METERS_PER_MILE : METERS_PER_KM;
  const unitLabel = unitSystem === 'imperial' ? 'mi' : 'km';
  const actualDistValue = (actualDistance / divisor).toFixed(1);
  const plannedDistNum = plannedDistance / divisor;
  const plannedDistCompact =
    plannedDistNum >= 10
      ? Math.round(plannedDistNum).toString()
      : plannedDistNum.toFixed(1);

  const completionRatio =
    plannedDistance > 0 ? Math.max(0, Math.min(1, actualDistance / plannedDistance)) : 0;
  const volumePctInt = Math.round(weeklySummary.volumeCompletionPct);
  const barPct = Math.min(100, Math.max(0, Math.round(completionRatio * 100)));

  const effectivePlannedTss =
    weeklySummary.plannedTss > 0 ? weeklySummary.plannedTss : scheduledExpandedTss;
  const actualTss = Math.round(weeklySummary.actualLoad);
  const plannedTssRounded = Math.round(effectivePlannedTss);

  const weekPadded = String(selectedWeek.weekNumber).padStart(2, '0');
  const { startIso: weekStartIso, endIso: weekEndIso } = getWeekDateRange(
    plan.meta.startDate,
    selectedWeek,
  );
  const weekDateRangeShort = `${formatShortDate(weekStartIso, locale)}–${formatShortDate(weekEndIso, locale)}`;

  const weekNumbers = plan.weeks.map((w) => w.weekNumber);
  const currentWeekIdx = Math.max(0, weekNumbers.indexOf(selectedWeekNumber));
  const totalWeeks = plan.weeks.length;
  const canGoPrev = currentWeekIdx > 0;
  const canGoNext = currentWeekIdx < totalWeeks - 1;

  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const numericFont = surface.numericFontFamily;

  // =========================================================================
  // 1. EKIDEN — Asymmetric 7/12 + 5/12 Bento Grid (Exact HTML Blueprint)
  // =========================================================================
  const renderEkidenHero = () => (
    <View style={styles.ekidenGrid}>
      {/* Left 7/12 Tile */}
      <View style={[styles.ekidenLeftTile, surface.heroCardStyle]}>
        <View style={styles.ekidenPhaseRow}>
          <View style={[styles.ekidenAccentBar, { backgroundColor: colors.accent }]} />
          <Text
            numberOfLines={1}
            style={[styles.ekidenPhaseText, { color: colors.textSecondary }]}
          >
            W{weekPadded} · {activePhaseLabel.toUpperCase()}
          </Text>
        </View>

        <View style={styles.ekidenVolumeWrap}>
          <Text
            style={[
              styles.ekidenBigNum,
              {
                fontFamily: numericFont,
                color: exceedsCap ? colors.danger : colors.textPrimary,
              },
            ]}
          >
            {actualDistValue}
          </Text>
          <Text
            numberOfLines={1}
            style={[
              styles.ekidenSubNum,
              { fontFamily: numericFont, color: colors.textSecondary },
            ]}
          >
            / {plannedDistCompact} {unitLabel} ({volumePctInt}%)
          </Text>
        </View>

        <View style={[styles.slimTrack, { backgroundColor: colors.surfaceMuted }]}>
          <View
            style={[
              styles.slimFill,
              {
                width: `${barPct}%`,
                backgroundColor: exceedsCap ? colors.danger : colors.accent,
              },
            ]}
          />
        </View>
      </View>

      {/* Right 5/12 Stacked Tiles */}
      <View style={styles.ekidenRightCol}>
        <View style={[styles.ekidenSmallTile, surface.cardStyle]}>
          <Text style={[styles.ekidenSmallLabel, { color: colors.textMuted }]}>
            {locale === 'zh-CN' ? '跑力 / 阈值配速' : 'VDOT / T-PACE'}
          </Text>
          <Text
            numberOfLines={1}
            style={[
              styles.ekidenSmallVal,
              { fontFamily: numericFont, color: colors.textPrimary },
            ]}
          >
            {vdotStr}{' '}
            <Text style={[styles.ekidenSmallAccent, { color: colors.success }]}>
              {tPaceStr}
            </Text>
          </Text>
        </View>

        <View style={[styles.ekidenSmallTile, surface.cardStyle]}>
          <Text style={[styles.ekidenSmallLabel, { color: colors.textMuted }]}>
            {pl(locale, 'WEEKLY TSS', '周负荷 TSS')}
          </Text>
          <Text
            numberOfLines={1}
            style={[
              styles.ekidenSmallVal,
              { fontFamily: numericFont, color: colors.textPrimary },
            ]}
          >
            {actualTss}
            <Text style={[styles.ekidenSmallMuted, { color: colors.textMuted }]}>
              {' '}/ {plannedTssRounded}
            </Text>
          </Text>
        </View>
      </View>
    </View>
  );

  // =========================================================================
  // 2. VOLT — Matte #141417 + 66x66 SVG Ring + Bottom Hairline Row
  // =========================================================================
  const renderVoltHero = () => {
    const ringSize = 66;
    const radius = 26;
    const circumference = 2 * Math.PI * radius;
    const dashOffset = circumference * (1 - completionRatio);

    return (
      <View style={[styles.voltCard, surface.heroCardStyle]}>
        <View style={styles.voltTopRow}>
          <View style={styles.voltTextCol}>
            <Text style={[styles.voltEyebrow, { color: colors.accent }]}>
              {pl(
                locale,
                `WEEK ${selectedWeek.weekNumber} · ${activePhaseLabel.toUpperCase()}`,
                `第 ${selectedWeek.weekNumber} 周 · ${activePhaseLabel}`,
              )}
            </Text>
            <Text numberOfLines={1} style={[styles.voltTitle, { color: colors.heroText }]}>
              {plan.meta.title}
            </Text>
            <Text numberOfLines={1} style={[styles.voltSub, { color: colors.heroSubtext }]}>
              {raceCountdownShort ? `${raceCountdownShort} · ` : ''}VDOT {vdotStr}
            </Text>
          </View>

          <View style={styles.voltRingWrap}>
            <Svg width={ringSize} height={ringSize} viewBox="0 0 64 64">
              <Circle
                cx={32}
                cy={32}
                r={radius}
                stroke="rgba(255, 255, 255, 0.10)"
                strokeWidth={6}
                fill="none"
              />
              <G transform="rotate(-90 32 32)">
                <Circle
                  cx={32}
                  cy={32}
                  r={radius}
                  stroke={exceedsCap ? colors.danger : '#CCFF00'}
                  strokeWidth={6}
                  strokeLinecap="round"
                  strokeDasharray={`${circumference} ${circumference}`}
                  strokeDashoffset={dashOffset}
                  fill="none"
                />
              </G>
            </Svg>
            <View style={styles.voltRingLabelWrap} pointerEvents="none">
              <Text style={styles.voltRingPct}>{volumePctInt}%</Text>
            </View>
          </View>
        </View>

        <View style={styles.voltFooterRow}>
          <Text style={[styles.voltFooterText, { color: colors.heroText }]}>
            <Text style={styles.voltFooterBold}>
              {actualDistValue} {unitLabel}
            </Text>
            <Text style={{ color: colors.heroSubtext }}>
              {' '}/ {plannedDistCompact} {unitLabel}
            </Text>
          </Text>
          <Text style={[styles.voltFooterText, { color: colors.heroSubtext }]}>
            TSS {actualTss}/{plannedTssRounded}
          </Text>
          <Text style={[styles.voltFooterRight, { color: '#CCFF00' }]}>
            I {iPaceStr}
          </Text>
        </View>
      </View>
    );
  };

  // =========================================================================
  // 3. CHRONO — Recessed #181A1C LCD Bezel + 16-Segment LED Bar
  // =========================================================================
  const renderChronoHero = () => {
    const litSegments =
      actualDistance <= 0
        ? 0
        : Math.max(1, Math.min(CHRONO_SEGMENTS, Math.round(completionRatio * CHRONO_SEGMENTS)));
    const capIdx =
      maxCap && plannedDistance > 0
        ? Math.min(CHRONO_SEGMENTS - 1, Math.max(1, Math.round((plannedDistance / maxCap) * CHRONO_SEGMENTS) - 1))
        : 14;

    return (
      <View style={styles.chronoCard}>
        <View style={styles.chronoTopRow}>
          <Text style={[styles.chronoMeta, { fontFamily: numericFont }]}>
            WK {weekPadded} · {activePhaseLabel.toUpperCase()}
            {locale === 'en' ? ' PHASE' : ''}
          </Text>
          <Text style={[styles.chronoMeta, { fontFamily: numericFont }]}>
            VDOT {vdotStr} · T {tPaceStr}
          </Text>
        </View>

        <View style={styles.chronoMainRow}>
          <View style={styles.chronoLeftCol}>
            <Text style={[styles.chronoBigNum, { fontFamily: numericFont }]}>
              {actualDistValue}
              <Text style={styles.chronoUnitSub}>
                {' '}/ {plannedDistCompact} {unitLabel}
              </Text>
            </Text>
            <Text numberOfLines={1} style={styles.chronoSubtitle}>
              {plan.meta.title}
              {raceCountdownShort ? ` · ${raceCountdownShort}` : ''}
            </Text>
          </View>

          <View style={styles.chronoTssCol}>
            <Text style={[styles.chronoTssLabel, { fontFamily: numericFont }]}>TSS</Text>
            <Text style={[styles.chronoTssVal, { fontFamily: numericFont }]}>
              {actualTss}
              <Text style={styles.chronoTssTarget}>/{plannedTssRounded}</Text>
            </Text>
          </View>
        </View>

        <View style={styles.chronoLedRow}>
          {Array.from({ length: CHRONO_SEGMENTS }).map((_, i) => {
            const bg =
              i < litSegments
                ? '#FF4F00'
                : i === capIdx
                  ? '#008F7A'
                  : 'rgba(255, 255, 255, 0.12)';
            return <View key={i} style={[styles.chronoLedSeg, { backgroundColor: bg }]} />;
          })}
        </View>
      </View>
    );
  };

  // =========================================================================
  // 4. ZINE — 2px #0D0D0D + Offset Shadow + #FFE600 Stamp + #FF3B1D Bar
  // =========================================================================
  const renderZineHero = () => (
    <View style={[styles.zineCard, surface.heroCardStyle]}>
      <View style={styles.zineTopRow}>
        <View style={styles.zineStamp}>
          <Text style={styles.zineStampText}>
            WEEK {weekPadded} · {activePhaseLabel.toUpperCase()}
          </Text>
        </View>
        <Text style={[styles.zineRightMeta, { fontFamily: numericFont }]}>
          {raceCountdownUpper ?? weekDateRangeShort}
        </Text>
      </View>

      <View style={styles.zineMainRow}>
        <Text
          style={[
            styles.zineBigNum,
            {
              fontFamily: numericFont,
              color: exceedsCap ? colors.danger : '#0D0D0D',
            },
          ]}
        >
          {actualDistValue}
          <Text style={styles.zineTargetInline}>
            /{plannedDistCompact}
            {unitLabel}
          </Text>
        </Text>

        <View style={styles.zineRightStats}>
          <Text style={[styles.zineStatLine, { fontFamily: numericFont }]}>
            VDOT {vdotStr}
          </Text>
          <Text style={[styles.zineStatLine, { fontFamily: numericFont, color: '#FF3B1D' }]}>
            I {iPaceStr}
          </Text>
        </View>
      </View>

      <View style={styles.zineBarTrack}>
        <View style={[styles.zineBarFill, { width: `${barPct}%` }]} />
      </View>
    </View>
  );

  // =========================================================================
  // 5. HERITAGE — #123B2A Racing Green + NO. 0495 Gold Bib + Georgia Serif
  // =========================================================================
  const renderHeritageHero = () => (
    <View style={styles.heritageCard}>
      <View style={styles.heritageTopRow}>
        <Text style={styles.heritageMetaText}>
          WEEK {weekPadded} · {activePhaseLabel.toUpperCase()}
          {locale === 'en' ? ' PHASE' : ''}
        </Text>
        <Text style={styles.heritageBibText}>NO. {bibNumber}</Text>
      </View>

      <Text
        numberOfLines={1}
        style={[
          styles.heritageTitle,
          { fontFamily: surface.displayFontFamily },
        ]}
      >
        {plan.meta.title}
      </Text>

      <View style={styles.heritageMetricsRow}>
        <View>
          <Text style={styles.heritageLabel}>
            {pl(locale, 'WEEKLY VOLUME', '本周跑量')}
          </Text>
          <Text style={styles.heritageBigNum}>
            {actualDistValue}
            <Text style={styles.heritageTargetSub}>
              {' '}/ {plannedDistCompact} {unitLabel}
            </Text>
          </Text>
        </View>

        <View style={styles.heritageRightCol}>
          <Text style={styles.heritageLabel}>VDOT · TSS</Text>
          <Text style={styles.heritageGoldVal}>
            {vdotStr} · {actualTss}/{plannedTssRounded}
          </Text>
        </View>
      </View>

      <View style={styles.heritageBarTrack}>
        <View style={[styles.heritageBarFill, { width: `${barPct}%` }]} />
      </View>
    </View>
  );

  // =========================================================================
  // 6. DEFAULT EDITORIAL (Swiss, Aero, Alpine, Nordic, Titanium)
  // =========================================================================
  const renderEditorialHero = () => (
    <View style={[styles.editorialCard, surface.heroCardStyle]}>
      <View style={styles.editorialTopRow}>
        <Text style={[styles.editorialPhase, { color: colors.accent }]}>
          {pl(
            locale,
            `WEEK ${selectedWeek.weekNumber} · ${activePhaseLabel.toUpperCase()}`,
            `第 ${selectedWeek.weekNumber} 周 · ${activePhaseLabel}`,
          )}
        </Text>
        <Text style={[styles.editorialCountdown, { color: colors.textSecondary }]}>
          {raceCountdownShort ?? weekDateRangeShort}
        </Text>
      </View>

      <View style={styles.editorialMainRow}>
        <View style={styles.editorialVolRow}>
          <Text
            style={[
              styles.editorialBigNum,
              {
                fontFamily: numericFont,
                color: exceedsCap ? colors.danger : colors.textPrimary,
              },
            ]}
          >
            {actualDistValue}
          </Text>
          <Text style={[styles.editorialTarget, { color: colors.textSecondary }]}>
            / {plannedDistCompact} {unitLabel}
          </Text>
        </View>

        <Text style={[styles.editorialTss, { color: colors.textSecondary }]}>
          TSS{' '}
          <Text style={[styles.editorialTssBold, { color: colors.textPrimary }]}>
            {actualTss}
          </Text>
          <Text style={{ color: colors.textMuted }}>/{plannedTssRounded}</Text>
        </Text>
      </View>

      <View style={[styles.slimTrack, { backgroundColor: colors.surfaceMuted, marginTop: 12 }]}>
        <View
          style={[
            styles.slimFill,
            {
              width: `${barPct}%`,
              backgroundColor: exceedsCap ? colors.danger : colors.accent,
            },
          ]}
        />
      </View>

      {/* 1-Line Compact Pace Zones Footer Strip */}
      <View style={[styles.editorialZonesStrip, { borderTopColor: colors.border }]}>
        <Text style={[styles.editorialZoneItem, { color: colors.textSecondary }]}>
          VDOT{' '}
          <Text style={[styles.editorialZoneStrong, { color: colors.textPrimary }]}>
            {vdotStr}
          </Text>
        </Text>
        <Text style={[styles.editorialZoneItem, { color: colors.textSecondary }]}>
          E {ePaceStr}
        </Text>
        <Text style={[styles.editorialZoneItem, { color: colors.textSecondary }]}>
          T {tPaceStr}
        </Text>
        <Text style={[styles.editorialZoneAccent, { color: colors.accent }]}>
          I {iPaceStr}
        </Text>
      </View>
    </View>
  );

  const renderSkinHero = () => {
    switch (skinId) {
      case 'ekiden':
        return renderEkidenHero();
      case 'volt':
        return renderVoltHero();
      case 'chrono':
        return renderChronoHero();
      case 'zine':
        return renderZineHero();
      case 'heritage':
        return renderHeritageHero();
      default:
        return renderEditorialHero();
    }
  };

  const pillRadius = isZine || isChrono ? 6 : 999;

  return (
    <View style={styles.root}>
      {/* Skin-Specific Hero Card */}
      {renderSkinHero()}

      {/* Super Compact 1-Line Week Switcher Pill + Collapsible Zones Trigger */}
      <View style={styles.compactControlRow}>
        <View
          style={[
            styles.weekStepperPill,
            {
              backgroundColor: colors.surfaceMuted,
              borderRadius: pillRadius,
              borderWidth: isZine ? 1.5 : 0,
              borderColor: '#0D0D0D',
            },
          ]}
        >
          <Pressable
            onPress={() => {
              if (canGoPrev) {
                onSelectWeek(weekNumbers[currentWeekIdx - 1]!);
              }
            }}
            disabled={!canGoPrev}
            hitSlop={6}
            style={[styles.stepArrowBtn, !canGoPrev && styles.stepArrowDisabled]}
            accessibilityRole="button"
            accessibilityLabel={pl(locale, 'Previous week', '上一周')}
          >
            <Ionicons name="chevron-back" size={13} color={colors.textPrimary} />
          </Pressable>

          <Pressable
            onPress={() => {
              if (totalWeeks > 1) {
                setWeekPickerOpen((v) => !v);
              }
            }}
            style={styles.weekCenterBtn}
            accessibilityRole="button"
            accessibilityLabel={pl(locale, 'Switch week', '切换训练周')}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.weekCenterText,
                { color: colors.textPrimary, fontFamily: numericFont },
              ]}
            >
              {pl(
                locale,
                `W${selectedWeek.weekNumber} / ${totalWeeks} · ${activePhaseLabel}`,
                `第 ${selectedWeek.weekNumber}/${totalWeeks} 周 · ${activePhaseLabel}`,
              )}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              if (canGoNext) {
                onSelectWeek(weekNumbers[currentWeekIdx + 1]!);
              }
            }}
            disabled={!canGoNext}
            hitSlop={6}
            style={[styles.stepArrowBtn, !canGoNext && styles.stepArrowDisabled]}
            accessibilityRole="button"
            accessibilityLabel={pl(locale, 'Next week', '下一周')}
          >
            <Ionicons name="chevron-forward" size={13} color={colors.textPrimary} />
          </Pressable>
        </View>

        <Pressable
          onPress={onToggleZones}
          style={({ pressed }) => [
            styles.zonesTriggerPill,
            {
              backgroundColor: zonesExpanded ? colors.accent : colors.surfaceMuted,
              borderRadius: pillRadius,
              borderWidth: isZine ? 1.5 : 0,
              borderColor: '#0D0D0D',
              opacity: pressed ? 0.8 : 1,
            },
          ]}
          accessibilityRole="button"
          accessibilityState={{ expanded: zonesExpanded }}
          accessibilityLabel={t('plan.paceZones')}
        >
          <Text
            style={[
              styles.zonesTriggerText,
              { color: zonesExpanded ? colors.accentText : colors.textSecondary },
            ]}
          >
            {pl(locale, 'Zones', '配速')}
          </Text>
          <Ionicons
            name={zonesExpanded ? 'chevron-up' : 'chevron-down'}
            size={11}
            color={zonesExpanded ? colors.accentText : colors.textSecondary}
          />
        </Pressable>
      </View>

      {/* Optional On-Demand Week Jump Strip (ONLY shown when user taps center week pill) */}
      {weekPickerOpen && totalWeeks > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.weekJumpScroll}
        >
          {plan.weeks.map((week) => {
            const active = week.weekNumber === selectedWeekNumber;
            const phase = phaseById.get(week.phaseId);
            const pLabel = phase ? getPhaseTypeLabel(phase.type, t) : '';
            return (
              <Pressable
                key={week.weekNumber}
                onPress={() => {
                  onSelectWeek(week.weekNumber);
                  setWeekPickerOpen(false);
                }}
                style={[
                  styles.weekJumpChip,
                  {
                    borderRadius: pillRadius,
                    backgroundColor: active ? colors.accent : colors.surfaceMuted,
                    borderWidth: isZine ? 1.5 : 0,
                    borderColor: '#0D0D0D',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.weekJumpText,
                    {
                      color: active ? colors.accentText : colors.textSecondary,
                      fontFamily: numericFont,
                    },
                  ]}
                >
                  W{week.weekNumber}
                  {pLabel ? ` · ${pLabel}` : ''}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 10,
  },

  // --- Shared Slim Progress Bar ---
  slimTrack: {
    width: '100%',
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  slimFill: {
    height: '100%',
    borderRadius: 3,
  },

  // --- 1. EKIDEN ---
  ekidenGrid: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'stretch',
  },
  ekidenLeftTile: {
    flex: 7,
    padding: 14,
    justifyContent: 'space-between',
  },
  ekidenPhaseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  ekidenAccentBar: {
    width: 5,
    height: 14,
    borderRadius: 3,
  },
  ekidenPhaseText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  ekidenVolumeWrap: {
    marginTop: 8,
    marginBottom: 10,
  },
  ekidenBigNum: {
    fontSize: 30,
    lineHeight: 32,
    fontWeight: '900',
    letterSpacing: -0.8,
    fontVariant: ['tabular-nums'],
  },
  ekidenSubNum: {
    fontSize: 11,
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  ekidenRightCol: {
    flex: 5,
    gap: 10,
  },
  ekidenSmallTile: {
    flex: 1,
    paddingVertical: 11,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  ekidenSmallLabel: {
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  ekidenSmallVal: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '900',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  ekidenSmallAccent: {
    fontSize: 12,
    fontWeight: '700',
  },
  ekidenSmallMuted: {
    fontSize: 12,
    fontWeight: '400',
  },

  // --- 2. VOLT ---
  voltCard: {
    padding: 16,
  },
  voltTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  voltTextCol: {
    flex: 1,
    minWidth: 0,
  },
  voltEyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.0,
    textTransform: 'uppercase',
  },
  voltTitle: {
    fontSize: 16,
    lineHeight: 21,
    fontWeight: '800',
    letterSpacing: -0.3,
    marginTop: 2,
  },
  voltSub: {
    fontSize: 12,
    marginTop: 4,
  },
  voltRingWrap: {
    width: 66,
    height: 66,
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  voltRingLabelWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voltRingPct: {
    fontSize: 14,
    fontWeight: '900',
    fontStyle: 'italic',
    color: '#FFFFFF',
    fontVariant: ['tabular-nums'],
  },
  voltFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.06)',
  },
  voltFooterText: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  voltFooterBold: {
    fontWeight: '800',
    fontStyle: 'italic',
  },
  voltFooterRight: {
    marginLeft: 'auto',
    fontSize: 12,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },

  // --- 3. CHRONO ---
  chronoCard: {
    backgroundColor: '#181A1C',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#2B2E33',
  },
  chronoTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  chronoMeta: {
    fontSize: 10,
    letterSpacing: 0.8,
    color: 'rgba(242, 244, 239, 0.6)',
    fontVariant: ['tabular-nums'],
  },
  chronoMainRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 10,
  },
  chronoLeftCol: {
    flex: 1,
    minWidth: 0,
  },
  chronoBigNum: {
    fontSize: 32,
    lineHeight: 34,
    fontWeight: '700',
    color: '#F2F4EF',
    fontVariant: ['tabular-nums'],
  },
  chronoUnitSub: {
    fontSize: 14,
    fontWeight: '400',
    color: 'rgba(242, 244, 239, 0.5)',
  },
  chronoSubtitle: {
    fontSize: 11,
    marginTop: 4,
    color: 'rgba(242, 244, 239, 0.6)',
  },
  chronoTssCol: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  chronoTssLabel: {
    fontSize: 10,
    color: 'rgba(242, 244, 239, 0.55)',
  },
  chronoTssVal: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '700',
    color: '#FF4F00',
    fontVariant: ['tabular-nums'],
  },
  chronoTssTarget: {
    fontSize: 12,
    fontWeight: '400',
    color: 'rgba(242, 244, 239, 0.5)',
  },
  chronoLedRow: {
    flexDirection: 'row',
    gap: 4,
    marginTop: 12,
  },
  chronoLedSeg: {
    flex: 1,
    height: 6,
    borderRadius: 1,
  },

  // --- 4. ZINE ---
  zineCard: {
    padding: 14,
  },
  zineTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  zineStamp: {
    backgroundColor: '#FFE600',
    borderWidth: 1.5,
    borderColor: '#0D0D0D',
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  zineStampText: {
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0.6,
    color: '#0D0D0D',
  },
  zineRightMeta: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0D0D0D',
    fontVariant: ['tabular-nums'],
  },
  zineMainRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  zineBigNum: {
    fontSize: 36,
    lineHeight: 38,
    fontWeight: '900',
    letterSpacing: -1.0,
    fontVariant: ['tabular-nums'],
  },
  zineTargetInline: {
    fontSize: 14,
    fontWeight: '700',
  },
  zineRightStats: {
    alignItems: 'flex-end',
    gap: 1,
  },
  zineStatLine: {
    fontSize: 12,
    fontWeight: '900',
    color: '#0D0D0D',
    fontVariant: ['tabular-nums'],
  },
  zineBarTrack: {
    width: '100%',
    height: 10,
    marginTop: 12,
    borderWidth: 1.5,
    borderColor: '#0D0D0D',
    backgroundColor: '#EFECE2',
    overflow: 'hidden',
  },
  zineBarFill: {
    height: '100%',
    backgroundColor: '#FF3B1D',
  },

  // --- 5. HERITAGE ---
  heritageCard: {
    backgroundColor: '#123B2A',
    borderRadius: 12,
    padding: 16,
  },
  heritageTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  heritageMetaText: {
    fontSize: 10,
    letterSpacing: 1.6,
    color: 'rgba(247, 243, 234, 0.75)',
  },
  heritageBibText: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.5,
    color: '#E3BD6B',
  },
  heritageTitle: {
    fontSize: 18,
    lineHeight: 23,
    fontWeight: '700',
    color: '#F7F3EA',
    marginTop: 6,
  },
  heritageMetricsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: 'rgba(247, 243, 234, 0.16)',
  },
  heritageLabel: {
    fontSize: 10,
    letterSpacing: 1.0,
    color: 'rgba(247, 243, 234, 0.65)',
  },
  heritageBigNum: {
    fontSize: 30,
    lineHeight: 32,
    fontWeight: '700',
    color: '#F7F3EA',
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  heritageTargetSub: {
    fontSize: 12,
    fontWeight: '400',
    color: 'rgba(247, 243, 234, 0.6)',
  },
  heritageRightCol: {
    alignItems: 'flex-end',
  },
  heritageGoldVal: {
    fontSize: 14,
    fontWeight: '700',
    color: '#E3BD6B',
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  heritageBarTrack: {
    width: '100%',
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    marginTop: 12,
    overflow: 'hidden',
  },
  heritageBarFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: '#E3BD6B',
  },

  // --- 6. EDITORIAL (Swiss / Aero / Alpine / Nordic / Titanium) ---
  editorialCard: {
    padding: 16,
  },
  editorialTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  editorialPhase: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.6,
  },
  editorialCountdown: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  editorialMainRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  editorialVolRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
  },
  editorialBigNum: {
    fontSize: 34,
    lineHeight: 36,
    fontWeight: '800',
    letterSpacing: -0.8,
    fontVariant: ['tabular-nums'],
  },
  editorialTarget: {
    fontSize: 14,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  editorialTss: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  editorialTssBold: {
    fontSize: 14,
    fontWeight: '700',
  },
  editorialZonesStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  editorialZoneItem: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  editorialZoneStrong: {
    fontWeight: '700',
  },
  editorialZoneAccent: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },

  // --- Compact 1-Line Week Switcher + Zones Pill ---
  compactControlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  weekStepperPill: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  stepArrowBtn: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  stepArrowDisabled: {
    opacity: 0.3,
  },
  weekCenterBtn: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  weekCenterText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  zonesTriggerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    flexShrink: 0,
  },
  zonesTriggerText: {
    fontSize: 11,
    fontWeight: '700',
  },
  weekJumpScroll: {
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 2,
  },
  weekJumpChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  weekJumpText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
