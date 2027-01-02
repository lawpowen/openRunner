import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import {
  BiometricAlertPolicy,
  buildCoachCueFromRunnerEvent,
  calculateGapSecPerKm,
  calculatePaceZonesFromThreshold,
  calculatePaceZonesFromVdot,
  computeActivityAverageGap,
  computeElevationGainLoss,
  computeHrZoneForBpm,
  detectBestEfforts,
  evaluateNewPrs,
  expandWorkout,
  formatDistance,
  formatDuration,
  formatPace,
  formatPaceRange,
  GpsPaceSmoother,
  METERS_PER_MILE,
  PaceAlertPolicy,
  reconcileTrackpointsToDistance,
  reconstructTrajectoryRts,
  resolveEffectiveCarryMode,
  resolveImuSteppingDecision,
  resolvePlanPaceZones,
  resolveShoeIdByName,
  sanitizeActivityElevation,
  WorkoutRunnerEngine,
  type ActivityDistanceAudit,
  type BestEffortCandidate,
  type CarryModePreference,
  type DistanceCategory,
  type ExpandedStep,
  type ExpandedWorkout,
  type HrZone,
  type HrZoneInfo,
  type PaceConfidence,
  type PaceVelocitySource,
  type PaceZone,
  type PersonalRecord,
  type PlannedWorkout,
  type PrEvaluationResult,
  type RunnerEvent,
  type ShoeRecord,
  type TrackPoint,
  type VariantChoice,
  type WorkoutRunnerSnapshot,
  type WorkoutType,
} from '@openrunner/core';
import { useCoreApp } from '../store/AppContext';
import {
  checkGpsPermissions,
  createGpsTracker,
  requestGpsPermissions,
  type GpsSample as TrackerGpsSample,
} from '../services/gpsTracker';
import {
  getNativeTelemetrySnapshot,
  isNativeTelemetrySupported,
  readBufferedNativeFramesAfter,
  setNativeCarryModePreference,
  startNativeTelemetrySensors,
  stopNativeTelemetrySensors,
  subscribeNativeFusionFrames,
  subscribeNativeLocationFixes,
  type NativeFusionExtensions,
  type NativeFusionFrame,
  type NativeTelemetrySnapshot,
} from '../services/nativeTelemetry';
import {
  connectBleSensor,
  DISCONNECTED_BLE_STATE,
  disconnectBleSensor,
  EMPTY_BLE_SENSOR_SNAPSHOT,
  getBleConnectionState,
  getLatestBleSnapshot,
  isBleSensorsNativeSupported,
  loadSavedBleSensor,
  requestBlePermissions,
  saveSavedBleSensor,
  startBleScan,
  stopBleScan,
  subscribeBleConnectionState,
  subscribeBleDevices,
  subscribeBleSensorData,
  type BleConnectionState,
  type BleDiscoveredDevice,
  type BleSensorSnapshot,
  type SavedBleSensor,
} from '../services/bleSensors';
import { audioCoach, type AudioCueLogEntry } from '../services/audioCoach';
import { ToggleSwitch } from '../components/common/ToggleSwitch';
import {
  clearActiveRunCheckpoint,
  loadActiveRunCheckpoint,
  saveActiveRunCheckpoint,
  type ActiveRunCheckpoint,
} from '../services/activeRunCheckpoint';
import {
  getBackgroundRunReadiness,
  openBatteryOptimizationSettings,
  requestNotificationPermission,
  setRunKeepScreenOn,
  startRunKeepAlive,
  stopRunKeepAlive,
  updateRunKeepAliveNotification,
  type BackgroundRunReadiness,
} from '../services/runKeepAlive';
import {
  getHudSemanticPalette,
  PaceZoneGauge,
  PostRunSummaryModal,
  SimulatorControlStrip,
  StepProgressPanel,
  type CompletedRunDraft,
  type RunExecutionMode,
  type SimPacePreset,
} from '../components/run';

type RunScreenPhase = 'pre_run' | 'running';
type ModeCategory = 'gps' | 'sim' | 'treadmill';
type PendingLiveGpsSample = TrackerGpsSample &
  NativeFusionExtensions & {
    speedAccuracyMps?: number | null;
    replayWallMs?: number;
    fixSource?: 'native_gnss' | 'expo_fused' | 'sim';
  };

interface LiveTelemetryState {
  snapshot: WorkoutRunnerSnapshot;
  smoothedPaceSecPerKm?: number;
  displayPaceSecPerKm?: number;
  currentGapSecPerKm?: number;
  paceConfidence?: PaceConfidence;
  velocitySource?: PaceVelocitySource;
  liveCadenceSpm?: number;
  liveHrBpm?: number;
  liveHrIsSimulated?: boolean;
  liveHrZone?: HrZoneInfo | null;
  calibratedStrideLengthM?: number;
  satellitesUsed?: number;
  hasDualBandL5?: boolean;
  gradePercent: number;
  elevationGainM: number;
  elevationLossM: number;
  isAutoPaused: boolean;
  gpsAccuracyM?: number;
}

interface PreRunGpsLockState {
  state: 'needs_permission' | 'searching' | 'weak' | 'locked';
  accuracyM?: number;
  satellitesUsed: number;
  satellitesInView: number;
  hasDualBandL5: boolean;
  signalBars: 0 | 1 | 2 | 3 | 4;
  imuReady: boolean;
}

const DEFAULT_FREE_RUN_PACE_SEC_PER_KM = 300; // 5:00/km

function getHrZoneBounds(
  zone: HrZone,
  maxHr = 190,
  restingHr?: number,
): [number, number] {
  const safeMax = maxHr >= 130 && maxHr <= 230 ? maxHr : 190;
  const useHrr = typeof restingHr === 'number' && restingHr >= 35 && restingHr <= 95 && restingHr < safeMax - 40;
  const pct = (p: number) =>
    useHrr ? Math.round((restingHr as number) + p * (safeMax - (restingHr as number))) : Math.round(p * safeMax);
  if (useHrr) {
    switch (zone) {
      case 'Z1':
        return [pct(0.5), pct(0.6)];
      case 'Z2':
        return [pct(0.6), pct(0.7)];
      case 'Z3':
        return [pct(0.7), pct(0.8)];
      case 'Z4':
        return [pct(0.8), pct(0.9)];
      case 'Z5':
        return [pct(0.9), safeMax];
    }
  }
  switch (zone) {
    case 'Z1':
      return [pct(0.55), pct(0.65)];
    case 'Z2':
      return [pct(0.65), pct(0.75)];
    case 'Z3':
      return [pct(0.75), pct(0.84)];
    case 'Z4':
      return [pct(0.84), pct(0.92)];
    case 'Z5':
      return [pct(0.92), safeMax];
  }
}

function resolveTargetHrRange(
  step: ExpandedStep | undefined,
  workoutType: WorkoutType | undefined,
  maxHr?: number,
  restingHr?: number,
): { range: [number, number]; label: string } | undefined {
  if (step?.target?.hrBpmRange && step.target.hrBpmRange[0] > 0 && step.target.hrBpmRange[1] > 0) {
    return {
      range: [
        Math.min(step.target.hrBpmRange[0], step.target.hrBpmRange[1]),
        Math.max(step.target.hrBpmRange[0], step.target.hrBpmRange[1]),
      ],
      label: step.target.hrZone ?? 'HR',
    };
  }
  if (step?.target?.hrZone) {
    return {
      range: getHrZoneBounds(step.target.hrZone, maxHr, restingHr),
      label: step.target.hrZone,
    };
  }
  const zone: HrZone | undefined =
    step?.role === 'recovery' || step?.role === 'warmup' || step?.role === 'cooldown'
      ? 'Z2'
      : workoutType === 'easy' || workoutType === 'recovery' || workoutType === 'long'
        ? 'Z2'
        : workoutType === 'tempo' || workoutType === 'marathon_pace' || workoutType === 'progression'
          ? 'Z3'
          : workoutType === 'threshold' ||
              workoutType === 'interval' ||
              workoutType === 'repetition' ||
              workoutType === 'race'
            ? 'Z4'
            : undefined;
  if (!zone) return undefined;
  return {
    range: getHrZoneBounds(zone, maxHr, restingHr),
    label: zone,
  };
}

function computeSimulatedBiometrics(
  simPaceSecPerKm: number,
  targetMidPaceSecPerKm: number,
  isStopped: boolean,
  movingSec: number,
): { hrBpm: number; cadenceSpm: number } {
  if (isStopped) {
    return { hrBpm: 112, cadenceSpm: 0 };
  }
  const safeSimPace = simPaceSecPerKm > 0 ? simPaceSecPerKm : targetMidPaceSecPerKm;
  const safeTarget = targetMidPaceSecPerKm > 0 ? targetMidPaceSecPerKm : DEFAULT_FREE_RUN_PACE_SEC_PER_KM;
  const paceDeltaSec = safeTarget - safeSimPace; // positive => faster => higher HR & cadence
  const warmupRamp = Math.min(1, Math.max(0.25, movingSec / 45));
  const wave = Math.sin(movingSec * 0.22) * 2.5 + Math.cos(movingSec * 0.08) * 1.5;
  const rawHr = 148 + paceDeltaSec * 0.28 + wave;
  const hrBpm = Math.round(Math.max(122, Math.min(188, 134 + (rawHr - 134) * warmupRamp + 14)));
  const rawCadence = 175 + paceDeltaSec * 0.14 + Math.sin(movingSec * 0.17) * 1.8;
  const cadenceSpm = Math.round(Math.max(158, Math.min(194, rawCadence)));
  return { hrBpm, cadenceSpm };
}

function getLocalIsoDate(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getStepTargetMidpointPace(step?: ExpandedStep): number {
  const range = step?.resolvedPaceRangeSecPerKm;
  if (range && range[0] > 0 && range[1] > 0) {
    return Math.round((range[0] + range[1]) / 2);
  }
  return DEFAULT_FREE_RUN_PACE_SEC_PER_KM;
}

function parseFreeRunPaceSecPerKm(
  raw: string,
  unitSystem: 'metric' | 'imperial',
): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  let totalSec = 0;
  if (cleaned.includes(':')) {
    const [mStr, sStr] = cleaned.split(':');
    const mins = Number(mStr);
    const secs = Number(sStr ?? 0);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0 || secs >= 60) {
      return null;
    }
    totalSec = mins * 60 + secs;
  } else {
    const digits = cleaned.replace(/[^\d]/g, '');
    if (!digits) return null;
    if (digits.length <= 2) {
      totalSec = Number(digits) * 60;
    } else {
      const mins = Number(digits.slice(0, -2));
      const secs = Number(digits.slice(-2));
      if (secs >= 60) return null;
      totalSec = mins * 60 + secs;
    }
  }
  if (totalSec < 120 || totalSec > 1200) return null;
  return unitSystem === 'imperial'
    ? Math.round(totalSec / (METERS_PER_MILE / 1000))
    : Math.round(totalSec);
}

function findAutoMatchedShoeId(
  shoes: readonly ShoeRecord[],
  workoutType?: WorkoutType,
  preferredShoeName?: string,
): string | undefined {
  const active = shoes.filter((s) => !s.isRetired);
  if (active.length === 0) return undefined;
  const matchedByName = resolveShoeIdByName(active, preferredShoeName);
  if (matchedByName) return matchedByName;
  if (workoutType) {
    const exact = active.find((s) => s.defaultForTypes.includes(workoutType));
    if (exact) return exact.id;
  }
  const easyMatch = active.find((s) => s.defaultForTypes.includes('easy'));
  return easyMatch?.id ?? active[0]?.id;
}

function formatStepDurationLabel(
  step: ExpandedStep,
  unitSystem: 'metric' | 'imperial',
  lapBtnLabel: string,
): string {
  if (step.duration.kind === 'distance') {
    if (step.duration.meters < 1000 && unitSystem === 'metric') {
      return `${Math.round(step.duration.meters)}m`;
    }
    return formatDistance(step.duration.meters, unitSystem, step.duration.meters % 1000 === 0 ? 1 : 2);
  }
  if (step.duration.kind === 'time') {
    return formatDuration(step.duration.seconds);
  }
  return lapBtnLabel;
}

function getStepBarHeight(zone?: PaceZone): number {
  switch (zone) {
    case 'R':
      return 16;
    case 'I':
      return 15;
    case 'T':
      return 12;
    case 'M':
      return 10;
    case 'E':
      return 7;
    case 'RECOVERY':
      return 4;
    default:
      return 8;
  }
}

function createIdleSnapshot(mode: 'gps' | 'treadmill', steps: ExpandedStep[]): WorkoutRunnerSnapshot {
  return {
    status: 'idle',
    mode,
    isFreeRun: steps.length === 0,
    currentStepIndex: 0,
    totalSteps: steps.length,
    currentStep: steps[0],
    nextStep: steps[1],
    stepElapsedSec: 0,
    stepMovingSec: 0,
    stepDistanceMeters: 0,
    stepProgress: 0,
    totalElapsedSec: 0,
    totalMovingSec: 0,
    totalDistanceMeters: 0,
    laps: [],
  };
}

export function RunScreen({
  selectedWorkout,
  onClearSelectedWorkout,
  onNavigateToStats,
  onRunningStateChange,
}: {
  selectedWorkout: PlannedWorkout | null;
  onClearSelectedWorkout: () => void;
  onNavigateToStats: (activityId?: string) => void;
  onRunningStateChange?: (isRunning: boolean) => void;
}): React.ReactElement {
  const {
    profile,
    activePlan,
    prs,
    shoes,
    unitSystem,
    locale,
    theme,
    coachingSettings,
    t,
    updateCoachingSettings,
    toggleWorkoutVariant,
  } = useCoreApp();
  const { colors, surface, shadows, skinId } = theme;
  const isZine = skinId === 'zine';
  const isChrono = skinId === 'chrono';
  const isAlpine = skinId === 'alpine';
  const dividerWidth = isZine ? 1.5 : 1;
  const subtleLineColor = isZine ? 'rgba(13, 13, 13, 0.18)' : colors.border;

  // --- Pre-Run & Selection State ---
  const [phase, setPhase] = useState<RunScreenPhase>('pre_run');
  const [localWorkout, setLocalWorkout] = useState<PlannedWorkout | null>(selectedWorkout);
  const [useFreeRun, setUseFreeRun] = useState<boolean>(false);
  const [freeGoalKind, setFreeGoalKind] = useState<'open' | 'distance' | 'time'>('open');
  const [freeGoalDistText, setFreeGoalDistText] = useState<string>('5');
  const [freeGoalMinText, setFreeGoalMinText] = useState<string>('30');
  const [freePaceMode, setFreePaceMode] = useState<'none' | 'zone' | 'custom'>('none');
  const [freePaceZone, setFreePaceZone] = useState<'E' | 'M' | 'T' | 'I'>('E');
  const [freeFastPaceText, setFreeFastPaceText] = useState<string>('5:20');
  const [freeSlowPaceText, setFreeSlowPaceText] = useState<string>('5:45');
  const [previewVariant, setPreviewVariant] = useState<VariantChoice>(
    selectedWorkout?.activeVariant ?? 'A',
  );
  const [showStepsPreview, setShowStepsPreview] = useState(false);
  const [showShoePicker, setShowShoePicker] = useState(false);

  const [modeCategory, setModeCategory] = useState<ModeCategory>(
    Platform.OS === 'web' ? 'sim' : 'gps',
  );
  const [simTrackKind, setSimTrackKind] = useState<'simulated_outdoor' | 'simulated_track'>(
    'simulated_outdoor',
  );
  const [gpsLaunchError, setGpsLaunchError] = useState<string | null>(null);
  const [pendingCheckpoint, setPendingCheckpoint] = useState<ActiveRunCheckpoint | null>(null);
  const [bgReadiness, setBgReadiness] = useState<BackgroundRunReadiness | null>(null);
  const runStartedAtIsoRef = useRef<string>(new Date().toISOString());
  const lastCheckpointAtMsRef = useRef<number>(0);

  const runMode: RunExecutionMode =
    modeCategory === 'gps'
      ? 'gps_live'
      : modeCategory === 'treadmill'
        ? 'treadmill'
        : simTrackKind === 'simulated_track'
          ? 'sim_track'
          : 'sim_hills';

  const isSimulatorMode = runMode === 'sim_hills' || runMode === 'sim_track';
  const isTreadmillMode = runMode === 'treadmill';

  // Find Today's Scheduled Runnable Workout (NEVER auto-select completed, skipped, rest, or cross-training)
  const { todayWorkout, todayIsExact } = useMemo<{
    todayWorkout: PlannedWorkout | null;
    todayIsExact: boolean;
  }>(() => {
    if (!activePlan) return { todayWorkout: null, todayIsExact: false };
    const todayIso = getLocalIsoDate();
    const isRunnablePlanned = (w: PlannedWorkout) =>
      w.type !== 'rest' &&
      w.type !== 'cross_training' &&
      w.status !== 'completed' &&
      w.status !== 'skipped';
    const allWorkouts = activePlan.plan.weeks.flatMap((w) => w.workouts);

    const exactToday = allWorkouts.find((w) => w.date === todayIso && isRunnablePlanned(w));
    if (exactToday) {
      return { todayWorkout: exactToday, todayIsExact: true };
    }

    const nextPlanned = allWorkouts.find(
      (w) => isRunnablePlanned(w) && (w.date ?? '') >= todayIso,
    );
    if (nextPlanned) {
      return { todayWorkout: nextPlanned, todayIsExact: false };
    }

    return { todayWorkout: null, todayIsExact: false };
  }, [activePlan]);

  // Sync prop-driven selectedWorkout from PlanScreen (ignore completed/skipped/rest/cross-training)
  useEffect(() => {
    if (selectedWorkout) {
      if (
        selectedWorkout.status === 'completed' ||
        selectedWorkout.status === 'skipped' ||
        selectedWorkout.type === 'rest' ||
        selectedWorkout.type === 'cross_training'
      ) {
        onClearSelectedWorkout();
        setLocalWorkout(null);
        setUseFreeRun(true);
        return;
      }
      setUseFreeRun(false);
      setLocalWorkout(selectedWorkout);
      setPreviewVariant(selectedWorkout.activeVariant ?? 'A');
      const variantObj =
        selectedWorkout.activeVariant === 'B' && selectedWorkout.alternative
          ? selectedWorkout.alternative
          : selectedWorkout.primary;
      if (variantObj.surface === 'treadmill') {
        setModeCategory('treadmill');
      } else if (variantObj.surface === 'track' && Platform.OS === 'web') {
        setModeCategory('sim');
        setSimTrackKind('simulated_track');
      }
    }
  }, [selectedWorkout, onClearSelectedWorkout]);

  // Active workout: use explicitly selected workout, or auto-default to today's planned runnable workout unless user picked Free Run
  const activeWorkout = useMemo<PlannedWorkout | null>(() => {
    if (useFreeRun) return null;
    const base = localWorkout ?? todayWorkout;
    if (!base) return null;
    let resolved: PlannedWorkout = base;
    if (activePlan) {
      for (const week of activePlan.plan.weeks) {
        const found = week.workouts.find((w) => w.id === base.id);
        if (found) {
          resolved = found;
          break;
        }
      }
    }
    if (
      resolved.status === 'completed' ||
      resolved.status === 'skipped' ||
      resolved.type === 'rest' ||
      resolved.type === 'cross_training'
    ) {
      return null;
    }
    return resolved;
  }, [useFreeRun, localWorkout, todayWorkout, activePlan]);

  // Keep previewVariant synced when activeWorkout changes
  useEffect(() => {
    if (activeWorkout) {
      setPreviewVariant(activeWorkout.activeVariant ?? 'A');
    }
  }, [activeWorkout?.id, activeWorkout?.activeVariant]);

  // Resolve pace zones & expand active workout via @openrunner/core
  const paceZones = useMemo(() => {
    if (activePlan) {
      return resolvePlanPaceZones(
        activePlan.plan,
        profile.fitnessVdot,
        profile.thresholdPaceSecPerKm,
      );
    }
    if (profile.thresholdPaceSecPerKm && profile.thresholdPaceSecPerKm > 0) {
      return calculatePaceZonesFromThreshold(profile.thresholdPaceSecPerKm);
    }
    return calculatePaceZonesFromVdot(profile.fitnessVdot);
  }, [activePlan, profile.fitnessVdot, profile.thresholdPaceSecPerKm]);

  const effectiveVariant: VariantChoice =
    activeWorkout?.alternative && previewVariant === 'B' ? 'B' : 'A';

  const expandedWorkout = useMemo<ExpandedWorkout | null>(() => {
    if (!activeWorkout) return null;
    return expandWorkout(activeWorkout, paceZones, effectiveVariant);
  }, [activeWorkout, paceZones, effectiveVariant]);

  const customFreeRunConfig = useMemo<{ steps: ExpandedStep[]; title: string }>(() => {
    const isZh = locale === 'zh-CN';
    const distVal = Number(freeGoalDistText);
    const hasDist = freeGoalKind === 'distance' && Number.isFinite(distVal) && distVal > 0 && distVal <= 200;
    const distMeters = hasDist
      ? Math.round(unitSystem === 'imperial' ? distVal * METERS_PER_MILE : distVal * 1000)
      : 0;

    const minVal = Number(freeGoalMinText);
    const hasTime = freeGoalKind === 'time' && Number.isFinite(minVal) && minVal > 0 && minVal <= 720;
    const timeSec = hasTime ? Math.round(minVal * 60) : 0;

    let resolvedRange: [number, number] | undefined;
    let paceSource: ExpandedStep['paceSource'] = 'none';
    if (freePaceMode === 'zone') {
      resolvedRange = paceZones.zones[freePaceZone];
      paceSource = 'zone';
    } else if (freePaceMode === 'custom') {
      const fast = parseFreeRunPaceSecPerKm(freeFastPaceText, unitSystem);
      const slow = parseFreeRunPaceSecPerKm(freeSlowPaceText, unitSystem);
      if (fast && slow) {
        resolvedRange = [Math.min(fast, slow), Math.max(fast, slow)];
        paceSource = 'override';
      } else if (fast || slow) {
        const single = (fast ?? slow) as number;
        resolvedRange = [Math.max(120, single - 10), Math.min(1200, single + 10)];
        paceSource = 'override';
      }
    }

    const titleParts: string[] = [];
    if (hasDist) titleParts.push(formatDistance(distMeters, unitSystem, distVal % 1 === 0 ? 0 : 1));
    if (hasTime) titleParts.push(isZh ? `${Math.round(minVal)} 分钟` : `${Math.round(minVal)} min`);
    if (freePaceMode === 'zone') titleParts.push(`${freePaceZone} ${isZh ? '区' : 'Zone'}`);
    const title =
      titleParts.length > 0
        ? `${isZh ? '自由跑' : 'Free Run'} · ${titleParts.join(' · ')}`
        : isZh
          ? '户外自由跑'
          : 'Outdoor Free Run';

    if (!hasDist && !hasTime && !resolvedRange) {
      return { steps: [], title };
    }

    const estMidPace = resolvedRange
      ? Math.round((resolvedRange[0] + resolvedRange[1]) / 2)
      : DEFAULT_FREE_RUN_PACE_SEC_PER_KM;
    const duration: ExpandedStep['duration'] = hasDist
      ? { kind: 'distance', meters: distMeters }
      : hasTime
        ? { kind: 'time', seconds: timeSec }
        : { kind: 'lap_button' };
    const estDist = hasDist ? distMeters : hasTime ? Math.round((timeSec / estMidPace) * 1000) : 0;
    const estDur = hasTime ? timeSec : hasDist ? Math.round((distMeters / 1000) * estMidPace) : 0;

    return {
      title,
      steps: [
        {
          index: 0,
          role: 'work',
          label: title,
          duration,
          target: resolvedRange
            ? {
                paceZone: freePaceMode === 'zone' ? freePaceZone : 'FREE',
                paceRangeSecPerKm: resolvedRange,
              }
            : undefined,
          resolvedPaceRangeSecPerKm: resolvedRange,
          paceSource,
          estimatedDistanceMeters: estDist,
          estimatedDurationSec: estDur,
        },
      ],
    };
  }, [
    freeFastPaceText,
    freeGoalDistText,
    freeGoalKind,
    freeGoalMinText,
    freePaceMode,
    freePaceZone,
    freeSlowPaceText,
    locale,
    paceZones,
    unitSystem,
  ]);

  // Shoes & Auto-Matching (priority: variant.recommendedShoe -> workout.recommendedShoe -> defaultForTypes -> fallback)
  const activeShoes = useMemo(() => shoes.filter((s) => !s.isRetired), [shoes]);
  const preferredShoeName = useMemo(() => {
    if (!activeWorkout) return undefined;
    const activeVariantObj =
      effectiveVariant === 'B' && activeWorkout.alternative
        ? activeWorkout.alternative
        : activeWorkout.primary;
    return activeVariantObj.recommendedShoe ?? activeWorkout.recommendedShoe;
  }, [activeWorkout, effectiveVariant]);

  const autoMatchedShoeId = useMemo(
    () => findAutoMatchedShoeId(shoes, activeWorkout?.type, preferredShoeName),
    [shoes, activeWorkout?.type, preferredShoeName],
  );
  const [selectedShoeId, setSelectedShoeId] = useState<string | undefined>(autoMatchedShoeId);

  useEffect(() => {
    setSelectedShoeId(autoMatchedShoeId);
  }, [autoMatchedShoeId]);

  // --- Live Run HUD State ---
  const [liveTelemetry, setLiveTelemetry] = useState<LiveTelemetryState>(() => ({
    snapshot: createIdleSnapshot('gps', []),
    gradePercent: 0,
    elevationGainM: 0,
    elevationLossM: 0,
    isAutoPaused: false,
  }));
  const [latestCue, setLatestCue] = useState<AudioCueLogEntry | null>(null);
  const [showFinishConfirm, setShowFinishConfirm] = useState(false);
  const [telemetryStripMode, setTelemetryStripMode] = useState<0 | 1 | 2>(0);
  const [preRunGpsLock, setPreRunGpsLock] = useState<PreRunGpsLockState>({
    state: 'searching',
    satellitesUsed: 0,
    satellitesInView: 0,
    hasDualBandL5: false,
    signalBars: 0,
    imuReady: isNativeTelemetrySupported(),
  });

  // Simulator interactive controls state
  const [simPreset, setSimPreset] = useState<SimPacePreset>('on_pace');
  const [simStopped, setSimStopped] = useState(false);
  const [simSpeedMultiplier, setSimSpeedMultiplier] = useState<1 | 5>(1);
  const [simPaceSecPerKm, setSimPaceSecPerKm] = useState<number>(DEFAULT_FREE_RUN_PACE_SEC_PER_KM);

  // Treadmill interactive belt pace state
  const [treadmillBeltPace, setTreadmillBeltPace] = useState<number>(
    DEFAULT_FREE_RUN_PACE_SEC_PER_KM,
  );

  // BLE HR & Cadence Sensor State
  const [bleConnState, setBleConnState] = useState<BleConnectionState>(DISCONNECTED_BLE_STATE);
  const [bleSnap, setBleSnap] = useState<BleSensorSnapshot>(EMPTY_BLE_SENSOR_SNAPSHOT);
  const [savedBleSensor, setSavedBleSensor] = useState<SavedBleSensor | null>(null);
  const [bleModalVisible, setBleModalVisible] = useState(false);
  const [bleDevices, setBleDevices] = useState<BleDiscoveredDevice[]>([]);
  const [bleScanBusy, setBleScanBusy] = useState(false);
  const [bleConnectBusyId, setBleConnectBusyId] = useState<string | null>(null);
  const [bleError, setBleError] = useState<string | null>(null);

  // Post-run summary draft
  const [completedDraft, setCompletedDraft] = useState<CompletedRunDraft | null>(null);

  // --- Mutable Engine & Sync Refs ---
  const gpsTrackerRef = useRef(createGpsTracker());
  const smootherRef = useRef<GpsPaceSmoother | null>(null);
  const runnerEngineRef = useRef<WorkoutRunnerEngine | null>(null);
  const alertPolicyRef = useRef<PaceAlertPolicy | null>(null);
  const biometricPolicyRef = useRef<BiometricAlertPolicy | null>(null);
  const lastBioStepIndexRef = useRef<number>(-1);
  const bleConnStateRef = useRef<BleConnectionState>(DISCONNECTED_BLE_STATE);
  const bleSnapRef = useRef<BleSensorSnapshot>(EMPTY_BLE_SENSOR_SNAPSHOT);
  const bleHrCapturedRef = useRef<boolean>(false);
  const runHrSamplesRef = useRef<number[]>([]);
  const splitHrSamplesRef = useRef<number[]>([]);
  const stepHrSamplesRef = useRef<number[]>([]);
  const runCadenceSamplesRef = useRef<number[]>([]);
  const splitCadenceSamplesRef = useRef<number[]>([]);
  const stepCadenceSamplesRef = useRef<number[]>([]);
  const liveTelemetryOwnedByRunRef = useRef<boolean>(false);
  const treadmillTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const telemetryPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hudClockTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const nativeLocUnsubRef = useRef<(() => void) | null>(null);
  const nativeTelemetryRef = useRef<NativeTelemetrySnapshot | null>(null);
  // Native 1 Hz fusion frame bookkeeping (live dedupe + screen-off replay)
  const lastFusionSeqRef = useRef<number>(0);
  const lastFusionReplaySeqRef = useRef<number>(0);
  const lastFusionSessionRef = useRef<string>('');
  const latestFusionFrameRef = useRef<NativeFusionFrame | null>(null);
  const lastNativeFixMonoRef = useRef<number>(0);
  const lastNativeFixReceiptMsRef = useRef<number>(0);
  const nativeRecoveryStreakRef = useRef<number>(0);
  const activeGpsSourceRef = useRef<'native_gnss' | 'expo_fused' | null>(null);
  const lastPriorityCueWallMsRef = useRef<number>(0);
  const pendingDeltaHeadingRef = useRef<number>(0);
  const lastHandlingEndMsRef = useRef<number>(0);
  const baroSeenRef = useRef<boolean>(false);
  const fusionReplayRef = useRef<(() => Promise<void>) | null>(null);
  const isReplayingNativeFramesRef = useRef<boolean>(false);
  const pendingLiveFixesDuringReplayRef = useRef<PendingLiveGpsSample[]>([]);
  const lastHudWallMsRef = useRef<number>(Date.now());
  const lastAcceptedGpsWallMsRef = useRef<number>(0);
  const lastHudTickWallMsRef = useRef<number>(0);
  const lastSampleWallMsRef = useRef<number>(0);
  const lastAutoPausedRef = useRef<boolean>(false);
  const lastKnownPaceRef = useRef<number | undefined>(undefined);
  const enrichedTrackPointsRef = useRef<TrackPoint[]>([]);

  // Virtual monotonic timeline refs (keeps 5x simulator mathematically faithful for pace/alerts/PRs)
  const virtualClockMsRef = useRef<number>(0);
  const lastRawSampleMsRef = useRef<number | null>(null);
  const runStartWallMsRef = useRef<number>(0);
  const liveGpsClockOffsetMsRef = useRef<number | null>(null);
  const lastLiveSampleTsRef = useRef<number | null>(null);
  const pausedAtWallMsRef = useRef<number | null>(null);
  const simMultiplierRef = useRef<1 | 5>(1);
  const simPresetRef = useRef<SimPacePreset>('on_pace');
  const treadmillBeltPaceRef = useRef<number>(DEFAULT_FREE_RUN_PACE_SEC_PER_KM);
  const isFinishingRef = useRef<boolean>(false);

  // Fresh context refs for async callbacks
  const coachingRef = useRef(coachingSettings);
  const unitSystemRef = useRef(unitSystem);
  const localeRef = useRef(locale);
  const runModeRef = useRef<RunExecutionMode>(runMode);
  const activeWorkoutRef = useRef<PlannedWorkout | null>(activeWorkout);
  const expandedWorkoutRef = useRef<ExpandedWorkout | null>(expandedWorkout);
  const customFreeRunTitleRef = useRef<string>(customFreeRunConfig.title);
  const activePlanIdRef = useRef<string | undefined>(activePlan?.id);
  const selectedShoeIdRef = useRef<string | undefined>(selectedShoeId);
  const prsRef = useRef<PersonalRecord[]>(prs);
  const profileRef = useRef(profile);

  useEffect(() => {
    coachingRef.current = coachingSettings;
    smootherRef.current?.setAutoPauseEnabled(coachingSettings.autoPause);
    smootherRef.current?.setSmoothingProfile(coachingSettings.paceSmoothingProfile ?? 'balanced');
    smootherRef.current?.setDisplayRoundingSec(coachingSettings.paceDisplayRoundingSec ?? 1);
    alertPolicyRef.current?.setUseGapWhenAvailable(coachingSettings.useGapAlerts);
    if (Platform.OS === 'android') {
      void setNativeCarryModePreference(coachingSettings.carryMode ?? 'auto');
    }
  }, [coachingSettings]);

  useEffect(() => {
    unitSystemRef.current = unitSystem;
    alertPolicyRef.current?.setUnitSystem(unitSystem);
  }, [unitSystem]);

  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  useEffect(() => {
    runModeRef.current = runMode;
  }, [runMode]);

  useEffect(() => {
    activeWorkoutRef.current = activeWorkout;
  }, [activeWorkout]);

  useEffect(() => {
    expandedWorkoutRef.current = expandedWorkout;
  }, [expandedWorkout]);

  useEffect(() => {
    customFreeRunTitleRef.current = customFreeRunConfig.title;
  }, [customFreeRunConfig.title]);

  useEffect(() => {
    activePlanIdRef.current = activePlan?.id;
  }, [activePlan?.id]);

  useEffect(() => {
    selectedShoeIdRef.current = selectedShoeId;
  }, [selectedShoeId]);

  useEffect(() => {
    prsRef.current = prs;
  }, [prs]);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  // Notify parent shell whether a run is actively recording so tab switches keep RunScreen mounted
  useEffect(() => {
    onRunningStateChange?.(phase === 'running');
  }, [phase, onRunningStateChange]);

  // Synchronize keep-screen-on window flag with active run + user preference
  useEffect(() => {
    void setRunKeepScreenOn(phase === 'running' && Boolean(coachingSettings.keepScreenOn));
  }, [phase, coachingSettings.keepScreenOn]);

  // Guard against accidental Android hardware back button exiting a live workout
  useEffect(() => {
    if (Platform.OS !== 'android' || phase !== 'running') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!showFinishConfirm) {
        setShowFinishConfirm(true);
      }
      return true;
    });
    return () => sub.remove();
  }, [phase, showFinishConfirm]);

  // Load any crash-recovery checkpoint & inspect Android background-GPS readiness
  useEffect(() => {
    let active = true;
    const refreshReadiness = () => {
      void getBackgroundRunReadiness().then((state) => {
        if (active) setBgReadiness(state);
      });
    };
    refreshReadiness();
    void loadActiveRunCheckpoint().then((cp) => {
      if (active && cp) setPendingCheckpoint(cp);
    });
    const appStateSub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        refreshReadiness();
        // Replay native fusion frames / fixes missed while JS was throttled with the screen off
        void fusionReplayRef.current?.().catch(() => undefined);
      }
    });
    return () => {
      active = false;
      appStateSub.remove();
    };
  }, []);

  // Subscribe to audioCoach live cue ticker
  useEffect(() => {
    return audioCoach.subscribe((entry) => {
      setLatestCue(entry);
    });
  }, []);

  // Subscribe to BLE sensor events & silently auto-reconnect saved sensor on Android
  useEffect(() => {
    let active = true;
    const unsubState = subscribeBleConnectionState((next) => {
      if (!active) return;
      bleConnStateRef.current = next;
      setBleConnState(next);
      if (next.status === 'connected' || next.status === 'disconnected') {
        setBleConnectBusyId(null);
      }
      if (next.status === 'connected' && next.deviceId && next.deviceName) {
        void saveSavedBleSensor({
          id: next.deviceId,
          name: next.deviceName,
          hasHeartRateService: next.hasHeartRateService,
          hasRscService: next.hasRscService,
        }).then((saved) => {
          if (active) setSavedBleSensor(saved);
        });
      }
    });
    const unsubData = subscribeBleSensorData((next) => {
      if (!active) return;
      bleSnapRef.current = next;
      setBleSnap(next);
    });
    const unsubDev = subscribeBleDevices((dev) => {
      if (!active) return;
      setBleDevices((prev) => {
        const idx = prev.findIndex((d) => d.id === dev.id);
        if (idx >= 0) {
          const updated = prev.slice();
          updated[idx] = dev;
          return updated.sort((a, b) => b.rssi - a.rssi);
        }
        return [...prev, dev].sort((a, b) => b.rssi - a.rssi);
      });
    });

    void (async () => {
      const [state, snap, saved] = await Promise.all([
        getBleConnectionState(),
        getLatestBleSnapshot(),
        loadSavedBleSensor(),
      ]);
      if (!active) return;
      bleConnStateRef.current = state;
      bleSnapRef.current = snap;
      setBleConnState(state);
      setBleSnap(snap);
      setSavedBleSensor(saved);
      if (
        isBleSensorsNativeSupported() &&
        saved &&
        state.status === 'disconnected'
      ) {
        // Silent auto-reconnect attempt on entering RunScreen
        void connectBleSensor(saved.id).catch(() => {
          // Ignore if watch isn't broadcasting yet
        });
      }
    })();

    return () => {
      active = false;
      unsubState();
      unsubData();
      unsubDev();
    };
  }, []);

  // Cleanup active trackers/timers/foreground service on unmount
  useEffect(() => {
    return () => {
      void gpsTrackerRef.current.stop();
      void stopRunKeepAlive();
      liveTelemetryOwnedByRunRef.current = false;
      pendingLiveFixesDuringReplayRef.current = [];
      void stopNativeTelemetrySensors();
      if (treadmillTimerRef.current) {
        clearInterval(treadmillTimerRef.current);
        treadmillTimerRef.current = null;
      }
      if (telemetryPollRef.current) {
        clearInterval(telemetryPollRef.current);
        telemetryPollRef.current = null;
      }
      if (hudClockTimerRef.current) {
        clearInterval(hudClockTimerRef.current);
        hudClockTimerRef.current = null;
      }
      if (nativeLocUnsubRef.current) {
        nativeLocUnsubRef.current();
        nativeLocUnsubRef.current = null;
      }
      void audioCoach.stop();
    };
  }, []);

  // Pre-Run GNSS Warm-Up Radar: acquires warm satellite lock BEFORE pressing Start (like Garmin/Coros)
  useEffect(() => {
    if (phase !== 'pre_run' || modeCategory !== 'gps') {
      return;
    }

    let cancelled = false;
    let warmupLocSub: Location.LocationSubscription | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let latestAccM: number | undefined;

    const startWarmup = async () => {
      const perms = await checkGpsPermissions();
      if (cancelled) return;

      if (!perms.foreground) {
        setPreRunGpsLock({
          state: 'needs_permission',
          satellitesUsed: 0,
          satellitesInView: 0,
          hasDualBandL5: false,
          signalBars: 0,
          imuReady: isNativeTelemetrySupported(),
        });
        return;
      }

      setPreRunGpsLock({
        state: 'searching',
        satellitesUsed: 0,
        satellitesInView: 0,
        hasDualBandL5: false,
        signalBars: 0,
        imuReady: isNativeTelemetrySupported(),
      });

      if (Platform.OS === 'android' && !liveTelemetryOwnedByRunRef.current) {
        void startNativeTelemetrySensors({
          enableGnss: true,
          enableImu: false,
          requestStepPermission: false,
        });
      }

      if (Platform.OS !== 'web') {
        try {
          warmupLocSub = await Location.watchPositionAsync(
            {
              accuracy: Location.Accuracy.High,
              timeInterval: 1500,
              distanceInterval: 0,
            },
            (loc) => {
              if (cancelled) return;
              const acc = loc.coords.accuracy ?? undefined;
              if (typeof acc === 'number' && Number.isFinite(acc)) {
                latestAccM = acc;
              }
            },
          );
        } catch {
          // Ignore warm-up watcher errors on restricted devices
        }
      }

      const updateStatus = async () => {
        if (cancelled) return;
        const snap = await getNativeTelemetrySnapshot();
        if (cancelled) return;
        const acc = snap.nativeAccuracyM ?? latestAccM;
        const bars: 0 | 1 | 2 | 3 | 4 =
          snap.signalBars > 0
            ? snap.signalBars
            : acc !== undefined
              ? acc <= 6
                ? 4
                : acc <= 12
                  ? 3
                  : acc <= 20
                    ? 2
                    : 1
              : 0;
        const lockState: PreRunGpsLockState['state'] =
          acc !== undefined && acc <= 12
            ? 'locked'
            : acc !== undefined || snap.satellitesUsed >= 4
              ? 'weak'
              : 'searching';
        setPreRunGpsLock({
          state: lockState,
          accuracyM: acc !== undefined ? Math.round(acc) : undefined,
          satellitesUsed: snap.satellitesUsed,
          satellitesInView: snap.satellitesInView,
          hasDualBandL5: snap.hasDualBandL5,
          signalBars: bars,
          imuReady: isNativeTelemetrySupported(),
        });
      };

      void updateStatus();
      pollTimer = setInterval(() => {
        void updateStatus();
      }, 1200);
    };

    void startWarmup();

    return () => {
      cancelled = true;
      if (pollTimer) {
        clearInterval(pollTimer);
      }
      if (warmupLocSub) {
        try {
          warmupLocSub.remove();
        } catch {
          // Ignore
        }
      }
      if (Platform.OS === 'android' && !liveTelemetryOwnedByRunRef.current) {
        void stopNativeTelemetrySensors();
      }
    };
  }, [phase, modeCategory]);

  const syncLockScreenNotification = useCallback(
    (snap: WorkoutRunnerSnapshot, paceSecPerKm?: number, force = false) => {
      const loc = localeRef.current;
      const unit = unitSystemRef.current;
      const paused = snap.status === 'paused';
      const title =
        loc === 'zh-CN'
          ? paused
            ? 'openRunner · 跑步已暂停'
            : 'openRunner · 跑步记录中'
          : paused
            ? 'openRunner · Run Paused'
            : 'openRunner · Recording Run';
      const distStr = formatDistance(snap.totalDistanceMeters, unit, 2);
      const paceStr =
        paceSecPerKm && paceSecPerKm > 0
          ? formatPace(paceSecPerKm, unit)
          : snap.overallPaceSecPerKm
            ? formatPace(snap.overallPaceSecPerKm, unit)
            : '--:--';
      const durStr = formatDuration(snap.totalMovingSec);
      const stepTag =
        !snap.isFreeRun && snap.totalSteps > 0
          ? loc === 'zh-CN'
            ? ` · 第 ${Math.min(snap.currentStepIndex + 1, snap.totalSteps)}/${snap.totalSteps} 段`
            : ` · Step ${Math.min(snap.currentStepIndex + 1, snap.totalSteps)}/${snap.totalSteps}`
          : '';
      void updateRunKeepAliveNotification(title, `${distStr} · ${paceStr} · ${durStr}${stepTag}`, force);
    },
    [],
  );

  const persistCheckpointIfDue = useCallback(
    (
      snap: WorkoutRunnerSnapshot,
      elevationGainMeters: number,
      elevationLossMeters: number,
      force = false,
    ) => {
      const now = Date.now();
      if (!force && now - lastCheckpointAtMsRef.current < 15000) return;
      if (snap.totalDistanceMeters < 20 && snap.totalMovingSec < 10) return;
      lastCheckpointAtMsRef.current = now;
      const avgPace =
        snap.totalDistanceMeters > 10 && snap.totalMovingSec > 0
          ? Math.round((snap.totalMovingSec / snap.totalDistanceMeters) * 1000)
          : snap.overallPaceSecPerKm ?? 0;
      const workoutTitle =
        expandedWorkoutRef.current?.title ??
        (runModeRef.current === 'treadmill'
          ? localeRef.current === 'zh-CN'
            ? '室内跑步机训练'
            : 'Treadmill Run'
          : customFreeRunTitleRef.current);
      void saveActiveRunCheckpoint({
        version: 1,
        startedAtIso: runStartedAtIsoRef.current,
        lastSavedAtMs: now,
        runMode: runModeRef.current,
        workoutId: activeWorkoutRef.current?.id,
        workoutTitle,
        shoeId: selectedShoeIdRef.current,
        distanceMeters: snap.totalDistanceMeters,
        movingSec: snap.totalMovingSec,
        elapsedSec: snap.totalElapsedSec,
        avgPaceSecPerKm: avgPace,
        elevationGainMeters,
        elevationLossMeters,
        laps: snap.laps,
        trackpoints: enrichedTrackPointsRef.current.slice(),
      });
    },
    [],
  );

  const handleRecoverCheckpoint = useCallback(() => {
    if (!pendingCheckpoint) return;
    const cp = pendingCheckpoint;
    const isSimulated = cp.runMode === 'sim_hills' || cp.runMode === 'sim_track';
    const isTreadmill = cp.runMode === 'treadmill';
    const avgGapRaw =
      !isTreadmill && cp.trackpoints.length >= 2
        ? computeActivityAverageGap(cp.trackpoints)
        : null;
    const avgGapSecPerKm = avgGapRaw !== null ? Math.round(avgGapRaw) : cp.avgGapSecPerKm;

    let bestEfforts: BestEffortCandidate[] = [];
    let prEvaluation: PrEvaluationResult = {
      newPrs: [],
      shouldPromptAnchorUpdate: false,
      suggestedVdot: null,
    };
    if (!isTreadmill && !isSimulated && cp.trackpoints.length >= 2) {
      const reconciledPts = reconcileTrackpointsToDistance(cp.trackpoints, cp.distanceMeters);
      bestEfforts = detectBestEfforts(reconciledPts).filter(
        (cand) => cand.distanceMeters <= cp.distanceMeters,
      );
      const existingPrsMap: Partial<Record<DistanceCategory, PersonalRecord>> = {};
      for (const existing of prsRef.current) {
        const prev = existingPrsMap[existing.distanceCategory];
        if (!prev || existing.durationSec < prev.durationSec) {
          existingPrsMap[existing.distanceCategory] = existing;
        }
      }
      prEvaluation = evaluateNewPrs(bestEfforts, existingPrsMap, profileRef.current.fitnessVdot);
    }

    const linkedWorkout = cp.workoutId
      ? activePlan?.plan.weeks.flatMap((w) => w.workouts).find((wo) => wo.id === cp.workoutId)
      : undefined;

    setCompletedDraft({
      mode: cp.runMode,
      isSimulated: isSimulated ? true : undefined,
      defaultTitle: cp.workoutTitle,
      startedAt: cp.startedAtIso,
      endedAt: new Date(cp.lastSavedAtMs).toISOString(),
      elapsedSec: cp.elapsedSec,
      movingSec: cp.movingSec,
      distanceMeters: cp.distanceMeters,
      avgPaceSecPerKm: cp.avgPaceSecPerKm,
      avgGapSecPerKm,
      elevationGainMeters: cp.elevationGainMeters,
      elevationLossMeters: cp.elevationLossMeters,
      laps: cp.laps,
      trackpoints: cp.trackpoints,
      linkedWorkout,
      linkedPlanId: activePlan?.id,
      initialShoeId: cp.shoeId,
      bestEfforts,
      prEvaluation,
    });
    setPendingCheckpoint(null);
  }, [pendingCheckpoint, activePlan]);

  const handleDiscardCheckpoint = useCallback(() => {
    setPendingCheckpoint(null);
    void clearActiveRunCheckpoint();
  }, []);

  const handleConfigureBackgroundProtection = useCallback(async () => {
    await requestNotificationPermission();
    await requestGpsPermissions(true);
    await openBatteryOptimizationSettings();
    const refreshed = await getBackgroundRunReadiness();
    setBgReadiness(refreshed);
  }, []);

  // --- Finalize Run -> Post-Run Summary & PR Evaluation ---
  const finalizeRun = useCallback((hasQueuedSplitCue = false) => {
    if (isFinishingRef.current) return;
    isFinishingRef.current = true;
    setShowFinishConfirm(false);

    void gpsTrackerRef.current.stop();
    void stopRunKeepAlive();
    liveTelemetryOwnedByRunRef.current = false;
    void stopNativeTelemetrySensors();
    if (treadmillTimerRef.current) {
      clearInterval(treadmillTimerRef.current);
      treadmillTimerRef.current = null;
    }
    if (telemetryPollRef.current) {
      clearInterval(telemetryPollRef.current);
      telemetryPollRef.current = null;
    }
    if (hudClockTimerRef.current) {
      clearInterval(hudClockTimerRef.current);
      hudClockTimerRef.current = null;
    }
    if (nativeLocUnsubRef.current) {
      nativeLocUnsubRef.current();
      nativeLocUnsubRef.current = null;
    }

    const engine = runnerEngineRef.current;
    const smoother = smootherRef.current;
    const currentRunMode = runModeRef.current;
    const isTreadmill = currentRunMode === 'treadmill';

    let finalSnapshot = engine?.getSnapshot();
    if (engine && finalSnapshot && finalSnapshot.status !== 'completed') {
      engine.finish(virtualClockMsRef.current);
      finalSnapshot = engine.getSnapshot();
    }

    const snap = finalSnapshot ?? createIdleSnapshot(isTreadmill ? 'treadmill' : 'gps', []);
    const smootherState = smoother?.getState();

    // Normalize trackpoint wall-clock timestamps so the run ends right now while preserving
    // exact relative elapsed deltas (crucial for 5x simulator & strict-elapsed-time PR detection)
    const endedAtMs = Date.now();
    const totalElapsedSec = Math.max(snap.totalElapsedSec, smootherState?.elapsedSec ?? 0);
    const totalMovingSec = Math.max(snap.totalMovingSec, smootherState?.movingSec ?? 0);
    const rawLiveDistanceMeters = isTreadmill
      ? snap.totalDistanceMeters
      : Math.max(snap.totalDistanceMeters, smootherState?.cumDistanceM ?? 0);
    let totalDistanceMeters = rawLiveDistanceMeters;

    const startedAtMs = endedAtMs - Math.round(totalElapsedSec * 1000);
    const rawTrackpoints = enrichedTrackPointsRef.current.slice();
    let normalizedTrackpoints: TrackPoint[] = rawTrackpoints;
    if (rawTrackpoints.length > 0) {
      const lastTp = rawTrackpoints[rawTrackpoints.length - 1];
      if (lastTp) {
        const shiftMs = endedAtMs - lastTp.timestampMs;
        normalizedTrackpoints = rawTrackpoints.map((pt) => ({
          ...pt,
          timestampMs: pt.timestampMs + shiftMs,
        }));
      }
    }

    const isSimulated = currentRunMode === 'sim_hills' || currentRunMode === 'sim_track';

    // Offline bidirectional RTS trajectory reconstruction for real outdoor GPS runs
    let distanceAudit: ActivityDistanceAudit | undefined;
    let finalElevationGainM = smootherState?.elevationGainM ?? 0;
    let finalElevationLossM = smootherState?.elevationLossM ?? 0;
    let reconciledLaps = snap.laps;
    if (!isTreadmill && !isSimulated && normalizedTrackpoints.length >= 4) {
      try {
        const rts = reconstructTrajectoryRts(normalizedTrackpoints, {
          elevationSource: baroSeenRef.current ? 'barometric' : 'gps',
        });
        const rtsMeters = rts.reconstructedDistanceMeters;
        const ratio = rawLiveDistanceMeters > 0 ? rtsMeters / rawLiveDistanceMeters : 1;
        if (
          Number.isFinite(rtsMeters) &&
          rtsMeters > 0 &&
          rts.trackpoints.length >= 2 &&
          // Sanity guard: live total includes IMU-bridged tunnel distance the track lacks
          ratio >= 0.7 &&
          ratio <= 1.3
        ) {
          normalizedTrackpoints = rts.trackpoints;
          totalDistanceMeters = rtsMeters;
          const rtsElev = computeElevationGainLoss(
            rts.smoothedElevationMeters,
            baroSeenRef.current ? 2 : 4,
          );
          finalElevationGainM = rtsElev.gainMeters;
          finalElevationLossM = rtsElev.lossMeters;
          if (snap.laps.length > 0) {
            const interpRtsDistAtMs = (tsMs: number): number | undefined => {
              const tps = normalizedTrackpoints;
              if (tps.length < 2) return undefined;
              const firstTp = tps[0]!;
              const lastTp = tps[tps.length - 1]!;
              if (tsMs <= firstTp.timestampMs) return firstTp.cumDistanceM;
              if (tsMs >= lastTp.timestampMs) return lastTp.cumDistanceM;
              let lo = 0;
              let hi = tps.length - 1;
              while (lo + 1 < hi) {
                const mid = (lo + hi) >>> 1;
                if (tps[mid]!.timestampMs <= tsMs) lo = mid;
                else hi = mid;
              }
              const a = tps[lo]!;
              const b = tps[hi]!;
              const span = b.timestampMs - a.timestampMs;
              const frac = span > 0 ? Math.max(0, Math.min(1, (tsMs - a.timestampMs) / span)) : 0;
              return a.cumDistanceM + frac * (b.cumDistanceM - a.cumDistanceM);
            };
            const allHaveTimestamps = snap.laps.every(
              (l) =>
                typeof l.startedAtMs === 'number' &&
                typeof l.endedAtMs === 'number' &&
                l.endedAtMs >= l.startedAtMs,
            );
            if (allHaveTimestamps) {
              // Align lap timestamps onto the normalized wall-clock end timeline
              const lastRawTs = rawTrackpoints[rawTrackpoints.length - 1]?.timestampMs;
              const shiftMs = lastRawTs !== undefined ? endedAtMs - lastRawTs : 0;
              reconciledLaps = snap.laps.map((l) => {
                const dStart = interpRtsDistAtMs((l.startedAtMs as number) + shiftMs);
                const dEnd = interpRtsDistAtMs((l.endedAtMs as number) + shiftMs);
                if (dStart !== undefined && dEnd !== undefined && dEnd >= dStart) {
                  const exactDist = Math.round(dEnd - dStart);
                  return {
                    ...l,
                    distanceMeters: exactDist,
                    avgPaceSecPerKm:
                      exactDist > 5 && l.movingSec > 0
                        ? Math.round((l.movingSec / exactDist) * 1000)
                        : l.avgPaceSecPerKm,
                  };
                }
                return l;
              });
            } else {
              const lapSum = snap.laps.reduce((acc, l) => acc + l.distanceMeters, 0);
              if (lapSum > 0 && Math.abs(rtsMeters - lapSum) / lapSum > 0.01) {
                const scale = rtsMeters / lapSum;
                reconciledLaps = snap.laps.map((l) => {
                  const scaledDist = Math.round(l.distanceMeters * scale);
                  return {
                    ...l,
                    distanceMeters: scaledDist,
                    avgPaceSecPerKm:
                      scaledDist > 5 && l.movingSec > 0
                        ? Math.round((l.movingSec / scaledDist) * 1000)
                        : l.avgPaceSecPerKm,
                  };
                });
              }
            }
          }
          distanceAudit = {
            rawTrackMeters: rawLiveDistanceMeters,
            reconstructedMeters: rtsMeters,
            selectedSource: 'rts_reconstructed',
            selectedDistanceMeters: totalDistanceMeters,
            confidence: Number.isFinite(rts.qualityScore)
              ? Math.max(0, Math.min(1, rts.qualityScore))
              : 0,
          };
        } else if (Number.isFinite(rtsMeters)) {
          distanceAudit = {
            rawTrackMeters: rawLiveDistanceMeters,
            reconstructedMeters: rtsMeters,
            selectedSource: 'raw_track',
            selectedDistanceMeters: rawLiveDistanceMeters,
            confidence: 0.5,
            notes: ['rts_rejected_out_of_range'],
          };
        }
      } catch {
        // Keep live smoother distance & trackpoints on any reconstruction failure
      }
    }

    if (!isTreadmill && normalizedTrackpoints.length >= 4) {
      const sanitizedElev = sanitizeActivityElevation({
        id: 'draft-finalize',
        source: 'phone_gps',
        startedAt: new Date(startedAtMs).toISOString(),
        endedAt: new Date(endedAtMs).toISOString(),
        elapsedSec: Math.round(totalElapsedSec),
        movingSec: Math.round(totalMovingSec),
        distanceMeters: totalDistanceMeters,
        avgPaceSecPerKm:
          totalDistanceMeters > 10 && totalMovingSec > 0
            ? Math.round((totalMovingSec / totalDistanceMeters) * 1000)
            : snap.overallPaceSecPerKm ?? 0,
        elevationGainMeters: finalElevationGainM,
        elevationLossMeters: finalElevationLossM,
        laps: reconciledLaps,
        trackpoints: normalizedTrackpoints,
        distanceAudit,
      });
      if (sanitizedElev.changed) {
        normalizedTrackpoints = sanitizedElev.activity.trackpoints ?? normalizedTrackpoints;
        finalElevationGainM = sanitizedElev.activity.elevationGainMeters;
        finalElevationLossM = sanitizedElev.activity.elevationLossMeters;
        reconciledLaps = sanitizedElev.activity.laps;
      }
    }

    const avgPaceSecPerKm =
      totalDistanceMeters > 10 && totalMovingSec > 0
        ? Math.round((totalMovingSec / totalDistanceMeters) * 1000)
        : snap.overallPaceSecPerKm ?? 0;

    const avgGapRaw =
      !isTreadmill && normalizedTrackpoints.length >= 2
        ? computeActivityAverageGap(normalizedTrackpoints)
        : null;
    const avgGapSecPerKm = avgGapRaw !== null ? Math.round(avgGapRaw) : undefined;

    // Best Efforts & PR Evaluation via @openrunner/core (strict elapsed time!)
    let bestEfforts: BestEffortCandidate[] = [];
    let prEvaluation: PrEvaluationResult = {
      newPrs: [],
      shouldPromptAnchorUpdate: false,
      suggestedVdot: null,
    };

    if (!isTreadmill && !isSimulated && normalizedTrackpoints.length >= 2) {
      bestEfforts = detectBestEfforts(normalizedTrackpoints);
      const existingPrsMap: Partial<Record<DistanceCategory, PersonalRecord>> = {};
      for (const existing of prsRef.current) {
        const prev = existingPrsMap[existing.distanceCategory];
        if (!prev || existing.durationSec < prev.durationSec) {
          existingPrsMap[existing.distanceCategory] = existing;
        }
      }
      prEvaluation = evaluateNewPrs(bestEfforts, existingPrsMap, profileRef.current.fitnessVdot);
    }

    const activeUnit = unitSystemRef.current;
    void audioCoach.announceWorkoutComplete(
      formatDistance(totalDistanceMeters, activeUnit),
      formatDuration(totalMovingSec),
      formatPace(avgPaceSecPerKm, activeUnit),
      { interrupt: !hasQueuedSplitCue },
    );

    const workoutTitle =
      expandedWorkoutRef.current?.title ??
      (isTreadmill
        ? localeRef.current === 'zh-CN'
          ? '室内跑步机训练'
          : 'Treadmill Run'
        : customFreeRunTitleRef.current);

    const hrValues = runHrSamplesRef.current.filter((h) => h >= 35 && h <= 240);
    const tpHrValues = normalizedTrackpoints
      .map((tp) => tp.hrBpm)
      .filter((h): h is number => typeof h === 'number' && h >= 35 && h <= 240);
    const finalHrSamples = hrValues.length > 0 ? hrValues : tpHrValues;
    const computedAvgHr =
      finalHrSamples.length > 0
        ? Math.round(finalHrSamples.reduce((acc, h) => acc + h, 0) / finalHrSamples.length)
        : undefined;
    const computedMaxHr =
      finalHrSamples.length > 0 ? Math.round(Math.max(...finalHrSamples)) : undefined;
    const cadenceValues = runCadenceSamplesRef.current.filter((c) => c >= 60 && c <= 240);
    const tpCadenceValues = normalizedTrackpoints
      .map((tp) => tp.cadenceSpm)
      .filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c >= 60 && c <= 240);
    const finalCadenceSamples = cadenceValues.length > 0 ? cadenceValues : tpCadenceValues;
    const computedAvgCadenceSpm =
      finalCadenceSamples.length > 0
        ? Math.round(
            finalCadenceSamples.reduce((acc, c) => acc + c, 0) / finalCadenceSamples.length,
          )
        : undefined;

    setCompletedDraft({
      mode: currentRunMode,
      isSimulated: isSimulated ? true : undefined,
      defaultTitle: workoutTitle,
      startedAt: new Date(startedAtMs).toISOString(),
      endedAt: new Date(endedAtMs).toISOString(),
      elapsedSec: totalElapsedSec,
      movingSec: totalMovingSec,
      distanceMeters: totalDistanceMeters,
      avgPaceSecPerKm,
      avgGapSecPerKm,
      elevationGainMeters: finalElevationGainM,
      elevationLossMeters: finalElevationLossM,
      avgHr: computedAvgHr,
      maxHr: computedMaxHr,
      avgCadenceSpm: computedAvgCadenceSpm,
      hrSource: bleHrCapturedRef.current ? 'ble_hr' : undefined,
      laps: reconciledLaps,
      trackpoints: normalizedTrackpoints,
      linkedWorkout: activeWorkoutRef.current ?? undefined,
      linkedPlanId: activePlanIdRef.current,
      initialShoeId: selectedShoeIdRef.current,
      bestEfforts,
      prEvaluation,
      distanceAudit,
    });
  }, []);

  // --- Process Runner Events -> Audio Coach & Adaptive Simulator Target ---
  const processRunnerEvents = useCallback(
    (events: RunnerEvent[], snapshot: WorkoutRunnerSnapshot) => {
      if (events.length === 0) return;

      const hasWorkoutComplete = events.some((e) => e.type === 'workout_completed');
      const hasStepStarted = events.some((e) => e.type === 'step_started');

      const splitHrs = splitHrSamplesRef.current;
      const splitCads = splitCadenceSamplesRef.current;
      const stepHrs = stepHrSamplesRef.current;
      const stepCads = stepCadenceSamplesRef.current;
      const splitAvgHr =
        splitHrs.length > 0
          ? Math.round(splitHrs.reduce((acc, h) => acc + h, 0) / splitHrs.length)
          : bleSnapRef.current.hrBpm ?? undefined;
      const splitAvgCad =
        splitCads.length > 0
          ? Math.round(splitCads.reduce((acc, c) => acc + c, 0) / splitCads.length)
          : bleSnapRef.current.cadenceSpm ?? undefined;
      const splitHrZone =
        splitAvgHr && splitAvgHr > 0
          ? computeHrZoneForBpm(
              splitAvgHr,
              profileRef.current.maxHr,
              profileRef.current.restingHr,
            ).zone
          : undefined;
      const stepAvgHr =
        stepHrs.length > 0
          ? Math.round(stepHrs.reduce((acc, h) => acc + h, 0) / stepHrs.length)
          : bleSnapRef.current.hrBpm ?? undefined;
      const stepAvgCad =
        stepCads.length > 0
          ? Math.round(stepCads.reduce((acc, c) => acc + c, 0) / stepCads.length)
          : bleSnapRef.current.cadenceSpm ?? undefined;
      const stepHrZone =
        stepAvgHr && stepAvgHr > 0
          ? computeHrZoneForBpm(
              stepAvgHr,
              profileRef.current.maxHr,
              profileRef.current.restingHr,
            ).zone
          : undefined;

      // Handle countdown beeps (if multiple fired in one 5x tick, announce only the lowest remaining sec)
      const countdowns = events.filter(
        (e): e is Extract<RunnerEvent, { type: 'countdown_beep' }> => e.type === 'countdown_beep',
      );
      if (countdowns.length > 0 && !hasStepStarted && !hasWorkoutComplete) {
        const urgent = countdowns.reduce((min, item) =>
          item.secondsRemaining < min.secondsRemaining ? item : min,
        );
        void audioCoach.announceCountdown(urgent.secondsRemaining, snapshot.nextStep?.label);
      }

      let announcedKmSplitThisTick = false;

      // Announce km splits independently (including step boundaries and exact workout finish km)
      // and reset ONLY split accumulators so step_completed never truncates split averages.
      for (const evt of events) {
        if (evt.type !== 'km_split') continue;
        if (coachingRef.current.announceKmSplits !== false) {
          const cue = buildCoachCueFromRunnerEvent(evt, unitSystemRef.current, {
            avgHr: splitAvgHr,
            hrZone: splitHrZone,
            avgCadenceSpm: splitAvgCad,
            announceHr: coachingRef.current.announceHrInSplits,
            announceCadence: coachingRef.current.announceCadenceInSplits,
          });
          lastPriorityCueWallMsRef.current = Date.now();
          announcedKmSplitThisTick = true;
          void audioCoach.triggerHaptic('light');
          void audioCoach.speak(cue.text[audioCoach.getEffectiveLocale()], {
            interrupt: false,
            type: unitSystemRef.current === 'imperial' ? 'mile_split' : 'km_split',
          });
        }
        splitHrSamplesRef.current = [];
        splitCadenceSamplesRef.current = [];
      }

      for (const evt of events) {
        if (evt.type === 'step_started') {
          biometricPolicyRef.current?.reset();
          lastBioStepIndexRef.current = evt.stepIndex;
          const targetRange = evt.step?.resolvedPaceRangeSecPerKm;
          const targetPaceText = targetRange
            ? formatPaceRange(targetRange, unitSystemRef.current)
            : undefined;
          const spokenLabel =
            evt.label === 'Free Run' && audioCoach.getEffectiveLocale() === 'zh-CN'
              ? '自由跑'
              : evt.label;
          lastPriorityCueWallMsRef.current = Date.now();
          void audioCoach.announceStepStart(spokenLabel, targetPaceText, evt.step?.audioCue, {
            interrupt: !announcedKmSplitThisTick,
          });

          // Automatically track the new step's pace when Simulator is in "On Pace" mode
          const nextMidPace = getStepTargetMidpointPace(evt.step);
          if (
            (runModeRef.current === 'sim_hills' || runModeRef.current === 'sim_track') &&
            simPresetRef.current === 'on_pace'
          ) {
            gpsTrackerRef.current.setSimulatedPace(nextMidPace);
            setSimPaceSecPerKm(nextMidPace);
          } else if (runModeRef.current === 'treadmill') {
            treadmillBeltPaceRef.current = nextMidPace;
            setTreadmillBeltPace(nextMidPace);
          }
        } else if (evt.type === 'step_completed') {
          if (!hasWorkoutComplete) {
            const wantHr = coachingRef.current.announceHrInSplits && stepAvgHr !== undefined;
            const wantCad = coachingRef.current.announceCadenceInSplits && stepAvgCad !== undefined;
            if (wantHr || wantCad) {
              const cue = buildCoachCueFromRunnerEvent(evt, unitSystemRef.current, {
                avgHr: stepAvgHr,
                hrZone: stepHrZone,
                avgCadenceSpm: stepAvgCad,
                announceHr: coachingRef.current.announceHrInSplits,
                announceCadence: coachingRef.current.announceCadenceInSplits,
              });
              void audioCoach.speak(cue.text[audioCoach.getEffectiveLocale()], {
                interrupt: false,
                type: 'custom',
              });
            }
          }
          stepHrSamplesRef.current = [];
          stepCadenceSamplesRef.current = [];
        }
      }

      if (hasWorkoutComplete) {
        finalizeRun(announcedKmSplitThisTick);
      }
    },
    [finalizeRun],
  );

  // --- Start Run ---
  const handleStartRun = useCallback(async () => {
    if (
      activeWorkout &&
      (activeWorkout.status === 'completed' ||
        activeWorkout.status === 'skipped' ||
        activeWorkout.type === 'rest' ||
        activeWorkout.type === 'cross_training')
    ) {
      setGpsLaunchError(
        localeRef.current === 'zh-CN'
          ? '该课表已完成或无需开跑，请先恢复为待执行或切换自由跑。'
          : 'This workout is already completed or non-running. Reset it or use Free Run.',
      );
      return;
    }
    setGpsLaunchError(null);
    isFinishingRef.current = false;
    setCompletedDraft(null);
    setShowFinishConfirm(false);
    setTelemetryStripMode(0);
    audioCoach.clearHistory();
    setLatestCue(null);
    enrichedTrackPointsRef.current = [];

    const steps = expandedWorkout?.steps ?? customFreeRunConfig.steps;
    const initialPace = getStepTargetMidpointPace(steps[0]);
    const splitDistM = unitSystem === 'imperial' ? METERS_PER_MILE : 1000;

    // 1. Instantiate @openrunner/core engines
    const smoother = new GpsPaceSmoother({
      autoPauseEnabled: coachingSettings.autoPause,
      maxAccuracyM: runMode === 'gps_live' ? 45 : 25,
      softAccuracyM: 20,
      elevationDeadbandM: runMode === 'gps_live' ? 4 : 2,
      smoothingProfile: coachingSettings.paceSmoothingProfile ?? 'balanced',
      paceDisplayRoundingSec: coachingSettings.paceDisplayRoundingSec ?? 1,
    });
    const engine = new WorkoutRunnerEngine({
      mode: isTreadmillMode ? 'treadmill' : 'gps',
      steps,
      splitDistanceMeters: splitDistM,
      treadmillPaceSecPerKm: isTreadmillMode ? initialPace : undefined,
    });
    const policy = new PaceAlertPolicy({
      graceWindowSec: 15,
      outOfZoneDurationSec: coachingSettings.outOfZoneDurationSec,
      cooldownSec: coachingSettings.alertCooldownSec,
      toleranceSecPerKm: runMode === 'gps_live' ? 8 : 5,
      useGapWhenAvailable: coachingSettings.useGapAlerts,
      unitSystem,
    });

    smootherRef.current = smoother;
    runnerEngineRef.current = engine;
    alertPolicyRef.current = policy;
    biometricPolicyRef.current = new BiometricAlertPolicy();
    lastBioStepIndexRef.current = -1;
    bleHrCapturedRef.current = false;
    runHrSamplesRef.current = [];
    splitHrSamplesRef.current = [];
    stepHrSamplesRef.current = [];
    runCadenceSamplesRef.current = [];
    splitCadenceSamplesRef.current = [];
    stepCadenceSamplesRef.current = [];

    const startWallMs = Date.now();
    runStartWallMsRef.current = startWallMs;
    liveGpsClockOffsetMsRef.current = null;
    lastLiveSampleTsRef.current = null;
    lastAcceptedGpsWallMsRef.current = startWallMs;
    lastHudWallMsRef.current = startWallMs;
    lastHudTickWallMsRef.current = startWallMs;
    lastSampleWallMsRef.current = startWallMs;
    lastAutoPausedRef.current = false;
    lastKnownPaceRef.current = undefined;
    nativeTelemetryRef.current = null;
    lastFusionSeqRef.current = 0;
    lastFusionReplaySeqRef.current = 0;
    lastFusionSessionRef.current = '';
    latestFusionFrameRef.current = null;
    lastNativeFixMonoRef.current = 0;
    lastNativeFixReceiptMsRef.current = 0;
    pendingLiveFixesDuringReplayRef.current = [];
    nativeRecoveryStreakRef.current = 0;
    activeGpsSourceRef.current = null;
    lastPriorityCueWallMsRef.current = 0;
    pendingDeltaHeadingRef.current = 0;
    lastHandlingEndMsRef.current = 0;
    baroSeenRef.current = false;
    setTelemetryStripMode(0);
    runStartedAtIsoRef.current = new Date(startWallMs).toISOString();
    lastCheckpointAtMsRef.current = startWallMs;
    setPendingCheckpoint(null);
    void clearActiveRunCheckpoint();
    virtualClockMsRef.current = startWallMs;
    lastRawSampleMsRef.current = null;
    pausedAtWallMsRef.current = null;

    simMultiplierRef.current = 1;
    simPresetRef.current = 'on_pace';
    setSimSpeedMultiplier(1);
    setSimPreset('on_pace');
    setSimStopped(false);
    setSimPaceSecPerKm(initialPace);

    treadmillBeltPaceRef.current = initialPace;
    setTreadmillBeltPace(initialPace);

    const keepAliveTitle =
      localeRef.current === 'zh-CN'
        ? isTreadmillMode
          ? 'openRunner · 跑步机带跑中'
          : 'openRunner · 跑步记录中'
        : isTreadmillMode
          ? 'openRunner · Treadmill Run'
          : 'openRunner · Recording Run';
    const keepAliveBody =
      localeRef.current === 'zh-CN'
        ? '锁屏后台计时与实时语音教练运行中'
        : 'Background GPS & live voice coaching active';

    // 2. Start Indoor Treadmill Mode (Foreground Service + WakeLock keeps locked-screen audio cues alive!)
    if (isTreadmillMode) {
      void startRunKeepAlive({
        title: keepAliveTitle,
        body: keepAliveBody,
        keepScreenOn: Boolean(coachingSettings.keepScreenOn),
      });
      const startEvents = engine.start(startWallMs);
      const initSnap = engine.getSnapshot();
      setLiveTelemetry({
        snapshot: initSnap,
        smoothedPaceSecPerKm: initialPace,
        gradePercent: 0,
        elevationGainM: 0,
        elevationLossM: 0,
        isAutoPaused: false,
      });
      setPhase('running');
      processRunnerEvents(startEvents, initSnap);

      treadmillTimerRef.current = setInterval(() => {
        const currentEngine = runnerEngineRef.current;
        if (!currentEngine || isFinishingRef.current) return;
        const nowMs = Date.now();
        virtualClockMsRef.current = nowMs;
        const currentBeltPace = treadmillBeltPaceRef.current;
        const bleStateNow = bleConnStateRef.current;
        const bleDataNow = bleSnapRef.current;
        const bleHrTs = bleDataNow.lastHrTimestampMs ?? bleDataNow.timestampMs;
        const bleRscTs = bleDataNow.lastRscTimestampMs ?? bleDataNow.timestampMs;
        const bleHrFresh =
          bleStateNow.status === 'connected' &&
          bleDataNow.hrBpm !== null &&
          bleDataNow.hrBpm > 0 &&
          bleHrTs !== null &&
          nowMs - bleHrTs <= 6000;
        const bleCadFresh =
          bleStateNow.status === 'connected' &&
          bleDataNow.cadenceSpm !== null &&
          bleDataNow.cadenceSpm > 0 &&
          bleRscTs !== null &&
          nowMs - bleRscTs <= 6000;
        const liveHrBpm = bleHrFresh ? (bleDataNow.hrBpm as number) : undefined;
        const liveCadenceSpm = bleCadFresh ? (bleDataNow.cadenceSpm as number) : undefined;
        if (liveHrBpm) {
          bleHrCapturedRef.current = true;
          runHrSamplesRef.current.push(liveHrBpm);
          splitHrSamplesRef.current.push(liveHrBpm);
          stepHrSamplesRef.current.push(liveHrBpm);
        }
        if (liveCadenceSpm) {
          if (liveCadenceSpm >= 60 && liveCadenceSpm <= 240) {
            runCadenceSamplesRef.current.push(liveCadenceSpm);
          }
          splitCadenceSamplesRef.current.push(liveCadenceSpm);
          stepCadenceSamplesRef.current.push(liveCadenceSpm);
        }

        const events = currentEngine.tick({
          timestampMs: nowMs,
          currentPaceSecPerKm: currentBeltPace,
          cadenceSpm: liveCadenceSpm,
        });
        const snap = currentEngine.getSnapshot();
        const hrZone = liveHrBpm
          ? computeHrZoneForBpm(
              liveHrBpm,
              profileRef.current.maxHr,
              profileRef.current.restingHr,
            )
          : null;
        setLiveTelemetry({
          snapshot: snap,
          smoothedPaceSecPerKm: snap.status === 'paused' ? undefined : currentBeltPace,
          liveHrBpm,
          liveHrIsSimulated: false,
          liveHrZone: hrZone,
          liveCadenceSpm,
          gradePercent: 0,
          elevationGainM: 0,
          elevationLossM: 0,
          isAutoPaused: false,
        });
        processRunnerEvents(events, snap);
        syncLockScreenNotification(snap, currentBeltPace);
        persistCheckpointIfDue(snap, 0, 0);

        if (!isFinishingRef.current && snap.status === 'running') {
          if (snap.currentStepIndex !== lastBioStepIndexRef.current) {
            lastBioStepIndexRef.current = snap.currentStepIndex;
            biometricPolicyRef.current?.reset();
          }
          const targetHr = resolveTargetHrRange(
            snap.currentStep,
            activeWorkoutRef.current?.type,
            profileRef.current.maxHr,
            profileRef.current.restingHr,
          );
          const bioCue = biometricPolicyRef.current?.evaluate({
            elapsedSec: snap.totalMovingSec,
            locale: audioCoach.getEffectiveLocale(),
            liveHrBpm,
            targetHrRange: targetHr?.range,
            hrZoneLabel: targetHr?.label,
            hrAlertEnabled: coachingRef.current.hrZoneAlertEnabled,
            liveCadenceSpm,
            targetMinCadenceSpm: coachingRef.current.targetMinCadenceSpm,
            cadenceAlertEnabled: coachingRef.current.cadenceAlertEnabled,
            moving: true,
          });
          if (bioCue) {
            void audioCoach.triggerHaptic('warning');
            void audioCoach.speak(bioCue.text[audioCoach.getEffectiveLocale()], {
              interrupt: true,
              type: 'custom',
            });
          }
        }
      }, 1000);
      return;
    }

    // 3. Start Outdoor GPS or Interactive Simulator Mode
    const trackerMode =
      runMode === 'gps_live'
        ? 'live'
        : runMode === 'sim_track'
          ? 'simulated_track'
          : 'simulated_outdoor';

    const handleGpsSample = (sample: PendingLiveGpsSample) => {
      const currentSmoother = smootherRef.current;
      const currentEngine = runnerEngineRef.current;
      const currentPolicy = alertPolicyRef.current;
      if (!currentSmoother || !currentEngine || !currentPolicy || isFinishingRef.current) return;

      // Single authoritative GPS arbitrator on ONE unified wall clock (Date.now() receipt time)
      // with 3.5s native priority guard and 2-fix recovery hysteresis before switching back
      // from expo_fused -> native_gnss.
      const fixReceiptWallMs =
        typeof sample.receiptWallMs === 'number' && Number.isFinite(sample.receiptWallMs)
          ? sample.receiptWallMs
          : Date.now();
      let isNativeRecoveringFirstFix = false;
      if (!sample.simulated) {
        if (sample.fixSource === 'expo_fused' && lastNativeFixReceiptMsRef.current > 0) {
          const nativeAgeMs = fixReceiptWallMs - lastNativeFixReceiptMsRef.current;
          if (nativeAgeMs >= 0 && nativeAgeMs <= 3500) {
            return;
          }
        }
        if (sample.fixSource === 'expo_fused') {
          activeGpsSourceRef.current = 'expo_fused';
          nativeRecoveryStreakRef.current = 0;
        } else if (sample.fixSource === 'native_gnss' && typeof sample.replayWallMs !== 'number') {
          const accOk = sample.accuracyM === undefined || sample.accuracyM <= 45;
          if (activeGpsSourceRef.current === 'expo_fused') {
            if (accOk) {
              nativeRecoveryStreakRef.current += 1;
              // Record receipt on the unified wall clock so alternating Expo callbacks
              // within the 3.5s window cannot reset native recovery progress.
              lastNativeFixReceiptMsRef.current = fixReceiptWallMs;
              if (nativeRecoveryStreakRef.current < 2) {
                isNativeRecoveringFirstFix = true;
              }
            } else {
              nativeRecoveryStreakRef.current = 0;
              return;
            }
          }
        }
      }

      // Gyro heading increments accumulate across any fix dropped below so no rotation is lost
      const hasFusionHeading =
        !sample.simulated &&
        typeof sample.deltaHeadingRad === 'number' &&
        Number.isFinite(sample.deltaHeadingRad);
      if (hasFusionHeading) {
        pendingDeltaHeadingRef.current += sample.deltaHeadingRad as number;
      }
      if (isNativeRecoveringFirstFix) {
        return;
      }

      // Advance timestamps cleanly: keep smoother delta time tied to real GPS/sim inter-fix times,
      // while keeping engine tick timestamp monotonic across GPS fixes and 1s wall-clock heartbeats.
      let smootherTsMs = sample.timestampMs;
      let engineTickTs = sample.timestampMs;
      if (sample.simulated) {
        if (lastRawSampleMsRef.current === null) {
          lastRawSampleMsRef.current = sample.timestampMs;
          smootherTsMs = virtualClockMsRef.current;
          engineTickTs = virtualClockMsRef.current;
        } else {
          const realDtMs = Math.max(100, sample.timestampMs - lastRawSampleMsRef.current);
          lastRawSampleMsRef.current = sample.timestampMs;
          virtualClockMsRef.current += Math.round(realDtMs * simMultiplierRef.current);
          smootherTsMs = virtualClockMsRef.current;
          engineTickTs = virtualClockMsRef.current;
        }
      } else {
        const nowWall = Date.now();
        // Discard stale cached OS fixes delivered from before the run started
        if (sample.timestampMs < runStartWallMsRef.current - 2500) {
          return;
        }
        let adjustedLiveTs: number;
        if (typeof sample.replayWallMs === 'number') {
          // Buffered native replay: already on the wall-clock timeline (never ahead of now)
          adjustedLiveTs = Math.min(sample.replayWallMs, nowWall);
        } else {
          // Signed offset keeps GNSS clock aligned to wall clock even when satellite UTC leads Date.now()
          if (liveGpsClockOffsetMsRef.current === null) {
            liveGpsClockOffsetMsRef.current = nowWall - sample.timestampMs;
          }
          adjustedLiveTs = sample.timestampMs + liveGpsClockOffsetMsRef.current;
          if (Math.abs(adjustedLiveTs - nowWall) > 5000) {
            liveGpsClockOffsetMsRef.current = nowWall - sample.timestampMs;
            adjustedLiveTs = nowWall;
          }
        }
        if (lastLiveSampleTsRef.current !== null && adjustedLiveTs <= lastLiveSampleTsRef.current) {
          return;
        }
        lastLiveSampleTsRef.current = adjustedLiveTs;
        smootherTsMs = adjustedLiveTs;
        engineTickTs = Math.max(virtualClockMsRef.current, adjustedLiveTs);
        virtualClockMsRef.current = engineTickTs;
      }

      // Resolve live BLE biometrics BEFORE calling paceSmoother so watch cadence can assist fusion & stepping checks
      const nowWallForBle = Date.now();
      const bleStateNow = bleConnStateRef.current;
      const bleDataNow = bleSnapRef.current;
      const isRealBleConnected = bleStateNow.status === 'connected';
      const bleHrTs = bleDataNow.lastHrTimestampMs ?? bleDataNow.timestampMs;
      const bleRscTs = bleDataNow.lastRscTimestampMs ?? bleDataNow.timestampMs;
      const bleHrFresh =
        isRealBleConnected &&
        bleDataNow.hrBpm !== null &&
        bleDataNow.hrBpm > 0 &&
        bleHrTs !== null &&
        nowWallForBle - bleHrTs <= 6000;
      const bleCadFresh =
        isRealBleConnected &&
        bleDataNow.cadenceSpm !== null &&
        bleDataNow.cadenceSpm > 0 &&
        bleRscTs !== null &&
        nowWallForBle - bleRscTs <= 6000;
      const bleSaysStepping = bleCadFresh && (bleDataNow.cadenceSpm as number) >= 75;

      const preStepIdx = currentEngine.getSnapshot().currentStepIndex;
      const hwSnap = !sample.simulated ? nativeTelemetryRef.current : null;
      const latestFrameNow = !sample.simulated ? latestFusionFrameRef.current : null;
      const latestFrameFresh =
        latestFrameNow !== null && Math.abs(nowWallForBle - latestFrameNow.wallTimeMs) <= 2500;
      const hwFixFresh = hwSnap !== null && hwSnap.nativeFixAgeMs !== null && hwSnap.nativeFixAgeMs <= 3500;
      const effectiveSpeedMps =
        sample.speedMps !== null && sample.speedMps >= 0
          ? sample.speedMps
          : hwFixFresh && hwSnap.nativeSpeedMps !== null && hwSnap.nativeSpeedMps >= 0
            ? hwSnap.nativeSpeedMps
            : null;
      const effectiveSpeedAccMps =
        typeof sample.speedAccuracyMps === 'number' &&
        Number.isFinite(sample.speedAccuracyMps) &&
        sample.speedAccuracyMps > 0
          ? sample.speedAccuracyMps
          : hwFixFresh
            ? hwSnap.nativeSpeedAccuracyMps
            : null;
      const hwImuActive = hwSnap !== null && hwSnap.active && hwSnap.imuAvailable;
      const imuIsStepping = latestFrameFresh
        ? latestFrameNow.isStepping
        : hwImuActive && hwSnap.isStepping;
      const imuCadenceRaw = latestFrameFresh
        ? latestFrameNow.cadenceSpm
        : hwImuActive
          ? hwSnap.cadenceSpm
          : 0;
      const hwCadenceSpm =
        (hwImuActive || latestFrameFresh) && imuIsStepping && imuCadenceRaw >= 60
          ? imuCadenceRaw
          : undefined;
      const sampleIsHandling =
        !sample.simulated &&
        (latestFrameFresh
          ? Boolean(latestFrameNow.isHandlingTransient)
          : Boolean(sample.isHandlingTransient ?? hwSnap?.isHandlingTransient));
      if (sampleIsHandling) {
        lastHandlingEndMsRef.current = nowWallForBle;
      }
      const recentHandlingGrace =
        !sampleIsHandling &&
        lastHandlingEndMsRef.current > 0 &&
        nowWallForBle - lastHandlingEndMsRef.current <= 1500;
      const optFinite = (val: number | null | undefined): number | undefined =>
        !sample.simulated && typeof val === 'number' && Number.isFinite(val) ? val : undefined;
      const fusionImpactG =
        optFinite(latestFrameFresh ? latestFrameNow.verticalImpactRmsG : undefined) ??
        optFinite(sample.verticalImpactRmsG) ??
        optFinite(hwSnap?.verticalImpactRmsG) ??
        optFinite(sample.verticalOscillationRmsG);
      const imuHasProvenSteps =
        hwImuActive &&
        (hwSnap.sessionSteps >= 4 || (latestFrameFresh && latestFrameNow.sessionSteps >= 4));
      const carryPref: CarryModePreference = coachingRef.current.carryMode ?? 'auto';
      const detectedCarry = latestFrameFresh
        ? latestFrameNow.carryModeHint
        : sample.carryModeHint ?? hwSnap?.carryModeHint;
      const steppingDecision = resolveImuSteppingDecision({
        hwImuActive,
        imuIsStepping,
        imuHasProvenSteps,
        bleSaysStepping,
        carryModePreference: carryPref,
        detectedCarryMode: detectedCarry,
        isHandlingTransient: sampleIsHandling,
        recentHandlingGrace,
        verticalImpactRmsG: fusionImpactG,
        effectiveSpeedMps,
        accuracyM: sample.accuracyM,
        effectiveSpeedAccMps,
      });
      const hwIsStepping: boolean | undefined = steppingDecision.isStepping;
      const fusedCadenceInput = bleCadFresh ? (bleDataNow.cadenceSpm as number) : hwCadenceSpm;

      // Gen-2 native fusion hints (undefined on simulator / older APKs => v0.1.32 arithmetic)
      const fusionDeltaHeadingRad =
        hasFusionHeading && !sampleIsHandling ? pendingDeltaHeadingRef.current : undefined;
      pendingDeltaHeadingRef.current = 0;
      const fusionBaroAltM = optFinite(sample.baroRelativeAltM);
      if (fusionBaroAltM !== undefined) {
        baroSeenRef.current = true;
      }

      const update = currentSmoother.addSample({
        timestampMs: smootherTsMs,
        lat: sample.lat,
        lon: sample.lon,
        elevationM: sample.elevationM,
        accuracyM: sample.accuracyM,
        speedMps: effectiveSpeedMps,
        speedAccuracyMps: effectiveSpeedAccMps,
        headingDeg: sample.headingDeg,
        cadenceSpm: fusedCadenceInput,
        isStepping: hwIsStepping,
        stepIndex: preStepIdx,
        monotonicMs: optFinite(sample.monotonicMs),
        deltaHeadingRad: fusionDeltaHeadingRad,
        yawRateRadPerSec:
          hasFusionHeading && !sampleIsHandling ? optFinite(sample.yawRateRadPerSec) : undefined,
        gyroConfidence:
          hasFusionHeading && !sampleIsHandling ? optFinite(sample.gyroConfidence) : undefined,
        verticalOscillationRmsG:
          fusionImpactG !== undefined && fusionImpactG > 0 ? fusionImpactG : undefined,
        top4AvgCn0DbHz: optFinite(sample.top4AvgCn0DbHz),
        l5UsedCount: optFinite(sample.l5UsedCount),
        baroRelativeAltM: fusionBaroAltM,
        carryModeHint: !sample.simulated ? steppingDecision.effectiveCarryMode : undefined,
        isHandlingTransient: sampleIsHandling ? true : undefined,
        altitudeSource:
          !sample.simulated &&
          (sample.fixSource === 'native_gnss' || sample.fixSource === 'expo_fused')
            ? sample.fixSource
            : undefined,
      });

      if (update.accepted) {
        const acceptedWall = Date.now();
        lastAcceptedGpsWallMsRef.current = acceptedWall;
        lastHudTickWallMsRef.current = acceptedWall;
        lastSampleWallMsRef.current = acceptedWall;
        if (
          !sample.simulated &&
          sample.fixSource === 'native_gnss' &&
          typeof sample.replayWallMs !== 'number'
        ) {
          lastNativeFixReceiptMsRef.current = fixReceiptWallMs;
          activeGpsSourceRef.current = 'native_gnss';
          nativeRecoveryStreakRef.current = 0;
        }
      }
      lastAutoPausedRef.current = update.isPaused;

      // Cold-start display & voice gate on real outdoor GPS (4s & 12m warm-up like Garmin/Apple Watch)
      const livePaceReady =
        sample.simulated || (update.movingSec >= 4 && update.cumDistanceM >= 12);
      const exactSmoothedPace = livePaceReady ? update.smoothedPaceSecPerKm : undefined;
      const heroDisplayPace = livePaceReady
        ? (update.displayPaceSecPerKm ?? update.smoothedPaceSecPerKm)
        : undefined;

      let liveGapSecPerKm: number | undefined;
      if (
        exactSmoothedPace !== undefined &&
        exactSmoothedPace > 0 &&
        !update.isPaused
      ) {
        liveGapSecPerKm = Math.round(
          calculateGapSecPerKm(exactSmoothedPace, update.gradePercent / 100),
        );
      }

      const preStepTargetPace = getStepTargetMidpointPace(currentEngine.getSnapshot().currentStep);
      const simBio =
        sample.simulated && !bleHrFresh
          ? computeSimulatedBiometrics(
              exactSmoothedPace ?? preStepTargetPace,
              preStepTargetPace,
              update.isPaused,
              update.movingSec,
            )
          : null;

      const liveHrBpm = bleHrFresh ? (bleDataNow.hrBpm as number) : simBio?.hrBpm;
      const liveHrIsSimulated = !bleHrFresh && simBio !== null;
      const liveCadenceSpm = bleCadFresh
        ? (bleDataNow.cadenceSpm as number)
        : update.liveCadenceSpm ?? (sample.simulated ? simBio?.cadenceSpm : undefined);
      const liveHrZone =
        liveHrBpm && liveHrBpm > 0
          ? computeHrZoneForBpm(
              liveHrBpm,
              profileRef.current.maxHr,
              profileRef.current.restingHr,
            )
          : null;

      if (bleHrFresh && liveHrBpm) {
        bleHrCapturedRef.current = true;
      }
      if (!update.isPaused && liveHrBpm && liveHrBpm > 0) {
        runHrSamplesRef.current.push(liveHrBpm);
        splitHrSamplesRef.current.push(liveHrBpm);
        stepHrSamplesRef.current.push(liveHrBpm);
      }
      if (!update.isPaused && liveCadenceSpm && liveCadenceSpm > 0) {
        if (liveCadenceSpm >= 60 && liveCadenceSpm <= 240) {
          runCadenceSamplesRef.current.push(liveCadenceSpm);
        }
        splitCadenceSamplesRef.current.push(liveCadenceSpm);
        stepCadenceSamplesRef.current.push(liveCadenceSpm);
      }

      if (update.accepted && update.trackPoint) {
        enrichedTrackPointsRef.current.push({
          ...update.trackPoint,
          gapSecPerKm: liveGapSecPerKm,
          hrBpm: liveHrBpm,
          cadenceSpm: liveCadenceSpm,
        });
      }

      const events = currentEngine.tick({
        timestampMs: engineTickTs,
        deltaDistanceM: update.accepted ? update.deltaDistanceM : 0,
        currentPaceSecPerKm: exactSmoothedPace,
        currentGapSecPerKm: liveGapSecPerKm,
        cadenceSpm: liveCadenceSpm,
        isAutoPaused: update.isPaused,
      });

      const snap = currentEngine.getSnapshot();
      lastKnownPaceRef.current = liveGapSecPerKm ?? heroDisplayPace;

      setLiveTelemetry({
        snapshot: snap,
        smoothedPaceSecPerKm: exactSmoothedPace,
        displayPaceSecPerKm: heroDisplayPace,
        currentGapSecPerKm: liveGapSecPerKm,
        paceConfidence: livePaceReady ? update.paceConfidence : 'warming',
        velocitySource: update.velocitySource,
        liveCadenceSpm,
        liveHrBpm,
        liveHrIsSimulated,
        liveHrZone,
        calibratedStrideLengthM: update.calibratedStrideLengthM,
        satellitesUsed: hwSnap?.satellitesUsed,
        hasDualBandL5: hwSnap?.hasDualBandL5,
        gradePercent: update.gradePercent,
        elevationGainM: update.elevationGainM,
        elevationLossM: update.elevationLossM,
        isAutoPaused: update.isPaused,
        gpsAccuracyM: sample.accuracyM,
      });

      processRunnerEvents(events, snap);
      syncLockScreenNotification(snap, liveGapSecPerKm ?? heroDisplayPace);
      persistCheckpointIfDue(snap, update.elevationGainM, update.elevationLossM);

      // Anti-spam Pace Alert Policy evaluation
      if (!isFinishingRef.current && snap.status === 'running') {
        if (snap.currentStepIndex !== lastBioStepIndexRef.current) {
          lastBioStepIndexRef.current = snap.currentStepIndex;
          biometricPolicyRef.current?.reset();
        }
        const alertBasePace = livePaceReady
          ? (update.alertPaceSecPerKm ?? heroDisplayPace ?? exactSmoothedPace)
          : undefined;
        const alertGapPace =
          alertBasePace !== undefined && alertBasePace > 0 && !update.isPaused
            ? Math.round(calculateGapSecPerKm(alertBasePace, update.gradePercent / 100))
            : undefined;
        const canInterruptSpeech = Date.now() - lastPriorityCueWallMsRef.current >= 6000;
        if (canInterruptSpeech) {
          const cue = currentPolicy.evaluate({
            timestampMs: engineTickTs,
            stepIndex: snap.currentStepIndex,
            stepLabel: snap.currentStep?.label,
            stepElapsedSec: snap.stepMovingSec,
            targetPaceRangeSecPerKm: snap.currentStep?.resolvedPaceRangeSecPerKm,
            currentPaceSecPerKm: alertBasePace,
            currentGapSecPerKm: alertGapPace,
            isPaused: update.isPaused,
            isLowConfidence:
              update.paceConfidence === 'low' ||
              update.paceConfidence === 'warming' ||
              update.paceConfidence === 'imu_bridge',
          });

          if (cue) {
            const spoken = cue.text[audioCoach.getEffectiveLocale()];
            void audioCoach.triggerHaptic('warning');
            void audioCoach.speak(spoken, {
              interrupt: true,
              type: cue.type === 'too_fast' ? 'too_fast' : 'too_slow',
            });
          } else {
            const targetHr = resolveTargetHrRange(
              snap.currentStep,
              activeWorkoutRef.current?.type,
              profileRef.current.maxHr,
              profileRef.current.restingHr,
            );
            const bioCue = biometricPolicyRef.current?.evaluate({
              elapsedSec: snap.totalMovingSec,
              locale: audioCoach.getEffectiveLocale(),
              liveHrBpm,
              targetHrRange: targetHr?.range,
              hrZoneLabel: targetHr?.label,
              hrAlertEnabled: coachingRef.current.hrZoneAlertEnabled,
              liveCadenceSpm,
              targetMinCadenceSpm: coachingRef.current.targetMinCadenceSpm,
              cadenceAlertEnabled: coachingRef.current.cadenceAlertEnabled,
              moving: !update.isPaused,
            });
            if (bioCue) {
              void audioCoach.triggerHaptic('warning');
              void audioCoach.speak(bioCue.text[audioCoach.getEffectiveLocale()], {
                interrupt: true,
                type: 'custom',
              });
            }
          }
        }
      }
    };

    try {
      const startEvents = engine.start(startWallMs);
      const initSnap = engine.getSnapshot();
      setLiveTelemetry({
        snapshot: initSnap,
        gradePercent: 0,
        elevationGainM: 0,
        elevationLossM: 0,
        isAutoPaused: false,
      });

      await startRunKeepAlive({
        title: keepAliveTitle,
        body: keepAliveBody,
        keepScreenOn: Boolean(coachingSettings.keepScreenOn),
      });

      if (nativeLocUnsubRef.current) {
        nativeLocUnsubRef.current();
        nativeLocUnsubRef.current = null;
      }
      if (trackerMode === 'live' && Platform.OS === 'android') {
        liveTelemetryOwnedByRunRef.current = true;
        await startNativeTelemetrySensors({
          enableGnss: true,
          enableImu: true,
          requestStepPermission: true,
          carryMode: coachingRef.current.carryMode ?? 'auto',
        });
        nativeLocUnsubRef.current = subscribeNativeLocationFixes((fix) => {
          if (isFinishingRef.current) return;
          if (runnerEngineRef.current?.getSnapshot().status === 'paused') return;
          const payload: PendingLiveGpsSample = {
            timestampMs: fix.timestampMs,
            receiptWallMs: Date.now(),
            lat: fix.lat,
            lon: fix.lon,
            elevationM: fix.elevationM ?? undefined,
            accuracyM: fix.accuracyM,
            speedMps: fix.speedMps,
            speedAccuracyMps: fix.speedAccuracyMps,
            headingDeg: fix.headingDeg,
            simulated: false,
            fixSource: 'native_gnss',
            monotonicMs: fix.monotonicMs,
            deltaHeadingRad: fix.deltaHeadingRad,
            yawRateRadPerSec: fix.yawRateRadPerSec,
            gyroConfidence: fix.gyroConfidence,
            verticalOscillationRmsG: fix.verticalOscillationRmsG,
            verticalImpactRmsG: fix.verticalImpactRmsG,
            carryModeHint: fix.carryModeHint,
            isHandlingTransient: fix.isHandlingTransient,
            top4AvgCn0DbHz: fix.top4AvgCn0DbHz,
            l5UsedCount: fix.l5UsedCount,
            baroRelativeAltM: fix.baroRelativeAltM,
          };
          if (isReplayingNativeFramesRef.current) {
            // Defer ingestion until buffered replay completes so newer live fixes
            // cannot advance lastNativeFixMonoRef and discard older buffered frames.
            pendingLiveFixesDuringReplayRef.current.push(payload);
            return;
          }
          // Exact dedupe key shared with fusion-frame replay: native monotonic fix time
          if (typeof fix.monotonicMs === 'number' && Number.isFinite(fix.monotonicMs)) {
            if (fix.monotonicMs <= lastNativeFixMonoRef.current) return;
            lastNativeFixMonoRef.current = fix.monotonicMs;
          }
          handleGpsSample(payload);
        });

        const acceptFusionFrameMeta = (frame: NativeFusionFrame): boolean => {
          if (frame.sessionId && frame.sessionId !== lastFusionSessionRef.current) {
            lastFusionSessionRef.current = frame.sessionId;
            lastFusionSeqRef.current = 0;
            lastFusionReplaySeqRef.current = 0;
          }
          if (frame.baroRelativeAltM !== null) {
            baroSeenRef.current = true;
          }
          if (frame.sequenceNumber <= lastFusionSeqRef.current) return false;
          lastFusionSeqRef.current = frame.sequenceNumber;
          latestFusionFrameRef.current = frame;
          return true;
        };
        const unsubFusion = subscribeNativeFusionFrames((frame) => {
          if (isFinishingRef.current) return;
          acceptFusionFrameMeta(frame);
        });

        // Screen-off catch-up: replay buffered frames whose GNSS fix never reached JS.
        // Fixes are deduped by native monotonic fix time, so nothing is double-counted.
        fusionReplayRef.current = async () => {
          if (isFinishingRef.current || isReplayingNativeFramesRef.current) return;
          isReplayingNativeFramesRef.current = true;
          try {
            const frames = await readBufferedNativeFramesAfter(lastFusionReplaySeqRef.current);
            const startFixMono = lastNativeFixMonoRef.current;
            let batchDeltaHeading = 0;
            for (const frame of frames) {
              if (isFinishingRef.current) return;
              acceptFusionFrameMeta(frame);
              if (frame.sequenceNumber <= lastFusionReplaySeqRef.current) continue;
              lastFusionReplaySeqRef.current = frame.sequenceNumber;
              if (frame.monotonicMs > startFixMono) {
                batchDeltaHeading += frame.deltaHeadingRad;
              }
              if (runnerEngineRef.current?.getSnapshot().status !== 'running') continue;
              if (
                !frame.hasFreshGnss ||
                frame.lat === null ||
                frame.lon === null ||
                frame.gnssAgeMs === null
              ) {
                continue;
              }
              const fixMono = frame.monotonicMs - frame.gnssAgeMs;
              if (fixMono <= lastNativeFixMonoRef.current) continue;
              lastNativeFixMonoRef.current = fixMono;
              const fixWallMs = frame.wallTimeMs - frame.gnssAgeMs;
              handleGpsSample({
                timestampMs: fixWallMs,
                replayWallMs: fixWallMs,
                lat: frame.lat,
                lon: frame.lon,
                elevationM: frame.elevationM ?? undefined,
                accuracyM: frame.accuracyM ?? 12,
                speedMps: frame.speedMps,
                speedAccuracyMps: frame.speedAccuracyMps,
                headingDeg: frame.headingDeg,
                simulated: false,
                fixSource: 'native_gnss',
                monotonicMs: fixMono,
                deltaHeadingRad: batchDeltaHeading,
                yawRateRadPerSec: frame.yawRateRadPerSec,
                gyroConfidence: frame.gyroConfidence,
                verticalOscillationRmsG: frame.verticalOscillationRmsG,
                verticalImpactRmsG: frame.verticalImpactRmsG,
                carryModeHint: frame.carryModeHint,
                isHandlingTransient: frame.isHandlingTransient,
                top4AvgCn0DbHz: frame.top4AvgCn0DbHz,
                l5UsedCount: frame.l5UsedCount,
                baroRelativeAltM: frame.baroRelativeAltM,
              });
              batchDeltaHeading = 0;
            }
          } finally {
            try {
              while (pendingLiveFixesDuringReplayRef.current.length > 0) {
                const queuedFixes = pendingLiveFixesDuringReplayRef.current.splice(0);
                if (isFinishingRef.current) break;
                queuedFixes.sort((a, b) => {
                  if (
                    a.fixSource === 'native_gnss' &&
                    b.fixSource === 'native_gnss' &&
                    typeof a.monotonicMs === 'number' &&
                    Number.isFinite(a.monotonicMs) &&
                    typeof b.monotonicMs === 'number' &&
                    Number.isFinite(b.monotonicMs)
                  ) {
                    return a.monotonicMs - b.monotonicMs;
                  }
                  return (
                    a.timestampMs - b.timestampMs ||
                    (a.receiptWallMs ?? 0) - (b.receiptWallMs ?? 0)
                  );
                });
                for (const pendingFix of queuedFixes) {
                  if (isFinishingRef.current) break;
                  if (
                    pendingFix.fixSource === 'native_gnss' &&
                    runnerEngineRef.current?.getSnapshot().status === 'paused'
                  ) {
                    continue;
                  }
                  if (
                    pendingFix.fixSource === 'native_gnss' &&
                    typeof pendingFix.monotonicMs === 'number' &&
                    Number.isFinite(pendingFix.monotonicMs)
                  ) {
                    if (pendingFix.monotonicMs <= lastNativeFixMonoRef.current) continue;
                    lastNativeFixMonoRef.current = pendingFix.monotonicMs;
                  }
                  handleGpsSample(pendingFix);
                }
              }
            } finally {
              pendingLiveFixesDuringReplayRef.current = [];
              isReplayingNativeFramesRef.current = false;
              lastHudWallMsRef.current = Date.now();
            }
          }
        };

        const unsubLocation = nativeLocUnsubRef.current;
        nativeLocUnsubRef.current = () => {
          unsubLocation();
          unsubFusion();
          fusionReplayRef.current = null;
        };
        if (telemetryPollRef.current) {
          clearInterval(telemetryPollRef.current);
        }
        telemetryPollRef.current = setInterval(() => {
          void getNativeTelemetrySnapshot().then((hwSnap) => {
            nativeTelemetryRef.current = hwSnap;
          });
        }, 1000);
      }

      if (hudClockTimerRef.current) {
        clearInterval(hudClockTimerRef.current);
        hudClockTimerRef.current = null;
      }
      if (trackerMode === 'live') {
        // Single-source-of-truth 1 Hz wall-clock heartbeat: drives smooth live distance bridging,
        // elapsed/moving timers, pace/GAP, progress bar, BLE HR/cadence (clearing stale values),
        // and lock-screen notification updates even when OS GPS batches or temporarily degrades.
        hudClockTimerRef.current = setInterval(() => {
          const currentEngine = runnerEngineRef.current;
          const currentSmoother = smootherRef.current;
          if (!currentEngine || !currentSmoother || isFinishingRef.current) return;
          const curSnap = currentEngine.getSnapshot();
          if (curSnap.status !== 'running' && curSnap.status !== 'paused') return;

          const nowMs = Date.now();
          if (
            isReplayingNativeFramesRef.current ||
            (Platform.OS === 'android' &&
              trackerMode === 'live' &&
              nowMs - lastHudWallMsRef.current > 2000 &&
              fusionReplayRef.current)
          ) {
            lastHudWallMsRef.current = nowMs;
            if (!isReplayingNativeFramesRef.current && fusionReplayRef.current) {
              void fusionReplayRef.current().catch(() => undefined);
            }
            return;
          }
          lastHudWallMsRef.current = nowMs;
          if (
            nowMs - lastHudTickWallMsRef.current < 900 ||
            nowMs - lastAcceptedGpsWallMsRef.current < 900
          ) {
            return;
          }

          lastHudTickWallMsRef.current = nowMs;
          const tickTs = Math.max(virtualClockMsRef.current + 1, nowMs);
          virtualClockMsRef.current = tickTs;

          const bleStateNow = bleConnStateRef.current;
          const bleDataNow = bleSnapRef.current;
          const isRealBleConnected = bleStateNow.status === 'connected';
          const bleHrTs = bleDataNow.lastHrTimestampMs ?? bleDataNow.timestampMs;
          const bleRscTs = bleDataNow.lastRscTimestampMs ?? bleDataNow.timestampMs;
          const bleHrFresh =
            isRealBleConnected &&
            bleDataNow.hrBpm !== null &&
            bleDataNow.hrBpm > 0 &&
            bleHrTs !== null &&
            nowMs - bleHrTs <= 6000;
          const bleCadFresh =
            isRealBleConnected &&
            bleDataNow.cadenceSpm !== null &&
            bleDataNow.cadenceSpm > 0 &&
            bleRscTs !== null &&
            nowMs - bleRscTs <= 6000;
          const bleSaysStepping = bleCadFresh && (bleDataNow.cadenceSpm as number) >= 75;

          const hwSnapNow = nativeTelemetryRef.current;
          const latestFrame = latestFusionFrameRef.current;
          const latestFrameFresh =
            latestFrame !== null && Math.abs(nowMs - latestFrame.wallTimeMs) <= 2500;
          const hwImuActive = hwSnapNow !== null && hwSnapNow.active && hwSnapNow.imuAvailable;
          const imuIsStepping = latestFrameFresh
            ? latestFrame.isStepping
            : hwImuActive && hwSnapNow.isStepping;
          const imuCadenceRaw = latestFrameFresh
            ? latestFrame.cadenceSpm
            : hwImuActive
              ? hwSnapNow.cadenceSpm
              : 0;
          const hwCadFresh =
            (hwImuActive || latestFrameFresh) && imuIsStepping && imuCadenceRaw >= 60;
          const freshHrBpm = bleHrFresh ? (bleDataNow.hrBpm as number) : undefined;
          const freshHrZone = freshHrBpm
            ? computeHrZoneForBpm(
                freshHrBpm,
                profileRef.current.maxHr,
                profileRef.current.restingHr,
              )
            : null;
          const freshCadenceSpm = bleCadFresh
            ? (bleDataNow.cadenceSpm as number)
            : hwCadFresh
              ? imuCadenceRaw
              : undefined;

          if (curSnap.status === 'running' && !lastAutoPausedRef.current) {
            const msSinceAcceptedGps = nowMs - lastAcceptedGpsWallMsRef.current;
            const bridgeIsStepping: boolean | undefined =
              ((hwImuActive || latestFrameFresh) && imuIsStepping) || bleSaysStepping
                ? true
                : hwImuActive &&
                    (hwSnapNow.sessionSteps >= 4 ||
                      (latestFrameFresh && latestFrame.sessionSteps >= 4)) &&
                    !imuIsStepping &&
                    !bleSaysStepping &&
                    msSinceAcceptedGps >= 4000
                  ? false
                  : undefined;

            const frameVertOsc = latestFrameFresh
              ? latestFrame.verticalOscillationRmsG
              : hwSnapNow?.verticalOscillationRmsG;
            const bridgeVertOscG =
              typeof frameVertOsc === 'number' && Number.isFinite(frameVertOsc) && frameVertOsc > 0
                ? frameVertOsc
                : undefined;

            const bridgeUpdate = currentSmoother.advanceLiveBridgeTick({
              timestampMs: tickTs,
              cadenceSpm: freshCadenceSpm,
              isStepping: bridgeIsStepping,
              verticalOscillationRmsG: bridgeVertOscG,
            });

            if (bridgeUpdate) {
              const bridgeReady =
                bridgeUpdate.movingSec >= 4 && bridgeUpdate.cumDistanceM >= 12;
              const bridgeExactPace = bridgeReady
                ? bridgeUpdate.smoothedPaceSecPerKm
                : undefined;
              const bridgeDisplayPace = bridgeReady
                ? (bridgeUpdate.displayPaceSecPerKm ?? bridgeUpdate.smoothedPaceSecPerKm)
                : undefined;
              const bridgeGap =
                bridgeExactPace !== undefined && bridgeExactPace > 0
                  ? Math.round(
                      calculateGapSecPerKm(bridgeExactPace, bridgeUpdate.gradePercent / 100),
                    )
                  : undefined;

              const bridgeCadence = freshCadenceSpm ?? bridgeUpdate.liveCadenceSpm;
              if (bridgeCadence !== undefined && bridgeCadence >= 60 && bridgeCadence <= 240) {
                runCadenceSamplesRef.current.push(bridgeCadence);
              }
              const bridgeEvents = currentEngine.tick({
                timestampMs: tickTs,
                deltaDistanceM: bridgeUpdate.deltaDistanceM,
                currentPaceSecPerKm: bridgeExactPace,
                currentGapSecPerKm: bridgeGap,
                cadenceSpm: bridgeCadence,
                isAutoPaused: false,
              });
              const nextSnap = currentEngine.getSnapshot();
              lastKnownPaceRef.current = bridgeGap ?? bridgeDisplayPace;

              setLiveTelemetry((prev) => ({
                ...prev,
                snapshot: nextSnap,
                smoothedPaceSecPerKm: bridgeExactPace,
                displayPaceSecPerKm: bridgeDisplayPace,
                currentGapSecPerKm: bridgeGap,
                paceConfidence: bridgeReady ? bridgeUpdate.paceConfidence : 'warming',
                velocitySource: bridgeUpdate.velocitySource,
                liveHrBpm: freshHrBpm,
                liveHrIsSimulated: false,
                liveHrZone: freshHrZone,
                liveCadenceSpm: freshCadenceSpm ?? bridgeUpdate.liveCadenceSpm,
                calibratedStrideLengthM: bridgeUpdate.calibratedStrideLengthM,
                satellitesUsed: hwSnapNow?.satellitesUsed,
                hasDualBandL5: hwSnapNow?.hasDualBandL5,
                isAutoPaused: false,
              }));
              processRunnerEvents(bridgeEvents, nextSnap);
              syncLockScreenNotification(nextSnap, lastKnownPaceRef.current);
              persistCheckpointIfDue(
                nextSnap,
                bridgeUpdate.elevationGainM,
                bridgeUpdate.elevationLossM,
              );
              return;
            }
          }

          const heartbeatEvents = currentEngine.tick({
            timestampMs: tickTs,
            deltaDistanceM: 0,
            isAutoPaused: lastAutoPausedRef.current,
          });
          const nextSnap = currentEngine.getSnapshot();

          setLiveTelemetry((prev) => ({
            ...prev,
            snapshot: nextSnap,
            liveHrBpm: freshHrBpm,
            liveHrIsSimulated: false,
            liveHrZone: freshHrZone,
            liveCadenceSpm: freshCadenceSpm,
            satellitesUsed: hwSnapNow?.satellitesUsed,
            hasDualBandL5: hwSnapNow?.hasDualBandL5,
          }));
          if (curSnap.status === 'running') {
            processRunnerEvents(heartbeatEvents, nextSnap);
          }
          syncLockScreenNotification(nextSnap, lastKnownPaceRef.current);
        }, 500);
      }

      await gpsTrackerRef.current.start({
        mode: trackerMode,
        timeIntervalMs: 1000,
        distanceIntervalM: 0,
        simulatedPaceSecPerKm: initialPace,
        simulatedSpeedMultiplier: 1,
        onSample: (s) => {
          const payload: PendingLiveGpsSample = {
            ...s,
            receiptWallMs: s.receiptWallMs ?? Date.now(),
            fixSource: s.simulated ? 'sim' : 'expo_fused',
          };
          if (!s.simulated && isReplayingNativeFramesRef.current) {
            pendingLiveFixesDuringReplayRef.current.push(payload);
            return;
          }
          handleGpsSample(payload);
        },
        onError: (err) => {
          setGpsLaunchError(err.message);
        },
      });

      setPhase('running');
      processRunnerEvents(startEvents, initSnap);
    } catch (err) {
      void stopRunKeepAlive();
      liveTelemetryOwnedByRunRef.current = false;
      pendingLiveFixesDuringReplayRef.current = [];
      void stopNativeTelemetrySensors();
      if (telemetryPollRef.current) {
        clearInterval(telemetryPollRef.current);
        telemetryPollRef.current = null;
      }
      if (hudClockTimerRef.current) {
        clearInterval(hudClockTimerRef.current);
        hudClockTimerRef.current = null;
      }
      if (nativeLocUnsubRef.current) {
        nativeLocUnsubRef.current();
        nativeLocUnsubRef.current = null;
      }
      setGpsLaunchError(err instanceof Error ? err.message : String(err));
      setPhase('pre_run');
    }
  }, [
    expandedWorkout,
    unitSystem,
    coachingSettings.autoPause,
    coachingSettings.outOfZoneDurationSec,
    coachingSettings.alertCooldownSec,
    coachingSettings.useGapAlerts,
    coachingSettings.keepScreenOn,
    coachingSettings.paceSmoothingProfile,
    coachingSettings.paceDisplayRoundingSec,
    isTreadmillMode,
    runMode,
    processRunnerEvents,
    syncLockScreenNotification,
    persistCheckpointIfDue,
  ]);

  // --- Live Controls: Lap / Pause / Resume / Finish / Discard ---
  const handlePressLap = useCallback(() => {
    const engine = runnerEngineRef.current;
    if (!engine || isFinishingRef.current) return;
    const events = engine.pressLap(virtualClockMsRef.current);
    const snap = engine.getSnapshot();
    setLiveTelemetry((prev) => ({ ...prev, snapshot: snap }));
    processRunnerEvents(events, snap);
    syncLockScreenNotification(snap, snap.overallPaceSecPerKm, true);
    persistCheckpointIfDue(
      snap,
      smootherRef.current?.getState().elevationGainM ?? 0,
      smootherRef.current?.getState().elevationLossM ?? 0,
      true,
    );
  }, [processRunnerEvents, syncLockScreenNotification, persistCheckpointIfDue]);

  const handleTogglePause = useCallback(() => {
    const engine = runnerEngineRef.current;
    if (!engine || isFinishingRef.current) return;
    const status = engine.getSnapshot().status;

    if (status === 'running') {
      pausedAtWallMsRef.current = Date.now();
      engine.pause(virtualClockMsRef.current);
      if (!isTreadmillMode) {
        gpsTrackerRef.current.pause();
      }
      const nextSnap = engine.getSnapshot();
      setLiveTelemetry((prev) => ({ ...prev, snapshot: nextSnap }));
      syncLockScreenNotification(nextSnap, nextSnap.overallPaceSecPerKm, true);
      persistCheckpointIfDue(
        nextSnap,
        smootherRef.current?.getState().elevationGainM ?? 0,
        smootherRef.current?.getState().elevationLossM ?? 0,
        true,
      );
      void audioCoach.announcePauseState(true);
    } else if (status === 'paused') {
      const nowWall = Date.now();
      const isSim = runModeRef.current === 'sim_hills' || runModeRef.current === 'sim_track';
      if (isSim) {
        if (pausedAtWallMsRef.current !== null) {
          const pausedDeltaMs = Math.max(0, nowWall - pausedAtWallMsRef.current);
          virtualClockMsRef.current += pausedDeltaMs;
        }
      } else {
        virtualClockMsRef.current = Math.max(virtualClockMsRef.current, nowWall);
      }
      pausedAtWallMsRef.current = null;
      lastRawSampleMsRef.current = nowWall;
      lastSampleWallMsRef.current = nowWall;
      lastAcceptedGpsWallMsRef.current = nowWall;
      lastHudTickWallMsRef.current = nowWall;
      smootherRef.current?.notifyManualResume();
      engine.resume(virtualClockMsRef.current);
      if (!isTreadmillMode) {
        gpsTrackerRef.current.resume();
      }
      const nextSnap = engine.getSnapshot();
      setLiveTelemetry((prev) => ({ ...prev, snapshot: nextSnap }));
      syncLockScreenNotification(nextSnap, nextSnap.overallPaceSecPerKm, true);
      void audioCoach.announcePauseState(false);
    }
  }, [isTreadmillMode, syncLockScreenNotification, persistCheckpointIfDue]);

  const handleDiscardActiveRun = useCallback(() => {
    isFinishingRef.current = true;
    setShowFinishConfirm(false);
    void gpsTrackerRef.current.stop();
    void stopRunKeepAlive();
    liveTelemetryOwnedByRunRef.current = false;
    void stopNativeTelemetrySensors();
    void clearActiveRunCheckpoint();
    if (treadmillTimerRef.current) {
      clearInterval(treadmillTimerRef.current);
      treadmillTimerRef.current = null;
    }
    if (telemetryPollRef.current) {
      clearInterval(telemetryPollRef.current);
      telemetryPollRef.current = null;
    }
    if (hudClockTimerRef.current) {
      clearInterval(hudClockTimerRef.current);
      hudClockTimerRef.current = null;
    }
    if (nativeLocUnsubRef.current) {
      nativeLocUnsubRef.current();
      nativeLocUnsubRef.current = null;
    }
    void audioCoach.stop();
    setCompletedDraft(null);
    setPhase('pre_run');
  }, []);

  // --- Interactive Simulator Control Callbacks ---
  const getCurrentTargetBounds = useCallback((): [number, number] => {
    const range = runnerEngineRef.current?.getSnapshot().currentStep?.resolvedPaceRangeSecPerKm;
    if (range && range[0] > 0 && range[1] > 0) {
      return [Math.min(range[0], range[1]), Math.max(range[0], range[1])];
    }
    return [DEFAULT_FREE_RUN_PACE_SEC_PER_KM - 5, DEFAULT_FREE_RUN_PACE_SEC_PER_KM + 5];
  }, []);

  const handleSimOnPace = useCallback(() => {
    const [fast, slow] = getCurrentTargetBounds();
    const mid = Math.round((fast + slow) / 2);
    simPresetRef.current = 'on_pace';
    setSimPreset('on_pace');
    setSimStopped(false);
    setSimPaceSecPerKm(mid);
    gpsTrackerRef.current.setSimulatedStopped(false);
    gpsTrackerRef.current.setSimulatedPace(mid);
  }, [getCurrentTargetBounds]);

  const handleSimTooFast = useCallback(() => {
    const [fast] = getCurrentTargetBounds();
    const fastPace = Math.max(150, fast - 25);
    simPresetRef.current = 'too_fast';
    setSimPreset('too_fast');
    setSimStopped(false);
    setSimPaceSecPerKm(fastPace);
    gpsTrackerRef.current.setSimulatedStopped(false);
    gpsTrackerRef.current.setSimulatedPace(fastPace);
  }, [getCurrentTargetBounds]);

  const handleSimTooSlow = useCallback(() => {
    const [, slow] = getCurrentTargetBounds();
    const slowPace = Math.min(600, slow + 30);
    simPresetRef.current = 'too_slow';
    setSimPreset('too_slow');
    setSimStopped(false);
    setSimPaceSecPerKm(slowPace);
    gpsTrackerRef.current.setSimulatedStopped(false);
    gpsTrackerRef.current.setSimulatedPace(slowPace);
  }, [getCurrentTargetBounds]);

  const handleSimToggleStop = useCallback(() => {
    setSimStopped((prev) => {
      const next = !prev;
      gpsTrackerRef.current.setSimulatedStopped(next);
      return next;
    });
  }, []);

  const handleSimToggle5x = useCallback(() => {
    setSimSpeedMultiplier((prev) => {
      const next: 1 | 5 = prev === 5 ? 1 : 5;
      simMultiplierRef.current = next;
      gpsTrackerRef.current.setSimulatedSpeedMultiplier(next);
      return next;
    });
  }, []);

  const handleAdjustTreadmillPace = useCallback((deltaSecPerKm: number) => {
    setTreadmillBeltPace((prev) => {
      const next = Math.max(160, Math.min(600, prev + deltaSecPerKm));
      treadmillBeltPaceRef.current = next;
      return next;
    });
  }, []);

  // --- BLE Quick-Connect Sheet Handlers ---
  const handleBleToggleScan = useCallback(async () => {
    setBleError(null);
    if (!isBleSensorsNativeSupported()) {
      setBleError(
        localeRef.current === 'zh-CN'
          ? '蓝牙心率直连仅支持 Android APK；在 Web/iOS 可直接用模拟器体验实时心率与语音播报。'
          : 'Direct BLE sensor streaming requires the Android APK. Use Simulator mode on Web/iOS.',
      );
      return;
    }
    if (bleConnStateRef.current.isScanning) {
      setBleScanBusy(true);
      try {
        await stopBleScan();
      } finally {
        setBleScanBusy(false);
      }
      return;
    }
    setBleScanBusy(true);
    try {
      const perms = await requestBlePermissions();
      if (!perms.granted) {
        setBleError(
          localeRef.current === 'zh-CN'
            ? '请先授予蓝牙 / 附近设备权限。'
            : 'Please grant Bluetooth / Nearby Devices permission.',
        );
        return;
      }
      if (!perms.bluetoothEnabled) {
        setBleError(
          localeRef.current === 'zh-CN'
            ? '请先开启手机蓝牙。'
            : 'Please turn on Bluetooth.',
        );
        return;
      }
      setBleDevices([]);
      await startBleScan(12_000);
    } finally {
      setBleScanBusy(false);
    }
  }, []);

  const handleBleConnectDevice = useCallback(async (dev: { id: string; name: string; hasHeartRateService?: boolean; hasRscService?: boolean }) => {
    setBleError(null);
    setBleConnectBusyId(dev.id);
    try {
      const perms = await requestBlePermissions();
      if (!perms.granted) {
        setBleConnectBusyId(null);
        setBleError(
          localeRef.current === 'zh-CN'
            ? '请先授予蓝牙连接权限。'
            : 'Grant Bluetooth permission first.',
        );
        return;
      }
      if (bleConnStateRef.current.isScanning) {
        await stopBleScan();
      }
      const ok = await connectBleSensor(dev.id);
      if (ok) {
        const saved = await saveSavedBleSensor({
          id: dev.id,
          name: dev.name,
          hasHeartRateService: dev.hasHeartRateService,
          hasRscService: dev.hasRscService,
        });
        setSavedBleSensor(saved);
      } else {
        setBleConnectBusyId(null);
        setBleError(
          localeRef.current === 'zh-CN'
            ? '连接失败，请确认手表已开启心率广播。'
            : 'Connection failed. Confirm HR Broadcast is active.',
        );
      }
    } catch (err) {
      setBleConnectBusyId(null);
      setBleError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleBleDisconnect = useCallback(async () => {
    setBleError(null);
    await disconnectBleSensor();
  }, []);

  const renderBleModal = () => {
    const isZh = locale === 'zh-CN';
    const isConnected = bleConnState.status === 'connected';
    const isScanning = bleConnState.isScanning;
    const nativeBle = isBleSensorsNativeSupported();
    const blockR = isZine || isChrono ? 6 : 10;
    return (
      <Modal
        visible={bleModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setBleModalVisible(false)}
      >
        <Pressable
          style={styles.bleModalBackdrop}
          onPress={() => setBleModalVisible(false)}
        >
          <Pressable
            onPress={() => {}}
            style={[
              styles.bleModalSheet,
              {
                backgroundColor: colors.surface,
                borderTopLeftRadius: 20,
                borderTopRightRadius: 20,
              },
            ]}
          >
            <View style={styles.bleModalHeader}>
              <View style={styles.bleModalTitleRow}>
                <Ionicons name="heart-outline" size={18} color={colors.accent} />
                <Text style={[styles.bleModalTitle, { color: colors.textPrimary }]}>
                  {isZh ? '蓝牙心率 / 步频传感器' : 'BLE HR / Cadence'}
                </Text>
              </View>
              <Pressable
                onPress={() => setBleModalVisible(false)}
                hitSlop={10}
                style={[
                  styles.bleModalCloseBtn,
                  { backgroundColor: colors.surfaceMuted, borderRadius: 10 },
                ]}
              >
                <Ionicons name="close" size={18} color={colors.textSecondary} />
              </Pressable>
            </View>

            <Text style={[styles.bleModalHint, { color: colors.textSecondary }]}>
              {isZh
                ? '小米手表/手环：运动设置中开启「心率广播」即可在开跑时直连播报'
                : 'Xiaomi Watch / Band: enable "HR Broadcast" in workout settings to stream live BPM.'}
            </Text>

            {nativeBle ? (
              <View style={styles.bleModalActions}>
                <Pressable
                  onPress={() => void handleBleToggleScan()}
                  disabled={bleScanBusy}
                  style={[
                    styles.blePrimaryBtn,
                    {
                      backgroundColor: isScanning ? colors.surfaceMuted : colors.accent,
                      borderRadius: blockR,
                      opacity: bleScanBusy ? 0.7 : 1,
                    },
                  ]}
                >
                  {bleScanBusy ? (
                    <ActivityIndicator
                      size="small"
                      color={isScanning ? colors.accent : colors.accentText}
                    />
                  ) : (
                    <>
                      <Ionicons
                        name={isScanning ? 'stop-circle-outline' : 'search-outline'}
                        size={16}
                        color={isScanning ? colors.textPrimary : colors.accentText}
                      />
                      <Text
                        style={[
                          styles.blePrimaryBtnText,
                          { color: isScanning ? colors.textPrimary : colors.accentText },
                        ]}
                      >
                        {isScanning
                          ? isZh
                            ? '停止扫描'
                            : 'Stop Scan'
                          : isZh
                            ? '扫描设备'
                            : 'Scan Devices'}
                      </Text>
                    </>
                  )}
                </Pressable>

                {isConnected ? (
                  <Pressable
                    onPress={() => void handleBleDisconnect()}
                    style={[
                      styles.bleSecondaryBtn,
                      { backgroundColor: colors.surfaceMuted, borderRadius: blockR },
                    ]}
                  >
                    <Text style={[styles.bleSecondaryBtnText, { color: colors.danger }]}>
                      {isZh ? '断开' : 'Disconnect'}
                    </Text>
                  </Pressable>
                ) : savedBleSensor ? (
                  <Pressable
                    onPress={() => void handleBleConnectDevice(savedBleSensor)}
                    style={[
                      styles.bleSecondaryBtn,
                      { backgroundColor: colors.surfaceMuted, borderRadius: blockR },
                    ]}
                  >
                    <Text style={[styles.bleSecondaryBtnText, { color: colors.accent }]}>
                      {isZh ? '重连' : 'Reconnect'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <View
                style={[
                  styles.bleWebNotice,
                  { backgroundColor: colors.surfaceMuted, borderRadius: blockR },
                ]}
              >
                <Ionicons name="phone-portrait-outline" size={16} color={colors.textMuted} />
                <Text style={[styles.bleWebNoticeText, { color: colors.textSecondary }]}>
                  {isZh
                    ? '当前平台不支持原生 BLE 直连；在「模拟器」模式下开跑将自动生成平滑心率与步频，便于测试 HUD 与语音播报。'
                    : 'Native BLE requires the Android APK. Simulator mode generates realistic HR & cadence for testing HUD and voice cues.'}
                </Text>
              </View>
            )}

            {bleError ? (
              <Text style={[styles.bleErrorText, { color: colors.danger }]}>{bleError}</Text>
            ) : null}

            {bleDevices.length > 0 ? (
              <View
                style={[
                  styles.bleDeviceList,
                  { backgroundColor: colors.surfaceMuted, borderRadius: blockR },
                ]}
              >
                {bleDevices.map((dev, idx) => {
                  const connected = isConnected && bleConnState.deviceId === dev.id;
                  const busy = bleConnectBusyId === dev.id;
                  return (
                    <Pressable
                      key={dev.id}
                      onPress={() => {
                        if (connected) {
                          void handleBleDisconnect();
                        } else {
                          void handleBleConnectDevice(dev);
                        }
                      }}
                      style={[
                        styles.bleDeviceRow,
                        idx > 0
                          ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: subtleLineColor }
                          : null,
                      ]}
                    >
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text
                          numberOfLines={1}
                          style={[styles.bleDeviceName, { color: colors.textPrimary }]}
                        >
                          {dev.name}
                        </Text>
                        <Text style={[styles.bleDeviceMeta, { color: colors.textMuted }]}>
                          {[
                            dev.hasHeartRateService ? 'HR' : null,
                            dev.hasRscService ? (isZh ? '步频' : 'RSC') : null,
                            `${dev.rssi} dBm`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </Text>
                      </View>
                      {busy ? (
                        <ActivityIndicator size="small" color={colors.accent} />
                      ) : (
                        <Text
                          style={[
                            styles.bleDeviceAction,
                            { color: connected ? colors.success : colors.accent },
                          ]}
                        >
                          {connected
                            ? isZh
                              ? '已连接'
                              : 'Connected'
                            : isZh
                              ? '连接'
                              : 'Connect'}
                        </Text>
                      )}
                    </Pressable>
                  );
                })}
              </View>
            ) : isScanning ? (
              <View style={styles.bleScanStatus}>
                <ActivityIndicator size="small" color={colors.accent} />
                <Text style={[styles.bleModalHint, { color: colors.textSecondary }]}>
                  {isZh ? '正在搜索附近心率广播…' : 'Scanning for HR broadcasts…'}
                </Text>
              </View>
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>
    );
  };

  // --- Post-Run Modal Callbacks ---
  const handlePostRunDone = useCallback(() => {
    setCompletedDraft(null);
    setPendingCheckpoint(null);
    void clearActiveRunCheckpoint();
    setPhase('pre_run');
    if (selectedWorkout) {
      onClearSelectedWorkout();
    }
    setLocalWorkout(null);
    setUseFreeRun(false);
  }, [selectedWorkout, onClearSelectedWorkout]);

  const handlePostRunViewStats = useCallback(
    (activityId: string) => {
      setCompletedDraft(null);
      setPendingCheckpoint(null);
      void clearActiveRunCheckpoint();
      setPhase('pre_run');
      if (selectedWorkout) {
        onClearSelectedWorkout();
      }
      setLocalWorkout(null);
      setUseFreeRun(false);
      onNavigateToStats(activityId);
    },
    [selectedWorkout, onClearSelectedWorkout, onNavigateToStats],
  );

  const handlePostRunDiscard = useCallback(() => {
    setCompletedDraft(null);
    setPendingCheckpoint(null);
    void clearActiveRunCheckpoint();
    setPhase('pre_run');
  }, []);

  // ============================================================================
  // RENDER: LIVE RUN HUD — Exact 4-Zone Minimal Composition (`ui_styles_showcase.html`)
  // ============================================================================
  if (phase === 'running') {
    const snap = liveTelemetry.snapshot;
    const hud = getHudSemanticPalette(theme);
    const isManualPaused = snap.status === 'paused';
    const isEffectivelyPaused = isManualPaused || liveTelemetry.isAutoPaused;

    const useGapForHero =
      !isTreadmillMode &&
      coachingSettings.useGapAlerts &&
      liveTelemetry.currentGapSecPerKm !== undefined;

    const heroPace = useGapForHero
      ? liveTelemetry.currentGapSecPerKm
      : (liveTelemetry.displayPaceSecPerKm ?? liveTelemetry.smoothedPaceSecPerKm);

    const distNumericStr =
      unitSystem === 'imperial'
        ? (snap.totalDistanceMeters / METERS_PER_MILE).toFixed(2)
        : (snap.totalDistanceMeters / 1000).toFixed(2);
    const currentLapPaceVal =
      runMode === 'gps_live' && (snap.stepDistanceMeters < 12 || snap.stepMovingSec < 4)
        ? undefined
        : snap.currentStepPaceSecPerKm ?? snap.overallPaceSecPerKm;
    const overallPaceVal =
      runMode === 'gps_live' && (snap.totalDistanceMeters < 12 || snap.totalMovingSec < 4)
        ? undefined
        : snap.overallPaceSecPerKm;
    const hasElapsedGap = Math.abs(snap.totalElapsedSec - snap.totalMovingSec) >= 2;
    const elevDisplay = isTreadmillMode
      ? unitSystem === 'imperial'
        ? '0 ft'
        : '0 m'
      : unitSystem === 'imperial'
        ? `+${Math.round(liveTelemetry.elevationGainM * 3.28084)}ft`
        : `+${Math.round(liveTelemetry.elevationGainM)}m`;

    const cueDotColor =
      latestCue?.type === 'too_fast'
        ? hud.danger
        : latestCue?.type === 'too_slow'
          ? hud.warn
          : latestCue?.type === 'km_split' || latestCue?.type === 'mile_split'
            ? hud.good
            : colors.hudAccent;

    const whisperText = (() => {
      const prefix = locale === 'zh-CN' ? '语音：' : 'Coach: ';
      if (latestCue) {
        return `${prefix}${latestCue.text}`;
      }
      if (liveTelemetry.isAutoPaused && !isManualPaused) {
        return locale === 'zh-CN'
          ? '语音：已自动暂停'
          : 'Coach: Auto-paused';
      }
      if (isManualPaused) {
        return locale === 'zh-CN' ? '语音：已暂停' : 'Coach: Paused';
      }
      return null;
    })();

    const col1Label =
      telemetryStripMode === 0
        ? locale === 'zh-CN'
          ? '总距离'
          : 'DIST'
        : telemetryStripMode === 1
          ? locale === 'zh-CN'
            ? '总用时'
            : 'ELAPSED'
          : locale === 'zh-CN'
            ? '实时步频'
            : 'CADENCE';
    const col1Value =
      telemetryStripMode === 0
        ? distNumericStr
        : telemetryStripMode === 1
          ? formatDuration(snap.totalElapsedSec)
          : liveTelemetry.liveCadenceSpm
            ? `${liveTelemetry.liveCadenceSpm}`
            : '--';
    const col1Color =
      telemetryStripMode === 1 && hasElapsedGap ? hud.warn : colors.hudTextPrimary;

    const col2Label =
      telemetryStripMode === 0
        ? locale === 'zh-CN'
          ? '移动耗时'
          : 'MOVING'
        : telemetryStripMode === 1
          ? locale === 'zh-CN'
            ? '总爬升'
            : 'ELEV'
          : locale === 'zh-CN'
            ? '步幅'
            : 'STRIDE';
    const col2Value =
      telemetryStripMode === 0
        ? formatDuration(snap.totalMovingSec)
        : telemetryStripMode === 1
          ? elevDisplay
          : liveTelemetry.calibratedStrideLengthM
            ? `${Math.round(liveTelemetry.calibratedStrideLengthM * 100)} cm`
            : '--';

    const col3Label =
      telemetryStripMode === 0
        ? locale === 'zh-CN'
          ? '本段配速'
          : 'LAP'
        : telemetryStripMode === 1
          ? locale === 'zh-CN'
            ? '平均配速'
            : 'AVG'
          : locale === 'zh-CN'
            ? '定位质量'
            : 'GNSS';
    const col3Value =
      telemetryStripMode === 0
        ? currentLapPaceVal
          ? formatPace(currentLapPaceVal, unitSystem, false)
          : '--:--'
        : telemetryStripMode === 1
          ? overallPaceVal
            ? formatPace(overallPaceVal, unitSystem, false)
            : '--:--'
          : liveTelemetry.paceConfidence === 'imu_bridge'
            ? locale === 'zh-CN'
              ? '步频'
              : 'CAD'
            : liveTelemetry.gpsAccuracyM !== undefined
              ? liveTelemetry.satellitesUsed
                ? `${Math.round(liveTelemetry.gpsAccuracyM)}m·${liveTelemetry.satellitesUsed}★`
                : `${Math.round(liveTelemetry.gpsAccuracyM)}m`
              : '--';

    return (
      <View style={[styles.hudRoot, { backgroundColor: colors.hudBg }]}>
        <ScrollView
          contentContainerStyle={styles.hudContent}
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          {/* ZONE 1: Top Step Header */}
          <StepProgressPanel
            snapshot={snap}
            runMode={runMode}
            gpsAccuracyM={liveTelemetry.gpsAccuracyM}
            paceConfidence={liveTelemetry.paceConfidence}
            velocitySource={liveTelemetry.velocitySource}
            satellitesUsed={liveTelemetry.satellitesUsed}
            hasDualBandL5={liveTelemetry.hasDualBandL5}
            isAutoPaused={liveTelemetry.isAutoPaused}
            isManualPaused={isManualPaused}
            unitSystem={unitSystem}
            voiceEnabled={coachingSettings.voiceEnabled}
            useGapAlerts={coachingSettings.useGapAlerts}
            onToggleVoice={() =>
              updateCoachingSettings({ voiceEnabled: !coachingSettings.voiceEnabled })
            }
            onToggleGap={() =>
              updateCoachingSettings({ useGapAlerts: !coachingSettings.useGapAlerts })
            }
            workoutTitle={expandedWorkout?.title ?? t('run.freeRun')}
            speedMultiplier={simSpeedMultiplier}
            onToggleSpeed5x={handleSimToggle5x}
          />

          {/* ZONE 2: Giant Centered Hero Pace + Inline Linear Gauge */}
          <PaceZoneGauge
            activePaceSecPerKm={heroPace}
            rawPaceSecPerKm={liveTelemetry.smoothedPaceSecPerKm}
            gapSecPerKm={liveTelemetry.currentGapSecPerKm}
            gradePercent={liveTelemetry.gradePercent}
            usingGapMetric={useGapForHero}
            targetRangeSecPerKm={snap.currentStep?.resolvedPaceRangeSecPerKm}
            toleranceSecPerKm={5}
            paceZone={snap.currentStep?.target?.paceZone}
            unitSystem={unitSystem}
            isPaused={isEffectivelyPaused}
            isAutoPaused={liveTelemetry.isAutoPaused && !isManualPaused}
            isTreadmill={isTreadmillMode}
            paceConfidence={liveTelemetry.paceConfidence}
            velocitySource={liveTelemetry.velocitySource}
          />

          {/* ZONE 3: ONE Single Crisp 3-Column Typographic Strip (tap to cycle Primary / Secondary / Pro Kinematics) */}
          <Pressable
            onPress={() =>
              setTelemetryStripMode((prev) => (prev === 0 ? 1 : prev === 1 ? 2 : 0))
            }
            accessibilityRole="button"
            accessibilityLabel={
              locale === 'zh-CN'
                ? '切换主副跑步指标显示'
                : 'Toggle primary and secondary run metrics'
            }
            style={[
              styles.telemetryStrip,
              {
                borderTopWidth: hud.dividerWidth,
                borderBottomWidth: hud.dividerWidth,
                borderColor: colors.hudBorder,
              },
            ]}
          >
            <View style={styles.telemetryCol}>
              <Text style={[styles.telemetryLabel, { color: colors.hudTextSecondary }]}>
                {col1Label}
              </Text>
              <Text
                style={[
                  styles.telemetryVal,
                  {
                    color: col1Color,
                    fontFamily: surface.numericFontFamily,
                  },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {col1Value}
              </Text>
            </View>

            <View
              style={[
                styles.telemetryDivider,
                { width: hud.dividerWidth, backgroundColor: colors.hudBorder },
              ]}
            />

            <View style={styles.telemetryCol}>
              <Text style={[styles.telemetryLabel, { color: colors.hudTextSecondary }]}>
                {col2Label}
              </Text>
              <Text
                style={[
                  styles.telemetryVal,
                  {
                    color: colors.hudTextPrimary,
                    fontFamily: surface.numericFontFamily,
                  },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {col2Value}
              </Text>
            </View>

            <View
              style={[
                styles.telemetryDivider,
                { width: hud.dividerWidth, backgroundColor: colors.hudBorder },
              ]}
            />

            <View style={styles.telemetryCol}>
              <Text style={[styles.telemetryLabel, { color: colors.hudTextSecondary }]}>
                {col3Label}
              </Text>
              <Text
                style={[
                  styles.telemetryVal,
                  {
                    color: colors.hudTextPrimary,
                    fontFamily: surface.numericFontFamily,
                  },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {col3Value}
              </Text>
            </View>
          </Pressable>

          {/* Compact Biometric Strip (Live HR + Z1-Z5 & Cadence — single hairline divider, zero nested borders) */}
          <Pressable
            onPress={() => setBleModalVisible(true)}
            accessibilityRole="button"
            accessibilityLabel={locale === 'zh-CN' ? '管理蓝牙心率传感器' : 'Manage BLE heart rate sensor'}
            style={[
              styles.bioStrip,
              {
                borderBottomWidth: hud.dividerWidth,
                borderColor: colors.hudBorder,
              },
            ]}
          >
            <View style={styles.bioCol}>
              <View style={styles.bioLabelRow}>
                <Ionicons
                  name={liveTelemetry.liveHrBpm ? 'heart' : 'heart-outline'}
                  size={13}
                  color={
                    liveTelemetry.liveHrBpm
                      ? liveTelemetry.liveHrZone && liveTelemetry.liveHrZone.zoneNumber >= 4
                        ? hud.danger
                        : hud.good
                      : colors.hudTextSecondary
                  }
                />
                <Text style={[styles.telemetryLabel, { color: colors.hudTextSecondary }]}>
                  {locale === 'zh-CN' ? '心率' : 'HR'}
                  {liveTelemetry.liveHrIsSimulated ? ' · SIM' : ''}
                </Text>
              </View>
              <View style={styles.bioValueRow}>
                <Text
                  style={[
                    styles.bioValue,
                    { color: colors.hudTextPrimary, fontFamily: surface.numericFontFamily },
                  ]}
                  numberOfLines={1}
                >
                  {liveTelemetry.liveHrBpm && liveTelemetry.liveHrBpm > 0
                    ? `${liveTelemetry.liveHrBpm}`
                    : '--'}
                </Text>
                <Text style={[styles.bioUnit, { color: colors.hudTextSecondary }]}>bpm</Text>
                {liveTelemetry.liveHrZone ? (
                  <View
                    style={[
                      styles.bioZoneTag,
                      {
                        backgroundColor:
                          liveTelemetry.liveHrZone.zoneNumber >= 4
                            ? hud.danger
                            : liveTelemetry.liveHrZone.zoneNumber === 3
                              ? hud.warn
                              : hud.softAccentBg,
                        borderRadius: 6,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.bioZoneTagText,
                        {
                          color:
                            liveTelemetry.liveHrZone.zoneNumber >= 3
                              ? colors.hudBg
                              : hud.softAccentFg,
                        },
                      ]}
                    >
                      {liveTelemetry.liveHrZone.zone}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>

            <View
              style={[
                styles.telemetryDivider,
                { width: hud.dividerWidth, backgroundColor: colors.hudBorder },
              ]}
            />

            <View style={styles.bioCol}>
              <View style={styles.bioLabelRow}>
                <Ionicons name="footsteps-outline" size={13} color={colors.hudTextSecondary} />
                <Text style={[styles.telemetryLabel, { color: colors.hudTextSecondary }]}>
                  {locale === 'zh-CN' ? '步频' : 'CADENCE'}
                </Text>
              </View>
              <View style={styles.bioValueRow}>
                <Text
                  style={[
                    styles.bioValue,
                    { color: colors.hudTextPrimary, fontFamily: surface.numericFontFamily },
                  ]}
                  numberOfLines={1}
                >
                  {liveTelemetry.liveCadenceSpm && liveTelemetry.liveCadenceSpm > 0
                    ? `${liveTelemetry.liveCadenceSpm}`
                    : '--'}
                </Text>
                <Text style={[styles.bioUnit, { color: colors.hudTextSecondary }]}>spm</Text>
              </View>
            </View>
          </Pressable>

          {/* ZONE 4: Compact Voice Whisper + Slim Sim/Treadmill Pills + Balanced 3-Column Controls */}
          <View style={styles.zone4}>
            {/* Single 1-Line Compact Voice Whisper Pill (hidden when idle) */}
            {whisperText ? (
              <View
                style={[
                  styles.whisperPill,
                  {
                    backgroundColor: hud.pillBg,
                    borderRadius: hud.whisperRadius,
                    borderWidth: hud.isZine ? 1.5 : 0,
                    borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                  },
                ]}
              >
                <View style={[styles.whisperDot, { backgroundColor: cueDotColor }]} />
                <Text
                  style={[
                    styles.whisperText,
                    {
                      color: hud.isHybridDarkHud
                        ? colors.hudTextPrimary
                        : colors.hudTextSecondary,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {whisperText}
                </Text>
              </View>
            ) : null}

            {/* Sleek 1-Row 4-Button Simulator Strip (ONLY in Simulator mode) */}
            {isSimulatorMode && (
              <SimulatorControlStrip
                activePreset={simPreset}
                isStopped={simStopped}
                speedMultiplier={simSpeedMultiplier}
                simPaceSecPerKm={simPaceSecPerKm}
                unitSystem={unitSystem}
                simMode={simTrackKind}
                onSetOnPace={handleSimOnPace}
                onSetTooFast={handleSimTooFast}
                onSetTooSlow={handleSimTooSlow}
                onToggleRedLightStop={handleSimToggleStop}
                onToggleSpeed5x={handleSimToggle5x}
              />
            )}

            {/* Runner-Grade Treadmill Belt Controls — 3 equal columns aligned strictly to controlsRow & telemetryStrip */}
            {isTreadmillMode && (
              <View style={styles.treadmillRow}>
                <Pressable
                  onPress={() => {
                    void audioCoach.triggerHaptic('light');
                    handleAdjustTreadmillPace(5);
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  accessibilityLabel={locale === 'zh-CN' ? '调慢 5 秒每公里' : 'Slower by 5 seconds'}
                  style={({ pressed }) => [
                    styles.treadmillPill,
                    {
                      backgroundColor: hud.pillBg,
                      borderRadius: hud.hudButtonRadius,
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      opacity: pressed ? 0.72 : 1,
                      transform: [{ scale: pressed ? 0.98 : 1 }],
                    },
                  ]}
                >
                  <Ionicons name="remove" size={16} color={colors.hudTextPrimary} />
                  <Text style={[styles.treadmillActionText, { color: colors.hudTextPrimary }]} numberOfLines={1}>
                    {locale === 'zh-CN' ? '慢 5s' : 'Slow 5s'}
                  </Text>
                </Pressable>

                <View
                  style={[
                    styles.treadmillPillCenter,
                    {
                      backgroundColor: hud.softAccentBg,
                      borderRadius: hud.hudButtonRadius,
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.treadmillCenterPace,
                      {
                        color: hud.softAccentFg,
                        fontFamily: surface.numericFontFamily,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {formatPace(treadmillBeltPace, unitSystem)}
                  </Text>
                  <Text
                    style={[
                      styles.treadmillCenterSpeed,
                      {
                        color: colors.hudTextSecondary,
                        fontFamily: surface.numericFontFamily,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {(3600 / Math.max(120, treadmillBeltPace)).toFixed(1)} km/h
                  </Text>
                </View>

                <Pressable
                  onPress={() => {
                    void audioCoach.triggerHaptic('light');
                    handleAdjustTreadmillPace(-5);
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  accessibilityLabel={locale === 'zh-CN' ? '调快 5 秒每公里' : 'Faster by 5 seconds'}
                  style={({ pressed }) => [
                    styles.treadmillPill,
                    {
                      backgroundColor: hud.pillBg,
                      borderRadius: hud.hudButtonRadius,
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      opacity: pressed ? 0.72 : 1,
                      transform: [{ scale: pressed ? 0.98 : 1 }],
                    },
                  ]}
                >
                  <Ionicons name="add" size={16} color={colors.hudTextPrimary} />
                  <Text style={[styles.treadmillActionText, { color: colors.hudTextPrimary }]} numberOfLines={1}>
                    {locale === 'zh-CN' ? '快 5s' : 'Fast 5s'}
                  </Text>
                </Pressable>
              </View>
            )}

            {/* 3 Equal-Column Controls (64px height, 10px radius, uniform 18px icons & 8px gap per interface-craft-25) */}
            {showFinishConfirm ? (
              <View style={styles.controlsRow}>
                <Pressable
                  onPress={() => {
                    void audioCoach.triggerHaptic('light');
                    setShowFinishConfirm(false);
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.controlBtn,
                    {
                      backgroundColor: hud.pillBg,
                      borderRadius: hud.hudButtonRadius,
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      opacity: pressed ? 0.75 : 1,
                      transform: [{ scale: pressed ? 0.98 : 1 }],
                    },
                  ]}
                >
                  <Ionicons name="arrow-back" size={18} color={colors.hudTextPrimary} />
                  <Text style={[styles.controlBtnText, { color: colors.hudTextPrimary }]} numberOfLines={1}>
                    {locale === 'zh-CN' ? '继续跑' : 'Keep'}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => {
                    void audioCoach.triggerHaptic('warning');
                    handleDiscardActiveRun();
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.controlBtn,
                    {
                      backgroundColor: hud.pillBg,
                      borderRadius: hud.hudButtonRadius,
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      opacity: pressed ? 0.75 : 1,
                      transform: [{ scale: pressed ? 0.98 : 1 }],
                    },
                  ]}
                >
                  <Ionicons name="trash-outline" size={18} color={hud.danger} />
                  <Text style={[styles.controlBtnText, { color: hud.danger }]} numberOfLines={1}>
                    {t('run.discard')}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => {
                    void audioCoach.triggerHaptic('medium');
                    finalizeRun();
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.controlBtn,
                    {
                      backgroundColor: colors.hudAccent,
                      borderRadius: hud.hudButtonRadius,
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      opacity: pressed ? 0.85 : 1,
                      transform: [{ scale: pressed ? 0.98 : 1 }],
                    },
                  ]}
                >
                  <Ionicons name="checkmark" size={18} color={colors.hudAccentFg} />
                  <Text style={[styles.controlBtnPrimaryText, { color: colors.hudAccentFg }]} numberOfLines={1}>
                    {locale === 'zh-CN' ? '确认' : 'Save'}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View style={styles.controlsRow}>
                <Pressable
                  onPress={() => {
                    void audioCoach.triggerHaptic('medium');
                    handlePressLap();
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.controlBtn,
                    {
                      backgroundColor: hud.pillBg,
                      borderRadius: hud.hudButtonRadius,
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      opacity: pressed ? 0.75 : 1,
                      transform: [{ scale: pressed ? 0.98 : 1 }],
                    },
                  ]}
                >
                  <Ionicons name="flag-outline" size={18} color={colors.hudTextPrimary} />
                  <Text style={[styles.controlBtnText, { color: colors.hudTextPrimary }]} numberOfLines={1}>
                    {locale === 'zh-CN' ? '记圈' : 'Lap'}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => {
                    void audioCoach.triggerHaptic('medium');
                    handleTogglePause();
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.controlBtn,
                    {
                      backgroundColor: colors.hudAccent,
                      borderRadius: hud.hudButtonRadius,
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      opacity: pressed ? 0.85 : 1,
                      transform: [{ scale: pressed ? 0.98 : 1 }],
                    },
                  ]}
                >
                  <Ionicons
                    name={isManualPaused ? 'play' : 'pause'}
                    size={18}
                    color={colors.hudAccentFg}
                  />
                  <Text style={[styles.controlBtnPrimaryText, { color: colors.hudAccentFg }]} numberOfLines={1}>
                    {isManualPaused
                      ? locale === 'zh-CN'
                        ? '继续'
                        : 'Resume'
                      : locale === 'zh-CN'
                        ? '暂停'
                        : 'Pause'}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => {
                    void audioCoach.triggerHaptic('warning');
                    setShowFinishConfirm(true);
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.controlBtn,
                    {
                      backgroundColor: hud.pillBg,
                      borderRadius: hud.hudButtonRadius,
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      opacity: pressed ? 0.75 : 1,
                      transform: [{ scale: pressed ? 0.98 : 1 }],
                    },
                  ]}
                >
                  <Ionicons name="stop-circle-outline" size={18} color={hud.danger} />
                  <Text style={[styles.controlBtnText, { color: hud.danger }]} numberOfLines={1}>
                    {locale === 'zh-CN' ? '结束' : 'Finish'}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        </ScrollView>

        {/* Post-Run Summary & PR Celebration Modal */}
        <PostRunSummaryModal
          visible={completedDraft !== null}
          draft={completedDraft}
          onSavedAndDone={handlePostRunDone}
          onSavedAndViewStats={handlePostRunViewStats}
          onDiscard={handlePostRunDiscard}
        />
        {renderBleModal()}
      </View>
    );
  }

  // ============================================================================
  // RENDER: PRE-RUN LAUNCH VIEW (Minimal Editorial Density matching HTML Preview)
  // ============================================================================
  const previewSteps = expandedWorkout?.steps ?? [];
  const selectedShoe = activeShoes.find((s) => s.id === selectedShoeId) ?? activeShoes[0];
  const selectedShoeTotalM = selectedShoe
    ? selectedShoe.initialDistanceMeters + selectedShoe.loggedDistanceMeters
    : 0;
  const selectedShoePct = selectedShoe
    ? Math.min(100, Math.round((selectedShoeTotalM / Math.max(1, selectedShoe.maxDistanceMeters)) * 100))
    : 0;

  const segContainerRadius = isZine || isChrono ? 8 : 10;
  const segItemRadius = Math.max(4, segContainerRadius - 4);
  const ctaRadius = isZine || isChrono ? 6 : 10;
  const accentSoftFg = isZine ? colors.textPrimary : colors.accent;
  const activeSegmentBg = colors.mode === 'dark' ? colors.surface : colors.surfaceElevated;

  return (
    <View style={[styles.preRunRoot, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={styles.preRunScroll}
        showsVerticalScrollIndicator={false}
      >
        {/* 1. Compact Header */}
        <View style={styles.preRunHeader}>
          <View style={styles.preRunHeaderLeft}>
            <Text style={[styles.eyebrowText, { color: colors.textSecondary }]}>
              {locale === 'zh-CN' ? '实时带跑' : 'LIVE RUN'} · VDOT {profile.fitnessVdot.toFixed(1)}
            </Text>
            <Text
              style={[
                styles.headerTitle,
                {
                  color: colors.textPrimary,
                  fontFamily: surface.displayFontFamily,
                },
              ]}
              numberOfLines={1}
            >
              {expandedWorkout ? expandedWorkout.title : t('run.freeRun')}
            </Text>
          </View>

          {activeWorkout ? (
            <Pressable
              onPress={() => {
                onClearSelectedWorkout();
                setLocalWorkout(null);
                setUseFreeRun(true);
              }}
              style={({ pressed }) => [
                styles.headerPillBtn,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: ctaRadius,
                  borderWidth: isZine ? 1.5 : 0,
                  borderColor: isZine ? colors.border : 'transparent',
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Text style={[styles.headerPillText, { color: colors.textPrimary }]}>
                {t('run.freeRun')}
              </Text>
            </Pressable>
          ) : todayWorkout ? (
            <Pressable
              onPress={() => {
                setUseFreeRun(false);
                setLocalWorkout(todayWorkout);
                setPreviewVariant(todayWorkout.activeVariant ?? 'A');
              }}
              style={({ pressed }) => [
                styles.headerPillBtn,
                {
                  backgroundColor: colors.accentSoft,
                  borderRadius: ctaRadius,
                  borderWidth: isZine ? 1.5 : 0,
                  borderColor: isZine ? colors.border : 'transparent',
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Text style={[styles.headerPillText, { color: accentSoftFg }]}>
                {todayIsExact
                  ? locale === 'zh-CN'
                    ? '今日课表'
                    : "Today's Plan"
                  : locale === 'zh-CN'
                    ? '下次课表'
                    : 'Next Plan'}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {/* Crash-Recovery Banner if a previous run was interrupted before saving */}
        {pendingCheckpoint ? (
          <View style={[surface.cardStyle, styles.recoveryCard]}>
            <View style={styles.recoveryHeaderRow}>
              <Ionicons name="shield-checkmark-outline" size={18} color={colors.accent} />
              <Text style={[styles.recoveryTitle, { color: colors.textPrimary }]}>
                {locale === 'zh-CN' ? '发现上次未保存的跑步记录' : 'Unfinished Run Recovered'}
              </Text>
            </View>
            <Text style={[styles.recoveryMeta, { color: colors.textSecondary }]}>
              {pendingCheckpoint.workoutTitle} ·{' '}
              {formatDistance(pendingCheckpoint.distanceMeters, unitSystem, 2)} ·{' '}
              {formatDuration(pendingCheckpoint.movingSec)}
            </Text>
            <View style={styles.recoveryBtnRow}>
              <Pressable
                onPress={handleDiscardCheckpoint}
                style={({ pressed }) => [
                  styles.recoveryBtn,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderRadius: ctaRadius,
                    opacity: pressed ? 0.72 : 1,
                  },
                ]}
              >
                <Text style={[styles.recoveryBtnText, { color: colors.textSecondary }]}>
                  {locale === 'zh-CN' ? '丢弃' : 'Discard'}
                </Text>
              </Pressable>
              <Pressable
                onPress={handleRecoverCheckpoint}
                style={({ pressed }) => [
                  styles.recoveryBtn,
                  {
                    backgroundColor: colors.accent,
                    borderRadius: ctaRadius,
                    opacity: pressed ? 0.84 : 1,
                  },
                ]}
              >
                <Text style={[styles.recoveryBtnText, { color: colors.accentText }]}>
                  {locale === 'zh-CN' ? '恢复并保存' : 'Recover & Save'}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* 2. Sleek Compact Workout Card + A | B Toggle */}
        {activeWorkout && expandedWorkout ? (
          <View
            style={[
              surface.cardStyle,
              styles.workoutCard,
              isAlpine && { borderLeftWidth: 3, borderLeftColor: colors.accent },
            ]}
          >
            <View style={styles.workoutTopRow}>
              <View style={styles.workoutMetaCluster}>
                <Text style={[styles.workoutEyebrow, { color: colors.accent }]}>
                  {(todayIsExact && activeWorkout.id === todayWorkout?.id
                    ? locale === 'zh-CN'
                      ? '今日重点'
                      : 'TODAY'
                    : locale === 'zh-CN'
                      ? '结构化课表'
                      : 'WORKOUT')}{' '}
                  · {t(`workoutType.${activeWorkout.type}`).toUpperCase()}
                </Text>
                <Text style={[styles.workoutTss, { color: colors.textMuted }]}>
                  TSS {expandedWorkout.estimatedTss}
                </Text>
              </View>

              <View style={styles.workoutTopActions}>
                {activeWorkout.alternative && (
                  <View
                    style={[
                      styles.abToggleWrap,
                      {
                        backgroundColor: colors.surfaceMuted,
                        borderRadius: isZine || isChrono ? 6 : 10,
                        borderWidth: isZine ? 1.5 : 0,
                        borderColor: isZine ? colors.border : 'transparent',
                      },
                    ]}
                  >
                    {(['A', 'B'] as const).map((v) => {
                      const active = effectiveVariant === v;
                      return (
                        <Pressable
                          key={v}
                          onPress={() => {
                            setPreviewVariant(v);
                            if (activePlan) {
                              void toggleWorkoutVariant(activePlan.id, activeWorkout.id, v);
                            }
                          }}
                          style={[
                            styles.abBtn,
                            {
                              borderRadius: isZine || isChrono ? 4 : 8,
                              backgroundColor: active
                                ? v === 'B'
                                  ? colors.accent
                                  : activeSegmentBg
                                : 'transparent',
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.abBtnText,
                              {
                                color: active
                                  ? v === 'B'
                                    ? colors.accentText
                                    : colors.textPrimary
                                  : colors.textSecondary,
                              },
                            ]}
                          >
                            {v}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                )}

                <Pressable
                  onPress={() => setShowStepsPreview((prev) => !prev)}
                  style={[
                    styles.stepsTogglePill,
                    { backgroundColor: colors.surfaceMuted },
                  ]}
                >
                  <Text style={[styles.stepsToggleText, { color: colors.textSecondary }]}>
                    {showStepsPreview
                      ? locale === 'zh-CN'
                        ? '收起'
                        : 'Hide'
                      : locale === 'zh-CN'
                        ? `${previewSteps.length}步`
                        : `${previewSteps.length} steps`}
                  </Text>
                </Pressable>
              </View>
            </View>

            <Text
              style={[
                styles.workoutTitle,
                {
                  color: colors.textPrimary,
                  fontFamily: surface.displayFontFamily,
                },
              ]}
              numberOfLines={1}
            >
              {expandedWorkout.title}
            </Text>

            <Text
              style={[
                styles.workoutSummaryLine,
                {
                  color: colors.textSecondary,
                  fontFamily: surface.numericFontFamily,
                },
              ]}
              numberOfLines={1}
            >
              {formatDistance(expandedWorkout.totalEstimatedDistanceMeters, unitSystem, 1)} · ~
              {formatDuration(expandedWorkout.totalEstimatedDurationSec)}
              {previewSteps.find((st) => st.resolvedPaceRangeSecPerKm)?.resolvedPaceRangeSecPerKm
                ? ` · ${formatPaceRange(
                    previewSteps.find((st) => st.resolvedPaceRangeSecPerKm)!
                      .resolvedPaceRangeSecPerKm!,
                    unitSystem,
                  )}`
                : ''}
            </Text>

            {/* Slim Interval Intensity Bar (matches ui_styles_showcase.html) */}
            {previewSteps.length > 0 && (
              <Pressable
                onPress={() => setShowStepsPreview((prev) => !prev)}
                style={styles.intervalBarRow}
              >
                {previewSteps.map((step) => {
                  const zone = step.target?.paceZone;
                  const isHard = zone === 'T' || zone === 'I' || zone === 'R' || zone === 'M';
                  const flexWeight =
                    step.duration.kind === 'distance'
                      ? Math.max(0.5, Math.min(2.5, step.duration.meters / 1000))
                      : step.duration.kind === 'time'
                        ? Math.max(0.5, Math.min(2.5, step.duration.seconds / 300))
                        : 1;
                  return (
                    <View
                      key={step.index}
                      style={[
                        styles.intervalBarSeg,
                        {
                          flex: flexWeight,
                          height: getStepBarHeight(zone),
                          backgroundColor: isHard ? colors.accent : colors.surfaceMuted,
                        },
                      ]}
                    />
                  );
                })}
              </Pressable>
            )}

            {/* Collapsible Expanded Steps List */}
            {showStepsPreview && previewSteps.length > 0 && (
              <View
                style={[
                  styles.stepsList,
                  {
                    borderTopWidth: dividerWidth,
                    borderTopColor: subtleLineColor,
                  },
                ]}
              >
                {previewSteps.map((step) => {
                  const zToken = colors.paceZones[step.target?.paceZone ?? 'FREE'];
                  return (
                    <View key={step.index} style={styles.stepItemRow}>
                      <View style={[styles.stepDot, { backgroundColor: zToken.solid }]} />
                      <Text
                        style={[styles.stepItemLabel, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {step.index + 1}. {step.label}
                        {step.repeatContext
                          ? ` (${step.repeatContext.iteration}/${step.repeatContext.totalRepeats})`
                          : ''}
                      </Text>
                      <Text
                        style={[
                          styles.stepItemMeta,
                          {
                            color: colors.textSecondary,
                            fontFamily: surface.numericFontFamily,
                          },
                        ]}
                        numberOfLines={1}
                      >
                        {formatStepDurationLabel(step, unitSystem, t('plan.lapButton'))}
                        {step.resolvedPaceRangeSecPerKm
                          ? ` · ${formatPaceRange(step.resolvedPaceRangeSecPerKm, unitSystem, false)}`
                          : ''}
                      </Text>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        ) : (
          <View style={[surface.cardStyle, styles.workoutCard, styles.freeBuilderCard]}>
            <View style={styles.workoutTopRow}>
              <Text style={[styles.workoutEyebrow, { color: colors.accent }]}>
                {locale === 'zh-CN' ? '自由跑目标' : 'FREE RUN GOAL'}
              </Text>
              <Text style={[styles.workoutTss, { color: colors.textMuted }]}>
                {customFreeRunConfig.steps.length > 0
                  ? customFreeRunConfig.steps[0]?.resolvedPaceRangeSecPerKm
                    ? formatPaceRange(
                        customFreeRunConfig.steps[0].resolvedPaceRangeSecPerKm,
                        unitSystem,
                      )
                    : locale === 'zh-CN'
                      ? '已设目标'
                      : 'Goal set'
                  : 'GAP + PR'}
              </Text>
            </View>

            {/* Goal Type: 不限 | 定距离 | 定时间 */}
            <View
              style={[
                styles.freeSegTrack,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: isZine || isChrono ? 6 : 10,
                },
              ]}
            >
              {(
                [
                  { id: 'open' as const, label: locale === 'zh-CN' ? '不限' : 'Open' },
                  { id: 'distance' as const, label: locale === 'zh-CN' ? '定距离' : 'Distance' },
                  { id: 'time' as const, label: locale === 'zh-CN' ? '定时间' : 'Time' },
                ]
              ).map((opt) => {
                const active = freeGoalKind === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => setFreeGoalKind(opt.id)}
                    style={[
                      styles.freeSegItem,
                      {
                        borderRadius: isZine || isChrono ? 4 : 7,
                        backgroundColor: active ? activeSegmentBg : 'transparent',
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.freeSegText,
                        {
                          color: active ? colors.textPrimary : colors.textSecondary,
                          fontWeight: active ? '600' : '500',
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {freeGoalKind === 'distance' ? (
              <View style={styles.freeInputRow}>
                <Text style={[styles.freeFieldLabel, { color: colors.textSecondary }]}>
                  {unitSystem === 'imperial'
                    ? locale === 'zh-CN'
                      ? '目标里程 (mi)'
                      : 'Target (mi)'
                    : locale === 'zh-CN'
                      ? '目标距离 (km)'
                      : 'Target (km)'}
                </Text>
                <TextInput
                  value={freeGoalDistText}
                  onChangeText={setFreeGoalDistText}
                  keyboardType="decimal-pad"
                  placeholder="5"
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.freeInput,
                    {
                      backgroundColor: colors.surfaceMuted,
                      color: colors.textPrimary,
                      borderRadius: isZine || isChrono ? 6 : 10,
                      fontFamily: surface.numericFontFamily,
                    },
                  ]}
                />
              </View>
            ) : freeGoalKind === 'time' ? (
              <View style={styles.freeInputRow}>
                <Text style={[styles.freeFieldLabel, { color: colors.textSecondary }]}>
                  {locale === 'zh-CN' ? '目标时长 (分钟)' : 'Target (min)'}
                </Text>
                <TextInput
                  value={freeGoalMinText}
                  onChangeText={setFreeGoalMinText}
                  keyboardType="number-pad"
                  placeholder="30"
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.freeInput,
                    {
                      backgroundColor: colors.surfaceMuted,
                      color: colors.textPrimary,
                      borderRadius: isZine || isChrono ? 6 : 10,
                      fontFamily: surface.numericFontFamily,
                    },
                  ]}
                />
              </View>
            ) : null}

            {/* Pace Mode: 不限 | 配速区间 | 自定义 */}
            <View
              style={[
                styles.freeSegTrack,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: isZine || isChrono ? 6 : 10,
                },
              ]}
            >
              {(
                [
                  { id: 'none' as const, label: locale === 'zh-CN' ? '不限配速' : 'Any Pace' },
                  { id: 'zone' as const, label: locale === 'zh-CN' ? '配速区间' : 'Zone' },
                  { id: 'custom' as const, label: locale === 'zh-CN' ? '自定义' : 'Custom' },
                ]
              ).map((opt) => {
                const active = freePaceMode === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => setFreePaceMode(opt.id)}
                    style={[
                      styles.freeSegItem,
                      {
                        borderRadius: isZine || isChrono ? 4 : 7,
                        backgroundColor: active ? activeSegmentBg : 'transparent',
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.freeSegText,
                        {
                          color: active ? colors.textPrimary : colors.textSecondary,
                          fontWeight: active ? '600' : '500',
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {freePaceMode === 'zone' ? (
              <View style={styles.freeZoneRow}>
                {(['E', 'M', 'T', 'I'] as const).map((z) => {
                  const active = freePaceZone === z;
                  const range = paceZones.zones[z];
                  return (
                    <Pressable
                      key={z}
                      onPress={() => setFreePaceZone(z)}
                      style={[
                        styles.freeZoneChip,
                        {
                          backgroundColor: active ? colors.accent : colors.surfaceMuted,
                          borderRadius: isZine || isChrono ? 6 : 8,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.freeZoneCode,
                          { color: active ? colors.accentText : colors.textPrimary },
                        ]}
                      >
                        {z}
                      </Text>
                      <Text
                        style={[
                          styles.freeZoneRange,
                          {
                            color: active ? colors.accentText : colors.textSecondary,
                            fontFamily: surface.numericFontFamily,
                          },
                        ]}
                      >
                        {formatPaceRange(range, unitSystem, false)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : freePaceMode === 'custom' ? (
              <View style={styles.freeInputRow}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.freeFieldLabel, { color: colors.textSecondary }]}>
                    {locale === 'zh-CN' ? '最快配速' : 'Fastest'}
                  </Text>
                  <TextInput
                    value={freeFastPaceText}
                    onChangeText={setFreeFastPaceText}
                    placeholder="5:20"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.freeInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: isZine || isChrono ? 6 : 10,
                        fontFamily: surface.numericFontFamily,
                      },
                    ]}
                  />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.freeFieldLabel, { color: colors.textSecondary }]}>
                    {locale === 'zh-CN' ? '最慢配速' : 'Slowest'}
                  </Text>
                  <TextInput
                    value={freeSlowPaceText}
                    onChangeText={setFreeSlowPaceText}
                    placeholder="5:45"
                    placeholderTextColor={colors.textMuted}
                    style={[
                      styles.freeInput,
                      {
                        backgroundColor: colors.surfaceMuted,
                        color: colors.textPrimary,
                        borderRadius: isZine || isChrono ? 6 : 10,
                        fontFamily: surface.numericFontFamily,
                      },
                    ]}
                  />
                </View>
              </View>
            ) : null}
          </View>
        )}

        {/* 3. Clean Segmented Mode Pill (Outdoor GPS | Simulator | Treadmill) */}
        <View style={styles.modeSection}>
          <View
            style={[
              styles.modeSegmentWrap,
              {
                backgroundColor: colors.surfaceMuted,
                borderRadius: segContainerRadius,
                borderWidth: isZine ? 1.5 : 0,
                borderColor: isZine ? colors.border : 'transparent',
              },
            ]}
          >
            {(
              [
                {
                  id: 'gps',
                  label: locale === 'zh-CN' ? '户外 GPS' : 'Outdoor GPS',
                },
                {
                  id: 'sim',
                  label: locale === 'zh-CN' ? '模拟器' : 'Simulator',
                },
                {
                  id: 'treadmill',
                  label: locale === 'zh-CN' ? '跑步机' : 'Treadmill',
                },
              ] as const
            ).map((opt) => {
              const active = modeCategory === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    setModeCategory(opt.id);
                    setGpsLaunchError(null);
                  }}
                  accessibilityRole="button"
                  style={[
                    styles.modeSegBtn,
                    {
                      borderRadius: segItemRadius,
                      backgroundColor: active ? activeSegmentBg : 'transparent',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.modeSegText,
                      {
                        color: active ? colors.textPrimary : colors.textSecondary,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {modeCategory === 'gps' && (
            <Pressable
              disabled={preRunGpsLock.state !== 'needs_permission'}
              onPress={() => {
                if (preRunGpsLock.state === 'needs_permission') {
                  void requestGpsPermissions(true).then((p) => {
                    if (p.foreground) {
                      setPreRunGpsLock((prev) => ({ ...prev, state: 'searching' }));
                    }
                  });
                }
              }}
              style={[
                styles.gpsWarmupBar,
                {
                  backgroundColor: colors.surfaceMuted,
                  borderRadius: isZine || isChrono ? 6 : 10,
                  borderWidth: isZine ? 1.5 : 0,
                  borderColor: isZine ? colors.border : 'transparent',
                },
              ]}
            >
              <View style={styles.gpsWarmupLeft}>
                <Ionicons
                  name={
                    preRunGpsLock.state === 'locked'
                      ? 'checkmark-circle'
                      : preRunGpsLock.state === 'weak'
                        ? 'radio-outline'
                        : preRunGpsLock.state === 'needs_permission'
                          ? 'location-outline'
                          : 'locate-outline'
                  }
                  size={16}
                  color={
                    preRunGpsLock.state === 'locked'
                      ? colors.success
                      : preRunGpsLock.state === 'weak'
                        ? colors.warning
                        : colors.textSecondary
                  }
                />
                <View style={styles.gpsBarsWrap}>
                  {([1, 2, 3, 4] as const).map((level) => (
                    <View
                      key={level}
                      style={[
                        styles.gpsSignalBar,
                        {
                          height: 4 + level * 3,
                          backgroundColor:
                            preRunGpsLock.signalBars >= level
                              ? preRunGpsLock.state === 'locked'
                                ? colors.success
                                : colors.warning
                              : colors.border,
                        },
                      ]}
                    />
                  ))}
                </View>
                <Text
                  style={[
                    styles.gpsWarmupText,
                    { color: colors.textPrimary, fontFamily: surface.numericFontFamily },
                  ]}
                  numberOfLines={1}
                >
                  {preRunGpsLock.state === 'locked'
                    ? locale === 'zh-CN'
                      ? `GPS 已锁定 · ${preRunGpsLock.accuracyM}m${
                          preRunGpsLock.satellitesUsed > 0
                            ? ` · ${preRunGpsLock.satellitesUsed}星`
                            : ''
                        }${preRunGpsLock.hasDualBandL5 ? ' · L5' : ''}`
                      : `GPS Locked · ${preRunGpsLock.accuracyM}m${
                          preRunGpsLock.satellitesUsed > 0
                            ? ` · ${preRunGpsLock.satellitesUsed} sat`
                            : ''
                        }${preRunGpsLock.hasDualBandL5 ? ' · L5' : ''}`
                    : preRunGpsLock.state === 'weak'
                      ? locale === 'zh-CN'
                        ? `GPS 信号一般${
                            preRunGpsLock.accuracyM !== undefined
                              ? ` · ${preRunGpsLock.accuracyM}m`
                              : ''
                          }${
                            preRunGpsLock.satellitesUsed > 0
                              ? ` · ${preRunGpsLock.satellitesUsed}星`
                              : ''
                          }`
                        : `GPS Weak${
                            preRunGpsLock.accuracyM !== undefined
                              ? ` · ${preRunGpsLock.accuracyM}m`
                              : ''
                          }`
                      : preRunGpsLock.state === 'needs_permission'
                        ? locale === 'zh-CN'
                          ? '需要定位权限'
                          : 'Grant GPS'
                        : locale === 'zh-CN'
                          ? '搜星中...'
                          : 'Locking GPS...'}
                </Text>
              </View>
            </Pressable>
          )}

          {modeCategory === 'sim' && (
            <View style={styles.simCourseRow}>
              <Pressable
                onPress={() => setSimTrackKind('simulated_outdoor')}
                style={[
                  styles.simCoursePill,
                  {
                    backgroundColor:
                      simTrackKind === 'simulated_outdoor'
                        ? colors.accentSoft
                        : colors.surfaceMuted,
                    borderRadius: isZine || isChrono ? 6 : 8,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.simCourseText,
                    {
                      color:
                        simTrackKind === 'simulated_outdoor'
                          ? accentSoftFg
                          : colors.textSecondary,
                    },
                  ]}
                >
                  {locale === 'zh-CN' ? '起伏坡道 · 测 GAP' : 'Rolling Hills · GAP'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setSimTrackKind('simulated_track')}
                style={[
                  styles.simCoursePill,
                  {
                    backgroundColor:
                      simTrackKind === 'simulated_track'
                        ? colors.accentSoft
                        : colors.surfaceMuted,
                    borderRadius: isZine || isChrono ? 6 : 8,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.simCourseText,
                    {
                      color:
                        simTrackKind === 'simulated_track'
                          ? accentSoftFg
                          : colors.textSecondary,
                    },
                  ]}
                >
                  {locale === 'zh-CN' ? '400m 标准操场' : '400m Track Oval'}
                </Text>
              </Pressable>
            </View>
          )}
        </View>

        {/* Compact BLE Sensor Quick-Status Pill */}
        {(() => {
          const isBleConnected = bleConnState.status === 'connected';
          const isBleConnecting =
            bleConnState.status === 'connecting' || bleConnState.status === 'reconnecting';
          const bleZone =
            isBleConnected && bleSnap.hrBpm && bleSnap.hrBpm > 0
              ? computeHrZoneForBpm(bleSnap.hrBpm, profile.maxHr, profile.restingHr)
              : null;
          const pillLabel = isBleConnected
            ? bleSnap.hrBpm && bleSnap.hrBpm > 0
              ? `${bleSnap.hrBpm} bpm${bleZone ? ` · ${bleZone.zone}` : ''}`
              : locale === 'zh-CN'
                ? `${bleConnState.deviceName || '已连接心率设备'}`
                : bleConnState.deviceName || 'BLE Connected'
            : isBleConnecting
              ? locale === 'zh-CN'
                ? '正在连接心率广播…'
                : 'Connecting HR sensor…'
              : isBleSensorsNativeSupported()
                ? savedBleSensor
                  ? locale === 'zh-CN'
                    ? `连接心率广播 · ${savedBleSensor.name}`
                    : `Connect HR · ${savedBleSensor.name}`
                  : locale === 'zh-CN'
                    ? '连接心率广播'
                    : 'Connect HR Broadcast'
                : isSimulatorMode
                  ? locale === 'zh-CN'
                    ? '模拟器将生成实时心率 / 步频'
                    : 'Simulator includes live HR / cadence'
                  : locale === 'zh-CN'
                    ? '蓝牙心率直连 (仅 Android APK)'
                    : 'BLE HR Broadcast (Android APK)';
          return (
            <Pressable
              onPress={() => setBleModalVisible(true)}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.bleQuickPill,
                {
                  backgroundColor: isBleConnected ? colors.accentSoft : colors.surfaceMuted,
                  borderRadius: isZine || isChrono ? 6 : 10,
                  borderWidth: isZine ? 1.5 : 0,
                  borderColor: isZine ? colors.border : 'transparent',
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <View style={styles.bleQuickPillLeft}>
                <Ionicons
                  name={isBleConnected ? 'heart' : isBleConnecting ? 'sync' : 'bluetooth-outline'}
                  size={15}
                  color={
                    isBleConnected
                      ? accentSoftFg
                      : isBleConnecting
                        ? colors.accent
                        : colors.textSecondary
                  }
                />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.bleQuickPillText,
                    {
                      color: isBleConnected ? accentSoftFg : colors.textPrimary,
                      fontFamily: surface.numericFontFamily,
                    },
                  ]}
                >
                  {pillLabel}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
            </Pressable>
          );
        })()}

        {/* 4. Clean Minimal Hairline-Divided Toggles & Shoe Card */}
        <View style={[surface.cardStyle, styles.togglesCard]}>
          {modeCategory === 'gps' ? (
            <View
              style={{
                paddingVertical: 12,
                paddingHorizontal: 14,
                gap: 8,
                borderBottomWidth: dividerWidth,
                borderBottomColor: subtleLineColor,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={[styles.settingLabel, { color: colors.textPrimary }]}>
                  {locale === 'zh-CN' ? '手机携带位置' : 'Carry Mode'}
                </Text>
                {(coachingSettings.carryMode ?? 'auto') === 'auto' &&
                latestFusionFrameRef.current?.carryModeHint &&
                latestFusionFrameRef.current.carryModeHint !== 'unknown' ? (
                  <Text style={{ fontSize: 11, color: colors.textMuted, fontWeight: '600' }}>
                    {resolveEffectiveCarryMode('auto', latestFusionFrameRef.current.carryModeHint) ===
                    'pelvis_pocket'
                      ? locale === 'zh-CN'
                        ? '已识别：腰袋'
                        : 'Detected: Waist'
                      : locale === 'zh-CN'
                        ? '已识别：手持/臂包'
                        : 'Detected: Hand/Arm'}
                  </Text>
                ) : null}
              </View>
              <View
                style={{
                  flexDirection: 'row',
                  padding: 4,
                  gap: 4,
                  borderRadius: isZine || isChrono ? 8 : 10,
                  backgroundColor: colors.surfaceMuted,
                }}
              >
                {(
                  [
                    { id: 'auto' as CarryModePreference, label: locale === 'zh-CN' ? '自动' : 'Auto' },
                    {
                      id: 'rear_pocket' as CarryModePreference,
                      label: locale === 'zh-CN' ? '后腰袋' : 'Waist',
                    },
                    { id: 'armband' as CarryModePreference, label: locale === 'zh-CN' ? '臂包' : 'Arm' },
                    {
                      id: 'handheld' as CarryModePreference,
                      label: locale === 'zh-CN' ? '手持' : 'Hand',
                    },
                  ] as const
                ).map((opt) => {
                  const active = (coachingSettings.carryMode ?? 'auto') === opt.id;
                  return (
                    <Pressable
                      key={opt.id}
                      onPress={() => updateCoachingSettings({ carryMode: opt.id })}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={{
                        flex: 1,
                        height: 36,
                        borderRadius: isZine || isChrono ? 4 : 6,
                        backgroundColor: active ? colors.accent : 'transparent',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{
                          fontSize: 12,
                          lineHeight: 16,
                          fontWeight: active ? '700' : '500',
                          color: active ? colors.accentText : colors.textPrimary,
                        }}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}
          <Pressable
            onPress={() => updateCoachingSettings({ autoPause: !coachingSettings.autoPause })}
            accessibilityRole="switch"
            accessibilityState={{ checked: coachingSettings.autoPause }}
            style={styles.settingRow}
          >
            <Text style={[styles.settingLabel, { color: colors.textPrimary }]}>
              {locale === 'zh-CN' ? '红绿灯自动暂停' : 'Auto-Pause'}
            </Text>
            <ToggleSwitch interactive={false} value={coachingSettings.autoPause} />
          </Pressable>

          <Pressable
            onPress={() =>
              updateCoachingSettings({ useGapAlerts: !coachingSettings.useGapAlerts })
            }
            accessibilityRole="switch"
            accessibilityState={{ checked: coachingSettings.useGapAlerts }}
            style={[
              styles.settingRow,
              { borderTopWidth: dividerWidth, borderTopColor: subtleLineColor },
            ]}
          >
            <Text style={[styles.settingLabel, { color: colors.textPrimary }]}>
              {locale === 'zh-CN' ? '坡道 GAP 配速提醒' : 'GAP-Aware Alerts'}
            </Text>
            <ToggleSwitch interactive={false} value={coachingSettings.useGapAlerts} />
          </Pressable>

          <Pressable
            onPress={() =>
              updateCoachingSettings({ voiceEnabled: !coachingSettings.voiceEnabled })
            }
            accessibilityRole="switch"
            accessibilityState={{ checked: coachingSettings.voiceEnabled }}
            style={[
              styles.settingRow,
              { borderTopWidth: dividerWidth, borderTopColor: subtleLineColor },
            ]}
          >
            <Text style={[styles.settingLabel, { color: colors.textPrimary }]}>
              {locale === 'zh-CN' ? '双语语音教练' : 'Voice Coaching'}
            </Text>
            <ToggleSwitch interactive={false} value={coachingSettings.voiceEnabled} />
          </Pressable>

          <Pressable
            onPress={() =>
              updateCoachingSettings({ keepScreenOn: !coachingSettings.keepScreenOn })
            }
            accessibilityRole="switch"
            accessibilityState={{ checked: Boolean(coachingSettings.keepScreenOn) }}
            style={[
              styles.settingRow,
              { borderTopWidth: dividerWidth, borderTopColor: subtleLineColor },
            ]}
          >
            <Text style={[styles.settingLabel, { color: colors.textPrimary }]}>
              {locale === 'zh-CN' ? '跑步中屏幕常亮' : 'Keep Screen On'}
            </Text>
            <ToggleSwitch interactive={false} value={Boolean(coachingSettings.keepScreenOn)} />
          </Pressable>

          {Platform.OS === 'android' ? (
            <Pressable
              onPress={() => void handleConfigureBackgroundProtection()}
              accessibilityRole="button"
              style={[
                styles.settingRow,
                { borderTopWidth: dividerWidth, borderTopColor: subtleLineColor },
              ]}
            >
              <Text style={[styles.settingLabel, { color: colors.textPrimary }]}>
                {locale === 'zh-CN' ? '锁屏后台 GPS 保活' : 'Locked-Screen GPS'}
              </Text>
              <Text
                style={[
                  styles.settingValue,
                  {
                    color: bgReadiness?.batteryOptimizationIgnored
                      ? colors.success
                      : colors.warning,
                  },
                ]}
              >
                {bgReadiness?.batteryOptimizationIgnored
                  ? locale === 'zh-CN'
                    ? '已放行无限制'
                    : 'Unrestricted'
                  : locale === 'zh-CN'
                    ? '设为无限制 ›'
                    : 'Allow Background ›'}
              </Text>
            </Pressable>
          ) : null}

          {activeShoes.length > 0 && selectedShoe && (
            <View
              style={[
                styles.shoeRowContainer,
                { borderTopWidth: dividerWidth, borderTopColor: subtleLineColor },
              ]}
            >
              <Pressable
                onPress={() => setShowShoePicker((prev) => !prev)}
                style={styles.settingRow}
              >
                <Text style={[styles.settingLabel, { color: colors.textPrimary }]}>
                  {t('run.selectShoe')}
                </Text>
                <View style={styles.shoeValueRight}>
                  <Text
                    style={[
                      styles.settingValue,
                      {
                        color: selectedShoePct >= 85 ? colors.amber : colors.textSecondary,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {selectedShoe.name} · {selectedShoePct}%
                  </Text>
                  <Ionicons
                    name={showShoePicker ? 'chevron-up' : 'chevron-down'}
                    size={14}
                    color={colors.textMuted}
                  />
                </View>
              </Pressable>

              {showShoePicker && (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.shoeChipsRow}
                >
                  {activeShoes.map((shoe) => {
                    const isSelected = selectedShoe.id === shoe.id;
                    const usedM = shoe.initialDistanceMeters + shoe.loggedDistanceMeters;
                    const pct = Math.min(
                      100,
                      Math.round((usedM / Math.max(1, shoe.maxDistanceMeters)) * 100),
                    );
                    return (
                      <Pressable
                        key={shoe.id}
                        onPress={() => {
                          setSelectedShoeId(shoe.id);
                          setShowShoePicker(false);
                        }}
                        style={[
                          styles.shoeChip,
                          {
                            backgroundColor: isSelected ? colors.accent : colors.surfaceMuted,
                            borderRadius: isZine || isChrono ? 6 : 10,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.shoeChipText,
                            {
                              color: isSelected ? colors.accentText : colors.textPrimary,
                            },
                          ]}
                          numberOfLines={1}
                        >
                          {shoe.name} ({pct}%)
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}
            </View>
          )}
        </View>

        {/* GPS Launch Error Banner (if any) */}
        {gpsLaunchError && (
          <View
            style={[
              styles.errorBanner,
              {
                backgroundColor: colors.dangerSoft,
                borderRadius: ctaRadius,
              },
            ]}
          >
            <Text style={[styles.errorText, { color: colors.danger }]}>{gpsLaunchError}</Text>
            <Pressable
              onPress={() => {
                setGpsLaunchError(null);
                setModeCategory('sim');
              }}
              style={[
                styles.errorActionBtn,
                { backgroundColor: colors.surface, borderRadius: segItemRadius },
              ]}
            >
              <Text style={[styles.errorActionText, { color: colors.accent }]}>
                {locale === 'zh-CN' ? '切至模拟器' : 'Use Simulator'}
              </Text>
            </Pressable>
          </View>
        )}

        {/* 5. Bold Full-Width START RUN CTA (56px height, 10px radius, restrained elevation per interface-craft-25) */}
        <Pressable
          onPress={() => void handleStartRun()}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.startCta,
            isZine ? shadows.card : null,
            {
              backgroundColor: pressed ? colors.accentPressed : colors.accent,
              borderRadius: ctaRadius,
              borderWidth: isZine ? 2 : 0,
              borderColor: isZine ? colors.border : 'transparent',
            },
          ]}
        >
          <Ionicons name="play" size={18} color={colors.accentText} />
          <Text style={[styles.startCtaText, { color: colors.accentText }]}>
            {t('run.start').toUpperCase()}
          </Text>
        </Pressable>
      </ScrollView>

      {/* Post-Run Summary Modal */}
      <PostRunSummaryModal
        visible={completedDraft !== null}
        draft={completedDraft}
        onSavedAndDone={handlePostRunDone}
        onSavedAndViewStats={handlePostRunViewStats}
        onDiscard={handlePostRunDiscard}
      />
      {renderBleModal()}
    </View>
  );
}

const styles = StyleSheet.create({
  // ================= LIVE RUN HUD (Exact 4-Zone Vertical Composition) =================
  hudRoot: {
    flex: 1,
  },
  hudContent: {
    flexGrow: 1,
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
    gap: 12,
  },
  telemetryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 16,
  },
  telemetryCol: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  telemetryLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  telemetryVal: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginTop: 4,
  },
  telemetryDivider: {
    alignSelf: 'stretch',
    marginVertical: 4,
  },
  bioStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
  },
  bioCol: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
  },
  bioLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  bioValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    gap: 4,
  },
  bioValue: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  bioUnit: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
  },
  bioZoneTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginLeft: 2,
  },
  bioZoneTagText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
  },
  bleQuickPill: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  bleQuickPillLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  bleQuickPillText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flex: 1,
  },
  bleModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  bleModalSheet: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 32,
    gap: 12,
  },
  bleModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  bleModalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  bleModalTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
  },
  bleModalCloseBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bleModalHint: {
    fontSize: 12,
    lineHeight: 17,
  },
  bleModalActions: {
    flexDirection: 'row',
    gap: 8,
  },
  blePrimaryBtn: {
    flex: 1,
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
  },
  blePrimaryBtnText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '600',
  },
  bleSecondaryBtn: {
    height: 44,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bleSecondaryBtnText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '600',
  },
  bleWebNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
  },
  bleWebNoticeText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
  },
  bleErrorText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  bleDeviceList: {
    overflow: 'hidden',
  },
  bleDeviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 12,
  },
  bleDeviceName: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: '600',
  },
  bleDeviceMeta: {
    fontSize: 11,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
  bleDeviceAction: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  bleScanStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
  },
  zone4: {
    gap: 12,
  },
  whisperPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 40,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  whisperDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  whisperText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    flex: 1,
  },
  treadmillRow: {
    flexDirection: 'row',
    gap: 8,
  },
  treadmillPill: {
    flex: 1,
    height: 56,
    flexDirection: 'row',
    gap: 4,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  treadmillPillCenter: {
    flex: 1,
    height: 56,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  treadmillActionText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  treadmillCenterPace: {
    fontSize: 15,
    lineHeight: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  treadmillCenterSpeed: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  controlsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  controlBtn: {
    flex: 1,
    height: 64,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controlBtnText: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '600',
  },
  controlBtnPrimaryText: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
  },

  // ================= PRE-RUN LAUNCH VIEW =================
  preRunRoot: {
    flex: 1,
  },
  preRunScroll: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 24,
    gap: 14,
  },
  preRunHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  preRunHeaderLeft: {
    flex: 1,
    gap: 2,
  },
  eyebrowText: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 1.0,
    textTransform: 'uppercase',
  },
  headerTitle: {
    fontSize: 20,
    lineHeight: 25,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  headerPillBtn: {
    height: 36,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  headerPillText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '600',
  },
  workoutCard: {
    padding: 16,
    gap: 8,
  },
  recoveryCard: {
    padding: 16,
    gap: 12,
  },
  recoveryHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  recoveryTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
  },
  recoveryMeta: {
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  recoveryBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  recoveryBtn: {
    flex: 1,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  recoveryBtnText: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '600',
  },
  workoutTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  workoutMetaCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  workoutEyebrow: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  workoutTss: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  workoutTopActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  abToggleWrap: {
    flexDirection: 'row',
    padding: 2,
  },
  abBtn: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  abBtnText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  stepsTogglePill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  stepsToggleText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  workoutTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
  },
  workoutSummaryLine: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  intervalBarRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    height: 16,
    marginTop: 6,
  },
  intervalBarSeg: {
    borderRadius: 2,
  },
  stepsList: {
    marginTop: 8,
    paddingTop: 10,
    gap: 7,
  },
  stepItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  stepItemLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    flex: 1,
  },
  stepItemMeta: {
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  freeRunSub: {
    fontSize: 12,
    lineHeight: 18,
  },
  modeSection: {
    gap: 8,
  },
  modeSegmentWrap: {
    flexDirection: 'row',
    padding: 4,
    gap: 4,
  },
  modeSegBtn: {
    flex: 1,
    height: 40,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeSegText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '600',
  },
  simCourseRow: {
    flexDirection: 'row',
    gap: 8,
  },
  simCoursePill: {
    flex: 1,
    paddingVertical: 6,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  simCourseText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  gpsWarmupBar: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  gpsWarmupLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  gpsBarsWrap: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    height: 16,
  },
  gpsSignalBar: {
    width: 3,
    borderRadius: 1.5,
  },
  gpsWarmupText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  gpsWarmupTag: {
    height: 24,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gpsWarmupTagText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  togglesCard: {
    overflow: 'hidden',
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  settingLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  settingValue: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  shoeRowContainer: {},
  shoeValueRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1,
  },
  shoeChipsRow: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    gap: 6,
  },
  shoeChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  shoeChipText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  errorText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
    flex: 1,
  },
  errorActionBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexShrink: 0,
  },
  errorActionText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
  },
  startCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 56,
    paddingHorizontal: 16,
  },
  startCtaText: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  freeBuilderCard: {
    gap: 10,
  },
  freeSegTrack: {
    flexDirection: 'row',
    height: 36,
    padding: 3,
    gap: 2,
  },
  freeSegItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  freeSegText: {
    fontSize: 12,
    lineHeight: 16,
  },
  freeInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  freeFieldLabel: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
  },
  freeInput: {
    flex: 1,
    height: 38,
    paddingHorizontal: 12,
    fontSize: 13,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  freeZoneRow: {
    flexDirection: 'row',
    gap: 6,
  },
  freeZoneChip: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    gap: 2,
  },
  freeZoneCode: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
  },
  freeZoneRange: {
    fontSize: 10,
    lineHeight: 13,
    fontVariant: ['tabular-nums'],
  },
});
