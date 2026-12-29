import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  calculateGapSecPerKm,
  calculatePaceZonesFromThreshold,
  calculatePaceZonesFromVdot,
  computeActivityAverageGap,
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
  resolvePlanPaceZones,
  WorkoutRunnerEngine,
  type BestEffortCandidate,
  type DistanceCategory,
  type ExpandedStep,
  type ExpandedWorkout,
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
import { useApp } from '../store/AppContext';
import { createGpsTracker, type GpsSample as TrackerGpsSample } from '../services/gpsTracker';
import { audioCoach, type AudioCueLogEntry } from '../services/audioCoach';
import { getWorkoutTypePaceZone } from '../theme/tokens';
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

interface LiveTelemetryState {
  snapshot: WorkoutRunnerSnapshot;
  smoothedPaceSecPerKm?: number;
  currentGapSecPerKm?: number;
  gradePercent: number;
  elevationGainM: number;
  elevationLossM: number;
  isAutoPaused: boolean;
  gpsAccuracyM?: number;
}

const DEFAULT_FREE_RUN_PACE_SEC_PER_KM = 300; // 5:00/km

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

function findAutoMatchedShoeId(
  shoes: readonly ShoeRecord[],
  workoutType?: WorkoutType,
): string | undefined {
  const active = shoes.filter((s) => !s.isRetired);
  if (active.length === 0) return undefined;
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
}: {
  selectedWorkout: PlannedWorkout | null;
  onClearSelectedWorkout: () => void;
  onNavigateToStats: (activityId?: string) => void;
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
  } = useApp();
  const { colors, surface, spacing, typography, shadows, skinId } = theme;
  const isZine = skinId === 'zine';
  const dividerWidth = isZine ? 1.5 : StyleSheet.hairlineWidth;

  // --- Pre-Run & Selection State ---
  const [phase, setPhase] = useState<RunScreenPhase>('pre_run');
  const [localWorkout, setLocalWorkout] = useState<PlannedWorkout | null>(selectedWorkout);
  const [previewVariant, setPreviewVariant] = useState<VariantChoice>(
    selectedWorkout?.activeVariant ?? 'A',
  );
  const [showAllPreviewSteps, setShowAllPreviewSteps] = useState(false);

  const [modeCategory, setModeCategory] = useState<ModeCategory>(
    Platform.OS === 'web' ? 'sim' : 'gps',
  );
  const [simTrackKind, setSimTrackKind] = useState<'simulated_outdoor' | 'simulated_track'>(
    'simulated_outdoor',
  );
  const [gpsLaunchError, setGpsLaunchError] = useState<string | null>(null);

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

  // Sync prop-driven selectedWorkout from PlanScreen
  useEffect(() => {
    if (selectedWorkout) {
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
  }, [selectedWorkout]);

  // Active workout: always look up fresh copy in activePlan if present so variant/status stay live
  const activeWorkout = useMemo<PlannedWorkout | null>(() => {
    const base = localWorkout;
    if (!base) return null;
    if (activePlan) {
      for (const week of activePlan.plan.weeks) {
        const found = week.workouts.find((w) => w.id === base.id);
        if (found) return found;
      }
    }
    return base;
  }, [localWorkout, activePlan]);

  // Find Today's Scheduled Workout (or nearest upcoming planned non-rest workout)
  const { todayWorkout, todayIsExact } = useMemo<{
    todayWorkout: PlannedWorkout | null;
    todayIsExact: boolean;
  }>(() => {
    if (!activePlan) return { todayWorkout: null, todayIsExact: false };
    const todayIso = getLocalIsoDate();
    const allWorkouts = activePlan.plan.weeks.flatMap((w) => w.workouts);

    const exactToday = allWorkouts.find((w) => w.date === todayIso && w.type !== 'rest');
    if (exactToday) {
      return { todayWorkout: exactToday, todayIsExact: true };
    }

    const nextPlanned = allWorkouts.find(
      (w) =>
        w.type !== 'rest' &&
        w.status !== 'completed' &&
        w.status !== 'skipped' &&
        (w.date ?? '') >= todayIso,
    );
    if (nextPlanned) {
      return { todayWorkout: nextPlanned, todayIsExact: false };
    }

    const firstNonRest = allWorkouts.find((w) => w.type !== 'rest') ?? null;
    return { todayWorkout: firstNonRest, todayIsExact: false };
  }, [activePlan]);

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

  // Shoes & Auto-Matching
  const activeShoes = useMemo(() => shoes.filter((s) => !s.isRetired), [shoes]);
  const autoMatchedShoeId = useMemo(
    () => findAutoMatchedShoeId(shoes, activeWorkout?.type),
    [shoes, activeWorkout?.type],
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

  // Simulator interactive controls state
  const [simPreset, setSimPreset] = useState<SimPacePreset>('on_pace');
  const [simStopped, setSimStopped] = useState(false);
  const [simSpeedMultiplier, setSimSpeedMultiplier] = useState<1 | 5>(1);
  const [simPaceSecPerKm, setSimPaceSecPerKm] = useState<number>(DEFAULT_FREE_RUN_PACE_SEC_PER_KM);

  // Treadmill interactive belt pace state
  const [treadmillBeltPace, setTreadmillBeltPace] = useState<number>(
    DEFAULT_FREE_RUN_PACE_SEC_PER_KM,
  );

  // Post-run summary draft
  const [completedDraft, setCompletedDraft] = useState<CompletedRunDraft | null>(null);

  // --- Mutable Engine & Sync Refs ---
  const gpsTrackerRef = useRef(createGpsTracker());
  const smootherRef = useRef<GpsPaceSmoother | null>(null);
  const runnerEngineRef = useRef<WorkoutRunnerEngine | null>(null);
  const alertPolicyRef = useRef<PaceAlertPolicy | null>(null);
  const treadmillTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const enrichedTrackPointsRef = useRef<TrackPoint[]>([]);

  // Virtual monotonic timeline refs (keeps 5x simulator mathematically faithful for pace/alerts/PRs)
  const virtualClockMsRef = useRef<number>(0);
  const lastRawSampleMsRef = useRef<number | null>(null);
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
  const activePlanIdRef = useRef<string | undefined>(activePlan?.id);
  const selectedShoeIdRef = useRef<string | undefined>(selectedShoeId);
  const prsRef = useRef<PersonalRecord[]>(prs);
  const profileRef = useRef(profile);

  useEffect(() => {
    coachingRef.current = coachingSettings;
    smootherRef.current?.setAutoPauseEnabled(coachingSettings.autoPause);
    alertPolicyRef.current?.setUseGapWhenAvailable(coachingSettings.useGapAlerts);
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

  // Subscribe to audioCoach live cue ticker
  useEffect(() => {
    return audioCoach.subscribe((entry) => {
      setLatestCue(entry);
    });
  }, []);

  // Cleanup active trackers/timers on unmount
  useEffect(() => {
    return () => {
      void gpsTrackerRef.current.stop();
      if (treadmillTimerRef.current) {
        clearInterval(treadmillTimerRef.current);
        treadmillTimerRef.current = null;
      }
      void audioCoach.stop();
    };
  }, []);

  // --- Finalize Run -> Post-Run Summary & PR Evaluation ---
  const finalizeRun = useCallback(() => {
    if (isFinishingRef.current) return;
    isFinishingRef.current = true;
    setShowFinishConfirm(false);

    void gpsTrackerRef.current.stop();
    if (treadmillTimerRef.current) {
      clearInterval(treadmillTimerRef.current);
      treadmillTimerRef.current = null;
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
    const totalDistanceMeters = isTreadmill
      ? snap.totalDistanceMeters
      : Math.max(snap.totalDistanceMeters, smootherState?.cumDistanceM ?? 0);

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

    if (!isTreadmill && normalizedTrackpoints.length >= 2) {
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
    );

    const workoutTitle =
      expandedWorkoutRef.current?.title ??
      (isTreadmill
        ? localeRef.current === 'zh-CN'
          ? '室内跑步机训练'
          : 'Treadmill Run'
        : localeRef.current === 'zh-CN'
          ? '户外自由跑'
          : 'Outdoor Free Run');

    setCompletedDraft({
      mode: currentRunMode,
      defaultTitle: workoutTitle,
      startedAt: new Date(startedAtMs).toISOString(),
      endedAt: new Date(endedAtMs).toISOString(),
      elapsedSec: totalElapsedSec,
      movingSec: totalMovingSec,
      distanceMeters: totalDistanceMeters,
      avgPaceSecPerKm,
      avgGapSecPerKm,
      elevationGainMeters: smootherState?.elevationGainM ?? 0,
      elevationLossMeters: smootherState?.elevationLossM ?? 0,
      laps: snap.laps,
      trackpoints: normalizedTrackpoints,
      linkedWorkout: activeWorkoutRef.current ?? undefined,
      linkedPlanId: activePlanIdRef.current,
      initialShoeId: selectedShoeIdRef.current,
      bestEfforts,
      prEvaluation,
    });
  }, []);

  // --- Process Runner Events -> Audio Coach & Adaptive Simulator Target ---
  const processRunnerEvents = useCallback(
    (events: RunnerEvent[], snapshot: WorkoutRunnerSnapshot) => {
      if (events.length === 0) return;

      const hasWorkoutComplete = events.some((e) => e.type === 'workout_completed');
      const hasStepStarted = events.some((e) => e.type === 'step_started');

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

      for (const evt of events) {
        if (evt.type === 'step_started') {
          const targetRange = evt.step?.resolvedPaceRangeSecPerKm;
          const targetPaceText = targetRange
            ? formatPaceRange(targetRange, unitSystemRef.current)
            : undefined;
          void audioCoach.announceStepStart(evt.label, targetPaceText, evt.step?.audioCue);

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
        } else if (evt.type === 'km_split' && !hasStepStarted && !hasWorkoutComplete) {
          void audioCoach.announceSplit(
            evt.splitNumber,
            formatPace(evt.splitPaceSecPerKm, unitSystemRef.current, false),
            unitSystemRef.current,
          );
        }
      }

      if (hasWorkoutComplete) {
        finalizeRun();
      }
    },
    [finalizeRun],
  );

  // --- Start Run ---
  const handleStartRun = useCallback(async () => {
    setGpsLaunchError(null);
    isFinishingRef.current = false;
    setCompletedDraft(null);
    setShowFinishConfirm(false);
    audioCoach.clearHistory();
    setLatestCue(null);
    enrichedTrackPointsRef.current = [];

    const steps = expandedWorkout?.steps ?? [];
    const initialPace = getStepTargetMidpointPace(steps[0]);
    const splitDistM = unitSystem === 'imperial' ? METERS_PER_MILE : 1000;

    // 1. Instantiate @openrunner/core engines
    const smoother = new GpsPaceSmoother({
      autoPauseEnabled: coachingSettings.autoPause,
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
      toleranceSecPerKm: 5,
      useGapWhenAvailable: coachingSettings.useGapAlerts,
      unitSystem,
    });

    smootherRef.current = smoother;
    runnerEngineRef.current = engine;
    alertPolicyRef.current = policy;

    const startWallMs = Date.now();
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

    // 2. Start Indoor Treadmill Mode (pure timer / lap mode)
    if (isTreadmillMode) {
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
        const events = currentEngine.tick({
          timestampMs: nowMs,
          currentPaceSecPerKm: currentBeltPace,
        });
        const snap = currentEngine.getSnapshot();
        setLiveTelemetry({
          snapshot: snap,
          smoothedPaceSecPerKm: snap.status === 'paused' ? undefined : currentBeltPace,
          gradePercent: 0,
          elevationGainM: 0,
          elevationLossM: 0,
          isAutoPaused: false,
        });
        processRunnerEvents(events, snap);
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

    const handleGpsSample = (sample: TrackerGpsSample) => {
      const currentSmoother = smootherRef.current;
      const currentEngine = runnerEngineRef.current;
      const currentPolicy = alertPolicyRef.current;
      if (!currentSmoother || !currentEngine || !currentPolicy || isFinishingRef.current) return;

      // Advance virtual monotonic timestamp cleanly (1x for live GPS, 1x or 5x for simulator)
      let sampleTsMs = sample.timestampMs;
      if (sample.simulated) {
        if (lastRawSampleMsRef.current === null) {
          lastRawSampleMsRef.current = sample.timestampMs;
          sampleTsMs = virtualClockMsRef.current;
        } else {
          const realDtMs = Math.max(100, sample.timestampMs - lastRawSampleMsRef.current);
          lastRawSampleMsRef.current = sample.timestampMs;
          virtualClockMsRef.current += Math.round(realDtMs * simMultiplierRef.current);
          sampleTsMs = virtualClockMsRef.current;
        }
      } else {
        virtualClockMsRef.current = Math.max(virtualClockMsRef.current, sample.timestampMs);
        sampleTsMs = virtualClockMsRef.current;
      }

      const preStepIdx = currentEngine.getSnapshot().currentStepIndex;
      const update = currentSmoother.addSample({
        timestampMs: sampleTsMs,
        lat: sample.lat,
        lon: sample.lon,
        elevationM: sample.elevationM,
        accuracyM: sample.accuracyM,
        stepIndex: preStepIdx,
      });

      let liveGapSecPerKm: number | undefined;
      if (
        update.smoothedPaceSecPerKm !== undefined &&
        update.smoothedPaceSecPerKm > 0 &&
        !update.isPaused
      ) {
        liveGapSecPerKm = Math.round(
          calculateGapSecPerKm(update.smoothedPaceSecPerKm, update.gradePercent / 100),
        );
      }

      if (update.accepted && update.trackPoint) {
        enrichedTrackPointsRef.current.push({
          ...update.trackPoint,
          gapSecPerKm: liveGapSecPerKm,
        });
      }

      const events = currentEngine.tick({
        timestampMs: sampleTsMs,
        deltaDistanceM: update.accepted ? update.deltaDistanceM : 0,
        currentPaceSecPerKm: update.smoothedPaceSecPerKm,
        currentGapSecPerKm: liveGapSecPerKm,
        isAutoPaused: update.isPaused,
      });

      const snap = currentEngine.getSnapshot();

      setLiveTelemetry({
        snapshot: snap,
        smoothedPaceSecPerKm: update.smoothedPaceSecPerKm,
        currentGapSecPerKm: liveGapSecPerKm,
        gradePercent: update.gradePercent,
        elevationGainM: update.elevationGainM,
        elevationLossM: update.elevationLossM,
        isAutoPaused: update.isPaused,
        gpsAccuracyM: sample.accuracyM,
      });

      processRunnerEvents(events, snap);

      // Anti-spam Pace Alert Policy evaluation
      if (!isFinishingRef.current && snap.status === 'running') {
        const cue = currentPolicy.evaluate({
          timestampMs: sampleTsMs,
          stepIndex: snap.currentStepIndex,
          stepLabel: snap.currentStep?.label,
          stepElapsedSec: snap.stepMovingSec,
          targetPaceRangeSecPerKm: snap.currentStep?.resolvedPaceRangeSecPerKm,
          currentPaceSecPerKm: update.smoothedPaceSecPerKm,
          currentGapSecPerKm: liveGapSecPerKm,
          isPaused: update.isPaused,
        });

        if (cue) {
          const spoken = cue.text[localeRef.current];
          void audioCoach.triggerHaptic('warning');
          void audioCoach.speak(spoken, {
            interrupt: true,
            type: cue.type === 'too_fast' ? 'too_fast' : 'too_slow',
          });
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

      await gpsTrackerRef.current.start({
        mode: trackerMode,
        timeIntervalMs: 1000,
        distanceIntervalM: 2,
        simulatedPaceSecPerKm: initialPace,
        simulatedSpeedMultiplier: 1,
        onSample: handleGpsSample,
        onError: (err) => {
          setGpsLaunchError(err.message);
        },
      });

      setPhase('running');
      processRunnerEvents(startEvents, initSnap);
    } catch (err) {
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
    isTreadmillMode,
    runMode,
    processRunnerEvents,
  ]);

  // --- Live Controls: Lap / Pause / Resume / Finish / Discard ---
  const handlePressLap = useCallback(() => {
    const engine = runnerEngineRef.current;
    if (!engine || isFinishingRef.current) return;
    const events = engine.pressLap(virtualClockMsRef.current);
    const snap = engine.getSnapshot();
    setLiveTelemetry((prev) => ({ ...prev, snapshot: snap }));
    processRunnerEvents(events, snap);
  }, [processRunnerEvents]);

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
      setLiveTelemetry((prev) => ({ ...prev, snapshot: engine.getSnapshot() }));
      void audioCoach.announcePauseState(true);
    } else if (status === 'paused') {
      const nowWall = Date.now();
      if (pausedAtWallMsRef.current !== null) {
        const pausedDeltaMs = Math.max(0, nowWall - pausedAtWallMsRef.current);
        virtualClockMsRef.current += pausedDeltaMs;
        pausedAtWallMsRef.current = null;
      }
      lastRawSampleMsRef.current = nowWall;
      engine.resume(virtualClockMsRef.current);
      if (!isTreadmillMode) {
        gpsTrackerRef.current.resume();
      }
      setLiveTelemetry((prev) => ({ ...prev, snapshot: engine.getSnapshot() }));
      void audioCoach.announcePauseState(false);
    }
  }, [isTreadmillMode]);

  const handleDiscardActiveRun = useCallback(() => {
    isFinishingRef.current = true;
    setShowFinishConfirm(false);
    void gpsTrackerRef.current.stop();
    if (treadmillTimerRef.current) {
      clearInterval(treadmillTimerRef.current);
      treadmillTimerRef.current = null;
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

  // --- Post-Run Modal Callbacks ---
  const handlePostRunDone = useCallback(() => {
    setCompletedDraft(null);
    setPhase('pre_run');
    if (selectedWorkout) {
      onClearSelectedWorkout();
    }
    setLocalWorkout(null);
  }, [selectedWorkout, onClearSelectedWorkout]);

  const handlePostRunViewStats = useCallback(
    (activityId: string) => {
      setCompletedDraft(null);
      setPhase('pre_run');
      if (selectedWorkout) {
        onClearSelectedWorkout();
      }
      setLocalWorkout(null);
      onNavigateToStats(activityId);
    },
    [selectedWorkout, onClearSelectedWorkout, onNavigateToStats],
  );

  const handlePostRunDiscard = useCallback(() => {
    setCompletedDraft(null);
    setPhase('pre_run');
  }, []);

  // ============================================================================
  // RENDER: LIVE RUN HUD (Skin-Native Atmosphere Across All 10 Visual Skins)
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
      : liveTelemetry.smoothedPaceSecPerKm;

    const stepRemainingValue = (() => {
      if (!snap.currentStep) return '--';
      if (snap.stepRemainingMeters !== undefined) {
        if (snap.stepRemainingMeters < 1000 && unitSystem === 'metric') {
          return `${Math.round(snap.stepRemainingMeters)} m`;
        }
        return formatDistance(snap.stepRemainingMeters, unitSystem, 2);
      }
      if (snap.stepRemainingSec !== undefined) {
        return formatDuration(snap.stepRemainingSec);
      }
      return locale === 'zh-CN' ? '手动计圈' : 'Lap Btn';
    })();

    const currentLapPaceVal = snap.currentStepPaceSecPerKm ?? snap.overallPaceSecPerKm;
    const hasElapsedGap = Math.abs(snap.totalElapsedSec - snap.totalMovingSec) >= 2;
    const elevDisplay = isTreadmillMode
      ? unitSystem === 'imperial'
        ? '0 ft'
        : '0 m'
      : unitSystem === 'imperial'
        ? `+${Math.round(liveTelemetry.elevationGainM * 3.28084)} ft`
        : `+${Math.round(liveTelemetry.elevationGainM)} m`;

    const cueAccentColor =
      latestCue?.type === 'too_fast'
        ? hud.danger
        : latestCue?.type === 'too_slow'
          ? hud.warn
          : latestCue?.type === 'countdown' || latestCue?.type === 'countdown_go'
            ? hud.info
            : latestCue?.type === 'km_split' || latestCue?.type === 'mile_split'
              ? hud.good
              : colors.hudAccent;

    return (
      <View style={[styles.hudRoot, { backgroundColor: colors.hudBg }]}>
        <ScrollView
          contentContainerStyle={[
            styles.hudScrollContent,
            { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.md },
          ]}
          showsVerticalScrollIndicator={false}
        >
          {/* 1. Sleek Borderless Step & Mode Header */}
          <StepProgressPanel
            snapshot={snap}
            runMode={runMode}
            gpsAccuracyM={liveTelemetry.gpsAccuracyM}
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
          />

          {/* 2. Uncluttered Hero Pace & Borderless Linear Gauge */}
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
          />

          {/* 3. Primary 3-Column Typographic Divider Strip (Distance | Moving Time | Lap Pace) */}
          <View style={styles.telemetryStripWrap}>
            <View
              style={[
                styles.telemetryDividerStrip,
                {
                  borderTopColor: colors.hudBorder,
                  borderBottomColor: colors.hudBorder,
                  borderTopWidth: hud.dividerWidth,
                  borderBottomWidth: hud.dividerWidth,
                },
              ]}
            >
              <View style={styles.telemetryCol}>
                <Text style={[typography.label, { color: colors.hudTextSecondary, fontSize: 10 }]}>
                  {t('common.distance')}
                </Text>
                <Text
                  style={[typography.hudMetric, styles.stripValue, { color: colors.hudTextPrimary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {formatDistance(snap.totalDistanceMeters, unitSystem, 2)}
                </Text>
              </View>

              <View
                style={[
                  styles.telemetryVertRule,
                  { width: hud.dividerWidth, backgroundColor: colors.hudBorder },
                ]}
              />

              <View style={styles.telemetryCol}>
                <Text style={[typography.label, { color: colors.hudTextSecondary, fontSize: 10 }]}>
                  {t('run.movingTime')}
                </Text>
                <Text
                  style={[typography.hudMetric, styles.stripValue, { color: colors.hudTextPrimary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {formatDuration(snap.totalMovingSec)}
                </Text>
              </View>

              <View
                style={[
                  styles.telemetryVertRule,
                  { width: hud.dividerWidth, backgroundColor: colors.hudBorder },
                ]}
              />

              <View style={styles.telemetryCol}>
                <Text style={[typography.label, { color: colors.hudTextSecondary, fontSize: 10 }]}>
                  {t('run.stepPace')}
                </Text>
                <Text
                  style={[typography.hudMetric, styles.stripValue, { color: colors.hudTextPrimary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {currentLapPaceVal ? formatPace(currentLapPaceVal, unitSystem, false) : '--:--'}
                </Text>
              </View>
            </View>

            {/* Compact Secondary Row: Step Rem · Elapsed · Elev */}
            <View style={styles.secondaryTelemetryRow}>
              <View style={styles.secondaryTelemetryItem}>
                <Text style={[typography.label, { color: colors.hudTextSecondary, fontSize: 9 }]}>
                  {locale === 'zh-CN' ? '本段剩余' : 'STEP REM'}
                </Text>
                <Text
                  style={[typography.monoStrong, { color: colors.hudAccent, fontSize: 13 }]}
                  numberOfLines={1}
                >
                  {stepRemainingValue}
                </Text>
              </View>

              <Text style={[typography.caption, { color: colors.hudTextSecondary, opacity: 0.45 }]}>
                ·
              </Text>

              <View style={styles.secondaryTelemetryItem}>
                <Text style={[typography.label, { color: colors.hudTextSecondary, fontSize: 9 }]}>
                  {t('run.elapsedTime')}
                </Text>
                <Text
                  style={[
                    typography.monoStrong,
                    {
                      color: hasElapsedGap ? hud.warn : colors.hudTextPrimary,
                      fontSize: 13,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {formatDuration(snap.totalElapsedSec)}
                </Text>
              </View>

              <Text style={[typography.caption, { color: colors.hudTextSecondary, opacity: 0.45 }]}>
                ·
              </Text>

              <View style={styles.secondaryTelemetryItem}>
                <Text style={[typography.label, { color: colors.hudTextSecondary, fontSize: 9 }]}>
                  {t('common.elevation')}
                </Text>
                <Text
                  style={[typography.monoStrong, { color: colors.hudTextPrimary, fontSize: 13 }]}
                  numberOfLines={1}
                >
                  {elevDisplay}
                </Text>
              </View>
            </View>
          </View>

          {/* 4. Treadmill Belt Speed Adjuster (Shown ONLY in Treadmill mode) */}
          {isTreadmillMode && (
            <View
              style={[
                styles.treadmillStrip,
                {
                  backgroundColor: colors.hudSurface,
                  borderColor: colors.hudBorder,
                  borderWidth: hud.dividerWidth,
                  borderRadius: surface.cardRadius,
                  padding: spacing.sm,
                },
              ]}
            >
              <Text style={[typography.label, { color: colors.hudTextSecondary, fontSize: 10 }]}>
                {locale === 'zh-CN' ? '跑步机表显配速微调' : 'TREADMILL BELT PACE'}
              </Text>
              <View style={styles.treadmillBtnRow}>
                <Pressable
                  onPress={() => handleAdjustTreadmillPace(5)}
                  style={({ pressed }) => [
                    styles.beltBtn,
                    {
                      backgroundColor: colors.hudBg,
                      borderColor: colors.hudBorder,
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text style={[typography.captionStrong, { color: colors.hudTextPrimary }]}>
                    {locale === 'zh-CN' ? '慢 +5s' : 'Slower +5s'}
                  </Text>
                </Pressable>
                <Text style={[typography.monoStrong, { color: colors.hudAccent }]}>
                  {formatPace(treadmillBeltPace, unitSystem)}
                </Text>
                <Pressable
                  onPress={() => handleAdjustTreadmillPace(-5)}
                  style={({ pressed }) => [
                    styles.beltBtn,
                    {
                      backgroundColor: colors.hudBg,
                      borderColor: colors.hudBorder,
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text style={[typography.captionStrong, { color: colors.hudTextPrimary }]}>
                    {locale === 'zh-CN' ? '快 -5s' : 'Faster -5s'}
                  </Text>
                </Pressable>
              </View>
            </View>
          )}

          {/* 5. Live Voice Coach Cue Ticker (Quiet Accent Rail) */}
          <View
            style={[
              styles.cueTicker,
              {
                backgroundColor: colors.hudSurface,
                borderLeftColor: cueAccentColor,
                borderRadius: surface.cardRadius,
                borderWidth: hud.isZine ? 1.5 : 0,
                borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.sm + 2,
              },
            ]}
          >
            <View style={styles.cueHeader}>
              <Ionicons
                name={coachingSettings.voiceEnabled ? 'mic' : 'mic-off-outline'}
                size={13}
                color={cueAccentColor}
              />
              <Text style={[typography.label, { color: cueAccentColor, fontSize: 9 }]}>
                {t('run.latestVoiceCue')}
              </Text>
              {!coachingSettings.voiceEnabled && (
                <Text style={[typography.micro, { color: colors.hudTextSecondary }]}>
                  ({locale === 'zh-CN' ? '已静音 · 仅文字' : 'Muted · Visual Only'})
                </Text>
              )}
            </View>
            <Text
              style={[typography.captionStrong, { color: colors.hudTextPrimary }]}
              numberOfLines={2}
            >
              {latestCue
                ? latestCue.text
                : locale === 'zh-CN'
                  ? '防刷屏语音教练就绪：每段前 15 秒起步缓冲，偏离持续 12 秒才提醒。'
                  : 'Anti-spam coach active: 15s step grace window, 12s dwell hysteresis, 45s cooldown.'}
            </Text>
          </View>

          {/* 6. Interactive Simulator Controls (ONLY when Simulator mode active) */}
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
        </ScrollView>

        {/* 7. Bold Matte Thumb-Friendly Bottom Action Controls */}
        <View
          style={[
            styles.hudControlBar,
            {
              backgroundColor: colors.hudBg,
              borderTopColor: colors.hudBorder,
              borderTopWidth: hud.dividerWidth,
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
            },
          ]}
        >
          {showFinishConfirm ? (
            <View style={styles.confirmFinishBox}>
              <Text
                style={[
                  typography.bodyStrong,
                  { color: colors.hudTextPrimary, textAlign: 'center' },
                ]}
              >
                {locale === 'zh-CN'
                  ? '结束本次跑步并进入总结？'
                  : 'Finish this run and review summary?'}
              </Text>
              <View style={styles.confirmBtnRow}>
                <Pressable
                  onPress={() => setShowFinishConfirm(false)}
                  style={({ pressed }) => [
                    styles.confirmBtn,
                    {
                      backgroundColor: colors.hudSurface,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text style={[typography.captionStrong, { color: colors.hudTextPrimary }]}>
                    {locale === 'zh-CN' ? '继续跑' : 'Keep Running'}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={handleDiscardActiveRun}
                  style={({ pressed }) => [
                    styles.confirmBtn,
                    {
                      backgroundColor: hud.dangerBg,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      borderWidth: hud.isZine ? 1.5 : 0,
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text style={[typography.captionStrong, { color: hud.dangerPillFg }]}>
                    {t('run.discard')}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={finalizeRun}
                  style={({ pressed }) => [
                    styles.confirmBtnPrimary,
                    {
                      backgroundColor: colors.hudAccent,
                      borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                      borderWidth: hud.isZine ? 2 : 0,
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Ionicons name="checkmark-circle" size={17} color={colors.hudAccentFg} />
                  <Text style={[typography.bodyStrong, { color: colors.hudAccentFg }]}>
                    {t('run.finish')}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.hudBtnRow}>
              {/* [Lap / Next Step] */}
              <Pressable
                onPress={handlePressLap}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.hudBtn,
                  {
                    backgroundColor: colors.hudSurface,
                    borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                    borderWidth: hud.isZine ? 2 : 0,
                    borderRadius: surface.buttonRadius,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                <Ionicons name="flag-outline" size={19} color={colors.hudTextPrimary} />
                <Text style={[typography.captionStrong, { color: colors.hudTextPrimary }]}>
                  {snap.isFreeRun ? (locale === 'zh-CN' ? '计圈' : 'Lap') : t('run.lap')}
                </Text>
              </Pressable>

              {/* [Pause / Resume] — Primary Matte Thumb Control */}
              <Pressable
                onPress={handleTogglePause}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.hudBtnMain,
                  {
                    backgroundColor: colors.hudAccent,
                    borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                    borderWidth: hud.isZine ? 2 : 0,
                    borderRadius: surface.buttonRadius,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Ionicons
                  name={isManualPaused ? 'play' : 'pause'}
                  size={22}
                  color={colors.hudAccentFg}
                />
                <Text style={[typography.bodyStrong, { color: colors.hudAccentFg }]}>
                  {isManualPaused ? t('run.resume') : t('run.pause')}
                </Text>
              </Pressable>

              {/* [Finish] */}
              <Pressable
                onPress={() => setShowFinishConfirm(true)}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.hudBtn,
                  {
                    backgroundColor: hud.dangerBg,
                    borderColor: hud.isZine ? colors.hudBorder : 'transparent',
                    borderWidth: hud.isZine ? 2 : 0,
                    borderRadius: surface.buttonRadius,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                <Ionicons name="stop-circle-outline" size={19} color={hud.dangerPillFg} />
                <Text style={[typography.captionStrong, { color: hud.dangerPillFg }]}>
                  {t('run.finish')}
                </Text>
              </Pressable>
            </View>
          )}
        </View>

        {/* Post-Run Summary & PR Celebration Modal */}
        <PostRunSummaryModal
          visible={completedDraft !== null}
          draft={completedDraft}
          onSavedAndDone={handlePostRunDone}
          onSavedAndViewStats={handlePostRunViewStats}
          onDiscard={handlePostRunDiscard}
        />
      </View>
    );
  }

  // ============================================================================
  // RENDER: PRE-RUN LAUNCH VIEW (CardStyle + SubtleWellStyle, Zero Rainbow Borders)
  // ============================================================================
  const previewSteps = expandedWorkout?.steps ?? [];
  const visiblePreviewSteps = showAllPreviewSteps ? previewSteps : previewSteps.slice(0, 5);
  const workoutZoneToken = activeWorkout
    ? colors.paceZones[getWorkoutTypePaceZone(activeWorkout.type)]
    : undefined;
  const accentSoftFg = isZine ? colors.textPrimary : colors.accent;

  return (
    <View style={[styles.preRunRoot, { backgroundColor: colors.bg }]}>
      <ScrollView
        contentContainerStyle={[
          styles.preRunScroll,
          { padding: spacing.lg, gap: spacing.lg },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.preRunHeader}>
          <View style={{ flex: 1 }}>
            <Text style={[typography.h1, { color: colors.textPrimary }]}>{t('run.title')}</Text>
            <Text style={[typography.caption, { color: colors.textSecondary }]} numberOfLines={1}>
              VDOT {profile.fitnessVdot.toFixed(1)} ·{' '}
              {activePlan ? activePlan.plan.meta.title : t('common.tagline')}
            </Text>
          </View>
          {activeWorkout && (
            <Pressable
              onPress={() => {
                onClearSelectedWorkout();
                setLocalWorkout(null);
              }}
              style={[
                surface.subtleWellStyle,
                styles.freeRunSwitchPill,
                { borderRadius: surface.pillRadius },
              ]}
            >
              <Text style={[typography.captionStrong, { color: colors.textSecondary }]}>
                {t('run.freeRun')}
              </Text>
            </Pressable>
          )}
        </View>

        {/* Quick-Pick Session Strip (Today's Workout vs Free Run) */}
        <View style={styles.quickPickRow}>
          {todayWorkout && (
            <Pressable
              onPress={() => {
                if (selectedWorkout && selectedWorkout.id !== todayWorkout.id) {
                  onClearSelectedWorkout();
                }
                setLocalWorkout(todayWorkout);
                setPreviewVariant(todayWorkout.activeVariant ?? 'A');
              }}
              style={({ pressed }) => [
                surface.cardStyle,
                styles.quickPickCard,
                {
                  backgroundColor:
                    activeWorkout?.id === todayWorkout.id
                      ? colors.accent
                      : surface.cardStyle.backgroundColor,
                  opacity: pressed ? 0.82 : 1,
                },
              ]}
            >
              <View style={styles.quickPickTop}>
                <Ionicons
                  name="calendar-outline"
                  size={14}
                  color={
                    activeWorkout?.id === todayWorkout.id
                      ? colors.accentText
                      : colors.textSecondary
                  }
                />
                <Text
                  style={[
                    typography.label,
                    {
                      color:
                        activeWorkout?.id === todayWorkout.id
                          ? colors.accentText
                          : colors.textSecondary,
                      fontSize: 10,
                      opacity: activeWorkout?.id === todayWorkout.id ? 0.85 : 1,
                    },
                  ]}
                >
                  {todayIsExact
                    ? t('plan.todayFocus')
                    : locale === 'zh-CN'
                      ? '下次课表'
                      : 'NEXT PLANNED'}
                </Text>
              </View>
              <Text
                style={[
                  typography.bodyStrong,
                  {
                    color:
                      activeWorkout?.id === todayWorkout.id
                        ? colors.accentText
                        : colors.textPrimary,
                  },
                ]}
                numberOfLines={1}
              >
                {todayWorkout.primary.title}
              </Text>
            </Pressable>
          )}

          <Pressable
            onPress={() => {
              onClearSelectedWorkout();
              setLocalWorkout(null);
            }}
            style={({ pressed }) => [
              surface.cardStyle,
              styles.quickPickFreeCard,
              {
                backgroundColor: !activeWorkout
                  ? colors.accent
                  : surface.cardStyle.backgroundColor,
                opacity: pressed ? 0.82 : 1,
              },
            ]}
          >
            <Ionicons
              name="compass-outline"
              size={16}
              color={!activeWorkout ? colors.accentText : colors.textSecondary}
            />
            <Text
              style={[
                typography.bodyStrong,
                { color: !activeWorkout ? colors.accentText : colors.textPrimary },
              ]}
            >
              {t('run.freeRun')}
            </Text>
          </Pressable>
        </View>

        {/* Loaded Workout Card + Expanded Steps Preview */}
        {activeWorkout && expandedWorkout ? (
          <View style={[surface.cardStyle, styles.sectionCard, { padding: spacing.lg }]}>
            <View style={styles.workoutCardHeader}>
              <View style={styles.workoutBadges}>
                <View
                  style={[
                    styles.typeChip,
                    {
                      backgroundColor: workoutZoneToken?.bg ?? colors.accentSoft,
                      borderRadius: surface.pillRadius,
                    },
                  ]}
                >
                  <Text
                    style={[
                      typography.label,
                      { color: workoutZoneToken?.fg ?? accentSoftFg, fontSize: 10 },
                    ]}
                  >
                    {t(`workoutType.${activeWorkout.type}`)}
                  </Text>
                </View>

                {activeWorkout.alternative && (
                  <Pressable
                    onPress={() => {
                      const nextVar: VariantChoice = effectiveVariant === 'A' ? 'B' : 'A';
                      setPreviewVariant(nextVar);
                      if (activePlan) {
                        void toggleWorkoutVariant(activePlan.id, activeWorkout.id, nextVar);
                      }
                    }}
                    style={[
                      surface.subtleWellStyle,
                      styles.variantTogglePill,
                      { borderRadius: surface.pillRadius },
                    ]}
                  >
                    <Ionicons name="swap-horizontal" size={12} color={colors.accent} />
                    <Text style={[typography.micro, { color: colors.textPrimary }]}>
                      {effectiveVariant === 'A' ? t('plan.variantA') : t('plan.variantB')}
                    </Text>
                  </Pressable>
                )}
              </View>

              <Text style={[typography.mono, { color: colors.textSecondary, fontSize: 12 }]}>
                {expandedWorkout.steps.length} {locale === 'zh-CN' ? '步' : 'steps'}
              </Text>
            </View>

            <Text style={[typography.h2, { color: colors.textPrimary }]}>
              {expandedWorkout.title}
            </Text>

            {/* Summary KPIs */}
            <View style={styles.workoutMetaRow}>
              <View style={styles.workoutMetaItem}>
                <Ionicons name="resize-outline" size={14} color={colors.textMuted} />
                <Text style={[typography.monoStrong, { color: colors.textPrimary, fontSize: 13 }]}>
                  {formatDistance(expandedWorkout.totalEstimatedDistanceMeters, unitSystem, 1)}
                </Text>
              </View>
              <View style={styles.workoutMetaItem}>
                <Ionicons name="time-outline" size={14} color={colors.textMuted} />
                <Text style={[typography.monoStrong, { color: colors.textPrimary, fontSize: 13 }]}>
                  ~{formatDuration(expandedWorkout.totalEstimatedDurationSec)}
                </Text>
              </View>
              <View style={styles.workoutMetaItem}>
                <Ionicons name="flame-outline" size={14} color={colors.accent} />
                <Text style={[typography.monoStrong, { color: colors.accent, fontSize: 13 }]}>
                  {expandedWorkout.estimatedTss} rTSS
                </Text>
              </View>
            </View>

            {/* Expanded Steps Preview via expandWorkout */}
            <View
              style={[
                styles.stepPreviewList,
                { borderTopColor: colors.border, borderTopWidth: dividerWidth },
              ]}
            >
              {visiblePreviewSteps.map((step) => {
                const zToken = colors.paceZones[step.target?.paceZone ?? 'FREE'];
                return (
                  <View key={step.index} style={styles.stepPreviewRow}>
                    <View style={[styles.stepDot, { backgroundColor: zToken.solid }]} />
                    <View style={styles.stepPreviewBody}>
                      <Text
                        style={[typography.bodyStrong, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {step.index + 1}. {step.label}
                        {step.repeatContext
                          ? ` (${step.repeatContext.iteration}/${step.repeatContext.totalRepeats})`
                          : ''}
                      </Text>
                      <Text style={[typography.caption, { color: colors.textSecondary }]}>
                        {formatStepDurationLabel(step, unitSystem, t('plan.lapButton'))}
                        {step.resolvedPaceRangeSecPerKm
                          ? ` · ${formatPaceRange(step.resolvedPaceRangeSecPerKm, unitSystem)}`
                          : ''}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.stepZoneMini,
                        { backgroundColor: zToken.bg, borderRadius: surface.pillRadius },
                      ]}
                    >
                      <Text style={[typography.micro, { color: zToken.fg }]}>
                        {step.target?.paceZone === 'RECOVERY'
                          ? 'REC'
                          : step.target?.paceZone ?? 'FREE'}
                      </Text>
                    </View>
                  </View>
                );
              })}

              {previewSteps.length > 5 && (
                <Pressable
                  onPress={() => setShowAllPreviewSteps((prev) => !prev)}
                  style={styles.expandStepsBtn}
                >
                  <Text style={[typography.captionStrong, { color: colors.accent }]}>
                    {showAllPreviewSteps
                      ? locale === 'zh-CN'
                        ? '收起步骤'
                        : 'Show fewer steps'
                      : locale === 'zh-CN'
                        ? `展开全部 ${previewSteps.length} 段课表步骤`
                        : `Show all ${previewSteps.length} expanded steps`}
                  </Text>
                  <Ionicons
                    name={showAllPreviewSteps ? 'chevron-up' : 'chevron-down'}
                    size={15}
                    color={colors.accent}
                  />
                </Pressable>
              )}
            </View>
          </View>
        ) : (
          <View style={[surface.cardStyle, styles.sectionCard, { padding: spacing.lg }]}>
            <View style={styles.freeRunHeroRow}>
              <View
                style={[
                  surface.subtleWellStyle,
                  styles.freeRunIcon,
                  { borderRadius: surface.buttonRadius },
                ]}
              >
                <Ionicons name="navigate" size={21} color={colors.accent} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[typography.h2, { color: colors.textPrimary }]}>
                  {t('run.freeRun')}
                </Text>
                <Text style={[typography.caption, { color: colors.textSecondary }]}>
                  {locale === 'zh-CN'
                    ? '开放式跑步：实时配速平滑、GAP 坡度配速、每公里自动播报与自动 PR 识别。'
                    : 'Open run with Kalman-smoothed pace, live GAP, automatic split cues, and strict PR detection.'}
                </Text>
              </View>
            </View>
          </View>
        )}

        {/* Mode Selector Card: Outdoor GPS | Simulator (Track / Hills) | Indoor Treadmill */}
        <View style={[surface.cardStyle, styles.sectionCard, { padding: spacing.md }]}>
          <Text style={[typography.label, { color: colors.textSecondary }]}>
            {locale === 'zh-CN' ? '追踪模式' : 'TRACKING MODE'}
          </Text>

          <View
            style={[
              surface.subtleWellStyle,
              styles.modeSegmentWell,
              { borderRadius: surface.buttonRadius + 2 },
            ]}
          >
            {(
              [
                { id: 'gps', icon: 'navigate-outline', label: t('run.gpsLive') },
                {
                  id: 'sim',
                  icon: 'hardware-chip-outline',
                  label: locale === 'zh-CN' ? 'GPS 模拟器' : 'Simulator',
                },
                {
                  id: 'treadmill',
                  icon: 'stopwatch-outline',
                  label: locale === 'zh-CN' ? '室内跑步机' : 'Treadmill',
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
                  style={({ pressed }) => [
                    styles.modePillBtn,
                    {
                      backgroundColor: active ? colors.accent : 'transparent',
                      borderRadius: surface.buttonRadius,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Ionicons
                    name={opt.icon}
                    size={15}
                    color={active ? colors.accentText : colors.textSecondary}
                  />
                  <Text
                    style={[
                      typography.captionStrong,
                      { color: active ? colors.accentText : colors.textPrimary },
                    ]}
                    numberOfLines={1}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Simulator Course Sub-Selector (Track vs Hills) */}
          {modeCategory === 'sim' && (
            <View style={styles.simSubRow}>
              <Pressable
                onPress={() => setSimTrackKind('simulated_outdoor')}
                style={[
                  simTrackKind !== 'simulated_outdoor' && surface.subtleWellStyle,
                  styles.simSubPill,
                  {
                    backgroundColor:
                      simTrackKind === 'simulated_outdoor'
                        ? colors.accentSoft
                        : surface.subtleWellStyle.backgroundColor,
                    borderRadius: surface.pillRadius,
                  },
                ]}
              >
                <Ionicons
                  name="trending-up"
                  size={13}
                  color={simTrackKind === 'simulated_outdoor' ? accentSoftFg : colors.textMuted}
                />
                <Text
                  style={[
                    typography.captionStrong,
                    {
                      color:
                        simTrackKind === 'simulated_outdoor'
                          ? accentSoftFg
                          : colors.textSecondary,
                    },
                  ]}
                >
                  {locale === 'zh-CN' ? '起伏坡道 5km (测 GAP)' : 'Rolling Hills Loop (GAP)'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setSimTrackKind('simulated_track')}
                style={[
                  simTrackKind !== 'simulated_track' && surface.subtleWellStyle,
                  styles.simSubPill,
                  {
                    backgroundColor:
                      simTrackKind === 'simulated_track'
                        ? colors.accentSoft
                        : surface.subtleWellStyle.backgroundColor,
                    borderRadius: surface.pillRadius,
                  },
                ]}
              >
                <Ionicons
                  name="ellipse-outline"
                  size={13}
                  color={simTrackKind === 'simulated_track' ? accentSoftFg : colors.textMuted}
                />
                <Text
                  style={[
                    typography.captionStrong,
                    {
                      color:
                        simTrackKind === 'simulated_track' ? accentSoftFg : colors.textSecondary,
                    },
                  ]}
                >
                  {locale === 'zh-CN' ? '400m 标准操场' : '400m Track Oval'}
                </Text>
              </Pressable>
            </View>
          )}

          <Text style={[typography.caption, { color: colors.textMuted }]}>
            {modeCategory === 'gps'
              ? locale === 'zh-CN'
                ? '使用手机高精度 GPS，内置卡尔曼滤波平滑与 25m 飘点过滤。'
                : 'Uses device GPS with Kalman velocity smoothing, 25m accuracy filter & spike guard.'
              : modeCategory === 'sim'
                ? locale === 'zh-CN'
                  ? '交互式模拟 GPS：可在跑步界面实时模拟超速、偏慢、等红灯自动暂停与 5 倍速测试。'
                  : 'Interactive simulated GPS: test On Pace, Too Fast/Slow voice coaching, Red Light Auto-Pause & 5x speed.'
                : t('run.treadmillDesc')}
          </Text>
        </View>

        {/* Quick Coaching Toggles synced with coachingSettings */}
        <View style={[surface.cardStyle, styles.sectionCard, { padding: spacing.md }]}>
          <Text style={[typography.label, { color: colors.textSecondary }]}>
            {t('settings.coachingSection')}
          </Text>

          <View style={styles.toggleList}>
            <View style={styles.toggleRow}>
              <View style={styles.toggleLabelCol}>
                <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                  {t('settings.autoPause')}
                </Text>
                <Text style={[typography.caption, { color: colors.textMuted }]}>
                  {locale === 'zh-CN'
                    ? '速度低于 0.7m/s 持续 3 秒自动暂停'
                    : 'Pauses when stopped ≥3s (strict PR clock kept)'}
                </Text>
              </View>
              <Switch
                value={coachingSettings.autoPause}
                onValueChange={(val) => updateCoachingSettings({ autoPause: val })}
                trackColor={{ false: colors.surfaceMuted, true: colors.accent }}
                thumbColor={
                  coachingSettings.autoPause ? colors.accentText : colors.surfaceElevated
                }
              />
            </View>

            <View
              style={[
                styles.toggleRow,
                styles.toggleDivider,
                { borderTopColor: colors.border, borderTopWidth: dividerWidth },
              ]}
            >
              <View style={styles.toggleLabelCol}>
                <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                  {t('settings.gapAlerts')}
                </Text>
                <Text style={[typography.caption, { color: colors.textMuted }]}>
                  {locale === 'zh-CN'
                    ? '上坡不乱报偏慢，按等强配速评估'
                    : 'Evaluates hill effort using Minetti GAP'}
                </Text>
              </View>
              <Switch
                value={coachingSettings.useGapAlerts}
                onValueChange={(val) => updateCoachingSettings({ useGapAlerts: val })}
                trackColor={{ false: colors.surfaceMuted, true: colors.emerald }}
                thumbColor={
                  coachingSettings.useGapAlerts ? colors.textInverse : colors.surfaceElevated
                }
              />
            </View>

            <View
              style={[
                styles.toggleRow,
                styles.toggleDivider,
                { borderTopColor: colors.border, borderTopWidth: dividerWidth },
              ]}
            >
              <View style={styles.toggleLabelCol}>
                <Text style={[typography.bodyStrong, { color: colors.textPrimary }]}>
                  {t('settings.voiceCoach')}
                </Text>
                <Text style={[typography.caption, { color: colors.textMuted }]}>
                  {locale === 'zh-CN'
                    ? '双语语音播报与 3-2-1 换段倒计时'
                    : 'Bilingual TTS cues, 3-2-1 countdowns & anti-spam alerts'}
                </Text>
              </View>
              <Switch
                value={coachingSettings.voiceEnabled}
                onValueChange={(val) => updateCoachingSettings({ voiceEnabled: val })}
                trackColor={{ false: colors.surfaceMuted, true: colors.accent }}
                thumbColor={
                  coachingSettings.voiceEnabled ? colors.accentText : colors.surfaceElevated
                }
              />
            </View>
          </View>
        </View>

        {/* Auto-Matched Running Shoe Selector */}
        {activeShoes.length > 0 && (
          <View style={[surface.cardStyle, styles.sectionCard, { padding: spacing.md }]}>
            <View style={styles.shoeHeaderRow}>
              <Text style={[typography.label, { color: colors.textSecondary }]}>
                {t('run.selectShoe')}
              </Text>
              {activeWorkout &&
                selectedShoeId &&
                selectedShoeId === autoMatchedShoeId &&
                activeShoes
                  .find((s) => s.id === selectedShoeId)
                  ?.defaultForTypes.includes(activeWorkout.type) && (
                  <View
                    style={[
                      styles.autoMatchedBadge,
                      { backgroundColor: colors.emeraldSoft, borderRadius: surface.pillRadius },
                    ]}
                  >
                    <Ionicons name="sparkles" size={11} color={colors.emerald} />
                    <Text style={[typography.micro, { color: colors.emerald }]}>
                      {locale === 'zh-CN'
                        ? `自动匹配 ${t(`workoutType.${activeWorkout.type}`)}`
                        : `Auto-matched for ${t(`workoutType.${activeWorkout.type}`)}`}
                    </Text>
                  </View>
                )}
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.shoeChipsScroll}
            >
              {activeShoes.map((shoe) => {
                const isSelected = selectedShoeId === shoe.id;
                const totalMeters = shoe.initialDistanceMeters + shoe.loggedDistanceMeters;
                const pctUsed = Math.min(
                  100,
                  Math.round((totalMeters / Math.max(1, shoe.maxDistanceMeters)) * 100),
                );
                const nearLimit = pctUsed >= 85;

                return (
                  <Pressable
                    key={shoe.id}
                    onPress={() => setSelectedShoeId(shoe.id)}
                    style={({ pressed }) => [
                      !isSelected && surface.subtleWellStyle,
                      styles.shoeCard,
                      {
                        backgroundColor: isSelected
                          ? colors.accent
                          : surface.subtleWellStyle.backgroundColor,
                        borderRadius: surface.buttonRadius,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <View style={styles.shoeCardTop}>
                      <Ionicons
                        name="footsteps"
                        size={14}
                        color={isSelected ? colors.accentText : colors.textSecondary}
                      />
                      <Text
                        style={[
                          typography.bodyStrong,
                          { color: isSelected ? colors.accentText : colors.textPrimary },
                        ]}
                        numberOfLines={1}
                      >
                        {shoe.name}
                      </Text>
                    </View>
                    <Text
                      style={[
                        typography.micro,
                        {
                          color: isSelected
                            ? colors.accentText
                            : nearLimit
                              ? colors.amber
                              : colors.textMuted,
                          opacity: isSelected ? 0.82 : 1,
                        },
                      ]}
                    >
                      {formatDistance(totalMeters, unitSystem, 0)} /{' '}
                      {formatDistance(shoe.maxDistanceMeters, unitSystem, 0)} ({pctUsed}%)
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* GPS Permission / Launch Error Banner */}
        {gpsLaunchError && (
          <View
            style={[
              styles.errorCard,
              {
                backgroundColor: colors.dangerSoft,
                borderRadius: surface.cardRadius,
                padding: spacing.md,
              },
            ]}
          >
            <Text style={[typography.captionStrong, { color: colors.danger }]}>
              {gpsLaunchError}
            </Text>
            <Pressable
              onPress={() => {
                setGpsLaunchError(null);
                setModeCategory('sim');
              }}
              style={[
                styles.switchSimBtn,
                {
                  backgroundColor: colors.surface,
                  borderRadius: surface.buttonRadius,
                },
              ]}
            >
              <Text style={[typography.captionStrong, { color: colors.accent }]}>
                {locale === 'zh-CN' ? '切换至 GPS 模拟器' : 'Switch to GPS Simulator'}
              </Text>
            </Pressable>
          </View>
        )}

        {/* BIG BOLD HIGH-CONTRAST "START RUN" CTA */}
        <Pressable
          onPress={() => void handleStartRun()}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.startCta,
            isZine ? shadows.card : shadows.accentGlow,
            {
              backgroundColor: pressed ? colors.accentPressed : colors.accent,
              borderRadius: surface.buttonRadius,
              borderWidth: isZine ? 2 : 0,
              borderColor: isZine ? colors.border : 'transparent',
            },
          ]}
        >
          <View style={styles.startCtaMainRow}>
            <Ionicons name="play" size={22} color={colors.accentText} />
            <Text style={[typography.h1, { color: colors.accentText, letterSpacing: 0.6 }]}>
              {t('run.start').toUpperCase()}
            </Text>
          </View>
          <Text
            style={[
              typography.caption,
              { color: colors.accentText, opacity: 0.85 },
            ]}
          >
            {expandedWorkout ? expandedWorkout.title : t('run.freeRun')} ·{' '}
            {runMode === 'gps_live'
              ? t('run.gpsLive')
              : runMode === 'treadmill'
                ? t('run.treadmillMode')
                : simTrackKind === 'simulated_track'
                  ? t('run.gpsSimulatedTrack')
                  : t('run.gpsSimulatedOutdoor')}
          </Text>
        </Pressable>
      </ScrollView>

      {/* Post-Run Summary Modal (also mounted here for safe transitions) */}
      <PostRunSummaryModal
        visible={completedDraft !== null}
        draft={completedDraft}
        onSavedAndDone={handlePostRunDone}
        onSavedAndViewStats={handlePostRunViewStats}
        onDiscard={handlePostRunDiscard}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Pre-Run Launch View
  preRunRoot: {
    flex: 1,
  },
  preRunScroll: {
    paddingBottom: 36,
  },
  preRunHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  freeRunSwitchPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  quickPickRow: {
    flexDirection: 'row',
    gap: 10,
  },
  quickPickCard: {
    flex: 1.8,
    padding: 13,
    gap: 4,
  },
  quickPickTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  quickPickFreeCard: {
    flex: 1,
    padding: 13,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  sectionCard: {
    gap: 12,
  },
  workoutCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  workoutBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  typeChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  variantTogglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  workoutMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  workoutMetaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  stepPreviewList: {
    paddingTop: 10,
    gap: 9,
  },
  stepPreviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  stepPreviewBody: {
    flex: 1,
    gap: 1,
  },
  stepZoneMini: {
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  expandStepsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingTop: 4,
  },
  freeRunHeroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  freeRunIcon: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeSegmentWell: {
    flexDirection: 'row',
    padding: 4,
    gap: 4,
  },
  modePillBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 10,
    paddingHorizontal: 6,
  },
  simSubRow: {
    flexDirection: 'row',
    gap: 8,
  },
  simSubPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 7,
    paddingHorizontal: 10,
  },
  toggleList: {
    gap: 10,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  toggleDivider: {
    paddingTop: 10,
  },
  toggleLabelCol: {
    flex: 1,
    gap: 2,
  },
  shoeHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  autoMatchedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  shoeChipsScroll: {
    gap: 8,
    paddingVertical: 2,
  },
  shoeCard: {
    paddingHorizontal: 13,
    paddingVertical: 10,
    minWidth: 158,
    gap: 4,
  },
  shoeCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  errorCard: {
    gap: 10,
  },
  switchSimBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  startCta: {
    minHeight: 66,
    paddingVertical: 15,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  startCtaMainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },

  // Live Run HUD
  hudRoot: {
    flex: 1,
  },
  hudScrollContent: {
    paddingBottom: 18,
  },
  telemetryStripWrap: {
    gap: 10,
  },
  telemetryDividerStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
  },
  telemetryCol: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 4,
  },
  stripValue: {
    fontSize: 26,
    lineHeight: 31,
    letterSpacing: -0.6,
  },
  telemetryVertRule: {
    alignSelf: 'stretch',
    marginVertical: 4,
  },
  secondaryTelemetryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 4,
  },
  secondaryTelemetryItem: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  treadmillStrip: {
    gap: 8,
  },
  treadmillBtnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  beltBtn: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  cueTicker: {
    borderLeftWidth: 3,
    gap: 3,
  },
  cueHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  hudControlBar: {},
  hudBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  hudBtn: {
    flex: 1,
    minHeight: 56,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  hudBtnMain: {
    flex: 1.5,
    minHeight: 56,
    flexDirection: 'row',
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  confirmFinishBox: {
    gap: 10,
  },
  confirmBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  confirmBtn: {
    flex: 1,
    minHeight: 48,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtnPrimary: {
    flex: 1.3,
    minHeight: 48,
    flexDirection: 'row',
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
});
