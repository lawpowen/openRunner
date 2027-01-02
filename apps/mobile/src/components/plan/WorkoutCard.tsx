import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type {
  ActivityRecord,
  AtomicStep,
  ExpandedWorkout,
  PaceZoneTable,
  PlannedWorkout,
  RepeatBlock,
  VariantChoice,
  WorkoutStatus,
  WorkoutStepNode,
} from '@openrunner/core';
import {
  formatDistance,
  formatDuration,
  formatPace,
  formatPaceRange,
} from '@openrunner/core';
import { useCoreApp, useTheme } from '../../store/AppContext';
import { RouteSvg } from '../stats/RouteSvg';
import { formatShortDate } from '../stats/statsHelpers';
import {
  formatStepDuration,
  getStepRoleLabel,
  getSurfaceLabel,
  getWeekdayLabel,
  getWorkoutTypeLabel,
  getZoneMidpointPace,
  pl,
  resolveAtomicStepPaceRange,
} from './planHelpers';
import { WorkoutStepBar } from './WorkoutStepBar';

export interface WorkoutCardProps {
  workout: PlannedWorkout;
  expanded: ExpandedWorkout;
  paceZones: PaceZoneTable | null;
  linkedActivity?: ActivityRecord | null;
  isToday: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onOpenDetails: () => void;
  onOpenLogModal: () => void;
  onStartWorkout: () => void;
  onToggleVariant: (choice: VariantChoice) => void;
  onUpdateStatus: (status: WorkoutStatus) => void;
  onViewActivity?: (activity: ActivityRecord) => void;
  onShareActivity?: (activity: ActivityRecord) => void;
}

export const WorkoutCard = React.memo(function WorkoutCard({
  workout,
  expanded,
  paceZones,
  linkedActivity,
  isToday,
  isExpanded,
  onToggleExpand,
  onOpenDetails,
  onOpenLogModal,
  onStartWorkout,
  onToggleVariant,
  onUpdateStatus,
  onViewActivity,
  onShareActivity,
}: WorkoutCardProps): React.ReactElement {
  const { unitSystem, locale, t } = useCoreApp();
  const { theme } = useTheme();
  const { colors, surface, skinId } = theme;
  const [cardViewMode, setCardViewMode] = useState(false);

  const status: WorkoutStatus = workout.status ?? 'planned';
  const isCompleted = status === 'completed';
  const isSkipped = status === 'skipped';
  const isRest = workout.type === 'rest';
  const isCrossTraining = workout.type === 'cross_training';

  const activeChoice: VariantChoice =
    workout.activeVariant === 'B' && workout.alternative ? 'B' : 'A';
  const activeVariantObj =
    activeChoice === 'B' && workout.alternative ? workout.alternative : workout.primary;

  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const isHeritage = skinId === 'heritage';
  const isEkiden = skinId === 'ekiden';
  const isAlpine = skinId === 'alpine';

  const numericFont = surface.numericFontFamily;

  const displayedTss = Math.round(
    expanded.estimatedTss > 0 ? expanded.estimatedTss : (workout.estimatedTss ?? 0),
  );

  // Build concise 1-line subtitle matching HTML preview: e.g. "11.0 km · I 3:52-3:59 /km"
  const primaryWorkStep =
    expanded.steps.find((s) => s.role === 'work' && s.resolvedPaceRangeSecPerKm) ??
    expanded.steps.find((s) => s.role === 'strides' && s.resolvedPaceRangeSecPerKm) ??
    expanded.steps.find((s) => s.resolvedPaceRangeSecPerKm);

  const primaryPaceZoneLabel =
    primaryWorkStep?.target?.paceZone && primaryWorkStep.target.paceZone !== 'FREE'
      ? primaryWorkStep.target.paceZone === 'RECOVERY'
        ? 'REC'
        : primaryWorkStep.target.paceZone
      : null;

  const primaryPaceText = primaryWorkStep?.resolvedPaceRangeSecPerKm
    ? formatPaceRange(primaryWorkStep.resolvedPaceRangeSecPerKm, unitSystem)
    : null;

  const surfaceLabel = getSurfaceLabel(activeVariantObj.surface, locale);

  const shoeLabel = activeVariantObj.recommendedShoe ?? workout.recommendedShoe;
  const rawSummary = (activeVariantObj.summary ?? '').trim();

  const collapsedMetrics = (() => {
    if (isRest) {
      return '';
    }
    if (isCrossTraining) {
      return expanded.totalEstimatedDurationSec > 0
        ? formatDuration(expanded.totalEstimatedDurationSec)
        : '';
    }
    const parts: string[] = [];
    if (expanded.totalEstimatedDistanceMeters > 0) {
      parts.push(formatDistance(expanded.totalEstimatedDistanceMeters, unitSystem, 1));
    } else if (expanded.totalEstimatedDurationSec > 0) {
      parts.push(formatDuration(expanded.totalEstimatedDurationSec));
    }
    if (primaryPaceText) {
      parts.push(primaryPaceZoneLabel ? `${primaryPaceZoneLabel} ${primaryPaceText}` : primaryPaceText);
    } else if (surfaceLabel) {
      parts.push(surfaceLabel);
    }
    return parts.join(' · ');
  })();

  const expandedDescription = isRest
    ? rawSummary || t('plan.restDayTip')
    : rawSummary.length > 0 && rawSummary !== expanded.title.trim()
      ? rawSummary
      : '';
  const hasExpandedMeta = Boolean(expandedDescription || (!isRest && shoeLabel));

  const hasExpandableBody = true;
  const showStepsChip = (!isRest && expanded.steps.length > 1) || isExpanded;
  const showStepBar =
    !isRest && (expanded.steps.length > 1 || (isExpanded && expanded.steps.length > 0));

  // Alpine left accent color: accent for today/intervals, warning for threshold/tempo, success for done
  const alpineBarColor = isToday
    ? colors.accent
    : workout.type === 'threshold' || workout.type === 'tempo'
      ? colors.warning
      : isCompleted
        ? colors.success
        : colors.accent;

  const microPrefix = isToday
    ? `${pl(locale, 'TODAY', '今日')} · ${getWorkoutTypeLabel(workout.type, t).toUpperCase()}`
    : `${getWeekdayLabel(workout.dayOfWeek, t).toUpperCase()} · ${getWorkoutTypeLabel(workout.type, t).toUpperCase()}`;

  const segOuterRadius = isZine || isChrono ? 6 : 10;
  const segInnerRadius = isZine || isChrono ? 4 : 8;
  const ctaRadius = isZine ? 4 : isChrono ? 6 : 12;

  const formatAtomicPaceCompact = (step: AtomicStep, includeUnit = false): string => {
    const range = resolveAtomicStepPaceRange(step, paceZones);
    if (!range) return '';
    return formatPaceRange(range, unitSystem, includeUnit);
  };

  const formatAtomicPaceSingle = (step: AtomicStep): string => {
    const range = resolveAtomicStepPaceRange(step, paceZones);
    if (!range) return '';
    return formatPace(getZoneMidpointPace(range), unitSystem, false);
  };

  const formatStepLeftLabel = (step: AtomicStep, stepNum?: number): string => {
    const roleLabel = getStepRoleLabel(step.role, t);
    const zone =
      step.target?.paceZone && step.target.paceZone !== 'FREE'
        ? step.target.paceZone === 'RECOVERY'
          ? 'REC'
          : step.target.paceZone
        : null;
    const prefix = stepNum !== undefined ? `${stepNum}. ` : '';
    if (step.role === 'warmup' || step.role === 'cooldown') {
      return zone
        ? `${prefix}${roleLabel} · ${pl(locale, zone, `${zone} 区间`)}`
        : `${prefix}${step.label ?? roleLabel}`;
    }
    return `${prefix}${step.label ?? roleLabel}`;
  };

  const describeRepeatRecovery = (block: RepeatBlock): { text: string; pace: string } | null => {
    const rec = block.steps.find(
      (n): n is AtomicStep => n.kind === 'step' && (n.role === 'recovery' || n.role === 'rest'),
    );
    if (!rec) return null;
    const dur = formatStepDuration(rec.duration, unitSystem, t);
    const pace = formatAtomicPaceCompact(rec, false);
    const rawLabel = rec.label ?? (rec.role === 'rest' ? 'Rest' : 'Jog Recovery');
    const normalizedDur = dur.replace(/\s+/g, '').toLowerCase();
    const labelAlreadyHasDur = rawLabel.replace(/\s+/g, '').toLowerCase().includes(normalizedDur);
    const desc =
      locale === 'zh-CN'
        ? `${dur} ${rec.role === 'rest' ? '休息' : '慢跑恢复'}`
        : labelAlreadyHasDur
          ? rawLabel
          : `${dur} ${rawLabel}`;
    return { text: desc, pace };
  };

  const describeRepeatWork = (block: RepeatBlock): {
    label: string;
    paceRange: string;
    paceWithUnit: string;
    zoneCode: string | null;
  } => {
    const work = block.steps.find(
      (n): n is AtomicStep => n.kind === 'step' && (n.role === 'work' || n.role === 'strides'),
    );
    if (!work) {
      return {
        label: block.label ?? `${block.repeats}×`,
        paceRange: '',
        paceWithUnit: '',
        zoneCode: null,
      };
    }
    const dur = formatStepDuration(work.duration, unitSystem, t);
    const zoneCode =
      work.target?.paceZone && work.target.paceZone !== 'FREE'
        ? work.target.paceZone === 'RECOVERY'
          ? 'REC'
          : work.target.paceZone
        : null;
    return {
      label: zoneCode ? `${dur} @ ${zoneCode}` : work.label ?? dur,
      paceRange: formatAtomicPaceCompact(work, false),
      paceWithUnit: formatAtomicPaceCompact(work, true),
      zoneCode,
    };
  };

  // =========================================================================
  // Inline Step Breakdown — Ekiden Transit-Rail vs Recessed Repeat Block
  // =========================================================================
  const renderEkidenExpandedSteps = (
    nodes: readonly WorkoutStepNode[],
    showTopBorder: boolean,
  ) => (
    <View
      style={[
        styles.ekidenStepsWrap,
        showTopBorder
          ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }
          : { marginTop: 8, paddingTop: 4 },
      ]}
    >
      {nodes.map((node, idx) => {
        const isLast = idx === nodes.length - 1;

        if (node.kind === 'repeat') {
          const workInfo = describeRepeatWork(node);
          const recInfo = describeRepeatRecovery(node);
          const workDurStep = node.steps.find(
            (n): n is AtomicStep => n.kind === 'step' && (n.role === 'work' || n.role === 'strides'),
          );
          const workDurText = workDurStep
            ? formatStepDuration(workDurStep.duration, unitSystem, t)
            : '';

          return (
            <View key={`rep-${idx}`} style={styles.railRow}>
              <View style={styles.railTrackCol}>
                <View style={[styles.railDotLarge, { backgroundColor: colors.accent }]} />
                {!isLast && (
                  <View style={[styles.railLineTall, { backgroundColor: colors.border }]} />
                )}
              </View>
              <View style={[styles.ekidenRepeatBox, { backgroundColor: colors.bg }]}>
                <View style={styles.stepSpaceRow}>
                  <Text
                    numberOfLines={1}
                    style={[styles.stepBoldText, { color: colors.textPrimary, flex: 1 }]}
                  >
                    {node.repeats} × {workDurText || node.label}
                    {workInfo.zoneCode ? ` · ${workInfo.zoneCode}` : ''}
                  </Text>
                  {workInfo.paceRange ? (
                    <Text
                      style={[
                        styles.stepBoldText,
                        {
                          color: colors.accent,
                          fontFamily: numericFont,
                          fontVariant: ['tabular-nums'],
                        },
                      ]}
                    >
                      {workInfo.paceRange}
                    </Text>
                  ) : null}
                </View>
                {recInfo && (
                  <Text style={[styles.ekidenRecSub, { color: colors.textSecondary }]}>
                    {locale === 'zh-CN'
                      ? `每组间 ${recInfo.text}`
                      : `${recInfo.text} between reps`}
                  </Text>
                )}
              </View>
            </View>
          );
        }

        // Atomic step on Ekiden transit rail
        const durStr = formatStepDuration(node.duration, unitSystem, t);
        const singlePace = formatAtomicPaceSingle(node);
        const dotColor =
          node.role === 'work' || node.role === 'strides' ? colors.accent : colors.success;

        return (
          <View key={`step-${idx}`} style={styles.railRow}>
            <View style={styles.railTrackCol}>
              <View style={[styles.railDotSmall, { backgroundColor: dotColor }]} />
              {!isLast && (
                <View style={[styles.railLineShort, { backgroundColor: colors.border }]} />
              )}
            </View>
            <View style={styles.railStepBody}>
              <Text
                numberOfLines={1}
                style={[styles.stepMutedLabel, { color: colors.textSecondary, flex: 1 }]}
              >
                {formatStepLeftLabel(node)}
              </Text>
              <Text
                style={[
                  styles.stepBoldText,
                  {
                    color: colors.textPrimary,
                    fontFamily: numericFont,
                    fontVariant: ['tabular-nums'],
                  },
                ]}
              >
                {durStr}
                {singlePace ? ` · ${singlePace}` : ''}
              </Text>
            </View>
          </View>
        );
      })}
    </View>
  );

  const renderDefaultExpandedSteps = (
    nodes: readonly WorkoutStepNode[],
    showTopBorder: boolean,
  ) => (
    <View
      style={[
        styles.defaultStepsWrap,
        showTopBorder
          ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }
          : { marginTop: 8, paddingTop: 4 },
      ]}
    >
      {nodes.map((node, idx) => {
        if (node.kind === 'repeat') {
          const workInfo = describeRepeatWork(node);
          const recInfo = describeRepeatRecovery(node);

          return (
            <View
              key={`rep-${idx}`}
              style={[
                styles.recessedRepeatBox,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: isZine ? 4 : 8,
                },
              ]}
            >
              <Text style={[styles.repeatEyebrow, { color: colors.accent }]}>
                {pl(
                  locale,
                  `REPEAT ${node.repeats}× · MAIN SET`,
                  `重复 ${node.repeats} 组 · 主课间歇`,
                )}
              </Text>
              <View style={styles.stepSpaceRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.stepSemiText, { color: colors.textPrimary, flex: 1 }]}
                >
                  {workInfo.label}
                </Text>
                {workInfo.paceWithUnit ? (
                  <Text
                    style={[
                      styles.stepBoldText,
                      {
                        color: colors.accent,
                        fontFamily: numericFont,
                        fontVariant: ['tabular-nums'],
                      },
                    ]}
                  >
                    {workInfo.paceWithUnit}
                  </Text>
                ) : null}
              </View>
              {recInfo && (
                <View style={[styles.stepSpaceRow, { marginTop: 3 }]}>
                  <Text
                    numberOfLines={1}
                    style={[styles.recSmallText, { color: colors.textSecondary, flex: 1 }]}
                  >
                    {recInfo.text}
                  </Text>
                  {recInfo.pace ? (
                    <Text
                      style={[
                        styles.recSmallText,
                        { color: colors.textSecondary, fontVariant: ['tabular-nums'] },
                      ]}
                    >
                      {recInfo.pace}
                    </Text>
                  ) : null}
                </View>
              )}
            </View>
          );
        }

        const durStr = formatStepDuration(node.duration, unitSystem, t);
        const paceStr = formatAtomicPaceCompact(node, false);

        return (
          <View key={`step-${idx}`} style={styles.stepSpaceRow}>
            <Text
              numberOfLines={1}
              style={[styles.stepMutedLabel, { color: colors.textSecondary, flex: 1 }]}
            >
              {formatStepLeftLabel(node, idx + 1)}
            </Text>
            <Text
              style={[
                styles.stepSemiText,
                {
                  color: colors.textPrimary,
                  fontFamily: numericFont,
                  fontVariant: ['tabular-nums'],
                },
              ]}
            >
              {durStr}
              {paceStr ? ` · ${paceStr}` : ''}
            </Text>
          </View>
        );
      })}
    </View>
  );

  if (cardViewMode && linkedActivity) {
    return (
      <View
        style={[
          styles.card,
          styles.inlineShareCard,
          { borderRadius: isZine ? 6 : 16 },
        ]}
      >
        <View style={styles.inlineShareAccent} />
        <View style={styles.inlineShareInner}>
          <View style={styles.inlineShareTop}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.inlineShareDate}>
                {formatShortDate(linkedActivity.startedAt, locale)}
              </Text>
              <Text numberOfLines={1} style={styles.inlineShareTitle}>
                {expanded.title}
              </Text>
            </View>
            <Text style={styles.inlineShareBrand}>openRunner</Text>
          </View>

          <View style={styles.inlineShareMain}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[styles.inlineShareDist, { fontFamily: numericFont }]}>
                {formatDistance(linkedActivity.distanceMeters, unitSystem, 2)}
              </Text>
              <Text style={[styles.inlineShareMeta, { fontFamily: numericFont }]}>
                {formatPace(linkedActivity.avgPaceSecPerKm, unitSystem)} ·{' '}
                {formatDuration(linkedActivity.movingSec || linkedActivity.elapsedSec)}
              </Text>
              {linkedActivity.avgHr || linkedActivity.avgGapSecPerKm ? (
                <Text style={[styles.inlineShareSub, { fontFamily: numericFont }]}>
                  {[
                    linkedActivity.avgGapSecPerKm
                      ? `GAP ${formatPace(linkedActivity.avgGapSecPerKm, unitSystem, false)}`
                      : null,
                    linkedActivity.avgHr ? `${linkedActivity.avgHr} bpm` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              ) : null}
            </View>

            {(linkedActivity.trackpoints?.length ?? 0) >= 2 ||
            (linkedActivity.routePreview?.length ?? 0) >= 2 ? (
              <RouteSvg
                trackpoints={linkedActivity.trackpoints}
                routePreview={linkedActivity.routePreview}
                width={96}
                height={68}
                padding={6}
                strokeWidth={3.2}
                strokeColor="#FF5A1F"
                glowColor="rgba(255, 90, 31, 0.34)"
                showMarkers={false}
                maxPoints={150}
              />
            ) : null}
          </View>

          <View style={styles.inlineShareActions}>
            <Pressable
              onPress={() => setCardViewMode(false)}
              style={[styles.inlineShareSecondaryBtn, { borderRadius: isZine || isChrono ? 6 : 10 }]}
            >
              <Text style={styles.inlineShareSecondaryText}>
                {pl(locale, 'Back to Plan', '返回课表')}
              </Text>
            </Pressable>
            {onShareActivity ? (
              <Pressable
                onPress={() => onShareActivity(linkedActivity)}
                style={[
                  styles.inlineSharePrimaryBtn,
                  {
                    backgroundColor: '#FF5A1F',
                    borderRadius: isZine || isChrono ? 6 : 10,
                  },
                ]}
              >
                <Ionicons name="share-outline" size={14} color="#FFFFFF" />
                <Text style={styles.inlineSharePrimaryText}>
                  {pl(locale, 'Share', '分享')}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.card,
        surface.cardStyle,
        isAlpine && styles.cardAlpineRow,
        isSkipped && styles.cardSkipped,
      ]}
    >
      {/* Alpine 3px Tactical Left Accent Bar */}
      {isAlpine && (
        <View style={[styles.alpineBar, { backgroundColor: alpineBarColor }]} />
      )}

      <View style={styles.cardInner}>
        {/* Header + Optional Step Profile Bar (avoid nested <button> on Web) */}
        <View>
          <View
            style={[
              styles.headerRow,
              { alignItems: showStepsChip ? 'flex-start' : 'center' },
            ]}
          >
            {/* Left Info Column */}
            <Pressable
              onPress={() => {
                if (hasExpandableBody) {
                  onToggleExpand();
                } else {
                  onOpenDetails();
                }
              }}
              style={({ pressed }) => [styles.headerLeft, { opacity: pressed ? 0.84 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel={expanded.title}
            >
              <View style={styles.microRow}>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.microLabel,
                    { color: isToday ? colors.accent : colors.textSecondary },
                  ]}
                >
                  {microPrefix}
                </Text>

                {displayedTss > 0 && (
                  <Text style={[styles.tssMicro, { color: colors.textMuted }]}>
                    TSS {displayedTss}
                  </Text>
                )}

                {isCompleted && (
                  <Ionicons name="checkmark-circle" size={12} color={colors.success} />
                )}

                {isSkipped && (
                  <Text style={[styles.tssMicro, { color: colors.textMuted }]}>
                    {pl(locale, 'SKIPPED', '已跳过')}
                  </Text>
                )}
              </View>

              <Text
                numberOfLines={isExpanded ? 2 : 1}
                style={[
                  styles.title,
                  {
                    color: colors.textPrimary,
                    fontFamily: isHeritage ? surface.displayFontFamily : undefined,
                    textDecorationLine: isSkipped ? 'line-through' : 'none',
                  },
                ]}
              >
                {expanded.title}
              </Text>

              {!isExpanded && collapsedMetrics ? (
                <Text
                  numberOfLines={1}
                  style={[
                    styles.subtitle,
                    { color: colors.textSecondary, fontVariant: ['tabular-nums'] },
                  ]}
                >
                  {collapsedMetrics}
                </Text>
              ) : null}
            </Pressable>

            {/* Right Controls: Card toggle (if completed), Steps Chip and/or Compact A | B Hardware Toggle */}
            <View style={styles.headerRight}>
              <View style={styles.rightChipRow}>
                {linkedActivity && (
                  <Pressable
                    onPress={() => setCardViewMode(true)}
                    hitSlop={4}
                    style={[
                      styles.stepsChip,
                      {
                        backgroundColor: colors.accentSoft,
                        borderRadius: 6,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={pl(locale, 'Card view', '卡片视图')}
                  >
                    <Text
                      style={[
                        styles.stepsChipText,
                        { color: isZine ? colors.textPrimary : colors.accent },
                      ]}
                    >
                      {pl(locale, 'Card', '卡片')}
                    </Text>
                  </Pressable>
                )}

                {showStepsChip && (
                  <Pressable
                    onPress={onToggleExpand}
                    hitSlop={4}
                    style={[
                      styles.stepsChip,
                      {
                        backgroundColor: colors.surfaceMuted,
                        borderRadius: 6,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={
                      isExpanded ? pl(locale, 'Hide steps', '收起') : pl(locale, 'Show steps', '展开')
                    }
                  >
                    <Text style={[styles.stepsChipText, { color: colors.textSecondary }]}>
                      {isExpanded ? pl(locale, 'Hide', '收起') : pl(locale, 'Steps', '展开')}
                    </Text>
                  </Pressable>
                )}
              </View>

              {workout.alternative && (
                <View
                  style={[
                    styles.abTrack,
                    {
                      backgroundColor: colors.surfaceMuted,
                      borderRadius: segOuterRadius,
                      borderWidth: isZine ? 1.5 : 0,
                      borderColor: '#0D0D0D',
                    },
                  ]}
                >
                  {(['A', 'B'] as const).map((choice) => {
                    const active = activeChoice === choice;
                    const bg =
                      choice === 'A'
                        ? active
                          ? colors.surface
                          : 'transparent'
                        : active
                          ? colors.accent
                          : 'transparent';
                    const fg =
                      choice === 'A'
                        ? active
                          ? colors.textPrimary
                          : colors.textSecondary
                        : active
                          ? colors.accentText
                          : colors.textSecondary;

                    return (
                      <Pressable
                        key={choice}
                        onPress={() => {
                          if (!active) {
                            onToggleVariant(choice);
                          }
                        }}
                        style={[
                          styles.abPill,
                          {
                            borderRadius: segInnerRadius,
                            backgroundColor: bg,
                          },
                        ]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        accessibilityLabel={
                          choice === 'A' ? t('plan.variantA') : t('plan.variantB')
                        }
                      >
                        <Text style={[styles.abPillText, { color: fg }]}>{choice}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          </View>

          {/* Minimalist 16px Vertical Bar Profile */}
          {showStepBar && (
            <Pressable
              onPress={() => {
                if (hasExpandableBody) {
                  onToggleExpand();
                } else {
                  onOpenDetails();
                }
              }}
              style={({ pressed }) => [styles.stepBarWrap, { opacity: pressed ? 0.84 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel={expanded.title}
            >
              <WorkoutStepBar steps={expanded.steps} height={16} />
            </Pressable>
          )}
        </View>

        {/* Inline Expandable Step Breakdown + Direct Start CTA + Full Details Link */}
        {isExpanded && (
          <View>
            {isRest ? (
              <View style={[styles.restExpandedBox, { borderTopColor: colors.border }]}>
                <Text style={[styles.expandedDescText, { color: colors.textSecondary }]}>
                  {expandedDescription}
                </Text>
              </View>
            ) : (
              <>
                {hasExpandedMeta && (
                  <View style={[styles.expandedMetaBox, { borderTopColor: colors.border }]}>
                    {expandedDescription ? (
                      <Text style={[styles.expandedDescText, { color: colors.textSecondary }]}>
                        {expandedDescription}
                      </Text>
                    ) : null}
                    {shoeLabel ? (
                      <View style={styles.expandedMetaShoeRow}>
                        <Ionicons name="footsteps-outline" size={12} color={colors.textMuted} />
                        <Text style={[styles.expandedMetaShoe, { color: colors.textMuted }]}>
                          {shoeLabel}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                )}
                {activeVariantObj.steps.length > 0
                  ? isEkiden
                    ? renderEkidenExpandedSteps(activeVariantObj.steps, !hasExpandedMeta)
                    : renderDefaultExpandedSteps(activeVariantObj.steps, !hasExpandedMeta)
                  : null}
              </>
            )}

            {/* Primary Action Area — Strictly state-aware (never show Start Run on completed/skipped/rest/cross-training) */}
            {isCompleted ? (
              linkedActivity ? (
                <Pressable
                  onPress={() => (onViewActivity ? onViewActivity(linkedActivity) : onOpenLogModal())}
                  style={({ pressed }) => [
                    styles.startCta,
                    {
                      backgroundColor: pressed ? colors.surfaceMuted : colors.emeraldSoft,
                      borderRadius: ctaRadius,
                      borderWidth: isZine ? 1.5 : 0,
                      borderColor: '#0D0D0D',
                      flexDirection: 'row',
                      gap: 6,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={pl(locale, 'View Activity', '查看本次记录')}
                >
                  <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
                  <Text style={[styles.startCtaText, { color: colors.emerald }]}>
                    {pl(locale, 'View Activity', '查看本次记录')}
                  </Text>
                </Pressable>
              ) : (
                <Pressable
                  onPress={onOpenLogModal}
                  style={({ pressed }) => [
                    styles.startCta,
                    {
                      backgroundColor: pressed ? colors.surfaceMuted : colors.accentSoft,
                      borderRadius: ctaRadius,
                      borderWidth: isZine ? 1.5 : 0,
                      borderColor: '#0D0D0D',
                      flexDirection: 'row',
                      gap: 6,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={pl(locale, 'Log / Bind Result', '补录成绩 / 绑定导入文件')}
                >
                  <Ionicons name="create-outline" size={16} color={colors.accent} />
                  <Text style={[styles.startCtaText, { color: colors.accent }]}>
                    {pl(locale, 'Log / Bind Result', '补录成绩 / 绑定导入文件')}
                  </Text>
                </Pressable>
              )
            ) : isSkipped ? (
              <Pressable
                onPress={() => onUpdateStatus('planned')}
                style={({ pressed }) => [
                  styles.startCta,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: ctaRadius,
                    borderWidth: isZine ? 1.5 : 0,
                    borderColor: '#0D0D0D',
                    flexDirection: 'row',
                    gap: 6,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={pl(locale, 'Reset to Planned', '恢复为待执行')}
              >
                <Ionicons name="refresh-outline" size={16} color={colors.textPrimary} />
                <Text style={[styles.startCtaText, { color: colors.textPrimary }]}>
                  {pl(locale, 'Reset to Planned', '恢复为待执行')}
                </Text>
              </Pressable>
            ) : isRest || isCrossTraining ? (
              <Pressable
                onPress={() => onUpdateStatus('completed')}
                style={({ pressed }) => [
                  styles.startCta,
                  {
                    backgroundColor: pressed ? colors.surfaceMuted : colors.emeraldSoft,
                    borderRadius: ctaRadius,
                    borderWidth: isZine ? 1.5 : 0,
                    borderColor: '#0D0D0D',
                    flexDirection: 'row',
                    gap: 6,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={
                  isRest
                    ? pl(locale, 'Complete Rest Day', '打卡完成休息')
                    : pl(locale, 'Complete Cross-Training', '打卡完成交叉训练')
                }
              >
                <Ionicons name="checkmark-circle-outline" size={16} color={colors.emerald} />
                <Text style={[styles.startCtaText, { color: colors.emerald }]}>
                  {isRest
                    ? pl(locale, 'Complete Rest Day', '打卡完成休息')
                    : pl(locale, 'Complete Cross-Training', '打卡完成交叉训练')}
                </Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={onStartWorkout}
                style={({ pressed }) => [
                  styles.startCta,
                  {
                    backgroundColor: pressed ? colors.accentPressed : colors.accent,
                    borderRadius: ctaRadius,
                    borderWidth: isZine ? 2 : 0,
                    borderColor: '#0D0D0D',
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={pl(locale, 'Start This Workout', '开始这节训练')}
              >
                <Text style={[styles.startCtaText, { color: colors.accentText }]}>
                  {isEkiden
                    ? pl(locale, 'Start Guided Run →', '进入实跑带跑 →')
                    : pl(locale, 'Start This Workout →', '开始这节训练 →')}
                </Text>
              </Pressable>
            )}

            {/* Actual Completed Activity Summary Strip */}
            {linkedActivity ? (
              <Pressable
                onPress={() => (onViewActivity ? onViewActivity(linkedActivity) : onOpenLogModal())}
                style={({ pressed }) => [
                  styles.linkedActivityStrip,
                  {
                    borderRadius: isZine || isChrono ? 6 : 8,
                    backgroundColor: colors.emeraldSoft,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.linkedActivityText,
                    {
                      color: colors.emerald,
                      fontFamily: numericFont,
                    },
                  ]}
                >
                  {pl(locale, 'Logged: ', '实跑：')}
                  {formatDistance(linkedActivity.distanceMeters, unitSystem, 2)} ·{' '}
                  {formatPace(linkedActivity.avgPaceSecPerKm, unitSystem)}
                  {linkedActivity.avgHr ? ` · ♥ ${linkedActivity.avgHr}` : ''}
                </Text>
                <Text style={[styles.linkedActivityEdit, { color: colors.emerald }]}>
                  {pl(locale, 'View', '详情')}
                </Text>
              </Pressable>
            ) : null}

            {/* Quiet Secondary Links */}
            <View style={styles.footerLinksRow}>
              <Pressable onPress={onOpenDetails} hitSlop={6} accessibilityRole="button">
                <Text style={[styles.footerLinkText, { color: colors.textSecondary }]}>
                  {pl(locale, 'Full Details', '完整详情')}
                </Text>
              </Pressable>

              {isCompleted && linkedActivity && onShareActivity ? (
                <Pressable
                  onPress={() => onShareActivity(linkedActivity)}
                  hitSlop={6}
                  accessibilityRole="button"
                >
                  <Text style={[styles.footerLinkText, { color: colors.accent }]}>
                    {pl(locale, 'Share Card', '分享卡片')}
                  </Text>
                </Pressable>
              ) : !isRest && !isSkipped ? (
                <Pressable onPress={onOpenLogModal} hitSlop={6} accessibilityRole="button">
                  <Text style={[styles.footerLinkText, { color: colors.accent }]}>
                    {linkedActivity
                      ? pl(locale, 'Edit Result', '修改实跑')
                      : pl(locale, 'Log / Bind', '补录成绩')}
                  </Text>
                </Pressable>
              ) : null}

              <Pressable
                onPress={() => onUpdateStatus(isCompleted ? 'planned' : isSkipped ? 'planned' : 'completed')}
                hitSlop={6}
                accessibilityRole="button"
              >
                <Text
                  style={[
                    styles.footerLinkText,
                    { color: isCompleted || isSkipped ? colors.textMuted : colors.textMuted },
                  ]}
                >
                  {isCompleted || isSkipped
                    ? pl(locale, 'Reset to Planned', '恢复为待执行')
                    : pl(locale, 'Mark Done', '标记完成')}
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    overflow: 'hidden',
  },
  cardAlpineRow: {
    flexDirection: 'row',
  },
  alpineBar: {
    width: 3,
  },
  cardSkipped: {
    opacity: 0.65,
  },
  cardInner: {
    flex: 1,
    padding: 16,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
  },
  microRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  microLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  tssMicro: {
    fontSize: 10,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  title: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
    marginTop: 2,
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 3,
  },
  headerRight: {
    alignItems: 'flex-end',
    gap: 6,
    flexShrink: 0,
  },
  rightChipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  inlineShareCard: {
    backgroundColor: '#070B14',
  },
  inlineShareAccent: {
    height: 3,
    backgroundColor: '#FF5A1F',
    width: '100%',
  },
  inlineShareInner: {
    padding: 16,
    gap: 12,
  },
  inlineShareTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  inlineShareDate: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '500',
    color: '#94A3B8',
    fontVariant: ['tabular-nums'],
  },
  inlineShareTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
    color: '#F8FAFC',
    marginTop: 2,
  },
  inlineShareBrand: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '800',
    color: '#FF5A1F',
  },
  inlineShareMain: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  inlineShareDist: {
    fontSize: 28,
    lineHeight: 32,
    fontWeight: '800',
    color: '#F8FAFC',
    fontVariant: ['tabular-nums'],
  },
  inlineShareMeta: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    color: '#CBD5E1',
    fontVariant: ['tabular-nums'],
  },
  inlineShareSub: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
    color: '#94A3B8',
    fontVariant: ['tabular-nums'],
  },
  inlineShareActions: {
    flexDirection: 'row',
    gap: 8,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(148,163,184,0.22)',
  },
  inlineShareSecondaryBtn: {
    flex: 1,
    height: 36,
    backgroundColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineShareSecondaryText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    color: '#E2E8F0',
  },
  inlineSharePrimaryBtn: {
    flex: 1,
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  inlineSharePrimaryText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  stepsChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  stepsChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  abTrack: {
    flexDirection: 'row',
    padding: 2,
  },
  abPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  abPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  stepBarWrap: {
    marginTop: 12,
  },

  // --- Ekiden Transit-Rail Inline Steps ---
  ekidenStepsWrap: {
    marginTop: 12,
    paddingTop: 12,
    paddingLeft: 6,
    gap: 2,
  },
  railRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 10,
  },
  railTrackCol: {
    width: 12,
    alignItems: 'center',
    paddingTop: 4,
  },
  railDotSmall: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  railDotLarge: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  railLineShort: {
    width: 2,
    flex: 1,
    minHeight: 12,
    marginTop: 3,
  },
  railLineTall: {
    width: 2,
    flex: 1,
    minHeight: 18,
    marginTop: 3,
  },
  railStepBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingBottom: 6,
  },
  ekidenRepeatBox: {
    flex: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    marginBottom: 4,
  },
  ekidenRecSub: {
    fontSize: 10,
    marginTop: 2,
  },

  // --- Default Inline Steps (9 Other Skins) ---
  defaultStepsWrap: {
    marginTop: 12,
    paddingTop: 12,
    gap: 8,
  },
  recessedRepeatBox: {
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  repeatEyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
    marginBottom: 4,
  },
  stepSpaceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stepMutedLabel: {
    fontSize: 12,
    lineHeight: 17,
  },
  stepSemiText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },
  stepBoldText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '700',
  },
  recSmallText: {
    fontSize: 11,
    lineHeight: 15,
  },
  expandedMetaBox: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  expandedDescText: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '400',
  },
  expandedMetaShoeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  expandedMetaShoe: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  restExpandedBox: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },

  // --- CTA + Secondary Links (8pt rhythm per interface-craft-25 Rules 5, 6, 7) ---
  startCta: {
    marginTop: 12,
    minHeight: 44,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  startCtaText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
  },
  linkedActivityStrip: {
    marginTop: 12,
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  linkedActivityText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flex: 1,
  },
  linkedActivityEdit: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  footerLinksRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingHorizontal: 4,
  },
  footerLinkText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
});
