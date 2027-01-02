import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutChangeEvent,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import { InfoTipButton } from '../common/InfoTipButton';
import {
  alignTrackOvalTrajectory,
  buildKmSplitsFromTrackpoints,
  computeActivityAverageGap,
  computeRtss,
  computeTrackpointsHash,
  computeTrimp,
  computeWorkoutDate,
  estimateThresholdPaceFromVdot,
  formatDistance,
  formatDuration,
  formatPace,
  kmToMeters,
  METERS_PER_MILE,
  milesToMeters,
  reconcileLapsWithActivity,
  reconcileTrackpointsToDistance,
  serializeActivityToGpx,
  toActivityDayKey,
  type ActivityRecord,
  type TrackPoint,
} from '@openrunner/core';
import { useCoreApp, useTheme } from '../../store/AppContext';
import {
  formatDigitsAsDuration,
  formatDigitsAsIsoDate,
  formatSecondsToDurationInput,
  parseDurationInput,
  parseIsoDateInput,
} from '../../utils/digitTimeInput';
import { ElevationProfileSvg, RouteSvg, type RouteColorMode } from './RouteSvg';
import {
  exportOrShareTextFile,
  formatActivitySourceLabel,
  formatElevation,
  formatHrSourceLabel,
  formatShortDate,
  sanitizeFilenameSegment,
} from './statsHelpers';

export interface ActivityDetailModalProps {
  visible: boolean;
  activity: ActivityRecord | null;
  onClose: () => void;
  onOpenWatchHrMerge: (activity: ActivityRecord) => void;
  onOpenShareCard: (activity: ActivityRecord) => void;
  onDeleted?: (activityId: string) => void;
}

export function ActivityDetailModal({
  visible,
  activity,
  onClose,
  onOpenWatchHrMerge,
  onOpenShareCard,
  onDeleted,
}: ActivityDetailModalProps): React.ReactElement | null {
  const {
    profile,
    shoes,
    prs,
    activePlan,
    activities,
    unitSystem,
    locale,
    theme,
    t,
    saveActivity,
    deleteActivity,
    updateWorkoutStatus,
    loadActivityTrackpoints,
  } = useCoreApp();
  const { colors, surface, typography } = theme;
  const insets = useSafeAreaInsets();
  const topSafePad =
    Platform.OS === 'android'
      ? Math.max(insets.top, StatusBar.currentHeight ?? 0)
      : insets.top;
  const isZh = locale === 'zh-CN';
  const activeShoes = useMemo(() => shoes.filter((s) => !s.isRetired), [shoes]);

  const [hydratedTrackpoints, setHydratedTrackpoints] = useState<{
    activityId: string;
    updatedAt?: string;
    points: TrackPoint[];
  } | null>(null);

  const hasInlineTrackpoints = Boolean(activity?.trackpoints && activity.trackpoints.length > 0);
  const needsLazyHydration =
    visible &&
    Boolean(activity) &&
    !hasInlineTrackpoints &&
    (activity?.trackpointCount ?? 0) > 0;

  useEffect(() => {
    if (!needsLazyHydration || !activity) return;
    let cancelled = false;
    const targetId = activity.id;
    const targetUpdatedAt = activity.updatedAt;
    void loadActivityTrackpoints(targetId)
      .then((pts) => {
        if (!cancelled) {
          setHydratedTrackpoints({
            activityId: targetId,
            updatedAt: targetUpdatedAt,
            points: pts,
          });
        }
      })
      .catch(() => {
        // Keep modal usable with summary metadata if lazy hydration fails
      });
    return () => {
      cancelled = true;
    };
  }, [needsLazyHydration, activity?.id, activity?.updatedAt, loadActivityTrackpoints]);

  const resolvedTrackpoints = useMemo<TrackPoint[]>(() => {
    if (!activity) return [];
    if (activity.trackpoints && activity.trackpoints.length > 0) {
      return activity.trackpoints;
    }
    if (
      hydratedTrackpoints &&
      hydratedTrackpoints.activityId === activity.id &&
      hydratedTrackpoints.updatedAt === activity.updatedAt
    ) {
      return hydratedTrackpoints.points;
    }
    return [];
  }, [activity, hydratedTrackpoints]);

  const displayTrackpoints = useMemo(() => {
    // Skip re-aligning activities already aligned at save time (v1.0.1 legacy)
    if (activity?.distanceAudit?.notes?.includes('track_oval_aligned')) {
      return resolvedTrackpoints;
    }
    return alignTrackOvalTrajectory(resolvedTrackpoints).trackpoints;
  }, [activity?.id, resolvedTrackpoints, activity?.distanceAudit?.notes]);
  const selectableShoes = useMemo(() => {
    const currentRetired = activity?.shoeId
      ? shoes.find((s) => s.id === activity.shoeId && s.isRetired)
      : undefined;
    return currentRetired ? [...activeShoes, currentRetired] : activeShoes;
  }, [activeShoes, shoes, activity?.shoeId]);

  const [routeMode, setRouteMode] = useState<RouteColorMode>('pace');
  const [splitView, setSplitView] = useState<'km' | 'laps'>('km');
  const [mapWidth, setMapWidth] = useState(320);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportNoticeIsError, setExportNoticeIsError] = useState(false);
  const [exportingGpx, setExportingGpx] = useState(false);
  const [editingCalibration, setEditingCalibration] = useState(false);
  const [calTitle, setCalTitle] = useState('');
  const [calDate, setCalDate] = useState('');
  const [calDist, setCalDist] = useState('');
  const [calDur, setCalDur] = useState('');
  const [calAvgHr, setCalAvgHr] = useState('');
  const [calMaxHr, setCalMaxHr] = useState('');
  const [calCadence, setCalCadence] = useState('');
  const [calRpe, setCalRpe] = useState<number | undefined>(undefined);
  const [calNotes, setCalNotes] = useState('');
  const [calPlannedWorkoutId, setCalPlannedWorkoutId] = useState<string | undefined>(undefined);
  const [calShoeId, setCalShoeId] = useState<string | undefined>(undefined);
  const [calError, setCalError] = useState<string | null>(null);
  const [savingCal, setSavingCal] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const latestIdentityRef = useRef<{ visible: boolean; id?: string; updatedAt?: string }>({
    visible,
    id: activity?.id,
    updatedAt: activity?.updatedAt,
  });
  latestIdentityRef.current = {
    visible,
    id: activity?.id,
    updatedAt: activity?.updatedAt,
  };

  useEffect(() => {
    setDeleteConfirmOpen(false);
    setDeleting(false);
    setSavingCal(false);
    setSplitView('km');
    if (!visible) {
      setEditingCalibration(false);
      setCalError(null);
    }
  }, [visible, activity?.id]);

  const handleDeleteActivity = async (): Promise<void> => {
    if (!activity || deleting) return;
    setDeleting(true);
    try {
      await deleteActivity(activity.id);
      onDeleted?.(activity.id);
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  const planWorkoutOptions = useMemo(() => {
    if (!activePlan?.plan?.weeks) return [];
    const anchorDay =
      parseIsoDateInput(calDate).isoDate ??
      (activity ? toActivityDayKey(activity.startedAt) : '');
    const anchorMs = anchorDay ? Date.parse(`${anchorDay}T12:00:00Z`) : Number.NaN;
    const flat: Array<{
      id: string;
      date: string;
      title: string;
      diffMs: number;
    }> = [];
    for (const week of activePlan.plan.weeks) {
      for (const wo of week.workouts) {
        if (wo.type === 'rest') continue;
        const woDate =
          wo.date ??
          (activePlan.plan.meta.startDate
            ? computeWorkoutDate(activePlan.plan.meta.startDate, week.weekNumber, wo.dayOfWeek)
            : '');
        const woMs = woDate ? Date.parse(`${woDate}T12:00:00Z`) : Number.NaN;
        const diffMs =
          Number.isFinite(anchorMs) && Number.isFinite(woMs)
            ? Math.abs(woMs - anchorMs)
            : Number.MAX_SAFE_INTEGER;
        const shortTitle =
          wo.primary?.title?.trim() ||
          wo.type.toUpperCase();
        flat.push({
          id: wo.id,
          date: woDate,
          title: shortTitle,
          diffMs,
        });
      }
    }
    flat.sort((a, b) => {
      if (a.diffMs !== b.diffMs) return a.diffMs - b.diffMs;
      return a.date.localeCompare(b.date);
    });
    const top = flat.slice(0, 20);
    if (calPlannedWorkoutId && !top.some((item) => item.id === calPlannedWorkoutId)) {
      const linked = flat.find((item) => item.id === calPlannedWorkoutId);
      if (linked) top.unshift(linked);
    }
    return top;
  }, [activePlan, activity, calDate, calPlannedWorkoutId]);

  const openCalibrationEditor = () => {
    if (!activity) return;
    setCalTitle(activity.title ?? '');
    setCalDate(toActivityDayKey(activity.startedAt));
    const distUnit =
      unitSystem === 'imperial'
        ? activity.distanceMeters / 1609.344
        : activity.distanceMeters / 1000;
    setCalDist(distUnit > 0 ? distUnit.toFixed(2) : '');
    setCalDur(formatSecondsToDurationInput(activity.movingSec || activity.elapsedSec));
    setCalAvgHr(activity.avgHr ? String(activity.avgHr) : '');
    setCalMaxHr(activity.maxHr ? String(activity.maxHr) : '');
    setCalCadence(activity.avgCadenceSpm ? String(activity.avgCadenceSpm) : '');
    setCalRpe(activity.rpe);
    setCalNotes(activity.notes ?? '');
    setCalPlannedWorkoutId(activity.plannedWorkoutId);
    setCalShoeId(activity.shoeId);
    setCalError(null);
    setEditingCalibration(true);
  };

  const handleSaveCalibration = async (): Promise<void> => {
    if (!activity || savingCal) return;
    const targetActivity = activity;
    const targetId = targetActivity.id;
    const targetUpdatedAt = targetActivity.updatedAt;
    const isStillTarget = () =>
      latestIdentityRef.current.visible &&
      latestIdentityRef.current.id === targetId &&
      latestIdentityRef.current.updatedAt === targetUpdatedAt;

    const distVal = Number(calDist.replace(',', '.'));
    if (!Number.isFinite(distVal) || distVal <= 0) {
      setCalError(isZh ? '请输入有效距离（例如 6.00）' : 'Enter a valid distance (e.g. 6.00).');
      return;
    }
    const nextMeters = Math.round(
      unitSystem === 'imperial' ? milesToMeters(distVal) : kmToMeters(distVal),
    );
    const durRes = parseDurationInput(calDur);
    if (durRes.error === 'seconds_overflow' || durRes.error === 'minutes_overflow') {
      setCalError(isZh ? '用时的分或秒需小于 60' : 'Minutes and seconds must be under 60.');
      return;
    }
    const nextMovingSec = durRes.seconds ?? (targetActivity.movingSec || targetActivity.elapsedSec);
    const nextElapsedSec = Math.max(
      nextMovingSec,
      targetActivity.elapsedSec === targetActivity.movingSec
        ? nextMovingSec
        : targetActivity.elapsedSec,
    );
    const nextPaceSecPerKm =
      nextMeters > 0 && nextMovingSec > 0
        ? Math.round((nextMovingSec / nextMeters) * 1000)
        : targetActivity.avgPaceSecPerKm;

    const origDayKey = toActivityDayKey(targetActivity.startedAt);
    let nextStartedAt = targetActivity.startedAt;
    let nextEndedAt = targetActivity.endedAt;
    const trimmedDate = calDate.trim();
    if (trimmedDate.length > 0) {
      const parsedDate = parseIsoDateInput(trimmedDate);
      if (!parsedDate.isoDate) {
        setCalError(
          isZh
            ? '请输入有效日期数字（如 20261230）'
            : 'Enter valid date digits (e.g. 20261230).',
        );
        return;
      }
      if (parsedDate.isoDate !== origDayKey) {
        const [y, m, d] = parsedDate.isoDate.split('-').map(Number);
        const origDt = new Date(targetActivity.startedAt);
        const hh = Number.isFinite(origDt.getTime()) ? origDt.getHours() : 8;
        const mm = Number.isFinite(origDt.getTime()) ? origDt.getMinutes() : 0;
        const ss = Number.isFinite(origDt.getTime()) ? origDt.getSeconds() : 0;
        const shiftedStart = new Date(y!, m! - 1, d!, hh, mm, ss);
        nextStartedAt = shiftedStart.toISOString();
        nextEndedAt = new Date(shiftedStart.getTime() + nextElapsedSec * 1000).toISOString();
      } else if (nextElapsedSec !== targetActivity.elapsedSec) {
        const origStartMs = Date.parse(targetActivity.startedAt);
        if (Number.isFinite(origStartMs)) {
          nextEndedAt = new Date(origStartMs + nextElapsedSec * 1000).toISOString();
        }
      }
    }

    const hrNum = Number(calAvgHr.replace(/\D/g, ''));
    const nextAvgHr =
      calAvgHr.trim().length === 0
        ? undefined
        : Number.isFinite(hrNum) && hrNum >= 40 && hrNum <= 240
          ? Math.round(hrNum)
          : targetActivity.avgHr;
    const maxHrRaw = calMaxHr.replace(/\D/g, '');
    const maxHrNum = Number(maxHrRaw);
    if (
      calMaxHr.trim().length > 0 &&
      (!Number.isFinite(maxHrNum) || maxHrNum < 40 || maxHrNum > 240)
    ) {
      setCalError(
        isZh
          ? '最高心率需在 40–240 bpm 之间'
          : 'Max HR must be between 40 and 240 bpm.',
      );
      return;
    }
    const nextMaxHr =
      calMaxHr.trim().length === 0 ? undefined : Math.round(maxHrNum);
    const cadNum = Number(calCadence.replace(/\D/g, ''));
    const nextCadence =
      calCadence.trim().length === 0
        ? undefined
        : Number.isFinite(cadNum) && cadNum >= 100 && cadNum <= 250
          ? Math.round(cadNum)
          : targetActivity.avgCadenceSpm;
    const nextNotes = calNotes.trim() || undefined;
    const prevPlannedWorkoutId = targetActivity.plannedWorkoutId;
    const nextPlannedWorkoutId = calPlannedWorkoutId;

    const distanceChanged = nextMeters !== targetActivity.distanceMeters;
    const durationChanged =
      nextMovingSec !== (targetActivity.movingSec || targetActivity.elapsedSec);

    setSavingCal(true);
    setCalError(null);
    let savedUpdatedAt: string | undefined;
    try {
      let sourceTrackpoints = resolvedTrackpoints;
      const needsRequiredTrackpoints =
        (targetActivity.trackpointCount ?? 0) > 0 && (distanceChanged || durationChanged);
      if (sourceTrackpoints.length === 0 && needsRequiredTrackpoints) {
        sourceTrackpoints = await loadActivityTrackpoints(targetId);
        if (!isStillTarget()) {
          return;
        }
        if (sourceTrackpoints.length === 0) {
          throw new Error(
            isZh
              ? '无法加载该活动的轨迹点，已中止校准以避免数据不一致。'
              : 'Could not load required trackpoints; calibration aborted to prevent inconsistent data.',
          );
        }
      }
      if (!isStillTarget()) {
        return;
      }

      const hasTracks = sourceTrackpoints.length >= 2;
      const nextTrackpoints =
        hasTracks && distanceChanged
          ? reconcileTrackpointsToDistance(sourceTrackpoints, nextMeters)
          : sourceTrackpoints.length > 0
            ? sourceTrackpoints
            : targetActivity.trackpoints;
      const nextGapRaw =
        hasTracks && distanceChanged && nextTrackpoints
          ? computeActivityAverageGap(nextTrackpoints)
          : null;
      const nextAvgGapSecPerKm =
        nextGapRaw !== null ? Math.round(nextGapRaw) : targetActivity.avgGapSecPerKm;
      const canRebuildKmLaps =
        hasTracks &&
        nextTrackpoints &&
        (targetActivity.laps.length === 0 ||
          targetActivity.laps.every((l) => /^KM\s+\d+/i.test(l.label)));
      const nextLaps =
        !distanceChanged && !durationChanged
          ? targetActivity.laps
          : canRebuildKmLaps
            ? buildKmSplitsFromTrackpoints(nextTrackpoints!)
            : reconcileLapsWithActivity(
                targetActivity.laps,
                nextTrackpoints,
                nextMeters,
                nextMovingSec,
              );

      const thresholdPace =
        profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot);
      const loadPaceSecPerKm = nextAvgGapSecPerKm ?? nextPaceSecPerKm;
      const nextRtss =
        loadPaceSecPerKm > 0 && nextMovingSec > 0
          ? Math.round(computeRtss(nextMovingSec, loadPaceSecPerKm, thresholdPace) * 10) / 10
          : targetActivity.computedRtss;
      const nextTrimp =
        nextAvgHr !== undefined && nextAvgHr > 0 && nextMovingSec > 0
          ? Math.round(
              computeTrimp(
                nextMovingSec,
                nextAvgHr,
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

      const nextKmSplits =
        hasTracks && nextTrackpoints
          ? buildKmSplitsFromTrackpoints(nextTrackpoints, 1000, 'KM')
          : distanceChanged
            ? undefined
            : targetActivity.kmSplits;
      const nextTrackpointsHash =
        nextTrackpoints && nextTrackpoints.length > 0
          ? computeTrackpointsHash(nextTrackpoints)
          : Array.isArray(nextTrackpoints)
            ? undefined
            : targetActivity.trackpointsHash;

      if (!isStillTarget()) {
        return;
      }

      const saved = await saveActivity({
        ...targetActivity,
        title: calTitle.trim() || targetActivity.title,
        startedAt: nextStartedAt,
        endedAt: nextEndedAt,
        distanceMeters: nextMeters,
        movingSec: nextMovingSec,
        elapsedSec: nextElapsedSec,
        avgPaceSecPerKm: nextPaceSecPerKm,
        avgGapSecPerKm: nextAvgGapSecPerKm,
        avgHr: nextAvgHr,
        maxHr: nextMaxHr,
        avgCadenceSpm: nextCadence,
        rpe: calRpe,
        notes: nextNotes,
        plannedWorkoutId: nextPlannedWorkoutId,
        shoeId: calShoeId,
        computedRtss: nextRtss,
        computedTrimp: nextTrimp,
        laps: nextLaps,
        trackpoints: nextTrackpoints,
        kmSplits: nextKmSplits,
        trackpointsHash: nextTrackpointsHash,
        updatedAt: new Date().toISOString(),
      });
      savedUpdatedAt = saved.updatedAt;
      if (activePlan && prevPlannedWorkoutId !== nextPlannedWorkoutId) {
        if (nextPlannedWorkoutId) {
          const existsNext = activePlan.plan.weeks.some((w) =>
            w.workouts.some((wo) => wo.id === nextPlannedWorkoutId),
          );
          if (existsNext) {
            await updateWorkoutStatus(activePlan.id, nextPlannedWorkoutId, 'completed', saved.id);
          }
        }
        if (prevPlannedWorkoutId) {
          const existsPrev = activePlan.plan.weeks.some((w) =>
            w.workouts.some((wo) => wo.id === prevPlannedWorkoutId),
          );
          if (existsPrev) {
            const replacement = activities
              .filter((a) => a.id !== saved.id && a.plannedWorkoutId === prevPlannedWorkoutId)
              .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
            if (replacement) {
              await updateWorkoutStatus(activePlan.id, prevPlannedWorkoutId, 'completed', replacement.id);
            } else {
              await updateWorkoutStatus(activePlan.id, prevPlannedWorkoutId, 'planned', '');
            }
          }
        }
      }
      const isStillSamePostSave = () =>
        latestIdentityRef.current.visible &&
        latestIdentityRef.current.id === targetId &&
        (latestIdentityRef.current.updatedAt === targetUpdatedAt ||
          (savedUpdatedAt !== undefined &&
            latestIdentityRef.current.updatedAt === savedUpdatedAt));
      if (!isStillSamePostSave()) {
        return;
      }
      setEditingCalibration(false);
      setExportNoticeIsError(false);
      setExportNotice(
        distanceChanged || durationChanged
          ? isZh
            ? '已校准距离与配速'
            : 'Calibrated distance & pace'
          : isZh
            ? '已保存活动修改'
            : 'Changes saved',
      );
      setTimeout(() => setExportNotice(null), 2400);
    } catch (err) {
      if (
        latestIdentityRef.current.visible &&
        latestIdentityRef.current.id === targetId &&
        (latestIdentityRef.current.updatedAt === targetUpdatedAt ||
          (savedUpdatedAt !== undefined &&
            latestIdentityRef.current.updatedAt === savedUpdatedAt))
      ) {
        setCalError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSavingCal(false);
    }
  };

  const shoe = useMemo(
    () => (activity?.shoeId ? shoes.find((s) => s.id === activity.shoeId) : undefined),
    [shoes, activity?.shoeId],
  );

  const activityPrs = useMemo(
    () => (activity ? prs.filter((p) => p.activityId === activity.id) : []),
    [prs, activity],
  );

  const reconciledTrackpoints = useMemo(
    () =>
      resolvedTrackpoints.length >= 2 && activity && activity.distanceMeters > 0
        ? reconcileTrackpointsToDistance(resolvedTrackpoints, activity.distanceMeters)
        : resolvedTrackpoints,
    [resolvedTrackpoints, activity?.distanceMeters],
  );
  const reconciledLaps = useMemo(
    () =>
      activity
        ? reconcileLapsWithActivity(
            activity.laps,
            reconciledTrackpoints,
            activity.distanceMeters,
            activity.movingSec || activity.elapsedSec,
          )
        : [],
    [activity, reconciledTrackpoints],
  );

  const splitUnitDistM = unitSystem === 'imperial' ? METERS_PER_MILE : 1000;
  const splitUnitPrefix = unitSystem === 'imperial' ? 'MI' : 'KM';
  const perUnitSplits = useMemo(() => {
    if (reconciledTrackpoints && reconciledTrackpoints.length >= 2) {
      return buildKmSplitsFromTrackpoints(reconciledTrackpoints, splitUnitDistM, splitUnitPrefix);
    }
    if (unitSystem === 'metric' && activity?.kmSplits && activity.kmSplits.length > 0) {
      return activity.kmSplits;
    }
    return [];
  }, [reconciledTrackpoints, splitUnitDistM, splitUnitPrefix, unitSystem, activity?.kmSplits]);
  const hasDistinctLaps = useMemo(() => {
    if (!activity || reconciledLaps.length === 0) return false;
    if (perUnitSplits.length === 0) return true;
    return !(
      reconciledLaps.length === perUnitSplits.length &&
      reconciledLaps.every((l, i) => l.label === perUnitSplits[i]?.label)
    );
  }, [activity, reconciledLaps, perUnitSplits]);
  const isKmSplitMode = perUnitSplits.length > 0 && (splitView === 'km' || !hasDistinctLaps);
  const activeSplits = useMemo(() => {
    if (!activity) return [];
    if (isKmSplitMode) {
      return perUnitSplits;
    }
    return reconciledLaps;
  }, [activity, isKmSplitMode, perUnitSplits, reconciledLaps]);

  const lapPaceBounds = useMemo(() => {
    if (activeSplits.length === 0) return { fastest: 240, slowest: 360 };
    const fullSplits = isKmSplitMode
      ? activeSplits.filter((l) => l.distanceMeters >= splitUnitDistM * 0.25)
      : activeSplits;
    const pool = fullSplits.length > 0 ? fullSplits : activeSplits;
    let fastest = Infinity;
    let slowest = 0;
    for (const lap of pool) {
      if (lap.avgPaceSecPerKm > 0) {
        if (lap.avgPaceSecPerKm < fastest) fastest = lap.avgPaceSecPerKm;
        if (lap.avgPaceSecPerKm > slowest) slowest = lap.avgPaceSecPerKm;
      }
    }
    return {
      fastest: Number.isFinite(fastest) ? fastest : 240,
      slowest: Math.max(slowest, (Number.isFinite(fastest) ? fastest : 240) + 15),
    };
  }, [activeSplits, isKmSplitMode, splitUnitDistM]);

  if (!activity) return null;

  const hasHr = activity.avgHr !== undefined && activity.avgHr > 0;
  const hasPerSecondHr = Boolean(
    resolvedTrackpoints.some((tp) => tp.hrBpm !== undefined && tp.hrBpm > 0),
  );
  const primaryLoadLabel =
    activity.computedTrimp !== undefined
      ? `TRIMP ${Math.round(activity.computedTrimp)}`
      : activity.computedRtss !== undefined
        ? `rTSS ${Math.round(activity.computedRtss)}`
        : '--';

  const handleMapLayout = (e: LayoutChangeEvent) => {
    const w = Math.floor(e.nativeEvent.layout.width);
    if (w > 100 && w !== mapWidth) {
      setMapWidth(w);
    }
  };

  const handleExportGpx = async () => {
    if (exportingGpx) return;
    setExportingGpx(true);
    try {
      const exportTrackpoints =
        resolvedTrackpoints.length > 0
          ? resolvedTrackpoints
          : (activity.trackpointCount ?? 0) > 0
            ? await loadActivityTrackpoints(activity.id)
            : resolvedTrackpoints;
      const gpx = serializeActivityToGpx(
        exportTrackpoints.length > 0 ? { ...activity, trackpoints: exportTrackpoints } : activity,
      );
      const filename = `openrunner-${toActivityDayKey(activity.startedAt)}-${sanitizeFilenameSegment(
        activity.title || 'run',
      )}.gpx`;
      const res = await exportOrShareTextFile({
        filename,
        content: gpx,
        mimeType: 'application/gpx+xml',
        dialogTitle: t('stats.exportGpx'),
      });
      setExportNoticeIsError(false);
      setExportNotice(
        res.method === 'download'
          ? `Downloaded ${res.filename}`
          : res.method === 'share'
            ? 'Shared GPX 1.1'
            : t('common.copied'),
      );
      setTimeout(() => setExportNotice(null), 2600);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setExportNoticeIsError(true);
      setExportNotice(isZh ? `导出 GPX 失败：${msg}` : `GPX export failed: ${msg}`);
      setTimeout(() => setExportNotice(null), 3500);
    } finally {
      setExportingGpx(false);
    }
  };

  const telemetryRows: Array<
    [
      { label: string; value: string; accentColor: string },
      { label: string; value: string; accentColor: string },
    ]
  > = [
    [
      {
        label: t('common.distance'),
        value: formatDistance(activity.distanceMeters, unitSystem, 2),
        accentColor: colors.textPrimary,
      },
      {
        label: t('run.avgPace'),
        value: formatPace(activity.avgPaceSecPerKm, unitSystem),
        accentColor: colors.accent,
      },
    ],
    [
      {
        label: t('common.gap'),
        value: activity.avgGapSecPerKm
          ? formatPace(activity.avgGapSecPerKm, unitSystem)
          : '--',
        accentColor: colors.emerald,
      },
      {
        label: `${t('run.movingTime')} / ${t('run.elapsedTime')}`,
        value: `${formatDuration(activity.movingSec)} / ${formatDuration(activity.elapsedSec)}`,
        accentColor: colors.textPrimary,
      },
    ],
    [
      {
        label: t('common.heartRate'),
        value: hasHr
          ? activity.maxHr
            ? `${activity.avgHr} / ${activity.maxHr} ${t('common.bpm')}`
            : locale === 'zh-CN'
              ? `均 ${activity.avgHr} ${t('common.bpm')}`
              : `Avg ${activity.avgHr} ${t('common.bpm')}`
          : locale === 'zh-CN'
            ? '待融合'
            : 'Missing',
        accentColor: hasHr ? colors.danger : colors.textMuted,
      },
      {
        label: t('common.cadence'),
        value: activity.avgCadenceSpm
          ? `${activity.avgCadenceSpm} ${t('common.spm')}`
          : '--',
        accentColor: colors.sky,
      },
    ],
    [
      {
        label: t('common.elevation'),
        value: `+${formatElevation(activity.elevationGainMeters, unitSystem)} / -${formatElevation(activity.elevationLossMeters, unitSystem)}`,
        accentColor: colors.sky,
      },
      {
        label: t('common.tss'),
        value:
          activity.computedTrimp !== undefined && activity.computedRtss !== undefined
            ? `TRIMP ${Math.round(activity.computedTrimp)} · rTSS ${Math.round(activity.computedRtss)}`
            : primaryLoadLabel,
        accentColor: colors.purple,
      },
    ],
  ];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardSafeView isModal style={[styles.container, { backgroundColor: colors.bg }]}>
        {/* Top Bar */}
        <View
          style={[
            styles.topBar,
            {
              backgroundColor: colors.surface,
              borderBottomColor: colors.border,
              paddingTop: topSafePad + 14,
            },
          ]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text numberOfLines={1} style={[typography.h2, { color: colors.textPrimary }]}>
              {activity.title || (locale === 'zh-CN' ? '跑步记录' : 'Run Activity')}
            </Text>
            <View style={styles.subtitleRow}>
              <Text style={[typography.caption, { color: colors.textSecondary }]}>
                {formatShortDate(activity.startedAt, locale)} ·{' '}
                {formatActivitySourceLabel(activity.source, locale)}
              </Text>
              {activityPrs.map((pr) => (
                <View
                  key={pr.id}
                  style={[
                    styles.prChip,
                    {
                      backgroundColor: colors.emeraldSoft,
                      borderRadius: surface.pillRadius,
                    },
                  ]}
                >
                  <Ionicons name="trophy-outline" size={11} color={colors.emerald} />
                  <Text style={[typography.micro, { color: colors.emerald }]}>
                    {pr.distanceCategory} PR
                  </Text>
                </View>
              ))}
            </View>
          </View>

          <Pressable
            onPress={() => onOpenShareCard(activity)}
            style={({ pressed }) => [
              surface.subtleWellStyle,
              styles.iconActionBtn,
              { borderRadius: surface.buttonRadius, opacity: pressed ? 0.75 : 1 },
            ]}
            accessibilityLabel={t('common.share')}
          >
            <Ionicons name="share-social-outline" size={18} color={colors.accent} />
          </Pressable>

          <Pressable
            onPress={onClose}
            style={({ pressed }) => [
              surface.subtleWellStyle,
              styles.iconActionBtn,
              { borderRadius: surface.buttonRadius, opacity: pressed ? 0.75 : 1 },
            ]}
            accessibilityLabel={t('common.close')}
          >
            <Ionicons name="close" size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {/* Interactive Full SVG Route Map Card */}
          <View style={[surface.cardStyle, styles.sectionCard]}>
            <View style={styles.mapHeaderRow}>
              <Text style={[typography.h3, { color: colors.textPrimary }]}>
                {locale === 'zh-CN' ? 'GPS 路线轨迹' : 'Route Telemetry'}
              </Text>
              <View
                style={[
                  surface.subtleWellStyle,
                  styles.colorModeToggle,
                  { borderRadius: surface.buttonRadius },
                ]}
              >
                {(
                  [
                    { id: 'pace', label: t('common.pace') },
                    { id: 'elevation', label: t('common.elevation') },
                    { id: 'solid', label: locale === 'zh-CN' ? '经典' : 'Solid' },
                  ] as const
                ).map((mode) => {
                  const active = routeMode === mode.id;
                  return (
                    <Pressable
                      key={mode.id}
                      onPress={() => setRouteMode(mode.id)}
                      style={[
                        styles.colorModeBtn,
                        {
                          borderRadius: Math.max(4, surface.buttonRadius - 2),
                          backgroundColor: active ? colors.accent : 'transparent',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.micro,
                          { color: active ? colors.accentText : colors.textSecondary },
                        ]}
                      >
                        {mode.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View
              onLayout={handleMapLayout}
              style={[
                styles.routeMapBox,
                {
                  backgroundColor: colors.hudBg,
                  borderRadius: Math.max(8, surface.cardRadius - 4),
                },
              ]}
            >
              <RouteSvg
                trackpoints={displayTrackpoints}
                routePreview={activity.routePreview}
                width={mapWidth}
                height={208}
                padding={18}
                strokeWidth={3.4}
                colorMode={routeMode}
                showGrid
                showMarkers
              />
            </View>

            {/* Route Color Legend */}
            <View style={styles.legendRow}>
              <View style={styles.legendItem}>
                <View style={[styles.dot, { backgroundColor: colors.emerald }]} />
                <Text style={[typography.micro, { color: colors.textSecondary }]}>
                  {routeMode === 'pace'
                    ? locale === 'zh-CN'
                      ? '轻松'
                      : 'Easy'
                    : routeMode === 'elevation'
                      ? locale === 'zh-CN'
                        ? '低海拔'
                        : 'Low'
                      : locale === 'zh-CN'
                        ? '起点'
                        : 'Start'}
                </Text>
              </View>
              {routeMode !== 'solid' && (
                <>
                  <View style={styles.legendItem}>
                    <View style={[styles.dot, { backgroundColor: colors.sky }]} />
                    <Text style={[typography.micro, { color: colors.textSecondary }]}>
                      {routeMode === 'pace'
                        ? locale === 'zh-CN'
                          ? '巡航'
                          : 'Steady'
                        : locale === 'zh-CN'
                          ? '缓坡'
                          : 'Rolling'}
                    </Text>
                  </View>
                  <View style={styles.legendItem}>
                    <View style={[styles.dot, { backgroundColor: colors.amber }]} />
                    <Text style={[typography.micro, { color: colors.textSecondary }]}>
                      {routeMode === 'pace'
                        ? locale === 'zh-CN'
                          ? '阈值'
                          : 'Tempo'
                        : locale === 'zh-CN'
                          ? '爬升'
                          : 'Climb'}
                    </Text>
                  </View>
                </>
              )}
              <View style={styles.legendItem}>
                <View style={[styles.dot, { backgroundColor: colors.accent }]} />
                <Text style={[typography.micro, { color: colors.textSecondary }]}>
                  {routeMode === 'pace'
                    ? locale === 'zh-CN'
                      ? '最快'
                      : 'Fastest'
                    : routeMode === 'elevation'
                      ? locale === 'zh-CN'
                        ? '高点'
                        : 'Summit'
                      : locale === 'zh-CN'
                        ? '终点'
                        : 'Finish'}
                </Text>
              </View>
            </View>
          </View>

          {/* Open-Format Sensor HR Merge Card */}
          <Pressable
            onPress={() => onOpenWatchHrMerge(activity)}
            style={({ pressed }) => [
              surface.cardStyle,
              styles.hrMergeCard,
              { opacity: pressed ? 0.88 : 1 },
            ]}
          >
            <View
              style={[
                styles.hrAccentBar,
                { backgroundColor: hasHr ? colors.emerald : colors.accent },
              ]}
            />
            <View style={styles.hrCardInner}>
              <View style={styles.hrBannerLeft}>
                <Ionicons
                  name={hasHr ? 'checkmark-circle' : 'pulse-outline'}
                  size={20}
                  color={hasHr ? colors.emerald : colors.accent}
                />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                    {hasHr
                      ? activity.hrSource
                        ? formatHrSourceLabel(activity.hrSource, locale)
                        : t('stats.watchHrMergedBadge')
                      : locale === 'zh-CN'
                        ? '导入 .gpx / .fit / .tcx 传感器心率与步频'
                        : 'Import .gpx / .fit / .tcx Sensor Data'}
                  </Text>
                  <Text style={[typography.caption, { color: colors.textSecondary }]}>
                    {hasHr
                      ? isZh
                        ? `均心 ${activity.avgHr} · 最高 ${activity.maxHr ?? '--'} bpm`
                        : `Avg ${activity.avgHr} · Max ${activity.maxHr ?? '--'} bpm`
                      : '.gpx / .fit / .tcx'}
                  </Text>
                </View>
              </View>

              <View
                style={[
                  styles.hrActionPill,
                  {
                    backgroundColor: hasHr ? colors.emeraldSoft : colors.accent,
                    borderRadius: surface.pillRadius,
                  },
                ]}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: hasHr ? colors.emerald : colors.accentText },
                  ]}
                >
                  {hasHr
                    ? locale === 'zh-CN'
                      ? '更新'
                      : 'Update'
                    : locale === 'zh-CN'
                      ? '融合 .gpx / .fit 心率'
                      : 'Merge .gpx / .fit HR'}
                </Text>
              </View>
            </View>
          </Pressable>

          {/* Summary Telemetry Typographic Ledger Card (Zero Nested Mini-Boxes) */}
          <View style={[surface.cardStyle, styles.sectionCard]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={[typography.h3, { color: colors.textPrimary }]}>
                  {isZh ? '核心运动数据' : 'Telemetry Summary'}
                </Text>
                <InfoTipButton
                  title={isZh ? '数据说明' : 'Telemetry Notes'}
                  items={
                    isZh
                      ? [
                          '校准距离与用时仅修正统计，原 GPS 轨迹与心率曲线完整保留。',
                          '若导入文件仅含汇总心率，则仅显示平均心率，不绘制逐秒心率曲线。',
                        ]
                      : [
                          'Calibrating distance or duration keeps your original GPS route & HR curve intact.',
                          'Summary-only exports display average HR without a per-second HR curve.',
                        ]
                  }
                />
              </View>
              <Pressable
                onPress={() =>
                  editingCalibration ? setEditingCalibration(false) : openCalibrationEditor()
                }
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: surface.pillRadius,
                  backgroundColor: editingCalibration ? colors.surfaceMuted : colors.accentSoft,
                }}
              >
                <Text
                  style={[
                    typography.captionStrong,
                    { color: editingCalibration ? colors.textSecondary : colors.accent },
                  ]}
                >
                  {editingCalibration
                    ? isZh
                      ? '收起'
                      : 'Close'
                    : isZh
                      ? '校准距离 / 编辑'
                      : 'Calibrate / Edit'}
                </Text>
              </Pressable>
            </View>

            {editingCalibration ? (
              <View
                style={{
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: surface.buttonRadius,
                  padding: 12,
                  gap: 10,
                }}
              >
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1.35, gap: 4 }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh ? '活动标题' : 'Title'}
                    </Text>
                    <TextInput
                      value={calTitle}
                      onChangeText={setCalTitle}
                      style={{
                        backgroundColor: colors.surface,
                        color: colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        fontSize: 13,
                      }}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh ? '日期（纯数字）' : 'Date (digits)'}
                    </Text>
                    <TextInput
                      value={calDate}
                      onChangeText={(txt) => {
                        setCalDate(formatDigitsAsIsoDate(txt));
                        setCalError(null);
                      }}
                      keyboardType="number-pad"
                      maxLength={10}
                      placeholder="20261230"
                      placeholderTextColor={colors.textMuted}
                      style={{
                        backgroundColor: colors.surface,
                        color: colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        fontSize: 13,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      }}
                    />
                  </View>
                </View>

                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh
                        ? `校准距离 (${unitSystem === 'imperial' ? 'mi' : 'km'})`
                        : `Distance (${unitSystem === 'imperial' ? 'mi' : 'km'})`}
                    </Text>
                    <TextInput
                      value={calDist}
                      onChangeText={(txt) => {
                        setCalDist(txt);
                        setCalError(null);
                      }}
                      keyboardType="decimal-pad"
                      placeholder="6.00"
                      placeholderTextColor={colors.textMuted}
                      style={{
                        backgroundColor: colors.surface,
                        color: colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        fontSize: 14,
                        fontFamily: typography.mono.fontFamily,
                      }}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh ? '用时（纯数字自动补冒号）' : 'Duration (digits only)'}
                    </Text>
                    <TextInput
                      value={calDur}
                      onChangeText={(txt) => {
                        setCalDur(formatDigitsAsDuration(txt));
                        setCalError(null);
                      }}
                      keyboardType="number-pad"
                      placeholder="3600"
                      placeholderTextColor={colors.textMuted}
                      style={{
                        backgroundColor: colors.surface,
                        color: colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        fontSize: 14,
                        fontFamily: typography.mono.fontFamily,
                      }}
                    />
                  </View>
                </View>

                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh ? '平均心率 (bpm)' : 'Avg HR (bpm)'}
                    </Text>
                    <TextInput
                      value={calAvgHr}
                      onChangeText={(txt) => {
                        setCalAvgHr(txt.replace(/\D/g, '').slice(0, 3));
                        setCalError(null);
                      }}
                      keyboardType="number-pad"
                      placeholder="145"
                      placeholderTextColor={colors.textMuted}
                      style={{
                        backgroundColor: colors.surface,
                        color: colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        fontSize: 14,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      }}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh ? '最高心率 (bpm)' : 'Max HR (bpm)'}
                    </Text>
                    <TextInput
                      value={calMaxHr}
                      onChangeText={(txt) => {
                        setCalMaxHr(txt.replace(/\D/g, '').slice(0, 3));
                        setCalError(null);
                      }}
                      keyboardType="number-pad"
                      placeholder="172"
                      placeholderTextColor={colors.textMuted}
                      style={{
                        backgroundColor: colors.surface,
                        color: colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        fontSize: 14,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      }}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh ? '步频 (spm)' : 'Cadence'}
                    </Text>
                    <TextInput
                      value={calCadence}
                      onChangeText={(txt) => setCalCadence(txt.replace(/\D/g, '').slice(0, 3))}
                      keyboardType="number-pad"
                      placeholder="176"
                      placeholderTextColor={colors.textMuted}
                      style={{
                        backgroundColor: colors.surface,
                        color: colors.textPrimary,
                        borderRadius: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        fontSize: 14,
                        fontFamily: typography.mono.fontFamily,
                        fontVariant: ['tabular-nums'],
                      }}
                    />
                  </View>
                </View>

                <View style={{ gap: 4 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh ? '体感 RPE（1–10，再次点击取消）' : 'RPE (1–10, tap again to clear)'}
                    </Text>
                    {calRpe !== undefined ? (
                      <Text style={[typography.micro, { color: colors.accent, fontWeight: '700', fontVariant: ['tabular-nums'] }]}>
                        {calRpe}/10
                      </Text>
                    ) : null}
                  </View>
                  <View style={{ flexDirection: 'row', gap: 4 }}>
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => {
                      const active = calRpe === val;
                      return (
                        <Pressable
                          key={val}
                          onPress={() => setCalRpe((prev) => (prev === val ? undefined : val))}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          style={{
                            flex: 1,
                            height: 28,
                            borderRadius: 6,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: active ? colors.accent : colors.surface,
                          }}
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

                {planWorkoutOptions.length > 0 ? (
                  <View style={{ gap: 4 }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh ? '关联计划课表' : 'Linked Plan Workout'}
                    </Text>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ gap: 6 }}
                    >
                      <Pressable
                        onPress={() => setCalPlannedWorkoutId(undefined)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: !calPlannedWorkoutId }}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: 8,
                          backgroundColor: !calPlannedWorkoutId ? colors.accent : colors.surface,
                        }}
                      >
                        {!calPlannedWorkoutId ? (
                          <Ionicons name="checkmark" size={12} color={colors.accentText} />
                        ) : null}
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: '600',
                            color: !calPlannedWorkoutId ? colors.accentText : colors.textSecondary,
                          }}
                        >
                          {isZh ? '不关联' : 'None'}
                        </Text>
                      </Pressable>
                      {planWorkoutOptions.map((wo) => {
                        const active = calPlannedWorkoutId === wo.id;
                        const shortDateLabel = wo.date.length >= 10 ? wo.date.slice(5) : wo.date;
                        return (
                          <Pressable
                            key={wo.id}
                            onPress={() => setCalPlannedWorkoutId(wo.id)}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 4,
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: 8,
                              backgroundColor: active ? colors.accent : colors.surface,
                            }}
                          >
                            {active ? (
                              <Ionicons name="checkmark" size={12} color={colors.accentText} />
                            ) : null}
                            <Text
                              numberOfLines={1}
                              style={{
                                fontSize: 11,
                                fontWeight: '600',
                                fontVariant: ['tabular-nums'],
                                color: active ? colors.accentText : colors.textPrimary,
                              }}
                            >
                              {shortDateLabel ? `${shortDateLabel} · ` : ''}
                              {wo.title}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>
                ) : null}

                <View style={{ gap: 4 }}>
                  <Text style={[typography.micro, { color: colors.textMuted }]}>
                    {isZh ? '训练备注' : 'Notes'}
                  </Text>
                  <TextInput
                    value={calNotes}
                    onChangeText={setCalNotes}
                    multiline
                    numberOfLines={3}
                    placeholder={isZh ? '记录体感、天气、补给或路线情况...' : 'Notes on feel, weather, fueling...'}
                    placeholderTextColor={colors.textMuted}
                    style={{
                      backgroundColor: colors.surface,
                      color: colors.textPrimary,
                      borderRadius: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      minHeight: 62,
                      textAlignVertical: 'top',
                      fontSize: 13,
                    }}
                  />
                </View>

                {selectableShoes.length > 0 ? (
                  <View style={{ gap: 4 }}>
                    <Text style={[typography.micro, { color: colors.textMuted }]}>
                      {isZh ? '关联跑鞋' : 'Shoe'}
                    </Text>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ gap: 6 }}
                    >
                      <Pressable
                        onPress={() => setCalShoeId(undefined)}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: surface.pillRadius,
                          backgroundColor: !calShoeId ? colors.accent : colors.surface,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: '700',
                            color: !calShoeId ? colors.accentText : colors.textSecondary,
                          }}
                        >
                          {isZh ? '不指定' : 'None'}
                        </Text>
                      </Pressable>
                      {selectableShoes.map((s) => {
                        const active = calShoeId === s.id;
                        return (
                          <Pressable
                            key={s.id}
                            onPress={() => setCalShoeId(s.id)}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: surface.pillRadius,
                              backgroundColor: active ? colors.accent : colors.surface,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 11,
                                fontWeight: '700',
                                color: active ? colors.accentText : colors.textPrimary,
                              }}
                            >
                              {s.name}
                              {s.isRetired ? (isZh ? ' (已退役)' : ' (Retired)') : ''}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>
                ) : null}

                {calError ? (
                  <Text style={{ fontSize: 11.5, color: colors.danger }}>{calError}</Text>
                ) : null}

                <Pressable
                  disabled={savingCal}
                  onPress={() => void handleSaveCalibration()}
                  style={{
                    backgroundColor: colors.accent,
                    borderRadius: surface.buttonRadius,
                    paddingVertical: 10,
                    alignItems: 'center',
                    opacity: savingCal ? 0.65 : 1,
                  }}
                >
                  <Text style={[typography.captionStrong, { color: colors.accentText }]}>
                    {savingCal
                      ? isZh
                        ? '保存中...'
                        : 'Saving...'
                      : isZh
                        ? '保存校准'
                        : 'Save Calibration'}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            <View
              style={[
                styles.telemetryLedger,
                { borderTopColor: colors.border },
              ]}
            >
              {telemetryRows.map(([left, right], rowIdx) => (
                <View
                  key={`trow-${rowIdx}`}
                  style={[
                    styles.telemetryRow,
                    rowIdx < telemetryRows.length - 1 && {
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderBottomColor: colors.border,
                    },
                  ]}
                >
                  <MetricLedgerCell
                    label={left.label}
                    value={left.value}
                    accentColor={left.accentColor}
                  />
                  <View
                    style={[
                      styles.telemetryVerticalRule,
                      { backgroundColor: colors.border },
                    ]}
                  />
                  <MetricLedgerCell
                    label={right.label}
                    value={right.value}
                    accentColor={right.accentColor}
                  />
                </View>
              ))}
            </View>

            {/* Shoe + RPE strip */}
            <View style={[styles.metaStrip, { borderTopColor: colors.border }]}>
              <View style={styles.metaChip}>
                <Ionicons name="footsteps-outline" size={14} color={colors.textSecondary} />
                <Text style={[typography.caption, { color: colors.textSecondary }]}>
                  {shoe ? shoe.name : locale === 'zh-CN' ? '未指定跑鞋' : 'No shoe tagged'}
                </Text>
              </View>
              {activity.rpe !== undefined && (
                <View style={styles.metaChip}>
                  <Ionicons name="flame-outline" size={14} color={colors.amber} />
                  <Text style={[typography.captionStrong, { color: colors.textPrimary }]}>
                    {t('common.rpe')} {activity.rpe}/10
                  </Text>
                </View>
              )}
            </View>
          </View>

          {/* Elevation Profile (+ optional HR curve) */}
          {resolvedTrackpoints.length > 2 && (
            <View style={[surface.cardStyle, styles.sectionCard]}>
              <View style={styles.eleHeaderRow}>
                <Text style={[typography.h3, { color: colors.textPrimary }]}>
                  {locale === 'zh-CN'
                    ? hasPerSecondHr
                      ? '海拔与心率剖面'
                      : '海拔剖面图'
                    : hasPerSecondHr
                      ? 'Elevation & Heart Rate Profile'
                      : 'Elevation Profile'}
                </Text>
                <View style={styles.eleBadgesRow}>
                  <Text style={[typography.micro, { color: colors.charts.elevationStroke }]}>
                    ▲ +{formatElevation(activity.elevationGainMeters, unitSystem)}
                  </Text>
                  {hasHr && (
                    <Text style={[typography.micro, { color: colors.charts.hrLine }]}>
                      ♥ {hasPerSecondHr ? '' : locale === 'zh-CN' ? '均 ' : 'Avg '}
                      {activity.avgHr} {t('common.bpm')}
                    </Text>
                  )}
                </View>
              </View>
              <ElevationProfileSvg
                trackpoints={reconciledTrackpoints.length > 0 ? reconciledTrackpoints : resolvedTrackpoints}
                width={Math.max(240, mapWidth)}
                height={114}
                unitSystem={unitSystem}
                showHrOverlay={hasPerSecondHr}
              />
            </View>
          )}

          {/* Per-km / Lap Splits Table */}
          {activeSplits.length > 0 && (
            <View style={[surface.cardStyle, styles.sectionCard]}>
              <View style={styles.mapHeaderRow}>
                <Text style={[typography.h3, { color: colors.textPrimary }]}>
                  {perUnitSplits.length > 0 && (splitView === 'km' || !hasDistinctLaps)
                    ? isZh
                      ? unitSystem === 'imperial'
                        ? `每英里配速 (${perUnitSplits.length})`
                        : `每公里配速 (${perUnitSplits.length})`
                      : unitSystem === 'imperial'
                        ? `Mile Splits (${perUnitSplits.length})`
                        : `Km Splits (${perUnitSplits.length})`
                    : `${t('run.splits')} (${activeSplits.length})`}
                </Text>

                {perUnitSplits.length > 0 && hasDistinctLaps && (
                  <View
                    style={[
                      styles.colorModeToggle,
                      {
                        backgroundColor: colors.surfaceMuted,
                        borderRadius: surface.buttonRadius,
                      },
                    ]}
                  >
                    {(
                      [
                        {
                          id: 'km' as const,
                          label: isZh
                            ? `${unitSystem === 'imperial' ? '每英里' : '每公里'} (${perUnitSplits.length})`
                            : `${unitSystem === 'imperial' ? 'MI' : 'KM'} (${perUnitSplits.length})`,
                        },
                        {
                          id: 'laps' as const,
                          label: isZh
                            ? `课表分段 (${reconciledLaps.length})`
                            : `Laps (${reconciledLaps.length})`,
                        },
                      ] as const
                    ).map((tab) => {
                      const active = splitView === tab.id;
                      return (
                        <Pressable
                          key={tab.id}
                          onPress={() => setSplitView(tab.id)}
                          style={[
                            styles.colorModeBtn,
                            {
                              borderRadius: Math.max(4, surface.buttonRadius - 2),
                              backgroundColor: active ? colors.accent : 'transparent',
                            },
                          ]}
                        >
                          <Text
                            style={[
                              typography.micro,
                              { color: active ? colors.accentText : colors.textSecondary },
                            ]}
                          >
                            {tab.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </View>

              {/* Table Header */}
              <View style={[styles.splitHeaderRow, { borderBottomColor: colors.border }]}>
                <Text style={[styles.colSplit, typography.label, { color: colors.textMuted }]}>
                  {locale === 'zh-CN' ? '分段' : 'SPLIT'}
                </Text>
                <Text style={[styles.colPace, typography.label, { color: colors.textMuted }]}>
                  {t('common.pace')}
                </Text>
                <Text style={[styles.colGap, typography.label, { color: colors.textMuted }]}>
                  GAP
                </Text>
                <Text style={[styles.colHr, typography.label, { color: colors.textMuted }]}>
                  HR
                </Text>
                <Text style={[styles.colTime, typography.label, { color: colors.textMuted }]}>
                  {locale === 'zh-CN' ? '用时' : 'TIME'}
                </Text>
              </View>

              {activeSplits.map((lap, idx) => {
                // Faster splits get a wider bar (0.35 .. 1.0)
                const paceSpan = Math.max(10, lapPaceBounds.slowest - lapPaceBounds.fastest);
                const speedRatio =
                  1 - Math.max(0, Math.min(1, (lap.avgPaceSecPerKm - lapPaceBounds.fastest) / paceSpan));
                const barWidthPct = Math.round(35 + speedRatio * 65);
                const isFastest = lap.avgPaceSecPerKm <= lapPaceBounds.fastest + 1;
                const showDistSublabel =
                  lap.distanceMeters > 0 &&
                  (!isKmSplitMode || lap.distanceMeters < splitUnitDistM * 0.96);

                return (
                  <View
                    key={`lap-${lap.lapIndex}-${idx}`}
                    style={[
                      styles.splitRow,
                      idx < activeSplits.length - 1 && {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: colors.border,
                      },
                      idx % 2 === 1 && {
                        backgroundColor: colors.surfaceMuted,
                      },
                    ]}
                  >
                    <View style={styles.colSplit}>
                      <Text
                        numberOfLines={1}
                        style={[typography.captionStrong, { color: colors.textPrimary }]}
                      >
                        {lap.label}
                      </Text>
                      {showDistSublabel && (
                        <Text style={[typography.micro, { color: colors.textMuted }]}>
                          {formatDistance(lap.distanceMeters, unitSystem, 2)}
                        </Text>
                      )}
                    </View>

                    <View style={styles.colPace}>
                      <Text
                        style={[
                          typography.monoStrong,
                          { color: isFastest ? colors.accent : colors.textPrimary },
                        ]}
                      >
                        {formatPace(lap.avgPaceSecPerKm, unitSystem, false)}
                      </Text>
                      <View
                        style={[
                          styles.splitBarTrack,
                          { backgroundColor: colors.border },
                        ]}
                      >
                        <View
                          style={[
                            styles.splitBarFill,
                            {
                              width: `${barWidthPct}%`,
                              backgroundColor: isFastest ? colors.accent : colors.sky,
                            },
                          ]}
                        />
                      </View>
                    </View>

                    <Text style={[styles.colGap, typography.mono, { color: colors.emerald }]}>
                      {lap.avgGapSecPerKm
                        ? formatPace(lap.avgGapSecPerKm, unitSystem, false)
                        : '—'}
                    </Text>

                    <Text
                      style={[
                        styles.colHr,
                        typography.mono,
                        { color: lap.avgHr ? colors.danger : colors.textMuted },
                      ]}
                    >
                      {lap.avgHr ?? '—'}
                    </Text>

                    <Text
                      style={[styles.colTime, typography.mono, { color: colors.textSecondary }]}
                    >
                      {formatDuration(lap.movingSec || lap.elapsedSec)}
                    </Text>
                  </View>
                );
              })}
            </View>
          )}

          {/* Notes */}
          {activity.notes && (
            <View style={[surface.cardStyle, styles.sectionCard]}>
              <Text style={[typography.label, { color: colors.textMuted }]}>
                {t('common.notes')}
              </Text>
              <Text style={[typography.body, { color: colors.textPrimary }]}>
                {activity.notes}
              </Text>
            </View>
          )}

          {exportNotice && (
            <View
              style={[
                styles.noticePill,
                {
                  backgroundColor: exportNoticeIsError ? colors.dangerSoft : colors.emeraldSoft,
                  borderRadius: surface.buttonRadius,
                },
              ]}
            >
              <Text
                style={[
                  typography.captionStrong,
                  { color: exportNoticeIsError ? colors.danger : colors.emerald },
                ]}
              >
                {exportNotice}
              </Text>
            </View>
          )}

          {/* Footer Action Buttons */}
          <View style={styles.footerActions}>
            <Pressable
              onPress={() => onOpenShareCard(activity)}
              style={({ pressed }) => [
                styles.primaryActionBtn,
                {
                  backgroundColor: pressed ? colors.accentPressed : colors.accent,
                  borderRadius: surface.buttonRadius,
                },
              ]}
            >
              <Ionicons name="share-outline" size={18} color={colors.accentText} />
              <Text style={[typography.bodyStrong, { color: colors.accentText }]}>
                {locale === 'zh-CN' ? '分享卡片' : 'Share Card'}
              </Text>
            </Pressable>

            <Pressable
              disabled={exportingGpx}
              onPress={() => void handleExportGpx()}
              style={({ pressed }) => [
                surface.cardStyle,
                styles.secondaryActionBtn,
                {
                  borderRadius: surface.buttonRadius,
                  opacity: exportingGpx ? 0.56 : pressed ? 0.8 : 1,
                },
              ]}
            >
              <Ionicons name="download-outline" size={18} color={colors.sky} />
              <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                {exportingGpx
                  ? isZh
                    ? '导出中...'
                    : 'Exporting...'
                  : t('stats.exportGpx')}
              </Text>
            </Pressable>
          </View>

          <View style={styles.deleteActionGroup}>
            <Pressable
              testID="activity-delete-btn"
              accessibilityRole="button"
              onPress={() => setDeleteConfirmOpen((open) => !open)}
              style={({ pressed }) => [
                styles.deleteActionBtn,
                { borderRadius: surface.buttonRadius, opacity: pressed ? 0.72 : 1 },
              ]}
            >
              <Ionicons name="trash-outline" size={17} color={colors.danger} />
              <Text style={[typography.bodyStrong, { color: colors.danger }]}>
                {isZh ? '删除本次记录' : 'Delete Run'}
              </Text>
            </Pressable>
            {deleteConfirmOpen && (
              <View style={[styles.deleteConfirmWell, { borderRadius: surface.buttonRadius }]}>
                <Text style={[typography.caption, styles.deleteConfirmText, { color: colors.textSecondary }]}>
                  {isZh
                    ? '确认删除这条跑步记录？关联课表将自动解除绑定并重算体能曲线。'
                    : 'Delete this run? Any linked workout will be unlinked and fitness metrics recalculated.'}
                </Text>
                <View style={styles.deleteConfirmActions}>
                  <Pressable
                    testID="activity-delete-cancel-btn"
                    accessibilityRole="button"
                    onPress={() => setDeleteConfirmOpen(false)}
                    style={({ pressed }) => [styles.deleteConfirmBtn, { opacity: pressed ? 0.65 : 1 }]}
                  >
                    <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
                      {isZh ? '取消' : 'Cancel'}
                    </Text>
                  </Pressable>
                  <Pressable
                    testID="activity-delete-confirm-btn"
                    accessibilityRole="button"
                    disabled={deleting}
                    onPress={() => void handleDeleteActivity()}
                    style={({ pressed }) => [styles.deleteConfirmBtn, { opacity: pressed || deleting ? 0.65 : 1 }]}
                  >
                    <Text style={[typography.captionStrong, { color: colors.danger }]}>
                      {isZh ? '确认删除' : 'Delete Run'}
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}
          </View>
        </ScrollView>
      </KeyboardSafeView>
    </Modal>
  );
}

function MetricLedgerCell({
  label,
  value,
  accentColor,
}: {
  label: string;
  value: string;
  accentColor: string;
}) {
  const { theme } = useTheme();
  return (
    <View style={styles.metricCell}>
      <Text numberOfLines={1} style={[theme.typography.micro, { color: theme.colors.textMuted }]}>
        {label.toUpperCase()}
      </Text>
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[
          theme.typography.monoStrong,
          styles.metricValue,
          { color: accentColor },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  prChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  iconActionBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 36,
    gap: 14,
  },
  sectionCard: {
    padding: 16,
    gap: 12,
  },
  mapHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  colorModeToggle: {
    flexDirection: 'row',
    padding: 3,
    gap: 2,
  },
  colorModeBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  routeMapBox: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  legendRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 9999,
  },
  hrMergeCard: {
    flexDirection: 'row',
    overflow: 'hidden',
  },
  hrAccentBar: {
    width: 4,
  },
  hrCardInner: {
    flex: 1,
    padding: 14,
    gap: 10,
  },
  hrBannerLeft: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  hrActionPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  telemetryLedger: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  telemetryRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  telemetryVerticalRule: {
    width: StyleSheet.hairlineWidth,
    marginVertical: 8,
  },
  metricCell: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 6,
    gap: 3,
  },
  metricValue: {
    fontSize: 15,
    lineHeight: 20,
    fontVariant: ['tabular-nums'],
  },
  metaStrip: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 10,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  eleHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  eleBadgesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  splitHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 4,
  },
  splitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  colSplit: {
    width: 58,
  },
  colPace: {
    flex: 1.35,
    paddingRight: 8,
    gap: 3,
  },
  colGap: {
    width: 50,
    textAlign: 'right',
  },
  colHr: {
    width: 42,
    textAlign: 'right',
  },
  colTime: {
    width: 52,
    textAlign: 'right',
  },
  splitBarTrack: {
    height: 4,
    borderRadius: 9999,
    overflow: 'hidden',
  },
  splitBarFill: {
    height: '100%',
    borderRadius: 9999,
  },
  noticePill: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  footerActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  primaryActionBtn: {
    flex: 1.35,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
  },
  secondaryActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 13,
  },
  deleteActionGroup: {
    gap: 8,
    marginTop: 2,
  },
  deleteActionBtn: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 12,
  },
  deleteConfirmWell: {
    padding: 12,
    gap: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(220, 70, 70, 0.35)',
  },
  deleteConfirmText: {
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  deleteConfirmActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  deleteConfirmBtn: {
    minHeight: 34,
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
});
