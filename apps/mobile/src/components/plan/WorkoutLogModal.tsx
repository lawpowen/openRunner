import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from '@expo/vector-icons';
import { KeyboardSafeView } from '../common/KeyboardSafeView';
import { InfoTipButton } from '../common/InfoTipButton';
import {
  buildKmSplitsFromTrackpoints,
  computeActivityAverageGap,
  computeRtss,
  computeTrimp,
  consolidateCompanionActivities,
  estimateThresholdPaceFromVdot,
  expandWorkout,
  findMatchingExistingActivity,
  formatDistance,
  formatDuration,
  formatPace,
  isDuplicateActivity,
  kmToMeters,
  matchActivityToPlannedWorkout,
  mergeIntoExistingActivity,
  milesToMeters,
  reconcileTrackpointsToDistance,
  resolveShoeIdByName,
  type ActivityRecord,
  type PaceZoneTable,
  type PlannedWorkout,
} from '@openrunner/core';
import { useCoreApp, useTheme } from '../../store/AppContext';
import { parsePickedActivityAsset } from '../../services/activityFileImport';
import {
  formatDigitsAsDuration,
  formatDigitsAsPace,
  formatSecToPaceInput,
  formatSecondsToDurationInput,
  parseDurationInput,
  parsePaceInput,
} from '../../utils/digitTimeInput';
import { formatActivitySourceLabel, formatShortDate } from '../stats/statsHelpers';

export interface WorkoutLogModalProps {
  visible: boolean;
  workout: PlannedWorkout | null;
  paceZones: PaceZoneTable | null;
  linkedActivity?: ActivityRecord | null;
  onClose: () => void;
  onSaved?: (activity: ActivityRecord) => void;
}

type LogTab = 'manual' | 'import' | 'existing';

const KM_PER_MILE = 1.609344;

function dateDiffDays(isoA?: string, isoB?: string): number {
  if (!isoA || !isoB) return 9999;
  const a = Date.parse(`${isoA.slice(0, 10)}T12:00:00Z`);
  const b = Date.parse(`${isoB.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 9999;
  return Math.abs(Math.round((a - b) / 86_400_000));
}

export function WorkoutLogModal({
  visible,
  workout,
  paceZones,
  linkedActivity,
  onClose,
  onSaved,
}: WorkoutLogModalProps): React.ReactElement | null {
  const {
    profile,
    activePlan,
    activities,
    shoes,
    unitSystem,
    locale,
    saveActivity,
    loadActivityTrackpoints,
    updateWorkoutStatus,
  } = useCoreApp();
  const { theme } = useTheme();
  const { colors, surface, typography, skinId } = theme;
  const isZh = locale === 'zh-CN';
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const btnRadius = isZine || isChrono ? 6 : 12;
  const chipRadius = isZine || isChrono ? 6 : 999;

  const activeShoes = useMemo(() => shoes.filter((s) => !s.isRetired), [shoes]);
  const selectableShoes = useMemo(() => {
    const currentRetired = linkedActivity?.shoeId
      ? shoes.find((s) => s.id === linkedActivity.shoeId && s.isRetired)
      : undefined;
    return currentRetired ? [...activeShoes, currentRetired] : activeShoes;
  }, [activeShoes, shoes, linkedActivity?.shoeId]);

  const [tab, setTab] = useState<LogTab>('manual');
  const [distanceInput, setDistanceInput] = useState('');
  const [durationInput, setDurationInput] = useState('');
  const [paceInput, setPaceInput] = useState('');
  const [lastEditedTiming, setLastEditedTiming] = useState<'duration' | 'pace'>('duration');
  const [hrInput, setHrInput] = useState('');
  const [cadenceInput, setCadenceInput] = useState('');
  const [selectedShoeId, setSelectedShoeId] = useState<string | undefined>(undefined);
  const [rpe, setRpe] = useState<number | undefined>(undefined);
  const [notesInput, setNotesInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const expanded = useMemo(() => {
    if (!workout || !paceZones) return null;
    const choice = workout.activeVariant === 'B' && workout.alternative ? 'B' : 'A';
    return expandWorkout(workout, paceZones, choice);
  }, [workout, paceZones]);

  // Pre-fill form cleanly whenever modal opens for a workout
  useEffect(() => {
    if (!visible || !workout) return;
    setErrorText(null);
    setBusy(false);
    setTab('manual');

    const activeVariantObj =
      workout.activeVariant === 'B' && workout.alternative ? workout.alternative : workout.primary;
    const recommendedShoeId = resolveShoeIdByName(
      activeShoes,
      activeVariantObj.recommendedShoe ?? workout.recommendedShoe,
    );
    const defaultShoe =
      (linkedActivity?.shoeId
        ? shoes.find((s) => s.id === linkedActivity.shoeId)
        : undefined) ??
      (recommendedShoeId ? activeShoes.find((s) => s.id === recommendedShoeId) : undefined) ??
      activeShoes.find((s) => s.defaultForTypes.includes(workout.type));

    setSelectedShoeId(defaultShoe?.id);

    const meters =
      linkedActivity && linkedActivity.distanceMeters > 0
        ? linkedActivity.distanceMeters
        : expanded?.totalEstimatedDistanceMeters ?? 0;
    const distInUnit =
      meters > 0
        ? unitSystem === 'imperial'
          ? meters / 1609.344
          : meters / 1000
        : 0;
    setDistanceInput(distInUnit > 0 ? distInUnit.toFixed(2).replace(/\.?0+$/, '') : '');

    if (linkedActivity && (linkedActivity.movingSec > 0 || linkedActivity.elapsedSec > 0)) {
      const sec = linkedActivity.movingSec || linkedActivity.elapsedSec;
      setDurationInput(formatSecondsToDurationInput(sec));
      const secPerUnit =
        unitSystem === 'imperial'
          ? Math.round(linkedActivity.avgPaceSecPerKm * KM_PER_MILE)
          : linkedActivity.avgPaceSecPerKm;
      setPaceInput(secPerUnit > 0 ? formatSecToPaceInput(secPerUnit) : '');
      setHrInput(linkedActivity.avgHr ? String(linkedActivity.avgHr) : '');
      setCadenceInput(linkedActivity.avgCadenceSpm ? String(linkedActivity.avgCadenceSpm) : '');
      setRpe(linkedActivity.rpe);
      setNotesInput(linkedActivity.notes ?? '');
    } else if (expanded && expanded.totalEstimatedDurationSec > 0 && meters > 0) {
      const estSec = Math.round(expanded.totalEstimatedDurationSec);
      setDurationInput(formatSecondsToDurationInput(estSec));
      const secPerKm = Math.round((estSec / meters) * 1000);
      const secPerUnit =
        unitSystem === 'imperial' ? Math.round(secPerKm * KM_PER_MILE) : secPerKm;
      setPaceInput(formatSecToPaceInput(secPerUnit));
      setHrInput('');
      setCadenceInput('');
      setRpe(undefined);
      setNotesInput('');
    } else {
      setDurationInput('');
      setPaceInput('');
      setHrInput('');
      setCadenceInput('');
      setRpe(undefined);
      setNotesInput('');
    }
    setLastEditedTiming('duration');
  }, [visible, workout?.id, linkedActivity?.id, expanded, unitSystem, activeShoes, shoes]);

  // Existing activities sorted by proximity to workout.date
  const sortedExistingActivities = useMemo(() => {
    if (!workout) return activities;
    return [...activities].sort((a, b) => {
      const aIsLinkedHere = a.id === workout.linkedActivityId || a.plannedWorkoutId === workout.id;
      const bIsLinkedHere = b.id === workout.linkedActivityId || b.plannedWorkoutId === workout.id;
      if (aIsLinkedHere !== bIsLinkedHere) return aIsLinkedHere ? -1 : 1;
      const diffA = dateDiffDays(a.startedAt, workout.date);
      const diffB = dateDiffDays(b.startedAt, workout.date);
      if (diffA !== diffB) return diffA - diffB;
      return b.startedAt.localeCompare(a.startedAt);
    });
  }, [activities, workout]);

  if (!workout) return null;

  const activeVariantObj =
    workout.activeVariant === 'B' && workout.alternative ? workout.alternative : workout.primary;

  const parseDistanceMeters = (raw: string): number => {
    const val = Number(raw.replace(',', '.'));
    if (!Number.isFinite(val) || val <= 0) return 0;
    return Math.round(unitSystem === 'imperial' ? milesToMeters(val) : kmToMeters(val));
  };

  const handleDistanceChange = (raw: string) => {
    setDistanceInput(raw);
    setErrorText(null);
    const meters = parseDistanceMeters(raw);
    if (meters <= 0) return;
    const units = unitSystem === 'imperial' ? meters / 1609.344 : meters / 1000;

    if (lastEditedTiming === 'pace') {
      const parsedPace = parsePaceInput(paceInput);
      if (parsedPace.seconds) {
        const totalSec = Math.round(parsedPace.seconds * units);
        setDurationInput(formatSecondsToDurationInput(totalSec));
      }
    } else {
      const parsedDur = parseDurationInput(durationInput);
      if (parsedDur.seconds) {
        const secPerUnit = Math.round(parsedDur.seconds / units);
        if (secPerUnit >= 120 && secPerUnit <= 1800) {
          setPaceInput(formatSecToPaceInput(secPerUnit));
        }
      }
    }
  };

  const handleDurationChange = (raw: string) => {
    const formatted = formatDigitsAsDuration(raw);
    setDurationInput(formatted);
    setLastEditedTiming('duration');
    setErrorText(null);
    const parsedDur = parseDurationInput(formatted);
    const meters = parseDistanceMeters(distanceInput);
    if (parsedDur.seconds && meters > 0) {
      const units = unitSystem === 'imperial' ? meters / 1609.344 : meters / 1000;
      const secPerUnit = Math.round(parsedDur.seconds / units);
      if (secPerUnit >= 120 && secPerUnit <= 1800) {
        setPaceInput(formatSecToPaceInput(secPerUnit));
      }
    }
  };

  const handlePaceChange = (raw: string) => {
    const formatted = formatDigitsAsPace(raw);
    setPaceInput(formatted);
    setLastEditedTiming('pace');
    setErrorText(null);
    const parsedPace = parsePaceInput(formatted);
    const meters = parseDistanceMeters(distanceInput);
    if (parsedPace.seconds && meters > 0) {
      const units = unitSystem === 'imperial' ? meters / 1609.344 : meters / 1000;
      const totalSec = Math.round(parsedPace.seconds * units);
      setDurationInput(formatSecondsToDurationInput(totalSec));
    }
  };

  const resolvedPreview = (() => {
    const meters = parseDistanceMeters(distanceInput);
    const durParsed = parseDurationInput(durationInput);
    const paceParsed = parsePaceInput(paceInput);

    let elapsedSec = durParsed.seconds ?? 0;
    let avgPaceSecPerKm = 0;

    if (meters > 0 && elapsedSec > 0) {
      avgPaceSecPerKm = Math.round((elapsedSec / meters) * 1000);
    } else if (meters > 0 && paceParsed.seconds) {
      avgPaceSecPerKm =
        unitSystem === 'imperial'
          ? Math.round(paceParsed.seconds / KM_PER_MILE)
          : paceParsed.seconds;
      elapsedSec = Math.round((avgPaceSecPerKm * meters) / 1000);
    }

    if (meters <= 0 || elapsedSec <= 0 || avgPaceSecPerKm <= 0) {
      return {
        valid: false as const,
        durError: durParsed.error,
        paceError: paceParsed.error,
      };
    }

    const thresholdPace =
      profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot);
    const rtss = Math.round(computeRtss(elapsedSec, avgPaceSecPerKm, thresholdPace));

    return {
      valid: true as const,
      meters,
      elapsedSec,
      avgPaceSecPerKm,
      rtss,
    };
  })();

  const handleSaveManual = async (): Promise<void> => {
    if (!resolvedPreview.valid) {
      if (resolvedPreview.durError === 'seconds_overflow') {
        setErrorText(isZh ? '用时的秒数需要小于 60（如 4530 → 45:30）' : 'Seconds must be under 60.');
      } else if (resolvedPreview.durError === 'minutes_overflow') {
        setErrorText(isZh ? '用时的分钟数需要小于 60（如 12210 → 1:22:10）' : 'Minutes must be under 60.');
      } else if (resolvedPreview.paceError === 'seconds_overflow') {
        setErrorText(isZh ? '配速的秒数需要小于 60（如 530 → 5:30）' : 'Pace seconds must be under 60.');
      } else {
        setErrorText(
          isZh
            ? '请填写实际距离以及用时（或平均配速），用时直接打数字即可。'
            : 'Enter distance and duration (or pace) using digits only.',
        );
      }
      return;
    }

    setBusy(true);
    setErrorText(null);
    try {
      const hrNum = Number(hrInput.replace(/\D/g, ''));
      const avgHr =
        hrInput.trim().length === 0
          ? undefined
          : Number.isFinite(hrNum) && hrNum >= 40 && hrNum <= 240
            ? Math.round(hrNum)
            : linkedActivity?.avgHr;
      const cadNum = Number(cadenceInput.replace(/\D/g, ''));
      const avgCadenceSpm =
        cadenceInput.trim().length === 0
          ? undefined
          : Number.isFinite(cadNum) && cadNum >= 100 && cadNum <= 250
            ? Math.round(cadNum)
            : linkedActivity?.avgCadenceSpm;

      const now = new Date();
      const dateMatch = workout.date ? /^(\d{4})-(\d{2})-(\d{2})/.exec(workout.date) : null;
      const startDate = dateMatch
        ? new Date(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]), 8, 0, 0)
        : new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 0, 0);
      const startMs = startDate.getTime();
      const startedAt = startDate.toISOString();
      const endedAt = new Date(startMs + resolvedPreview.elapsedSec * 1000).toISOString();

      // Always update an existing linked activity instead of creating a duplicate manual_* record
      const reuseId = linkedActivity ? linkedActivity.id : `manual_${workout.id}_${Date.now()}`;
      const isUpdatingExistingNonManual = Boolean(linkedActivity && linkedActivity.source !== 'manual');
      // Trackpoints can exist on a manual activity (e.g. Health Connect enrichment),
      // so hydrate and preserve sensor data independently of activity.source.
      const hasExistingTrackpointData = Boolean(
        linkedActivity &&
          ((linkedActivity.trackpoints?.length ?? 0) > 0 ||
            (linkedActivity.trackpointCount ?? 0) > 0),
      );
      const preserveLinkedMetadata = isUpdatingExistingNonManual || hasExistingTrackpointData;

      let hydratedLinkedTrackpoints = linkedActivity?.trackpoints;
      if (
        hasExistingTrackpointData &&
        (!hydratedLinkedTrackpoints || hydratedLinkedTrackpoints.length === 0) &&
        (linkedActivity!.trackpointCount ?? 0) > 0
      ) {
        const loaded = await loadActivityTrackpoints(linkedActivity!.id);
        if (loaded.length > 0) {
          hydratedLinkedTrackpoints = loaded;
        }
      }

      const hasTracks = Boolean(
        hydratedLinkedTrackpoints && hydratedLinkedTrackpoints.length >= 2,
      );
      const nextTrackpoints = hasTracks
        ? reconcileTrackpointsToDistance(hydratedLinkedTrackpoints!, resolvedPreview.meters)
        : hasExistingTrackpointData
          ? hydratedLinkedTrackpoints && hydratedLinkedTrackpoints.length > 0
            ? hydratedLinkedTrackpoints
            : undefined
          : isUpdatingExistingNonManual
            ? hydratedLinkedTrackpoints
            : [];
      const nextGapRaw =
        hasTracks && nextTrackpoints ? computeActivityAverageGap(nextTrackpoints) : null;
      const nextAvgGapSecPerKm =
        nextGapRaw !== null
          ? Math.round(nextGapRaw)
          : preserveLinkedMetadata
            ? linkedActivity!.avgGapSecPerKm
            : undefined;
      const canRebuildKmLaps =
        hasTracks &&
        nextTrackpoints &&
        (linkedActivity!.laps.length === 0 ||
          linkedActivity!.laps.every((l) => /^KM\s+\d+/i.test(l.label)));
      const nextLaps = canRebuildKmLaps
        ? buildKmSplitsFromTrackpoints(nextTrackpoints!)
        : preserveLinkedMetadata && (linkedActivity!.laps?.length ?? 0) > 0
          ? linkedActivity!.laps
          : [
              {
                lapIndex: 0,
                label: isZh ? '全程' : 'Total',
                distanceMeters: resolvedPreview.meters,
                elapsedSec: resolvedPreview.elapsedSec,
                movingSec: resolvedPreview.elapsedSec,
                avgPaceSecPerKm: resolvedPreview.avgPaceSecPerKm,
                avgHr,
                avgCadenceSpm,
              },
            ];

      const thresholdPace =
        profile.thresholdPaceSecPerKm ?? estimateThresholdPaceFromVdot(profile.fitnessVdot);
      const loadPaceSecPerKm = nextAvgGapSecPerKm ?? resolvedPreview.avgPaceSecPerKm;
      const nextRtss =
        loadPaceSecPerKm > 0 && resolvedPreview.elapsedSec > 0
          ? Math.round(computeRtss(resolvedPreview.elapsedSec, loadPaceSecPerKm, thresholdPace) * 10) / 10
          : resolvedPreview.rtss;
      const nextTrimp =
        avgHr !== undefined && avgHr > 0 && resolvedPreview.elapsedSec > 0
          ? Math.round(
              computeTrimp(
                resolvedPreview.elapsedSec,
                avgHr,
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

      const record: ActivityRecord = {
        id: reuseId,
        plannedWorkoutId: workout.id,
        shoeId: selectedShoeId,
        source: linkedActivity ? linkedActivity.source : 'manual',
        hrSource: preserveLinkedMetadata ? linkedActivity!.hrSource : undefined,
        externalId: preserveLinkedMetadata ? linkedActivity!.externalId : undefined,
        title: linkedActivity?.title || activeVariantObj.title,
        startedAt: preserveLinkedMetadata ? linkedActivity!.startedAt : startedAt,
        endedAt: preserveLinkedMetadata ? linkedActivity!.endedAt : endedAt,
        elapsedSec: resolvedPreview.elapsedSec,
        movingSec: resolvedPreview.elapsedSec,
        distanceMeters: resolvedPreview.meters,
        avgPaceSecPerKm: resolvedPreview.avgPaceSecPerKm,
        avgGapSecPerKm: nextAvgGapSecPerKm,
        elevationGainMeters: preserveLinkedMetadata ? linkedActivity!.elevationGainMeters : 0,
        elevationLossMeters: preserveLinkedMetadata ? linkedActivity!.elevationLossMeters : 0,
        avgHr,
        maxHr: avgHr !== undefined && preserveLinkedMetadata ? linkedActivity!.maxHr : undefined,
        avgCadenceSpm,
        rpe,
        computedRtss: nextRtss,
        computedTrimp: nextTrimp,
        notes: notesInput.trim() || undefined,
        laps: nextLaps,
        trackpoints: nextTrackpoints,
        updatedAt: new Date().toISOString(),
      };

      const saved = await saveActivity(record);
      if (activePlan) {
        await updateWorkoutStatus(activePlan.id, workout.id, 'completed', saved.id);
      }
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportAndBindFile = async (): Promise<void> => {
    setBusy(true);
    setErrorText(null);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: true,
      });
      if (picked.canceled || !picked.assets || picked.assets.length === 0) {
        return;
      }

      const assets = picked.assets.filter(Boolean);
      if (assets.length === 0) return;

      const parsedList: ActivityRecord[] = [];
      let firstErr: string | null = null;

      for (const asset of assets) {
        try {
          const parsed = await parsePickedActivityAsset(asset, {
            fallbackTitle: activeVariantObj.title,
            isZh,
            ignoreFitCrc: true,
          });
          parsedList.push(parsed.activity);
        } catch (err) {
          if (!firstErr) {
            firstErr = err instanceof Error ? err.message : String(err);
          }
        }
      }

      if (parsedList.length === 0) {
        throw new Error(
          firstErr ??
            (isZh
              ? '未能解析所选文件，请选择 .tcx / .gpx / .fit 文件。'
              : 'No valid .tcx, .gpx, or .fit files could be parsed.'),
        );
      }

      const { activities: consolidated } = consolidateCompanionActivities(parsedList);
      if (consolidated.length === 0) return;

      // Choose the consolidated run whose date is closest to this workout's date
      let primaryIndex = 0;
      if (workout.date && consolidated.length > 1) {
        let bestDiff = dateDiffDays(consolidated[0]!.startedAt, workout.date);
        for (let i = 1; i < consolidated.length; i++) {
          const diff = dateDiffDays(consolidated[i]!.startedAt, workout.date);
          if (diff < bestDiff) {
            bestDiff = diff;
            primaryIndex = i;
          }
        }
      }

      const primary = consolidated[primaryIndex]!;
      let boundRecord: ActivityRecord;
      if (
        linkedActivity &&
        (linkedActivity.source === 'manual' ||
          findMatchingExistingActivity(primary, [linkedActivity]) !== null)
      ) {
        let hydratedLinked = linkedActivity;
        if (!linkedActivity.trackpoints && (linkedActivity.trackpointCount ?? 0) > 0) {
          const loadedTps = await loadActivityTrackpoints(linkedActivity.id);
          if (loadedTps.length > 0) {
            hydratedLinked = { ...linkedActivity, trackpoints: loadedTps };
          }
        }
        const { merged } = mergeIntoExistingActivity(hydratedLinked, primary, {
          shoes,
          matchedWorkout: workout,
        });
        boundRecord = {
          ...merged,
          plannedWorkoutId: workout.id,
          shoeId: selectedShoeId ?? merged.shoeId,
          updatedAt: new Date().toISOString(),
        };
      } else {
        boundRecord = {
          ...primary,
          plannedWorkoutId: workout.id,
          shoeId: selectedShoeId ?? primary.shoeId,
          updatedAt: new Date().toISOString(),
        };
      }

      const saved = await saveActivity(boundRecord);
      if (activePlan) {
        await updateWorkoutStatus(activePlan.id, workout.id, 'completed', saved.id);
      }

      // If multiple distinct runs were selected, also save non-duplicates & auto-match other workouts
      if (consolidated.length > 1) {
        const knownActivities: ActivityRecord[] = [...activities, saved];
        const allWorkouts = activePlan ? activePlan.plan.weeks.flatMap((w) => w.workouts) : [];
        const claimedWorkoutIds = new Set<string>(
          allWorkouts
            .filter((w) => w.status === 'completed' || Boolean(w.linkedActivityId))
            .map((w) => w.id),
        );
        claimedWorkoutIds.add(workout.id);

        for (let i = 0; i < consolidated.length; i++) {
          if (i === primaryIndex) continue;
          const extra = consolidated[i]!;
          if (isDuplicateActivity(extra, knownActivities)) continue;

          let candidate = extra;
          if (activePlan && allWorkouts.length > 0) {
            const available = allWorkouts.filter((w) => !claimedWorkoutIds.has(w.id));
            const match = matchActivityToPlannedWorkout(candidate, available);
            if (match) {
              candidate = { ...candidate, plannedWorkoutId: match.workoutId };
              claimedWorkoutIds.add(match.workoutId);
            }
          }

          const savedExtra = await saveActivity(candidate);
          knownActivities.push(savedExtra);
          if (activePlan && savedExtra.plannedWorkoutId) {
            await updateWorkoutStatus(
              activePlan.id,
              savedExtra.plannedWorkoutId,
              'completed',
              savedExtra.id,
            );
          }
        }
      }

      onSaved?.(saved);
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleBindExisting = async (act: ActivityRecord): Promise<void> => {
    setBusy(true);
    setErrorText(null);
    try {
      const updated: ActivityRecord = {
        ...act,
        plannedWorkoutId: workout.id,
        shoeId: act.shoeId ?? selectedShoeId,
      };
      const saved = await saveActivity(updated);
      if (activePlan) {
        await updateWorkoutStatus(activePlan.id, workout.id, 'completed', saved.id);
      }
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const unitDistLabel = unitSystem === 'imperial' ? 'mi' : 'km';
  const unitPaceLabel = unitSystem === 'imperial' ? '/mi' : '/km';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSafeView isModal style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <View style={[surface.cardStyle, styles.sheet]}>
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={[styles.eyebrow, { color: colors.textMuted, marginBottom: 0 }]}>
                  {isZh ? '补录 / 绑定实跑成绩' : 'LOG OR BIND WORKOUT RESULT'}
                </Text>
                <InfoTipButton
                  title={isZh ? '补录说明' : 'Logging Tips'}
                  items={
                    isZh
                      ? [
                          '用时与配速直接打数字自动补冒号（如 4530 → 45:30），并自动互相换算。',
                          '导入文件支持多选，同次跑步的 .gpx + .fit / .tcx 会自动融合。',
                        ]
                      : [
                          'Type digits only for duration or pace (e.g. 4530 → 45:30); both stay synced.',
                          'Multi-select files to automatically merge same-run .gpx + .fit / .tcx pairs.',
                        ]
                  }
                />
              </View>
              <Text numberOfLines={1} style={[typography.h3, { color: colors.textPrimary }]}>
                {activeVariantObj.title}
                {workout.date ? ` · ${formatShortDate(workout.date, locale)}` : ''}
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </Pressable>
          </View>

          {/* 3-Mode Tab Bar */}
          <View style={[styles.tabBar, { backgroundColor: colors.surfaceMuted, borderRadius: btnRadius }]}>
            {(
              [
                { key: 'manual' as const, label: isZh ? '手动填成绩' : 'Manual' },
                { key: 'import' as const, label: isZh ? '导入文件' : 'Import File' },
                {
                  key: 'existing' as const,
                  label: isZh
                    ? `选已有记录 (${activities.length})`
                    : `Existing (${activities.length})`,
                },
              ] as const
            ).map((item) => {
              const active = tab === item.key;
              return (
                <Pressable
                  key={item.key}
                  onPress={() => {
                    setTab(item.key);
                    setErrorText(null);
                  }}
                  style={[
                    styles.tabBtn,
                    {
                      backgroundColor: active ? colors.surface : 'transparent',
                      borderRadius: Math.max(4, btnRadius - 2),
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.tabText,
                      {
                        color: active ? colors.accent : colors.textSecondary,
                        fontWeight: active ? '700' : '600',
                      },
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {tab === 'manual' && (
              <View style={styles.sectionStack}>
                {/* Row 1: Distance + Duration + Pace */}
                <View style={styles.fieldGroup}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                    {isZh ? `实际距离 (${unitDistLabel})` : `Actual Distance (${unitDistLabel})`}
                  </Text>
                  <TextInput
                    value={distanceInput}
                    onChangeText={handleDistanceChange}
                    keyboardType="decimal-pad"
                    placeholder={unitSystem === 'imperial' ? '6.2' : '10.0'}
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderColor: colors.border,
                        borderRadius: btnRadius,
                        fontFamily: typography.mono.fontFamily,
                      },
                    ]}
                  />
                </View>

                <View style={styles.twoColRow}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '总用时' : 'Duration'}
                    </Text>
                    <TextInput
                      value={durationInput}
                      onChangeText={handleDurationChange}
                      keyboardType="number-pad"
                      placeholder={isZh ? '如 5230 / 12210' : 'e.g. 5230'}
                      placeholderTextColor={colors.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderColor:
                            lastEditedTiming === 'duration' ? colors.accent : colors.border,
                          borderRadius: btnRadius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>

                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? `平均配速 (${unitPaceLabel})` : `Avg Pace (${unitPaceLabel})`}
                    </Text>
                    <TextInput
                      value={paceInput}
                      onChangeText={handlePaceChange}
                      keyboardType="number-pad"
                      placeholder={isZh ? '如 530 → 5:30' : 'e.g. 530'}
                      placeholderTextColor={colors.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderColor:
                            lastEditedTiming === 'pace' ? colors.accent : colors.border,
                          borderRadius: btnRadius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>
                </View>

                {/* Live Calculated Summary Strip */}
                {resolvedPreview.valid ? (
                  <View
                    style={[
                      styles.previewStrip,
                      { backgroundColor: colors.emeraldSoft, borderRadius: btnRadius },
                    ]}
                  >
                    <Ionicons name="checkmark-circle-outline" size={16} color={colors.emerald} />
                    <Text
                      style={[
                        styles.previewStripText,
                        { color: colors.emerald, fontFamily: typography.mono.fontFamily },
                      ]}
                    >
                      {formatDistance(resolvedPreview.meters, unitSystem, 2)} ·{' '}
                      {formatPace(resolvedPreview.avgPaceSecPerKm, unitSystem)} ·{' '}
                      {formatDuration(resolvedPreview.elapsedSec)} · rTSS {resolvedPreview.rtss}
                    </Text>
                  </View>
                ) : null}

                {/* Optional HR & Cadence */}
                <View style={styles.twoColRow}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '平均心率 (选填)' : 'Avg HR (optional)'}
                    </Text>
                    <TextInput
                      value={hrInput}
                      onChangeText={(txt) => setHrInput(txt.replace(/\D/g, '').slice(0, 3))}
                      keyboardType="number-pad"
                      placeholder="145"
                      placeholderTextColor={colors.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderColor: colors.border,
                          borderRadius: btnRadius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '平均步频 (选填)' : 'Cadence (optional)'}
                    </Text>
                    <TextInput
                      value={cadenceInput}
                      onChangeText={(txt) => setCadenceInput(txt.replace(/\D/g, '').slice(0, 3))}
                      keyboardType="number-pad"
                      placeholder="176"
                      placeholderTextColor={colors.textMuted}
                      style={[
                        styles.input,
                        {
                          backgroundColor: colors.surfaceMuted,
                          color: colors.textPrimary,
                          borderColor: colors.border,
                          borderRadius: btnRadius,
                          fontFamily: typography.mono.fontFamily,
                        },
                      ]}
                    />
                  </View>
                </View>

                {/* Optional Shoe Picker */}
                {activeShoes.length > 0 && (
                  <View style={styles.fieldGroup}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '使用跑鞋' : 'Shoe'}
                    </Text>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.chipRow}
                    >
                      <Pressable
                        onPress={() => setSelectedShoeId(undefined)}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: !selectedShoeId ? colors.accent : colors.surfaceMuted,
                            borderRadius: chipRadius,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            { color: !selectedShoeId ? colors.accentText : colors.textSecondary },
                          ]}
                        >
                          {isZh ? '不指定' : 'None'}
                        </Text>
                      </Pressable>
                      {selectableShoes.map((shoe) => {
                        const active = selectedShoeId === shoe.id;
                        return (
                          <Pressable
                            key={shoe.id}
                            onPress={() => setSelectedShoeId(shoe.id)}
                            style={[
                              styles.chip,
                              {
                                backgroundColor: active ? colors.accent : colors.surfaceMuted,
                                borderRadius: chipRadius,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.chipText,
                                { color: active ? colors.accentText : colors.textPrimary },
                              ]}
                            >
                              {shoe.name}
                              {shoe.isRetired ? (isZh ? ' (已退役)' : ' (Retired)') : ''}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>
                )}

                {/* Optional RPE */}
                <View style={styles.fieldGroup}>
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                        {isZh ? '体感强度 RPE' : 'Perceived Effort RPE'}
                      </Text>
                      <InfoTipButton
                        title={isZh ? '体感强度 RPE 参考' : 'RPE 1–10 Guide'}
                        accessibilityLabel={isZh ? 'RPE 参考说明' : 'RPE guide'}
                        items={
                          isZh
                            ? [
                                '1–2 极轻松：极慢恢复跑，呼吸毫无负担',
                                '3–4 轻松有氧：可以完整聊天，对应轻松跑 / LSD',
                                '5–6 中等稳态：只能说短句，接近马拉松配速',
                                '7–8 较吃力：呼吸急促但可控，对应阈值 / 节奏跑',
                                '9–10 极限强度：高强度间歇或比赛全力冲刺',
                              ]
                            : [
                                '1–2 Very Easy: Recovery jog, effortless breathing',
                                '3–4 Easy Aerobic: Full-sentence conversation (Easy / LSD)',
                                '5–6 Moderate: Short phrases only (Steady / Marathon pace)',
                                '7–8 Hard: Controlled discomfort (Threshold / Tempo)',
                                '9–10 Max Effort: Hard intervals or all-out race finish',
                              ]
                        }
                      />
                    </View>
                    <Text
                      style={[
                        styles.fieldLabel,
                        {
                          color: rpe !== undefined ? colors.accent : colors.textMuted,
                          fontVariant: ['tabular-nums'],
                        },
                      ]}
                    >
                      {rpe !== undefined ? `RPE ${rpe}/10` : isZh ? '选填' : 'Optional'}
                    </Text>
                  </View>
                  <View style={styles.rpeRow}>
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => {
                      const active = rpe === n;
                      return (
                        <Pressable
                          key={n}
                          onPress={() => setRpe(active ? undefined : n)}
                          style={[
                            styles.rpeChip,
                            {
                              backgroundColor: active ? colors.accent : colors.surfaceMuted,
                              borderRadius: Math.max(4, btnRadius - 4),
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.rpeText,
                              {
                                color: active ? colors.accentText : colors.textSecondary,
                                fontFamily: typography.mono.fontFamily,
                              },
                            ]}
                          >
                            {n}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {/* Optional Notes */}
                <View style={styles.fieldGroup}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                    {isZh ? '训练笔记（选填）' : 'Notes (optional)'}
                  </Text>
                  <TextInput
                    value={notesInput}
                    onChangeText={setNotesInput}
                    placeholder={isZh ? '例如：跑步机 1% 坡度，后半程状态不错' : 'e.g. Treadmill 1% incline, felt strong'}
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderColor: colors.border,
                        borderRadius: btnRadius,
                      },
                    ]}
                  />
                </View>
              </View>
            )}

            {tab === 'import' && (
              <View style={styles.sectionStack}>
                {activeShoes.length > 0 && (
                  <View style={styles.fieldGroup}>
                    <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                      {isZh ? '同时关联跑鞋（选填）' : 'Attach Shoe (optional)'}
                    </Text>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.chipRow}
                    >
                      <Pressable
                        onPress={() => setSelectedShoeId(undefined)}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: !selectedShoeId ? colors.accent : colors.surfaceMuted,
                            borderRadius: chipRadius,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            { color: !selectedShoeId ? colors.accentText : colors.textSecondary },
                          ]}
                        >
                          {isZh ? '不指定' : 'None'}
                        </Text>
                      </Pressable>
                      {selectableShoes.map((shoe) => {
                        const active = selectedShoeId === shoe.id;
                        return (
                          <Pressable
                            key={shoe.id}
                            onPress={() => setSelectedShoeId(shoe.id)}
                            style={[
                              styles.chip,
                              {
                                backgroundColor: active ? colors.accent : colors.surfaceMuted,
                                borderRadius: chipRadius,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.chipText,
                                { color: active ? colors.accentText : colors.textPrimary },
                              ]}
                            >
                              {shoe.name}
                              {shoe.isRetired ? (isZh ? ' (已退役)' : ' (Retired)') : ''}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>
                )}

                <Pressable
                  disabled={busy}
                  onPress={() => void handleImportAndBindFile()}
                  style={({ pressed }) => [
                    styles.importBigBtn,
                    {
                      backgroundColor: pressed ? colors.accentPressed : colors.accent,
                      borderRadius: btnRadius,
                      opacity: busy ? 0.65 : 1,
                    },
                  ]}
                >
                  {busy ? (
                    <ActivityIndicator size="small" color={colors.accentText} />
                  ) : (
                    <Ionicons name="cloud-upload-outline" size={18} color={colors.accentText} />
                  )}
                  <Text style={[styles.importBigBtnText, { color: colors.accentText }]}>
                    {isZh
                      ? '选择 .tcx / .gpx / .fit（可多选）并绑定本课'
                      : 'Pick .tcx / .gpx / .fit (Multi-file) & Bind'}
                  </Text>
                </Pressable>
              </View>
            )}

            {tab === 'existing' && (
              <View style={styles.sectionStack}>
                {sortedExistingActivities.length === 0 ? (
                  <View style={[styles.emptyBox, { backgroundColor: colors.surfaceMuted, borderRadius: btnRadius }]}>
                    <Text style={[styles.helperBody, { color: colors.textMuted, textAlign: 'center' }]}>
                      {isZh
                        ? '目前还没有已保存的跑步记录。你可以切换到「手动填成绩」或「导入文件」。'
                        : 'No recorded runs yet. Switch to Manual or Import File above.'}
                    </Text>
                  </View>
                ) : (
                  sortedExistingActivities.map((act) => {
                    const isLinkedHere =
                      act.id === workout.linkedActivityId || act.plannedWorkoutId === workout.id;
                    const isLinkedOther =
                      !isLinkedHere && Boolean(act.plannedWorkoutId);
                    return (
                      <Pressable
                        key={act.id}
                        disabled={busy}
                        onPress={() => void handleBindExisting(act)}
                        style={({ pressed }) => [
                          styles.existingRow,
                          {
                            backgroundColor: isLinkedHere ? colors.emeraldSoft : colors.surfaceMuted,
                            borderColor: isLinkedHere ? colors.emerald : colors.border,
                            borderRadius: btnRadius,
                            opacity: pressed || busy ? 0.72 : 1,
                          },
                        ]}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <View style={styles.existingTitleRow}>
                            <Text numberOfLines={1} style={[styles.existingTitle, { color: colors.textPrimary }]}>
                              {act.title || (isZh ? '跑步记录' : 'Run')}
                            </Text>
                            <Text style={[styles.existingSource, { color: colors.textMuted }]}>
                              {formatShortDate(act.startedAt, locale)} · {formatActivitySourceLabel(act.source, locale)}
                            </Text>
                          </View>
                          <Text
                            style={[
                              styles.existingMetrics,
                              { color: colors.textSecondary, fontFamily: typography.mono.fontFamily },
                            ]}
                          >
                            {formatDistance(act.distanceMeters, unitSystem, 2)} ·{' '}
                            {formatPace(act.avgPaceSecPerKm, unitSystem)} ·{' '}
                            {formatDuration(act.movingSec || act.elapsedSec)}
                            {act.avgHr ? ` · ♥ ${act.avgHr}` : ''}
                          </Text>
                        </View>
                        <Text
                          style={[
                            styles.bindBadge,
                            {
                              color: isLinkedHere
                                ? colors.emerald
                                : isLinkedOther
                                  ? colors.amber
                                  : colors.accent,
                            },
                          ]}
                        >
                          {isLinkedHere
                            ? isZh
                              ? '已绑定 ✓'
                              : 'Linked ✓'
                            : isLinkedOther
                              ? isZh
                                ? '改绑本课'
                                : 'Rebind'
                              : isZh
                                ? '绑定 →'
                                : 'Bind →'}
                        </Text>
                      </Pressable>
                    );
                  })
                )}
              </View>
            )}

            {errorText ? (
              <Text style={[styles.errorText, { color: colors.danger }]}>{errorText}</Text>
            ) : null}
          </ScrollView>

          {/* Footer for Manual tab */}
          {tab === 'manual' ? (
            <View style={[styles.footer, { borderTopColor: colors.border }]}>
              <Pressable
                onPress={onClose}
                style={[styles.cancelBtn, { backgroundColor: colors.surfaceMuted, borderRadius: btnRadius }]}
              >
                <Text style={[styles.cancelText, { color: colors.textPrimary }]}>
                  {isZh ? '取消' : 'Cancel'}
                </Text>
              </Pressable>
              <Pressable
                disabled={busy}
                onPress={() => void handleSaveManual()}
                style={({ pressed }) => [
                  styles.saveBtn,
                  {
                    backgroundColor: pressed ? colors.accentPressed : colors.accent,
                    borderRadius: btnRadius,
                    opacity: busy ? 0.65 : 1,
                  },
                ]}
              >
                {busy ? (
                  <ActivityIndicator size="small" color={colors.accentText} />
                ) : (
                  <Text style={[styles.saveText, { color: colors.accentText }]}>
                    {isZh ? '保存成绩并标记完成' : 'Save Result & Complete'}
                  </Text>
                )}
              </Pressable>
            </View>
          ) : null}
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: 12,
  },
  sheet: {
    maxHeight: '88%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  tabBar: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginTop: 12,
    padding: 3,
    gap: 3,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  tabText: {
    fontSize: 11.5,
  },
  scroll: {
    flexGrow: 0,
  },
  scrollContent: {
    padding: 16,
    gap: 12,
  },
  sectionStack: {
    gap: 12,
  },
  fieldGroup: {
    gap: 5,
  },
  fieldLabel: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  twoColRow: {
    flexDirection: 'row',
    gap: 10,
  },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    fontWeight: '600',
  },
  helperHint: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: -4,
  },
  helperBody: {
    fontSize: 12.5,
    lineHeight: 19,
  },
  previewStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  previewStripText: {
    fontSize: 12,
    fontWeight: '700',
    flex: 1,
  },
  chipRow: {
    gap: 6,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  rpeRow: {
    flexDirection: 'row',
    gap: 4,
  },
  rpeChip: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
  },
  rpeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  importBigBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  importBigBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  emptyBox: {
    padding: 18,
  },
  existingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  existingTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  existingTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    flex: 1,
  },
  existingSource: {
    fontSize: 10.5,
    fontWeight: '600',
  },
  existingMetrics: {
    fontSize: 11.5,
  },
  bindBadge: {
    fontSize: 12,
    fontWeight: '700',
  },
  errorText: {
    fontSize: 12,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  cancelBtn: {
    paddingVertical: 12,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  saveBtn: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveText: {
    fontSize: 13.5,
    fontWeight: '700',
  },
});
