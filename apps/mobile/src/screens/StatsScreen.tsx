import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { Ionicons } from '@expo/vector-icons';
import { KeyboardSafeView } from '../components/common/KeyboardSafeView';
import {
  computeRtss,
  computeTrimp,
  detectReadyRecaps,
  detectLikelyDuplicateActivities,
  estimateThresholdPaceFromVdot,
  formatDistance,
  formatPace,
  kmToMeters,
  mergeIntoExistingActivity,
  milesToMeters,
  toLocalIsoDate,
  type ActivityRecord,
  type RecapPeriodType,
} from '@openrunner/core';
import {
  formatDigitsAsDuration,
  formatDigitsAsIsoDate,
  parseDurationInput,
  parseIsoDateInput,
} from '../utils/digitTimeInput';
import { useCoreApp } from '../store/AppContext';
import { PrWallSection } from '../components/stats/PrWallSection';
import { RacePredictionCard } from '../components/stats/RacePredictionCard';
import { FitnessCurveChart } from '../components/stats/FitnessCurveChart';
import { ShoeTrackerSection } from '../components/stats/ShoeTrackerSection';
import { RouteSvg } from '../components/stats/RouteSvg';
import { ActivityDetailModal } from '../components/stats/ActivityDetailModal';
import { WatchHrMergeModal } from '../components/stats/WatchHrMergeModal';
import { ShareRunCardModal, type ShareCardTemplate } from '../components/stats/ShareRunCardModal';
import { RecapPosterModal } from '../components/stats/RecapPosterModal';
import { formatShortDate } from '../components/stats/statsHelpers';

type ActivityFilter = 'all' | 'missing_hr';

const DEFAULT_VISIBLE_RUNS = 2;
const DISMISSED_RECAPS_WEB_KEY = 'openrunner_dismissed_recaps_v1';
const DISMISSED_RECAPS_NATIVE_KEY = 'openrunner.dismissed_recaps.v1';

async function loadDismissedRecapIds(): Promise<string[]> {
  try {
    let raw: string | null = null;
    if (Platform.OS === 'web') {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
        raw = globalThis.localStorage.getItem(DISMISSED_RECAPS_WEB_KEY);
      }
    } else {
      raw = await SecureStore.getItemAsync(DISMISSED_RECAPS_NATIVE_KEY);
    }
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function saveDismissedRecapIds(ids: string[]): Promise<void> {
  const serialized = JSON.stringify(ids.slice(-30));
  try {
    if (Platform.OS === 'web') {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
        globalThis.localStorage.setItem(DISMISSED_RECAPS_WEB_KEY, serialized);
      }
    } else {
      await SecureStore.setItemAsync(DISMISSED_RECAPS_NATIVE_KEY, serialized);
    }
  } catch {
    // Ignore storage write errors
  }
}

export function StatsScreen({
  initialActivityId,
  onClearInitialActivity,
}: {
  initialActivityId?: string | null;
  onClearInitialActivity?: () => void;
}): React.ReactElement {
  const {
    activities,
    prs,
    shoes,
    activePlan,
    profile,
    unitSystem,
    locale,
    theme,
    t,
    saveActivity,
    deleteActivity,
    loadActivitiesTrackpointsMap,
  } = useCoreApp();
  const { colors, surface, typography } = theme;
  const isZine = theme.skinId === 'zine';
  const isChrono = theme.skinId === 'chrono';
  const softAccentFg = isZine ? colors.textPrimary : colors.accent;

  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [anchorEditorOpen, setAnchorEditorOpen] = useState(false);

  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(
    initialActivityId ?? null,
  );
  const [mergeActivityId, setMergeActivityId] = useState<string | null>(null);
  const [shareActivityId, setShareActivityId] = useState<string | null>(null);
  const [shareInitialVariant, setShareInitialVariant] =
    useState<ShareCardTemplate>('card');
  const [recapModalVisible, setRecapModalVisible] = useState(false);
  const [recapInitialPeriod, setRecapInitialPeriod] = useState<RecapPeriodType>('year');
  const [dismissedRecapIds, setDismissedRecapIds] = useState<string[]>([]);
  const [mergeToast, setMergeToast] = useState<string | null>(null);
  const [mergingDuplicates, setMergingDuplicates] = useState(false);

  // Standalone Manual Free Run Log Modal state
  const [manualLogVisible, setManualLogVisible] = useState(false);
  const [manualSource, setManualSource] = useState<'manual' | 'treadmill'>('manual');
  const [manualTitle, setManualTitle] = useState('');
  const [manualDate, setManualDate] = useState(() => toLocalIsoDate(new Date()));
  const [manualDist, setManualDist] = useState('');
  const [manualDur, setManualDur] = useState('');
  const [manualAvgHr, setManualAvgHr] = useState('');
  const [manualMaxHr, setManualMaxHr] = useState('');
  const [manualCadence, setManualCadence] = useState('');
  const [manualRpe, setManualRpe] = useState<number | undefined>(undefined);
  const [manualShoeId, setManualShoeId] = useState<string | undefined>(undefined);
  const [manualNotes, setManualNotes] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [savingManual, setSavingManual] = useState(false);

  const activeShoes = useMemo(() => shoes.filter((s) => !s.isRetired), [shoes]);
  const isZh = locale === 'zh-CN';

  const openManualLogModal = useCallback(() => {
    setManualSource('manual');
    setManualTitle('');
    setManualDate(toLocalIsoDate(new Date()));
    setManualDist('');
    setManualDur('');
    setManualAvgHr('');
    setManualMaxHr('');
    setManualCadence('');
    setManualRpe(undefined);
    setManualShoeId(activeShoes[0]?.id);
    setManualNotes('');
    setManualError(null);
    setManualLogVisible(true);
  }, [activeShoes]);

  const manualPacePreview = useMemo(() => {
    const distVal = Number(manualDist.replace(',', '.'));
    if (!Number.isFinite(distVal) || distVal <= 0) return null;
    const durRes = parseDurationInput(manualDur);
    if (!durRes.seconds || durRes.seconds <= 0) return null;
    const meters = Math.round(
      unitSystem === 'imperial' ? milesToMeters(distVal) : kmToMeters(distVal),
    );
    if (meters <= 0) return null;
    const paceSecPerKm = Math.round((durRes.seconds / meters) * 1000);
    if (paceSecPerKm < 120 || paceSecPerKm > 1500) return null;
    return { meters, durationSec: durRes.seconds, paceSecPerKm };
  }, [manualDist, manualDur, unitSystem]);

  const handleSaveManualRun = useCallback(async () => {
    if (savingManual) return;
    const dateRes = parseIsoDateInput(manualDate);
    if (!dateRes.isoDate) {
      setManualError(
        isZh
          ? '请输入有效日期数字（如 20261230）'
          : 'Enter valid date digits (e.g. 20261230).',
      );
      return;
    }
    const distVal = Number(manualDist.replace(',', '.'));
    if (!Number.isFinite(distVal) || distVal <= 0) {
      setManualError(
        isZh
          ? `请输入有效距离 (${unitSystem === 'imperial' ? 'mi' : 'km'})`
          : `Enter a valid distance (${unitSystem === 'imperial' ? 'mi' : 'km'}).`,
      );
      return;
    }
    const durRes = parseDurationInput(manualDur);
    if (!durRes.seconds || durRes.seconds <= 0) {
      setManualError(
        durRes.error === 'seconds_overflow' || durRes.error === 'minutes_overflow'
          ? isZh
            ? '用时的分或秒需小于 60'
            : 'Minutes and seconds must be under 60.'
          : isZh
            ? '请输入有效用时数字（如 3200 自动变为 32:00）'
            : 'Enter valid duration digits (e.g. 3200 -> 32:00).',
      );
      return;
    }
    const avgHrVal = manualAvgHr.trim().length > 0 ? Number(manualAvgHr.replace(/\D/g, '')) : undefined;
    if (avgHrVal !== undefined && (!Number.isFinite(avgHrVal) || avgHrVal < 40 || avgHrVal > 240)) {
      setManualError(
        isZh ? '平均心率需在 40–240 bpm 之间' : 'Avg HR must be between 40 and 240 bpm.',
      );
      return;
    }
    const maxHrVal = manualMaxHr.trim().length > 0 ? Number(manualMaxHr.replace(/\D/g, '')) : undefined;
    if (maxHrVal !== undefined && (!Number.isFinite(maxHrVal) || maxHrVal < 40 || maxHrVal > 240)) {
      setManualError(
        isZh ? '最高心率需在 40–240 bpm 之间' : 'Max HR must be between 40 and 240 bpm.',
      );
      return;
    }
    const cadVal = manualCadence.trim().length > 0 ? Number(manualCadence.replace(/\D/g, '')) : undefined;
    if (cadVal !== undefined && (!Number.isFinite(cadVal) || cadVal < 100 || cadVal > 250)) {
      setManualError(
        isZh ? '平均步频需在 100–250 spm 之间' : 'Cadence must be between 100 and 250 spm.',
      );
      return;
    }

    const distanceMeters = Math.round(
      unitSystem === 'imperial' ? milesToMeters(distVal) : kmToMeters(distVal),
    );
    const durationSec = durRes.seconds;
    const avgPaceSecPerKm =
      distanceMeters > 0 ? Math.round((durationSec / distanceMeters) * 1000) : 0;
    const [y, m, d] = dateRes.isoDate.split('-').map(Number);
    const startDt = new Date(y!, m! - 1, d!, 8, 0, 0);
    const startedAt = startDt.toISOString();
    const endedAt = new Date(startDt.getTime() + durationSec * 1000).toISOString();
    const defaultTitle =
      manualSource === 'treadmill'
        ? isZh
          ? '跑步机跑'
          : 'Treadmill Run'
        : isZh
          ? '自由跑'
          : 'Manual Run';
    const thresholdPace =
      profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot);
    const computedRtss =
      avgPaceSecPerKm > 0
        ? Math.round(computeRtss(durationSec, avgPaceSecPerKm, thresholdPace) * 10) / 10
        : undefined;
    const computedTrimp =
      avgHrVal !== undefined && avgHrVal > 0
        ? Math.round(
            computeTrimp(
              durationSec,
              Math.round(avgHrVal),
              profile.restingHr ?? 50,
              profile.maxHr ?? 190,
              profile.gender === 'female'
                ? 'female'
                : profile.gender === 'male'
                  ? 'male'
                  : 'unspecified',
            ) * 10,
          ) / 10
        : undefined;

    const newActivity: ActivityRecord = {
      id: `act-manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      source: manualSource,
      title: manualTitle.trim() || defaultTitle,
      startedAt,
      endedAt,
      elapsedSec: durationSec,
      movingSec: durationSec,
      distanceMeters,
      avgPaceSecPerKm,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
      avgHr: avgHrVal !== undefined ? Math.round(avgHrVal) : undefined,
      maxHr: maxHrVal !== undefined ? Math.round(maxHrVal) : undefined,
      avgCadenceSpm: cadVal !== undefined ? Math.round(cadVal) : undefined,
      rpe: manualRpe,
      shoeId: manualShoeId,
      notes: manualNotes.trim() || undefined,
      computedRtss,
      computedTrimp,
      laps: [],
      updatedAt: new Date().toISOString(),
    };

    setSavingManual(true);
    setManualError(null);
    try {
      await saveActivity(newActivity);
      setManualLogVisible(false);
      setMergeToast(
        isZh
          ? `已补录「${newActivity.title}」· ${formatDistance(distanceMeters, unitSystem, 2)}`
          : `Logged "${newActivity.title}" · ${formatDistance(distanceMeters, unitSystem, 2)}`,
      );
      setTimeout(() => setMergeToast(null), 3500);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingManual(false);
    }
  }, [
    isZh,
    manualAvgHr,
    manualCadence,
    manualDate,
    manualDist,
    manualDur,
    manualMaxHr,
    manualNotes,
    manualRpe,
    manualShoeId,
    manualSource,
    manualTitle,
    profile.fitnessVdot,
    profile.gender,
    profile.maxHr,
    profile.restingHr,
    profile.thresholdPaceSecPerKm,
    saveActivity,
    savingManual,
    unitSystem,
  ]);

  useEffect(() => {
    let active = true;
    void loadDismissedRecapIds().then((ids) => {
      if (active) setDismissedRecapIds(ids);
    });
    return () => {
      active = false;
    };
  }, []);

  const readyRecaps = useMemo(
    () =>
      detectReadyRecaps({
        activities,
        prs,
        shoes,
        profile,
        activePlan: activePlan?.plan ?? null,
        dismissedIds: dismissedRecapIds,
      }),
    [activities, prs, shoes, profile, activePlan, dismissedRecapIds],
  );
  const topRecap = readyRecaps[0] ?? null;
  const likelyDuplicates = useMemo(
    () => detectLikelyDuplicateActivities(activities),
    [activities],
  );

  const handleMergeDuplicates = useCallback(async (): Promise<void> => {
    if (mergingDuplicates || likelyDuplicates.length === 0) return;
    setMergingDuplicates(true);
    try {
      let mergedCount = 0;
      const missingIds: string[] = [];
      for (const { primary, duplicate } of likelyDuplicates) {
        if ((!primary.trackpoints || primary.trackpoints.length === 0) && (primary.trackpointCount ?? 0) > 0) {
          missingIds.push(primary.id);
        }
        if ((!duplicate.trackpoints || duplicate.trackpoints.length === 0) && (duplicate.trackpointCount ?? 0) > 0) {
          missingIds.push(duplicate.id);
        }
      }
      const tpMap =
        missingIds.length > 0
          ? await loadActivitiesTrackpointsMap(missingIds)
          : new Map();
      for (const { primary, duplicate } of likelyDuplicates) {
        const hydratedPrimary: ActivityRecord =
          primary.trackpoints && primary.trackpoints.length > 0
            ? primary
            : { ...primary, trackpoints: tpMap.get(primary.id) ?? primary.trackpoints };
        const hydratedDuplicate: ActivityRecord =
          duplicate.trackpoints && duplicate.trackpoints.length > 0
            ? duplicate
            : { ...duplicate, trackpoints: tpMap.get(duplicate.id) ?? duplicate.trackpoints };
        const score = (act: ActivityRecord): [number, number, number, number] => {
          const hasGeo =
            (act.trackpoints ?? []).some(
              (tp) =>
                tp.lat !== undefined &&
                tp.lon !== undefined &&
                Number.isFinite(tp.lat) &&
                Number.isFinite(tp.lon),
            ) ||
            (act.routePreview?.length ?? 0) >= 2;
          return [
            act.source !== 'manual' ? 1 : 0,
            hasGeo ? 1 : 0,
            act.avgHr && act.avgHr > 0 ? 1 : 0,
            act.trackpoints?.length ?? act.trackpointCount ?? 0,
          ];
        };
        const left = score(hydratedPrimary);
        const right = score(hydratedDuplicate);
        let primaryWins = true;
        for (let i = 0; i < left.length; i++) {
          if (left[i] !== right[i]) {
            primaryWins = left[i]! > right[i]!;
            break;
          }
        }
        const winner = primaryWins ? hydratedPrimary : hydratedDuplicate;
        const loser = primaryWins ? hydratedDuplicate : hydratedPrimary;
        const { merged } = mergeIntoExistingActivity(winner, loser, { shoes });
        await saveActivity({ ...merged, id: winner.id });
        await deleteActivity(loser.id);
        mergedCount++;
      }
      setMergeToast(
        locale === 'zh-CN'
          ? `已合并 ${mergedCount} 组重复记录并重算体能曲线`
          : `Merged ${mergedCount} duplicate pair(s) and recalculated fitness metrics`,
      );
      setTimeout(() => setMergeToast(null), 4000);
    } finally {
      setMergingDuplicates(false);
    }
  }, [deleteActivity, likelyDuplicates, loadActivitiesTrackpointsMap, locale, mergingDuplicates, saveActivity, shoes]);

  const handleOpenRecap = useCallback((period: RecapPeriodType) => {
    setRecapInitialPeriod(period);
    setRecapModalVisible(true);
  }, []);

  const handleDismissRecap = useCallback((triggerId: string) => {
    setDismissedRecapIds((prev) => {
      if (prev.includes(triggerId)) return prev;
      const next = [...prev, triggerId];
      void saveDismissedRecapIds(next);
      return next;
    });
  }, []);

  // Auto-open ActivityDetailModal whenever navigation passes initialActivityId
  useEffect(() => {
    if (initialActivityId) {
      setSelectedActivityId(initialActivityId);
    }
  }, [initialActivityId]);

  const missingHrCount = useMemo(
    () => activities.filter((a) => !a.avgHr || a.avgHr <= 0).length,
    [activities],
  );

  const filteredActivities = useMemo(() => {
    if (activityFilter === 'missing_hr') {
      return activities.filter((a) => !a.avgHr || a.avgHr <= 0);
    }
    return activities;
  }, [activities, activityFilter]);

  const visibleActivities = useMemo(() => {
    if (activityFilter === 'missing_hr' || showAllRuns) {
      return filteredActivities;
    }
    return filteredActivities.slice(0, DEFAULT_VISIBLE_RUNS);
  }, [activityFilter, filteredActivities, showAllRuns]);

  // Latest run strictly sorted by startedAt DESC
  const latestActivity = useMemo(() => {
    if (activities.length === 0) return null;
    return [...activities].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
  }, [activities]);

  // Always resolve modal activities from live store state so updates appear immediately
  const selectedActivity = useMemo(
    () =>
      selectedActivityId
        ? activities.find((a) => a.id === selectedActivityId) ?? null
        : null,
    [activities, selectedActivityId],
  );
  const mergeActivity = useMemo(
    () =>
      mergeActivityId
        ? activities.find((a) => a.id === mergeActivityId) ?? null
        : null,
    [activities, mergeActivityId],
  );
  const shareActivity = useMemo(
    () =>
      shareActivityId
        ? activities.find((a) => a.id === shareActivityId) ?? null
        : null,
    [activities, shareActivityId],
  );

  const handleCloseDetail = useCallback(() => {
    setSelectedActivityId(null);
    onClearInitialActivity?.();
  }, [onClearInitialActivity]);

  const handleOpenSensorHrMerge = useCallback((activity: ActivityRecord) => {
    setMergeActivityId(activity.id);
  }, []);

  const handleOpenShareCard = useCallback((activity: ActivityRecord) => {
    setShareInitialVariant('card');
    setShareActivityId(activity.id);
  }, []);

  const handleHrMerged = useCallback(
    (updated: ActivityRecord) => {
      const tpCount = (updated.trackpoints ?? []).filter(
        (tp) => tp.hrBpm !== undefined && tp.hrBpm > 0,
      ).length;
      setMergeToast(
        t('stats.watchHrSuccess', {
          count: tpCount,
          avgHr: updated.avgHr ?? 0,
          maxHr: updated.maxHr ?? 0,
        }),
      );
      setTimeout(() => setMergeToast(null), 4000);
    },
    [t],
  );

  const headerPillRadius = isZine || isChrono ? 6 : 10;
  const mergeBtnRadius = isZine || isChrono ? 6 : 10;

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* 1. Compact Clean Header (Eyebrow + VDOT 49.5 + Share Sticker Toggle) */}
        <View style={styles.screenHeader}>
          <Pressable
            onPress={() => setAnchorEditorOpen((prev) => !prev)}
            style={({ pressed }) => [
              styles.headerTitleBlock,
              { opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <Text style={[styles.eyebrow, { color: colors.textSecondary }]}>
              {locale === 'zh-CN' ? '荣誉与体能分析' : 'RECORDS & ANALYTICS'}
            </Text>
            <Text
              style={[
                styles.vdotHeadline,
                {
                  color: colors.textPrimary,
                  fontFamily: surface.displayFontFamily,
                },
              ]}
            >
              VDOT {profile.fitnessVdot.toFixed(1)}
            </Text>
          </Pressable>

          <View style={styles.headerActions}>
            <Pressable
              onPress={() => handleOpenRecap(topRecap?.period ?? 'year')}
              style={({ pressed }) => [
                styles.headerActionPill,
                {
                  backgroundColor: colors.surface,
                  borderRadius: headerPillRadius,
                  borderWidth: isZine ? 1.5 : StyleSheet.hairlineWidth,
                  borderColor: isZine ? '#0D0D0D' : colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={locale === 'zh-CN' ? '跑步总结海报' : 'Open recap poster'}
            >
              <Ionicons name="sparkles-outline" size={14} color={colors.textPrimary} />
              <Text style={[styles.shareStickerText, { color: colors.textPrimary }]}>
                {locale === 'zh-CN' ? '总结' : 'Recap'}
              </Text>
            </Pressable>

            {latestActivity ? (
              <Pressable
                onPress={() => handleOpenShareCard(latestActivity)}
                style={({ pressed }) => [
                  styles.headerActionPill,
                  {
                    backgroundColor: colors.accentSoft,
                    borderRadius: headerPillRadius,
                    borderWidth: isZine ? 1.5 : 0,
                    borderColor: isZine ? '#0D0D0D' : 'transparent',
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={locale === 'zh-CN' ? '分享最新训练' : 'Share latest run'}
              >
                <Ionicons name="share-outline" size={14} color={softAccentFg} />
                <Text style={[styles.shareStickerText, { color: softAccentFg }]}>
                  {locale === 'zh-CN' ? '分享' : 'Share'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Dismissible Smart Recap Banner */}
        {topRecap ? (
          <View
            style={[
              styles.recapBanner,
              {
                backgroundColor: colors.surface,
                borderRadius: isZine || isChrono ? 8 : 12,
                borderWidth: isZine ? 1.5 : StyleSheet.hairlineWidth,
                borderColor: isZine ? '#0D0D0D' : colors.border,
              },
            ]}
          >
            <Pressable
              onPress={() => handleOpenRecap(topRecap.period)}
              style={({ pressed }) => [
                styles.recapBannerBody,
                { opacity: pressed ? 0.76 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={topRecap.title}
            >
              <View
                style={[
                  styles.recapBadge,
                  {
                    backgroundColor: colors.accentSoft,
                    borderRadius: 6,
                  },
                ]}
              >
                <Ionicons name="sparkles" size={12} color={softAccentFg} />
                <Text style={[styles.recapBadgeText, { color: softAccentFg }]}>
                  {topRecap.badgeLabel}
                </Text>
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text
                  numberOfLines={1}
                  style={[styles.recapTitle, { color: colors.textPrimary }]}
                >
                  {topRecap.title}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[styles.recapSubtitle, { color: colors.textSecondary }]}
                >
                  {topRecap.subtitle}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </Pressable>
            <Pressable
              onPress={() => handleDismissRecap(topRecap.id)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={locale === 'zh-CN' ? '暂不提醒' : 'Dismiss recap banner'}
              style={({ pressed }) => [
                styles.recapDismissBtn,
                { opacity: pressed ? 0.55 : 1 },
              ]}
            >
              <Ionicons name="close" size={16} color={colors.textMuted} />
            </Pressable>
          </View>
        ) : null}

        {/* Merge Confirmation Toast */}
        {mergeToast && (
          <View
            style={[
              styles.toastBanner,
              {
                backgroundColor: colors.emeraldSoft,
                borderRadius: surface.buttonRadius,
              },
            ]}
          >
            <Ionicons name="checkmark-circle" size={16} color={colors.emerald} />
            <Text style={[typography.captionStrong, { color: colors.emerald, flex: 1 }]}>
              {mergeToast}
            </Text>
          </View>
        )}

        {/* 2. Tight 2x2 Typographic PR Wall + Collapsible Fitness Anchor */}
        <PrWallSection
          onSelectActivity={(id) => setSelectedActivityId(id)}
          anchorEditorOpen={anchorEditorOpen}
          onToggleAnchorEditor={() => setAnchorEditorOpen((prev) => !prev)}
        />

        {/* 2b. Reality-Calibrated VDOT Detraining & 5K / 10K / HM / FM Finish Forecast */}
        <RacePredictionCard />

        {/* 3. Minimalist CTL / ATL / TSB Card */}
        <FitnessCurveChart />

        {/* 4. Sleek Recent Runs Rows */}
        <View style={styles.recentSection}>
          {likelyDuplicates.length > 0 && (
            <View
              testID="duplicate-runs-banner"
              style={[styles.duplicateBanner, { borderColor: colors.border, borderRadius: surface.buttonRadius }]}
            >
              <Text style={[typography.caption, styles.duplicateBannerText, { color: colors.textSecondary }]}>
                {locale === 'zh-CN'
                  ? `发现 ${likelyDuplicates.length} 组疑似重复记录（如手动打卡与手表记录重合）`
                  : `Found ${likelyDuplicates.length} likely duplicate run pair(s)`}
              </Text>
              <Pressable
                testID="merge-duplicates-btn"
                accessibilityRole="button"
                disabled={mergingDuplicates}
                onPress={() => void handleMergeDuplicates()}
                style={({ pressed }) => [styles.duplicateMergeBtn, { opacity: pressed || mergingDuplicates ? 0.65 : 1 }]}
              >
                <Text style={[typography.captionStrong, { color: colors.accent }]}>
                  {locale === 'zh-CN' ? '合并去重' : 'Merge'}
                </Text>
              </Pressable>
            </View>
          )}
          <View style={styles.recentHeaderRow}>
            <Text style={[styles.recentSectionLabel, { color: colors.textSecondary }]}>
              {locale === 'zh-CN' ? '近期跑步' : 'RECENT RUNS'}
            </Text>
            <View style={styles.recentFilters}>
              {activities.length > 0 ? (
                <>
                  <Pressable
                    hitSlop={6}
                    onPress={() => setActivityFilter('all')}
                  >
                    <Text
                      style={[
                        styles.filterText,
                        {
                          color:
                            activityFilter === 'all' ? colors.textPrimary : colors.textMuted,
                          fontWeight: activityFilter === 'all' ? '700' : '500',
                        },
                      ]}
                    >
                      {locale === 'zh-CN'
                        ? `全部 (${activities.length})`
                        : `All (${activities.length})`}
                    </Text>
                  </Pressable>
                  {missingHrCount > 0 && (
                    <Pressable
                      hitSlop={6}
                      onPress={() =>
                        setActivityFilter((prev) =>
                          prev === 'missing_hr' ? 'all' : 'missing_hr',
                        )
                      }
                    >
                      <Text
                        style={[
                          styles.filterText,
                          {
                            color:
                              activityFilter === 'missing_hr'
                                ? colors.accent
                                : colors.textMuted,
                            fontWeight: activityFilter === 'missing_hr' ? '700' : '500',
                          },
                        ]}
                      >
                        {locale === 'zh-CN'
                          ? `待融合 (${missingHrCount})`
                          : `No HR (${missingHrCount})`}
                      </Text>
                    </Pressable>
                  )}
                </>
              ) : null}
              <Pressable
                onPress={openManualLogModal}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '手动补录跑步' : 'Log standalone run'}
                style={({ pressed }) => [
                  styles.manualLogBtn,
                  {
                    backgroundColor: colors.accentSoft,
                    borderRadius: isZine || isChrono ? 6 : 8,
                    borderWidth: isZine ? 1.5 : 0,
                    borderColor: isZine ? '#0D0D0D' : 'transparent',
                    opacity: pressed ? 0.72 : 1,
                  },
                ]}
              >
                <Ionicons name="add-outline" size={14} color={softAccentFg} />
                <Text style={[styles.manualLogBtnText, { color: softAccentFg }]}>
                  {isZh ? '手动补录' : 'Log Run'}
                </Text>
              </Pressable>
            </View>
          </View>

          {visibleActivities.length === 0 ? (
            <View style={[surface.cardStyle, styles.emptyCard]}>
              <Text style={[typography.caption, { color: colors.textSecondary }]}>
                {activityFilter === 'missing_hr'
                  ? locale === 'zh-CN'
                    ? '所有跑步记录均已包含心率数据'
                    : 'Every run already has heart-rate data'
                  : t('common.noData')}
              </Text>
            </View>
          ) : (
            <View style={styles.runsList}>
              {visibleActivities.map((act) => {
                const hasHr = act.avgHr !== undefined && act.avgHr > 0;
                return (
                  <Pressable
                    key={act.id}
                    onPress={() => setSelectedActivityId(act.id)}
                    style={({ pressed }) => [
                      surface.cardStyle,
                      styles.runCard,
                      { opacity: pressed ? 0.86 : 1 },
                    ]}
                  >
                    <View style={styles.runInfoCol}>
                      <Text
                        numberOfLines={1}
                        style={[styles.runTitle, { color: colors.textPrimary }]}
                      >
                        {act.title || (locale === 'zh-CN' ? '户外跑步' : 'Outdoor Run')}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[styles.runSubtitle, { color: colors.textSecondary }]}
                      >
                        {formatDistance(act.distanceMeters, unitSystem, 1)} ·{' '}
                        {formatPace(act.avgPaceSecPerKm, unitSystem)}
                        {act.avgGapSecPerKm !== undefined
                          ? ` · GAP ${formatPace(act.avgGapSecPerKm, unitSystem, false)}`
                          : ''}
                        {hasHr && (
                          <Text style={{ color: colors.success, fontWeight: '700' }}>
                            {` · ♥ ${act.avgHr} bpm`}
                          </Text>
                        )}
                      </Text>
                    </View>

                    {!hasHr ? (
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation();
                          handleOpenSensorHrMerge(act);
                        }}
                        style={({ pressed }) => [
                          styles.mergePillBtn,
                          {
                            backgroundColor: pressed
                              ? colors.accentPressed
                              : colors.accent,
                            borderRadius: mergeBtnRadius,
                          },
                        ]}
                      >
                        <Text
                          style={[styles.mergePillText, { color: colors.accentText }]}
                        >
                          {locale === 'zh-CN'
                            ? '融合 .gpx/.fit 心率'
                            : 'Merge .gpx/.fit HR'}
                        </Text>
                      </Pressable>
                    ) : (
                      <View style={styles.runRightVisual}>
                        <RouteSvg
                          trackpoints={act.trackpoints}
                          routePreview={act.routePreview}
                          width={40}
                          height={26}
                          padding={3}
                          strokeWidth={2}
                          showMarkers={false}
                          maxPoints={150}
                        />
                        <Ionicons
                          name="chevron-forward"
                          size={14}
                          color={colors.textMuted}
                        />
                      </View>
                    )}
                  </Pressable>
                );
              })}

              {activityFilter === 'all' &&
                filteredActivities.length > DEFAULT_VISIBLE_RUNS && (
                  <Pressable
                    onPress={() => setShowAllRuns((prev) => !prev)}
                    style={({ pressed }) => [
                      styles.expandRunsBtn,
                      { opacity: pressed ? 0.65 : 1 },
                    ]}
                  >
                    <Text
                      style={[styles.expandRunsText, { color: colors.textSecondary }]}
                    >
                      {showAllRuns
                        ? locale === 'zh-CN'
                          ? '收起历史记录 ▴'
                          : 'Show fewer ▴'
                        : locale === 'zh-CN'
                          ? `查看全部 ${filteredActivities.length} 条记录 ▾`
                          : `Show all ${filteredActivities.length} runs ▾`}
                    </Text>
                  </Pressable>
                )}
            </View>
          )}
        </View>

        {/* 5. Minimalist Shoe Rotation Card */}
        <ShoeTrackerSection />
      </ScrollView>

      {/* Modals (mutually exclusive visible flags prevent iOS dual-modal stacking glitches) */}
      <ActivityDetailModal
        visible={
          selectedActivity !== null &&
          mergeActivity === null &&
          shareActivity === null &&
          !recapModalVisible &&
          !manualLogVisible
        }
        activity={selectedActivity}
        onClose={handleCloseDetail}
        onOpenWatchHrMerge={handleOpenSensorHrMerge}
        onOpenShareCard={handleOpenShareCard}
      />

      {/* Standalone Manual Free Run Logging Modal */}
      <Modal
        visible={manualLogVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setManualLogVisible(false)}
      >
        <KeyboardSafeView isModal style={[styles.manualBackdrop, { backgroundColor: colors.overlay }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setManualLogVisible(false)} />
          <View style={[surface.cardStyle, styles.manualSheet]}>
            <View
              style={[
                styles.manualHeader,
                { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
              ]}
            >
              <Text style={[typography.h2, { color: colors.textPrimary }]}>
                {isZh ? '手动补录跑步' : 'Log Run'}
              </Text>
              <Pressable
                onPress={() => setManualLogVisible(false)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={isZh ? '关闭' : 'Close'}
                style={({ pressed }) => [
                  surface.subtleWellStyle,
                  styles.manualCloseShell,
                  { borderRadius: isZine || isChrono ? 6 : 10, opacity: pressed ? 0.7 : 1 },
                ]}
              >
                <Ionicons name="close" size={18} color={colors.textPrimary} />
              </Pressable>
            </View>

            <ScrollView
              style={styles.manualScroll}
              contentContainerStyle={styles.manualBody}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {/* Source Segmented Track */}
              <View
                style={[
                  styles.manualSegTrack,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: isZine || isChrono ? 8 : 10,
                  },
                ]}
              >
                {(
                  [
                    { id: 'manual' as const, label: isZh ? '户外手动' : 'Manual' },
                    { id: 'treadmill' as const, label: isZh ? '跑步机' : 'Treadmill' },
                  ] as const
                ).map((opt) => {
                  const active = manualSource === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => setManualSource(opt.id)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={[
                        styles.manualSegItem,
                        {
                          backgroundColor: active ? colors.surface : 'transparent',
                          borderRadius: isZine || isChrono ? 5 : 7,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.manualSegText,
                          {
                            color: active ? colors.textPrimary : colors.textSecondary,
                            fontWeight: active ? '700' : '500',
                          },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {/* Title + Date */}
              <View style={styles.manualTwoCol}>
                <View style={{ flex: 1.35, gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {isZh ? '标题（可选）' : 'Title (optional)'}
                  </Text>
                  <TextInput
                    value={manualTitle}
                    onChangeText={setManualTitle}
                    placeholder={
                      manualSource === 'treadmill'
                        ? isZh
                          ? '跑步机跑'
                          : 'Treadmill Run'
                        : isZh
                          ? '自由跑'
                          : 'Manual Run'
                    }
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.manualInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: 10,
                      },
                    ]}
                  />
                </View>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {isZh ? '日期（纯数字）' : 'Date (digits)'}
                  </Text>
                  <TextInput
                    value={manualDate}
                    onChangeText={(txt) => {
                      setManualDate(formatDigitsAsIsoDate(txt));
                      setManualError(null);
                    }}
                    keyboardType="number-pad"
                    maxLength={10}
                    placeholder="20261230"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.manualInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: 10,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      },
                    ]}
                  />
                </View>
              </View>

              {/* Distance + Duration */}
              <View style={styles.manualTwoCol}>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {isZh
                      ? `距离 (${unitSystem === 'imperial' ? 'mi' : 'km'})`
                      : `Distance (${unitSystem === 'imperial' ? 'mi' : 'km'})`}
                  </Text>
                  <TextInput
                    value={manualDist}
                    onChangeText={(txt) => {
                      setManualDist(txt);
                      setManualError(null);
                    }}
                    keyboardType="decimal-pad"
                    placeholder={unitSystem === 'imperial' ? '3.10' : '5.00'}
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.manualInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: 10,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      },
                    ]}
                  />
                </View>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {isZh ? '用时（纯数字补冒号）' : 'Duration (digits)'}
                  </Text>
                  <TextInput
                    value={manualDur}
                    onChangeText={(txt) => {
                      setManualDur(formatDigitsAsDuration(txt));
                      setManualError(null);
                    }}
                    keyboardType="number-pad"
                    placeholder="2830"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.manualInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: 10,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      },
                    ]}
                  />
                </View>
              </View>

              {manualPacePreview ? (
                <Text style={[styles.manualPacePreview, { color: colors.textSecondary }]}>
                  {isZh ? '预计平均配速：' : 'Estimated pace: '}
                  <Text style={{ color: colors.textPrimary, fontWeight: '700' }}>
                    {formatPace(manualPacePreview.paceSecPerKm, unitSystem)}
                  </Text>
                </Text>
              ) : null}

              {/* Optional Heart Rate & Cadence */}
              <View style={styles.manualTwoCol}>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {isZh ? '均心率 (选填)' : 'Avg HR'}
                  </Text>
                  <TextInput
                    value={manualAvgHr}
                    onChangeText={(txt) => {
                      setManualAvgHr(txt.replace(/\D/g, '').slice(0, 3));
                      setManualError(null);
                    }}
                    keyboardType="number-pad"
                    placeholder="145"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.manualInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: 10,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      },
                    ]}
                  />
                </View>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {isZh ? '最高心率' : 'Max HR'}
                  </Text>
                  <TextInput
                    value={manualMaxHr}
                    onChangeText={(txt) => {
                      setManualMaxHr(txt.replace(/\D/g, '').slice(0, 3));
                      setManualError(null);
                    }}
                    keyboardType="number-pad"
                    placeholder="168"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.manualInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: 10,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      },
                    ]}
                  />
                </View>
                <View style={{ flex: 1, gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {isZh ? '步频 (spm)' : 'Cadence'}
                  </Text>
                  <TextInput
                    value={manualCadence}
                    onChangeText={(txt) => {
                      setManualCadence(txt.replace(/\D/g, '').slice(0, 3));
                      setManualError(null);
                    }}
                    keyboardType="number-pad"
                    placeholder="176"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.manualInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: 10,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      },
                    ]}
                  />
                </View>
              </View>

              {/* RPE 1–10 */}
              <View style={{ gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {isZh ? '体感 RPE（1–10，选填）' : 'RPE (1–10, optional)'}
                  </Text>
                  {manualRpe !== undefined ? (
                    <Text style={[typography.micro, { color: colors.accent, fontWeight: '700', fontVariant: ['tabular-nums'] }]}>
                      {manualRpe}/10
                    </Text>
                  ) : null}
                </View>
                <View style={{ flexDirection: 'row', gap: 4 }}>
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => {
                    const active = manualRpe === val;
                    return (
                      <Pressable
                        key={val}
                        onPress={() => setManualRpe((prev) => (prev === val ? undefined : val))}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={[
                          styles.manualRpeBtn,
                          {
                            backgroundColor: active ? colors.accent : colors.surfaceMuted,
                            borderRadius: 6,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: active ? '700' : '500',
                            fontVariant: ['tabular-nums'],
                            color: active ? colors.accentText : colors.textSecondary,
                          }}
                        >
                          {val}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Shoe Selector */}
              {activeShoes.length > 0 ? (
                <View style={{ gap: 6 }}>
                  <Text style={[typography.label, { color: colors.textMuted }]}>
                    {isZh ? '跑鞋（选填）' : 'Shoe (optional)'}
                  </Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ gap: 6 }}
                  >
                    <Pressable
                      onPress={() => setManualShoeId(undefined)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: !manualShoeId }}
                      style={[
                        styles.manualShoeChip,
                        {
                          backgroundColor: !manualShoeId ? colors.accent : colors.surfaceMuted,
                          borderRadius: 8,
                        },
                      ]}
                    >
                      {!manualShoeId ? (
                        <Ionicons name="checkmark" size={12} color={colors.accentText} />
                      ) : null}
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: '600',
                          color: !manualShoeId ? colors.accentText : colors.textSecondary,
                        }}
                      >
                        {isZh ? '不指定' : 'None'}
                      </Text>
                    </Pressable>
                    {activeShoes.map((s) => {
                      const active = manualShoeId === s.id;
                      return (
                        <Pressable
                          key={s.id}
                          onPress={() => setManualShoeId(s.id)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          style={[
                            styles.manualShoeChip,
                            {
                              backgroundColor: active ? colors.accent : colors.surfaceMuted,
                              borderRadius: 8,
                            },
                          ]}
                        >
                          {active ? (
                            <Ionicons name="checkmark" size={12} color={colors.accentText} />
                          ) : null}
                          <Text
                            style={{
                              fontSize: 12,
                              fontWeight: '600',
                              color: active ? colors.accentText : colors.textPrimary,
                            }}
                          >
                            {s.name}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>
              ) : null}

              {/* Notes */}
              <View style={{ gap: 6 }}>
                <Text style={[typography.label, { color: colors.textMuted }]}>
                  {isZh ? '备注（选填）' : 'Notes (optional)'}
                </Text>
                <TextInput
                  value={manualNotes}
                  onChangeText={setManualNotes}
                  multiline
                  numberOfLines={3}
                  placeholder={isZh ? '记录体感、路线或天气...' : 'Feel, route, or weather notes...'}
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.manualInput,
                    {
                      backgroundColor: colors.surfaceMuted,
                      color: colors.textPrimary,
                      borderRadius: 10,
                      minHeight: 68,
                      textAlignVertical: 'top',
                    },
                  ]}
                />
              </View>

              {manualError ? (
                <Text style={[typography.caption, { color: colors.danger }]}>
                  {manualError}
                </Text>
              ) : null}

              <View style={styles.manualFooterRow}>
                <Pressable
                  onPress={() => setManualLogVisible(false)}
                  disabled={savingManual}
                  style={[
                    surface.subtleWellStyle,
                    styles.manualSecondaryBtn,
                    { borderRadius: surface.buttonRadius },
                  ]}
                >
                  <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                    {t('common.cancel')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleSaveManualRun()}
                  disabled={savingManual}
                  style={[
                    styles.manualPrimaryBtn,
                    {
                      flex: 1,
                      backgroundColor: colors.accent,
                      borderRadius: surface.buttonRadius,
                      opacity: savingManual ? 0.65 : 1,
                    },
                  ]}
                >
                  <Text style={[typography.bodyStrong, { color: colors.accentText }]}>
                    {savingManual
                      ? isZh
                        ? '保存中...'
                        : 'Saving...'
                      : isZh
                        ? '保存记录'
                        : 'Save Run'}
                  </Text>
                </Pressable>
              </View>
            </ScrollView>
          </View>
        </KeyboardSafeView>
      </Modal>

      <WatchHrMergeModal
        visible={mergeActivity !== null}
        activity={mergeActivity}
        onClose={() => setMergeActivityId(null)}
        onMerged={handleHrMerged}
      />

      <ShareRunCardModal
        visible={shareActivity !== null}
        activity={shareActivity}
        initialVariant={shareInitialVariant}
        onClose={() => setShareActivityId(null)}
      />

      <RecapPosterModal
        visible={recapModalVisible}
        initialPeriod={recapInitialPeriod}
        onClose={() => setRecapModalVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 32,
    gap: 14,
  },
  screenHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerTitleBlock: {
    flex: 1,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.0,
    textTransform: 'uppercase',
  },
  vdotHeadline: {
    fontSize: 20,
    lineHeight: 25,
    fontWeight: '800',
    letterSpacing: -0.4,
    fontVariant: ['tabular-nums'],
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 36,
    paddingHorizontal: 12,
  },
  shareStickerText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  recapBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingLeft: 12,
    paddingRight: 8,
    gap: 8,
  },
  recapBannerBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  recapBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 4,
    flexShrink: 0,
  },
  recapBadgeText: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  recapTitle: {
    fontSize: 12.5,
    lineHeight: 16,
    fontWeight: '600',
  },
  recapSubtitle: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '400',
  },
  recapDismissBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  recentSection: {
    gap: 8,
  },
  duplicateBanner: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  duplicateBannerText: {
    flex: 1,
    fontVariant: ['tabular-nums'],
  },
  duplicateMergeBtn: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: 7,
  },
  recentHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  recentSectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  recentFilters: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  filterText: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  manualLogBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    height: 26,
  },
  manualLogBtnText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  manualBackdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 16,
  },
  manualSheet: {
    maxHeight: '88%',
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    overflow: 'hidden',
  },
  manualHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  manualCloseShell: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualScroll: {
    flexShrink: 1,
  },
  manualBody: {
    padding: 16,
    gap: 12,
  },
  manualSegTrack: {
    flexDirection: 'row',
    padding: 3,
    gap: 3,
  },
  manualSegItem: {
    flex: 1,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualSegText: {
    fontSize: 13,
    lineHeight: 16,
  },
  manualTwoCol: {
    flexDirection: 'row',
    gap: 8,
  },
  manualInput: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  manualPacePreview: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  manualRpeBtn: {
    flex: 1,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualShoeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 32,
  },
  manualFooterRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  manualSecondaryBtn: {
    height: 44,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualPrimaryBtn: {
    height: 44,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCard: {
    padding: 14,
    alignItems: 'center',
  },
  runsList: {
    gap: 10,
  },
  runCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
    gap: 10,
  },
  runInfoCol: {
    flex: 1,
    minWidth: 0,
  },
  runTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  runSubtitle: {
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  mergePillBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexShrink: 0,
  },
  mergePillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  runRightVisual: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  expandRunsBtn: {
    alignItems: 'center',
    paddingVertical: 4,
  },
  expandRunsText: {
    fontSize: 11,
    fontWeight: '600',
  },
});
