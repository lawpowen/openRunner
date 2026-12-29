import React from 'react';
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
  formatDistance,
  formatDuration,
  formatPace,
  METERS_PER_KM,
  METERS_PER_MILE,
  resolvePlanPaceZones,
} from '@openrunner/core';
import { useApp, useTheme, type StoredTrainingPlan } from '../../store/AppContext';
import {
  daysBetweenIso,
  formatCompactDistance,
  formatShortDate,
  getPhaseTypeLabel,
  getTodayIso,
  getWeekDateRange,
  pl,
} from './planHelpers';

export interface PhaseTimelineBarProps {
  plans: StoredTrainingPlan[];
  activePlan: StoredTrainingPlan;
  selectedWeekNumber: number;
  selectedWeek: PlanWeek;
  weeklySummary: WeeklyTrainingSummary;
  scheduledExpandedDistanceMeters: number;
  scheduledExpandedTss: number;
  paceZones?: PaceZoneTable | null;
  onSelectPlan: (planId: string) => void;
  onSelectWeek: (weekNumber: number) => void;
}

const CHRONO_SEGMENTS = 16;

export function PhaseTimelineBar({
  plans,
  activePlan,
  selectedWeekNumber,
  selectedWeek,
  weeklySummary,
  scheduledExpandedDistanceMeters,
  scheduledExpandedTss,
  paceZones: paceZonesProp,
  onSelectPlan,
  onSelectWeek,
}: PhaseTimelineBarProps): React.ReactElement {
  const { profile, unitSystem, locale, t } = useApp();
  const { theme } = useTheme();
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
  const tPaceStr = formatPace(resolvedZones.thresholdPaceSecPerKm, unitSystem);

  const goalRace = plan.meta.goalRace;
  const daysToRace = goalRace?.date ? daysBetweenIso(todayIso, goalRace.date) : null;

  // Volume progress math
  const plannedDistance =
    weeklySummary.plannedDistanceMeters > 0
      ? weeklySummary.plannedDistanceMeters
      : scheduledExpandedDistanceMeters;
  const actualDistance = weeklySummary.actualDistanceMeters;
  const maxCap = weeklySummary.maxDistanceMeters;
  const scaleCeiling = Math.max(plannedDistance, actualDistance, maxCap ?? 0, 1000);

  const actualPct = Math.min(100, (actualDistance / scaleCeiling) * 100);
  const plannedPct = Math.min(100, (plannedDistance / scaleCeiling) * 100);
  const capPct = maxCap !== undefined ? Math.min(100, (maxCap / scaleCeiling) * 100) : null;
  const exceedsCap = weeklySummary.exceedsVolumeCap;

  const completionRatio =
    plannedDistance > 0 ? Math.max(0, Math.min(1, actualDistance / plannedDistance)) : 0;
  const volumePctInt = Math.round(weeklySummary.volumeCompletionPct);

  const actualDistValue = (
    unitSystem === 'metric'
      ? actualDistance / METERS_PER_KM
      : actualDistance / METERS_PER_MILE
  ).toFixed(1);
  const plannedDistFormatted = formatDistance(plannedDistance, unitSystem, 1);

  const effectivePlannedTss =
    weeklySummary.plannedTss > 0 ? weeklySummary.plannedTss : scheduledExpandedTss;
  const actualTss = Math.round(weeklySummary.actualLoad);
  const plannedTssRounded = Math.round(effectivePlannedTss);

  const { startIso: weekStartIso, endIso: weekEndIso } = getWeekDateRange(
    plan.meta.startDate,
    selectedWeek,
  );
  const weekDateRangeStr = `${formatShortDate(weekStartIso, locale)} – ${formatShortDate(weekEndIso, locale)}`;
  const sessionsRatioStr = t('plan.completedOf', {
    completed: weeklySummary.completedWorkoutsCount,
    target: weeklySummary.plannedWorkoutsCount,
  });

  const raceCountdownShort =
    daysToRace !== null && daysToRace >= 0
      ? daysToRace === 0
        ? t('workoutType.race')
        : t('plan.daysToRace', { days: daysToRace })
      : goalRace?.date
        ? formatShortDate(goalRace.date, locale)
        : null;

  const handlePhaseTap = (phase: PlanPhase) => {
    const firstWeekInPhase = plan.weeks.find(
      (w) =>
        w.phaseId === phase.id ||
        (w.weekNumber >= phase.startWeek && w.weekNumber <= phase.endWeek),
    );
    if (firstWeekInPhase) {
      onSelectWeek(firstWeekInPhase.weekNumber);
    }
  };

  // =========================================================================
  // 1. EKIDEN — Asymmetric 2-Column Bento Grid (Left 7/12 + Right 5/12)
  // =========================================================================
  const renderEkidenHero = () => (
    <View style={styles.ekidenWrap}>
      {/* Clean editorial header sitting directly on daylight canvas */}
      <View style={styles.ekidenTitleRow}>
        <Text
          numberOfLines={1}
          style={[theme.typography.h2, { color: theme.colors.textPrimary, flex: 1 }]}
        >
          {plan.meta.title}
        </Text>
        {goalRace && (goalRace.name || raceCountdownShort) && (
          <View style={styles.ekidenRaceInline}>
            <Ionicons name="trophy" size={12} color={theme.colors.accent} />
            {goalRace.targetTimeSec !== undefined && (
              <Text
                style={[
                  theme.typography.monoStrong,
                  { color: theme.colors.textPrimary, fontSize: 11 },
                ]}
              >
                {formatDuration(goalRace.targetTimeSec)}
              </Text>
            )}
            {raceCountdownShort && (
              <Text
                style={[
                  theme.typography.micro,
                  { color: theme.colors.textSecondary },
                ]}
              >
                · {raceCountdownShort}
              </Text>
            )}
          </View>
        )}
      </View>

      {/* Asymmetric 7/12 + 5/12 Bento Grid */}
      <View style={styles.ekidenBentoRow}>
        {/* Left 7/12: W3 · PEAK crimson bar + huge tabular volume + slim progress bar */}
        <View style={[styles.ekidenLeftTile, theme.surface.heroCardStyle]}>
          <View style={styles.ekidenPhaseHead}>
            <View style={styles.ekidenCrimsonBarRow}>
              <View
                style={[
                  styles.ekidenCrimsonBar,
                  { backgroundColor: theme.colors.heroAccent },
                ]}
              />
              <Text
                numberOfLines={1}
                style={[
                  theme.typography.label,
                  { color: theme.colors.heroAccent, letterSpacing: 1.1 },
                ]}
              >
                W{selectedWeek.weekNumber} · {activePhaseLabel.toUpperCase()}
              </Text>
            </View>
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
              {weekDateRangeStr}
            </Text>
          </View>

          <View style={styles.ekidenVolumeBlock}>
            <View style={styles.volumeNumberRow}>
              <Text
                style={[
                  styles.ekidenBigNum,
                  {
                    fontFamily: theme.surface.numericFontFamily,
                    color: exceedsCap ? theme.colors.danger : theme.colors.textPrimary,
                  },
                ]}
              >
                {actualDistValue}
              </Text>
              <Text
                style={[
                  theme.typography.mono,
                  { color: theme.colors.textSecondary, fontSize: 13 },
                ]}
              >
                / {plannedDistFormatted}
              </Text>
            </View>

            <View style={styles.ekidenSubMetaRow}>
              <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
                {volumePctInt}% {pl(locale, 'LOGGED', '已完成')}
              </Text>
              {exceedsCap ? (
                <Text style={[theme.typography.micro, { color: theme.colors.danger }]}>
                  {t('plan.capExceeded')}
                </Text>
              ) : maxCap !== undefined ? (
                <Text
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.textMuted, fontVariant: ['tabular-nums'] },
                  ]}
                >
                  {t('plan.weeklyCap', { cap: formatCompactDistance(maxCap, unitSystem) })}
                </Text>
              ) : null}
            </View>
          </View>

          {/* Slim crimson progress bar */}
          <View style={styles.slimTrackWrap}>
            <View
              style={[
                styles.slimTrack,
                { backgroundColor: theme.colors.surfaceMuted },
              ]}
            >
              <View
                style={[
                  styles.slimGhostFill,
                  {
                    width: `${plannedPct}%`,
                    backgroundColor: 'rgba(17, 19, 24, 0.08)',
                  },
                ]}
              />
              <View
                style={[
                  styles.slimSolidFill,
                  {
                    width: `${actualPct}%`,
                    backgroundColor: exceedsCap
                      ? theme.colors.danger
                      : actualDistance >= plannedDistance && plannedDistance > 0
                        ? theme.colors.emerald
                        : theme.colors.heroAccent,
                  },
                ]}
              />
            </View>
            {capPct !== null && (
              <View
                pointerEvents="none"
                style={[
                  styles.slimCapTick,
                  {
                    left: `${Math.min(99, Math.max(2, capPct))}%`,
                    backgroundColor: exceedsCap ? theme.colors.danger : theme.colors.textSecondary,
                  },
                ]}
              />
            )}
          </View>
        </View>

        {/* Right 5/12: Two crisp stacked white bento tiles */}
        <View style={styles.ekidenRightCol}>
          {/* Top Tile: VDOT / T-Pace */}
          <View style={[styles.ekidenSmallTile, theme.surface.cardStyle]}>
            <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
              VDOT · T-PACE
            </Text>
            <View style={styles.ekidenTileValGroup}>
              <Text
                style={[
                  styles.ekidenTileBigVal,
                  {
                    fontFamily: theme.surface.numericFontFamily,
                    color: theme.colors.textPrimary,
                  },
                ]}
              >
                {vdotStr}
              </Text>
              <Text
                numberOfLines={1}
                style={[
                  theme.typography.monoStrong,
                  { color: theme.colors.emerald, fontSize: 12 },
                ]}
              >
                {tPaceStr}
              </Text>
            </View>
          </View>

          {/* Bottom Tile: Weekly TSS */}
          <View style={[styles.ekidenSmallTile, theme.surface.cardStyle]}>
            <Text style={[theme.typography.label, { color: theme.colors.textMuted }]}>
              {pl(locale, 'WEEKLY TSS', '本周负荷 TSS')}
            </Text>
            <View style={styles.ekidenTileValGroup}>
              <View style={styles.volumeNumberRow}>
                <Text
                  style={[
                    styles.ekidenTileBigVal,
                    {
                      fontFamily: theme.surface.numericFontFamily,
                      color: theme.colors.textPrimary,
                    },
                  ]}
                >
                  {actualTss}
                </Text>
                <Text style={[theme.typography.mono, { color: theme.colors.textMuted, fontSize: 11 }]}>
                  /{plannedTssRounded}
                </Text>
              </View>
              <Text
                numberOfLines={1}
                style={[
                  theme.typography.micro,
                  { color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] },
                ]}
              >
                {sessionsRatioStr} {pl(locale, 'runs', '次课表')}
              </Text>
            </View>
          </View>
        </View>
      </View>
    </View>
  );

  // =========================================================================
  // 2. VOLT — Borderless #141417 OLED + SVG Progress Ring + Italic Kinetics
  // =========================================================================
  const renderVoltHero = () => {
    const ringSize = 96;
    const strokeWidth = 9;
    const half = ringSize / 2;
    const radius = half - strokeWidth / 2 - 1;
    const circumference = 2 * Math.PI * radius;
    const dashOffset = circumference * (1 - completionRatio);

    return (
      <View style={[styles.voltCard, theme.surface.heroCardStyle]}>
        {/* Top Plan + Phase Meta */}
        <View style={styles.voltTopRow}>
          <Text
            numberOfLines={1}
            style={[theme.typography.h3, { color: theme.colors.heroText, flex: 1 }]}
          >
            {plan.meta.title}
          </Text>
          <View style={styles.voltPhaseBadge}>
            <Text
              style={[
                theme.typography.micro,
                { color: theme.colors.heroAccent, letterSpacing: 0.7 },
              ]}
            >
              W{selectedWeek.weekNumber} · {activePhaseLabel.toUpperCase()}
            </Text>
          </View>
        </View>

        {/* SVG Circular Volume Ring + Italic Kinetic Volume Readout */}
        <View style={styles.voltCenterRow}>
          <View style={{ width: ringSize, height: ringSize, position: 'relative' }}>
            <Svg width={ringSize} height={ringSize} viewBox={`0 0 ${ringSize} ${ringSize}`}>
              <Circle
                cx={half}
                cy={half}
                r={radius}
                stroke="rgba(255, 255, 255, 0.09)"
                strokeWidth={strokeWidth}
                fill="none"
              />
              <G transform={`rotate(-90 ${half} ${half})`}>
                <Circle
                  cx={half}
                  cy={half}
                  r={radius}
                  stroke={exceedsCap ? theme.colors.danger : theme.colors.heroAccent}
                  strokeWidth={strokeWidth}
                  strokeDasharray={`${circumference} ${circumference}`}
                  strokeDashoffset={dashOffset}
                  strokeLinecap="round"
                  fill="none"
                />
              </G>
            </Svg>
            <View style={styles.voltRingCenter} pointerEvents="none">
              <Text
                style={[
                  styles.voltRingPct,
                  { color: exceedsCap ? theme.colors.danger : theme.colors.heroAccent },
                ]}
              >
                {volumePctInt}%
              </Text>
              <Text style={[theme.typography.micro, { color: theme.colors.heroSubtext, fontSize: 9 }]}>
                {pl(locale, 'VOL', '跑量')}
              </Text>
            </View>
          </View>

          <View style={styles.voltRightMetrics}>
            <Text style={[theme.typography.label, { color: theme.colors.heroSubtext }]}>
              {weekDateRangeStr}
            </Text>

            <View style={styles.volumeNumberRow}>
              <Text
                style={[
                  styles.voltBigNum,
                  { color: exceedsCap ? theme.colors.danger : theme.colors.heroText },
                ]}
              >
                {actualDistValue}
              </Text>
              <Text style={[styles.voltTargetNum, { color: theme.colors.heroSubtext }]}>
                / {plannedDistFormatted}
              </Text>
            </View>

            {exceedsCap ? (
              <Text style={[theme.typography.micro, { color: theme.colors.danger }]}>
                {t('plan.capExceeded')}
              </Text>
            ) : goalRace && (goalRace.name || raceCountdownShort) ? (
              <View style={styles.voltRaceLine}>
                <Ionicons name="trophy" size={11} color={theme.colors.heroAccent} />
                <Text
                  numberOfLines={1}
                  style={[theme.typography.caption, { color: theme.colors.heroSubtext, flex: 1 }]}
                >
                  {goalRace.name ?? t('plan.goalRace')}
                  {raceCountdownShort ? ` · ${raceCountdownShort}` : ''}
                </Text>
              </View>
            ) : maxCap !== undefined ? (
              <Text style={[theme.typography.micro, { color: theme.colors.heroSubtext }]}>
                {t('plan.weeklyCap', { cap: formatCompactDistance(maxCap, unitSystem) })}
              </Text>
            ) : null}
          </View>
        </View>

        {/* Clean Bottom Telemetry Divider Row */}
        <View style={styles.voltDividerRow}>
          <View style={styles.voltTelCol}>
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>VDOT</Text>
            <Text style={[styles.voltTelVal, { color: theme.colors.heroAccent }]}>
              {vdotStr}
            </Text>
          </View>
          <View style={styles.voltTelCol}>
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>T-PACE</Text>
            <Text style={[styles.voltTelVal, { color: theme.colors.heroText }]}>
              {tPaceStr}
            </Text>
          </View>
          <View style={[styles.voltTelCol, { alignItems: 'flex-end' }]}>
            <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
              {t('common.tss')} · {sessionsRatioStr}
            </Text>
            <Text style={[styles.voltTelVal, { color: theme.colors.heroText }]}>
              {actualTss}
              <Text style={{ color: theme.colors.heroSubtext, fontSize: 13 }}>
                /{plannedTssRounded}
              </Text>
            </Text>
          </View>
        </View>
      </View>
    );
  };

  // =========================================================================
  // 3. CHRONO — Recessed Dark LCD Bezel (#181A1C) + 16-Segment LED Bar
  // =========================================================================
  const renderChronoHero = () => {
    const litSegments =
      actualDistance <= 0
        ? 0
        : Math.max(1, Math.min(CHRONO_SEGMENTS, Math.round(completionRatio * CHRONO_SEGMENTS)));
    const weekPadded = String(selectedWeek.weekNumber).padStart(2, '0');

    return (
      <View style={[styles.chronoCard, theme.surface.heroCardStyle]}>
        {/* Hardware LCD Top Readout Bar */}
        <View style={styles.chronoTopBar}>
          <View style={styles.chronoLedStatusRow}>
            <View
              style={[
                styles.chronoStatusLed,
                { backgroundColor: exceedsCap ? '#FF4F00' : '#008F7A' },
              ]}
            />
            <Text style={[theme.typography.monoStrong, { color: '#9EA3AB', fontSize: 11 }]}>
              WK{weekPadded} // {activePhaseLabel.toUpperCase()}
            </Text>
          </View>

          <Text style={[theme.typography.monoStrong, { color: '#FF4F00', fontSize: 11 }]}>
            {daysToRace !== null && daysToRace >= 0
              ? `T-${daysToRace}D`
              : weekDateRangeStr}
          </Text>
        </View>

        {/* Plan Title & Goal */}
        <View style={styles.chronoTitleBlock}>
          <Text
            numberOfLines={1}
            style={[theme.typography.h3, { color: theme.colors.heroText }]}
          >
            {plan.meta.title}
          </Text>
          {goalRace && (goalRace.name || goalRace.targetTimeSec) && (
            <Text
              numberOfLines={1}
              style={[theme.typography.mono, { color: theme.colors.heroSubtext, fontSize: 11 }]}
            >
              {goalRace.name ?? t('plan.goalRace')}
              {goalRace.targetTimeSec !== undefined
                ? ` · ${formatDuration(goalRace.targetTimeSec)}`
                : ''}
            </Text>
          )}
        </View>

        {/* Primary Monospace Volume Telemetry */}
        <View style={styles.chronoMainRow}>
          <View style={styles.volumeNumberRow}>
            <Text
              style={[
                styles.chronoBigNum,
                {
                  fontFamily: theme.surface.numericFontFamily,
                  color: exceedsCap ? '#FF4F00' : theme.colors.heroText,
                },
              ]}
            >
              {actualDistValue}
            </Text>
            <Text style={[theme.typography.mono, { color: theme.colors.heroSubtext, fontSize: 13 }]}>
              / {plannedDistFormatted}
            </Text>
          </View>

          <View style={styles.chronoRightPct}>
            <Text
              style={[
                theme.typography.monoStrong,
                { color: exceedsCap ? '#FF4F00' : '#008F7A', fontSize: 14 },
              ]}
            >
              {volumePctInt}%
            </Text>
            {maxCap !== undefined && (
              <Text style={[theme.typography.mono, { color: '#9EA3AB', fontSize: 10 }]}>
                CAP {formatCompactDistance(maxCap, unitSystem)}
              </Text>
            )}
          </View>
        </View>

        {/* 16-Segment Hardware LED Progress Bar (#008F7A / #FF4F00) */}
        <View style={styles.chronoLedTrough}>
          {Array.from({ length: CHRONO_SEGMENTS }).map((_, idx) => {
            const isLit = idx < litSegments;
            const isPeakZone = idx >= 12;
            const segColor = !isLit
              ? '#24282E'
              : exceedsCap && idx >= 10
                ? '#FF4F00'
                : isPeakZone
                  ? '#FF4F00'
                  : '#008F7A';
            return (
              <View
                key={idx}
                style={[styles.chronoLedSegment, { backgroundColor: segColor }]}
              />
            );
          })}
        </View>

        {/* Monospace Bottom Telemetry Strip */}
        <View style={styles.chronoFooterRow}>
          <Text style={[theme.typography.monoStrong, { color: '#008F7A', fontSize: 11 }]}>
            VDOT {vdotStr}
          </Text>
          <Text style={[theme.typography.mono, { color: '#F2F4EF', fontSize: 11 }]}>
            T {tPaceStr}
          </Text>
          <Text style={[theme.typography.monoStrong, { color: '#FF4F00', fontSize: 11 }]}>
            TSS {actualTss}/{plannedTssRounded}
          </Text>
          <Text style={[theme.typography.mono, { color: '#9EA3AB', fontSize: 11 }]}>
            {sessionsRatioStr}
          </Text>
        </View>
      </View>
    );
  };

  // =========================================================================
  // 4. ZINE — Newsprint Card (2px #0D0D0D + Shadow) + #FFE600 Stamp + #FF3B1D Bar
  // =========================================================================
  const renderZineHero = () => (
    <View style={[styles.zineCard, theme.surface.heroCardStyle]}>
      {/* Highlighter Phase Stamp & Masthead */}
      <View style={styles.zineTopRow}>
        <View style={styles.zinePhaseStamp}>
          <Text style={[theme.typography.monoStrong, { color: '#0D0D0D', fontSize: 11 }]}>
            W{selectedWeek.weekNumber} · {activePhaseLabel.toUpperCase()}
          </Text>
        </View>

        <Text style={[theme.typography.monoStrong, { color: '#0D0D0D', fontSize: 11 }]}>
          {raceCountdownShort ? raceCountdownShort.toUpperCase() : weekDateRangeStr}
        </Text>
      </View>

      {/* Editorial Title */}
      <View style={styles.zineTitleBlock}>
        <Text
          numberOfLines={2}
          style={[
            theme.typography.h2,
            { color: '#0D0D0D', fontWeight: '900', letterSpacing: -0.4 },
          ]}
        >
          {plan.meta.title}
        </Text>
        {goalRace && (goalRace.name || goalRace.targetTimeSec) && (
          <View style={styles.zineRaceRow}>
            <Ionicons name="trophy-sharp" size={12} color="#FF3B1D" />
            <Text
              numberOfLines={1}
              style={[theme.typography.mono, { color: '#4E4D47', fontSize: 11, flex: 1 }]}
            >
              {goalRace.name ?? t('plan.goalRace')}
              {goalRace.targetTimeSec !== undefined
                ? ` · ${formatDuration(goalRace.targetTimeSec)}`
                : ''}
            </Text>
          </View>
        )}
      </View>

      {/* Hard Ink Rule */}
      <View style={styles.zineRule} />

      {/* Bold Monospace Volume + VDOT/TSS */}
      <View style={styles.zineMetricsRow}>
        <View style={styles.volumeNumberRow}>
          <Text
            style={[
              styles.zineBigNum,
              {
                fontFamily: theme.surface.numericFontFamily,
                color: exceedsCap ? '#E11D48' : '#0D0D0D',
              },
            ]}
          >
            {actualDistValue}
          </Text>
          <Text style={[theme.typography.monoStrong, { color: '#4E4D47', fontSize: 13 }]}>
            / {plannedDistFormatted}
          </Text>
        </View>

        <View style={styles.zineRightStats}>
          <Text style={[theme.typography.monoStrong, { color: '#0D0D0D', fontSize: 11 }]}>
            VDOT {vdotStr} · {tPaceStr}
          </Text>
          <Text style={[theme.typography.mono, { color: '#4E4D47', fontSize: 11 }]}>
            TSS {actualTss}/{plannedTssRounded} · {sessionsRatioStr}
          </Text>
        </View>
      </View>

      {/* Hard-Framed #FF3B1D Progress Bar */}
      <View style={styles.zineBarWrap}>
        <View style={styles.zineBarTrack}>
          <View
            style={[
              styles.zineBarFill,
              {
                width: `${actualPct}%`,
                borderRightWidth: actualPct > 0 && actualPct < 100 ? 2 : 0,
              },
            ]}
          />
          {capPct !== null && (
            <View
              pointerEvents="none"
              style={[
                styles.zineCapMark,
                { left: `${Math.min(98, Math.max(2, capPct))}%` },
              ]}
            />
          )}
        </View>

        <View style={styles.zineBarFooter}>
          <Text style={[theme.typography.monoStrong, { color: '#0D0D0D', fontSize: 10 }]}>
            {volumePctInt}% {pl(locale, 'LOGGED', '已完成')} · {weekDateRangeStr}
          </Text>
          {exceedsCap ? (
            <Text style={[theme.typography.monoStrong, { color: '#FF3B1D', fontSize: 10 }]}>
              {t('plan.capExceeded').toUpperCase()}
            </Text>
          ) : maxCap !== undefined ? (
            <Text style={[theme.typography.mono, { color: '#4E4D47', fontSize: 10 }]}>
              {t('plan.weeklyCap', { cap: formatCompactDistance(maxCap, unitSystem) })}
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  );

  // =========================================================================
  // 5. HERITAGE — Forest Racing Green (#123B2A) Club Card + NO. 0495 Bib + Gold
  // =========================================================================
  const renderHeritageHero = () => (
    <View style={[styles.heritageCard, theme.surface.heroCardStyle]}>
      {/* Club Bib Top Row */}
      <View style={styles.heritageTopRow}>
        <View style={styles.heritageBibGroup}>
          <View style={styles.heritageBibTag}>
            <Text style={[theme.typography.monoStrong, { color: '#E3BD6B', fontSize: 10, letterSpacing: 1.2 }]}>
              NO. 0495
            </Text>
          </View>
          <Text style={[theme.typography.label, { color: 'rgba(247, 243, 234, 0.80)' }]}>
            W{selectedWeek.weekNumber} · {activePhaseLabel.toUpperCase()}
          </Text>
        </View>

        <Text style={[theme.typography.micro, { color: 'rgba(247, 243, 234, 0.72)' }]}>
          {weekDateRangeStr}
        </Text>
      </View>

      {/* Georgia Serif Plan Title + Race Subtitle */}
      <View style={styles.heritageTitleBlock}>
        <Text
          style={[
            theme.typography.h2,
            {
              color: theme.colors.heroText,
              fontSize: 20,
              lineHeight: 26,
            },
          ]}
        >
          {plan.meta.title}
        </Text>

        {goalRace && (goalRace.name || raceCountdownShort) && (
          <View style={styles.heritageRaceRow}>
            <Ionicons name="trophy-outline" size={12} color="#E3BD6B" />
            <Text
              numberOfLines={1}
              style={[theme.typography.caption, { color: 'rgba(247, 243, 234, 0.76)', flex: 1 }]}
            >
              {goalRace.name ?? t('plan.goalRace')}
              {goalRace.targetTimeSec !== undefined
                ? ` · ${formatDuration(goalRace.targetTimeSec)}`
                : ''}
              {raceCountdownShort ? ` · ${raceCountdownShort}` : ''}
            </Text>
          </View>
        )}
      </View>

      {/* Volume Readout & Warm Gold (#E3BD6B) Progress Bar */}
      <View style={styles.heritageVolumeSection}>
        <View style={styles.heritageVolumeRow}>
          <View style={styles.volumeNumberRow}>
            <Text style={[styles.heritageBigNum, { color: theme.colors.heroText }]}>
              {actualDistValue}
            </Text>
            <Text style={[theme.typography.mono, { color: theme.colors.heroSubtext, fontSize: 13 }]}>
              / {plannedDistFormatted}
            </Text>
          </View>
          <Text style={[theme.typography.monoStrong, { color: '#E3BD6B', fontSize: 13 }]}>
            {exceedsCap ? t('plan.capExceeded') : `${volumePctInt}%`}
          </Text>
        </View>

        <View style={styles.slimTrackWrap}>
          <View style={styles.heritageTrack}>
            <View
              style={[
                styles.slimSolidFill,
                {
                  width: `${actualPct}%`,
                  backgroundColor: exceedsCap ? '#F87171' : '#E3BD6B',
                },
              ]}
            />
          </View>
          {capPct !== null && (
            <View
              pointerEvents="none"
              style={[
                styles.slimCapTick,
                {
                  left: `${Math.min(99, Math.max(2, capPct))}%`,
                  backgroundColor: 'rgba(247, 243, 234, 0.75)',
                },
              ]}
            />
          )}
        </View>
      </View>

      {/* Warm Gold Telemetry Footer Row */}
      <View style={styles.heritageFooterRow}>
        <View style={styles.heritageTelCol}>
          <Text style={[theme.typography.micro, { color: theme.colors.heroSubtext }]}>VDOT</Text>
          <Text style={[theme.typography.monoStrong, { color: '#E3BD6B', fontSize: 14 }]}>
            {vdotStr}
          </Text>
        </View>
        <View style={styles.heritageTelCol}>
          <Text style={[theme.typography.micro, { color: theme.colors.heroSubtext }]}>T-PACE</Text>
          <Text style={[theme.typography.monoStrong, { color: theme.colors.heroText, fontSize: 14 }]}>
            {tPaceStr}
          </Text>
        </View>
        <View style={[styles.heritageTelCol, { alignItems: 'flex-end' }]}>
          <Text style={[theme.typography.micro, { color: theme.colors.heroSubtext }]}>
            {t('common.tss')} · {sessionsRatioStr}
          </Text>
          <Text style={[theme.typography.monoStrong, { color: '#E3BD6B', fontSize: 14 }]}>
            {actualTss}
            <Text style={{ color: theme.colors.heroSubtext, fontSize: 12 }}>
              /{plannedTssRounded}
            </Text>
          </Text>
        </View>
      </View>
    </View>
  );

  // =========================================================================
  // 6. DEFAULT EDITORIAL HERO (Swiss 01, Aero 04, Alpine 05, Nordic 07, Titanium 09)
  // =========================================================================
  const renderEditorialHero = () => (
    <View style={[styles.editorialCard, theme.surface.heroCardStyle]}>
      {/* Top Row: Phase Pill + Date / Countdown */}
      <View style={styles.editorialTopRow}>
        <View
          style={[
            styles.editorialPhaseBadge,
            {
              backgroundColor: theme.colors.accentSoft,
              borderRadius: theme.surface.pillRadius,
            },
          ]}
        >
          <View
            style={[
              styles.editorialPhaseDot,
              { backgroundColor: theme.colors.heroAccent },
            ]}
          />
          <Text
            style={[
              theme.typography.label,
              { color: theme.colors.heroAccent, letterSpacing: 0.9 },
            ]}
          >
            W{selectedWeek.weekNumber} · {activePhaseLabel.toUpperCase()}
          </Text>
        </View>

        <Text style={[theme.typography.micro, { color: theme.colors.heroSubtext }]}>
          {weekDateRangeStr}
        </Text>
      </View>

      {/* Plan Title + Goal Race */}
      <View style={styles.editorialTitleBlock}>
        <Text
          numberOfLines={2}
          style={[theme.typography.h2, { color: theme.colors.heroText }]}
        >
          {plan.meta.title}
        </Text>

        {goalRace && (goalRace.name || raceCountdownShort) && (
          <View style={styles.editorialRaceRow}>
            <Ionicons name="trophy-outline" size={12} color={theme.colors.heroAccent} />
            <Text
              numberOfLines={1}
              style={[
                theme.typography.caption,
                { color: theme.colors.heroSubtext, flex: 1 },
              ]}
            >
              {goalRace.name ?? t('plan.goalRace')}
              {goalRace.targetTimeSec !== undefined
                ? ` · ${formatDuration(goalRace.targetTimeSec)}`
                : ''}
              {raceCountdownShort ? ` · ${raceCountdownShort}` : ''}
            </Text>
          </View>
        )}
      </View>

      {/* Volume Readout + Slim Progress Bar */}
      <View style={styles.editorialVolumeSection}>
        <View style={styles.editorialVolumeRow}>
          <View style={styles.volumeNumberRow}>
            <Text
              style={[
                styles.editorialBigNum,
                {
                  fontFamily: theme.surface.numericFontFamily,
                  color: exceedsCap ? theme.colors.danger : theme.colors.heroText,
                },
              ]}
            >
              {actualDistValue}
            </Text>
            <Text
              style={[
                theme.typography.mono,
                { color: theme.colors.heroSubtext, fontSize: 13 },
              ]}
            >
              / {plannedDistFormatted}
            </Text>
          </View>

          <Text
            style={[
              theme.typography.monoStrong,
              {
                color: exceedsCap ? theme.colors.danger : theme.colors.heroAccent,
                fontSize: 13,
              },
            ]}
          >
            {exceedsCap ? t('plan.capExceeded') : `${volumePctInt}%`}
          </Text>
        </View>

        <View style={styles.slimTrackWrap}>
          <View
            style={[
              styles.slimTrack,
              { backgroundColor: theme.colors.heroSurface },
            ]}
          >
            <View
              style={[
                styles.slimSolidFill,
                {
                  width: `${actualPct}%`,
                  backgroundColor: exceedsCap
                    ? theme.colors.danger
                    : actualDistance >= plannedDistance && plannedDistance > 0
                      ? theme.colors.emerald
                      : theme.colors.heroAccent,
                },
              ]}
            />
          </View>
          {capPct !== null && (
            <View
              pointerEvents="none"
              style={[
                styles.slimCapTick,
                {
                  left: `${Math.min(99, Math.max(2, capPct))}%`,
                  backgroundColor: exceedsCap
                    ? theme.colors.danger
                    : theme.colors.heroSubtext,
                },
              ]}
            />
          )}
        </View>
      </View>

      {/* Hairline Bottom Telemetry Row */}
      <View
        style={[
          styles.editorialFooterRow,
          { borderTopColor: theme.colors.border },
        ]}
      >
        <View style={styles.editorialTelCol}>
          <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>VDOT</Text>
          <Text
            style={[
              theme.typography.monoStrong,
              { color: theme.colors.heroAccent, fontSize: 14 },
            ]}
          >
            {vdotStr}
          </Text>
        </View>
        <View style={styles.editorialTelCol}>
          <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>T-PACE</Text>
          <Text
            style={[
              theme.typography.monoStrong,
              { color: theme.colors.heroText, fontSize: 14 },
            ]}
          >
            {tPaceStr}
          </Text>
        </View>
        <View style={[styles.editorialTelCol, { alignItems: 'flex-end' }]}>
          <Text style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
            {t('common.tss')} · {sessionsRatioStr}
          </Text>
          <Text
            style={[
              theme.typography.monoStrong,
              { color: theme.colors.heroText, fontSize: 14 },
            ]}
          >
            {actualTss}
            <Text style={{ color: theme.colors.heroSubtext, fontSize: 12 }}>
              /{plannedTssRounded}
            </Text>
          </Text>
        </View>
      </View>
    </View>
  );

  const renderSkinHero = () => {
    switch (theme.skinId) {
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

  const weekPillRadius = theme.surface.buttonRadius;

  return (
    <View style={styles.root}>
      {/* Optional Multi-Plan Switcher (borderless compact pills) */}
      {plans.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.planSwitcherRow}
        >
          {plans.map((p) => {
            const isCurrent = p.id === activePlan.id;
            return (
              <Pressable
                key={p.id}
                onPress={() => onSelectPlan(p.id)}
                style={[
                  styles.planSwitchChip,
                  !isCurrent && theme.surface.subtleWellStyle,
                  {
                    borderRadius: theme.surface.pillRadius,
                    backgroundColor: isCurrent
                      ? theme.colors.accent
                      : theme.colors.surfaceMuted,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    theme.typography.captionStrong,
                    {
                      color: isCurrent
                        ? theme.colors.accentText
                        : theme.colors.textSecondary,
                      maxWidth: 180,
                    },
                  ]}
                >
                  {p.plan.meta.title}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {/* Skin-Distinct Hero Module */}
      {renderSkinHero()}

      {/* Compact Phase & Week Switcher (Zero Outer Border Clutter) */}
      <View style={styles.selectorWrap}>
        {/* Minimal Phase Strip */}
        {plan.phases.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.phaseRow}
          >
            {plan.phases.map((phase) => {
              const token = theme.colors.phases[phase.type];
              const isSelected = activePhase?.id === phase.id;
              return (
                <Pressable
                  key={phase.id}
                  onPress={() => handlePhaseTap(phase)}
                  style={({ pressed }) => [
                    styles.phaseChip,
                    {
                      borderRadius: theme.surface.pillRadius,
                      backgroundColor: isSelected
                        ? theme.skinId === 'zine'
                          ? '#FFE600'
                          : theme.colors.surface
                        : 'transparent',
                      opacity: pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.phaseDot,
                      {
                        backgroundColor: token.solid,
                        opacity: isSelected ? 1 : 0.45,
                      },
                    ]}
                  />
                  <Text
                    style={[
                      isSelected ? theme.typography.captionStrong : theme.typography.caption,
                      {
                        color: isSelected
                          ? theme.colors.textPrimary
                          : theme.colors.textSecondary,
                      },
                    ]}
                  >
                    {getPhaseTypeLabel(phase.type, t)}
                  </Text>
                  <Text
                    style={[
                      theme.typography.micro,
                      {
                        color: isSelected
                          ? theme.colors.textSecondary
                          : theme.colors.textMuted,
                      },
                    ]}
                  >
                    {phase.startWeek === phase.endWeek
                      ? `W${phase.startWeek}`
                      : `W${phase.startWeek}–${phase.endWeek}`}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        {/* Compact Week Pill Selector (W1..W4) */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.weekRow}
        >
          {plan.weeks.map((week) => {
            const isSelected = week.weekNumber === selectedWeekNumber;
            const phase = phaseById.get(week.phaseId);
            const phaseColor = phase
              ? theme.colors.phases[phase.type]
              : theme.colors.phases.base;
            const range = getWeekDateRange(plan.meta.startDate, week);
            const isCurrentWeek = todayIso >= range.startIso && todayIso <= range.endIso;
            const runWorkouts = week.workouts.filter((w) => w.type !== 'rest');
            const allDone =
              runWorkouts.length > 0 &&
              runWorkouts.every(
                (w) => w.status === 'completed' || Boolean(w.linkedActivityId),
              );

            return (
              <Pressable
                key={week.weekNumber}
                onPress={() => onSelectWeek(week.weekNumber)}
                style={({ pressed }) => [
                  styles.weekPill,
                  {
                    borderRadius: weekPillRadius,
                    backgroundColor: isSelected
                      ? theme.colors.accent
                      : theme.colors.surfaceMuted,
                    opacity: pressed ? 0.82 : 1,
                  },
                ]}
              >
                <View style={styles.weekPillTop}>
                  {!isSelected && (
                    <View
                      style={[
                        styles.weekPhaseDot,
                        { backgroundColor: phaseColor.solid },
                      ]}
                    />
                  )}
                  <Text
                    style={[
                      theme.typography.monoStrong,
                      {
                        color: isSelected
                          ? theme.colors.accentText
                          : theme.colors.textPrimary,
                        fontSize: 12,
                      },
                    ]}
                  >
                    W{week.weekNumber}
                  </Text>
                  {allDone ? (
                    <Ionicons
                      name="checkmark-circle"
                      size={11}
                      color={isSelected ? theme.colors.accentText : theme.colors.emerald}
                    />
                  ) : isCurrentWeek ? (
                    <View
                      style={[
                        styles.nowDot,
                        {
                          backgroundColor: isSelected
                            ? theme.colors.accentText
                            : theme.colors.accent,
                        },
                      ]}
                    />
                  ) : null}
                </View>

                <Text
                  style={[
                    theme.typography.micro,
                    {
                      color: isSelected
                        ? theme.colors.accentText
                        : theme.colors.textMuted,
                      opacity: isSelected ? 0.85 : 1,
                      fontVariant: ['tabular-nums'],
                    },
                  ]}
                >
                  {week.targetDistanceMeters
                    ? formatCompactDistance(week.targetDistanceMeters, unitSystem)
                    : `${runWorkouts.length}d`}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Quiet Coach Weekly Note (if present) */}
        {selectedWeek.notes ? (
          <View style={styles.weekNoteLine}>
            <Ionicons
              name="chatbox-ellipses-outline"
              size={12}
              color={theme.colors.textMuted}
              style={{ marginTop: 2 }}
            />
            <Text
              numberOfLines={2}
              style={[
                theme.typography.caption,
                { color: theme.colors.textSecondary, flex: 1 },
              ]}
            >
              {selectedWeek.notes}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 10,
  },
  planSwitcherRow: {
    flexDirection: 'row',
    gap: 6,
  },
  planSwitchChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  volumeNumberRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
    flexWrap: 'wrap',
  },

  // --- EKIDEN ---
  ekidenWrap: {
    gap: 8,
  },
  ekidenTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 2,
  },
  ekidenRaceInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  ekidenBentoRow: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'stretch',
  },
  ekidenLeftTile: {
    flex: 7,
    padding: 14,
    justifyContent: 'space-between',
    gap: 12,
  },
  ekidenPhaseHead: {
    gap: 3,
  },
  ekidenCrimsonBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  ekidenCrimsonBar: {
    width: 3.5,
    height: 14,
    borderRadius: 2,
  },
  ekidenVolumeBlock: {
    gap: 4,
  },
  ekidenBigNum: {
    fontSize: 34,
    lineHeight: 38,
    fontWeight: '800',
    letterSpacing: -1.2,
    fontVariant: ['tabular-nums'],
  },
  ekidenSubMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    flexWrap: 'wrap',
  },
  ekidenRightCol: {
    flex: 5,
    gap: 10,
    justifyContent: 'space-between',
  },
  ekidenSmallTile: {
    flex: 1,
    padding: 12,
    justifyContent: 'space-between',
    gap: 6,
  },
  ekidenTileValGroup: {
    gap: 2,
  },
  ekidenTileBigVal: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: '800',
    letterSpacing: -0.6,
    fontVariant: ['tabular-nums'],
  },
  slimTrackWrap: {
    position: 'relative',
    height: 10,
    justifyContent: 'center',
  },
  slimTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    position: 'relative',
  },
  slimGhostFill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: 3,
  },
  slimSolidFill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: 3,
  },
  slimCapTick: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    borderRadius: 1,
  },

  // --- VOLT ---
  voltCard: {
    padding: 16,
    gap: 14,
  },
  voltTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  voltPhaseBadge: {
    backgroundColor: 'rgba(204, 255, 0, 0.14)',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  voltCenterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  voltRingCenter: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voltRingPct: {
    fontSize: 21,
    lineHeight: 24,
    fontWeight: '900',
    fontStyle: 'italic',
    letterSpacing: -0.8,
    fontVariant: ['tabular-nums'],
  },
  voltRightMetrics: {
    flex: 1,
    gap: 4,
  },
  voltBigNum: {
    fontSize: 34,
    lineHeight: 38,
    fontWeight: '900',
    fontStyle: 'italic',
    letterSpacing: -1.3,
    fontVariant: ['tabular-nums'],
  },
  voltTargetNum: {
    fontSize: 14,
    fontWeight: '700',
    fontStyle: 'italic',
    fontVariant: ['tabular-nums'],
  },
  voltRaceLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  voltDividerRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255, 255, 255, 0.09)',
    paddingTop: 12,
    gap: 8,
  },
  voltTelCol: {
    flex: 1,
    gap: 2,
  },
  voltTelVal: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '800',
    fontStyle: 'italic',
    fontVariant: ['tabular-nums'],
  },

  // --- CHRONO ---
  chronoCard: {
    padding: 14,
    gap: 10,
  },
  chronoTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  chronoLedStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chronoStatusLed: {
    width: 7,
    height: 7,
    borderRadius: 1.5,
  },
  chronoTitleBlock: {
    gap: 2,
  },
  chronoMainRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 10,
  },
  chronoBigNum: {
    fontSize: 30,
    lineHeight: 34,
    fontWeight: '800',
    letterSpacing: -1.0,
    fontVariant: ['tabular-nums'],
  },
  chronoRightPct: {
    alignItems: 'flex-end',
    gap: 1,
  },
  chronoLedTrough: {
    flexDirection: 'row',
    gap: 3,
    backgroundColor: '#0E1012',
    borderWidth: 1,
    borderColor: '#262A30',
    borderRadius: 4,
    padding: 4,
  },
  chronoLedSegment: {
    flex: 1,
    height: 11,
    borderRadius: 1.5,
  },
  chronoFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#2C3036',
    paddingTop: 9,
    gap: 8,
    flexWrap: 'wrap',
  },

  // --- ZINE ---
  zineCard: {
    padding: 14,
    gap: 10,
  },
  zineTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  zinePhaseStamp: {
    backgroundColor: '#FFE600',
    borderWidth: 1.5,
    borderColor: '#0D0D0D',
    borderRadius: 2,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  zineTitleBlock: {
    gap: 4,
  },
  zineRaceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  zineRule: {
    height: 1.5,
    backgroundColor: '#0D0D0D',
  },
  zineMetricsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  zineBigNum: {
    fontSize: 32,
    lineHeight: 36,
    fontWeight: '900',
    letterSpacing: -1.1,
    fontVariant: ['tabular-nums'],
  },
  zineRightStats: {
    alignItems: 'flex-end',
    gap: 2,
  },
  zineBarWrap: {
    gap: 5,
  },
  zineBarTrack: {
    height: 14,
    backgroundColor: '#FAF7F0',
    borderWidth: 2,
    borderColor: '#0D0D0D',
    borderRadius: 2,
    overflow: 'hidden',
    position: 'relative',
  },
  zineBarFill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#FF3B1D',
    borderRightColor: '#0D0D0D',
  },
  zineCapMark: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: '#0D0D0D',
  },
  zineBarFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },

  // --- HERITAGE ---
  heritageCard: {
    padding: 16,
    gap: 12,
  },
  heritageTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  heritageBibGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  heritageBibTag: {
    backgroundColor: 'rgba(247, 243, 234, 0.12)',
    borderRadius: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  heritageTitleBlock: {
    gap: 4,
  },
  heritageRaceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  heritageVolumeSection: {
    gap: 6,
  },
  heritageVolumeRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 8,
  },
  heritageBigNum: {
    fontSize: 29,
    lineHeight: 33,
    fontWeight: '800',
    letterSpacing: -0.9,
    fontVariant: ['tabular-nums'],
  },
  heritageTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(247, 243, 234, 0.16)',
    overflow: 'hidden',
    position: 'relative',
  },
  heritageFooterRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(247, 243, 234, 0.18)',
    paddingTop: 11,
    gap: 8,
  },
  heritageTelCol: {
    flex: 1,
    gap: 2,
  },

  // --- EDITORIAL FALLBACK (Swiss / Aero / Alpine / Nordic / Titanium) ---
  editorialCard: {
    padding: 16,
    gap: 12,
  },
  editorialTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  editorialPhaseBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  editorialPhaseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  editorialTitleBlock: {
    gap: 4,
  },
  editorialRaceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  editorialVolumeSection: {
    gap: 6,
  },
  editorialVolumeRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 8,
  },
  editorialBigNum: {
    fontSize: 30,
    lineHeight: 34,
    fontWeight: '800',
    letterSpacing: -1.0,
    fontVariant: ['tabular-nums'],
  },
  editorialFooterRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 11,
    gap: 8,
  },
  editorialTelCol: {
    flex: 1,
    gap: 2,
  },

  // --- COMPACT PHASE & WEEK SWITCHER ---
  selectorWrap: {
    gap: 7,
  },
  phaseRow: {
    flexDirection: 'row',
    gap: 4,
    alignItems: 'center',
  },
  phaseChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  phaseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  weekRow: {
    flexDirection: 'row',
    gap: 6,
  },
  weekPill: {
    minWidth: 62,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignItems: 'center',
    gap: 1,
  },
  weekPillTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  weekPhaseDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  nowDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  weekNoteLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    paddingHorizontal: 2,
  },
});
