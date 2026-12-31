import type { ExpandedStep, LapSplit } from '../types';

export type RunnerMode = 'gps' | 'treadmill';
export type RunnerStatus = 'idle' | 'running' | 'paused' | 'completed';

export interface WorkoutRunnerConfig {
  mode: RunnerMode;
  /** Structured expanded steps; omit or pass empty array for Free Run mode */
  steps?: ExpandedStep[];
  /** Auto-split distance in meters for km_split events. Default: 1000 */
  splitDistanceMeters?: number;
  /**
   * Optional constant pace (sec/km) used in treadmill mode to estimate distance
   * when no footpod/treadmill deltaDistanceM is provided.
   */
  treadmillPaceSecPerKm?: number;
}

export interface RunnerTickInput {
  /** Monotonic timestamp in milliseconds */
  timestampMs: number;
  /** Incremental moving distance since previous tick (meters) */
  deltaDistanceM?: number;
  /** Alternative to deltaDistanceM: cumulative distance (meters) */
  cumDistanceM?: number;
  /** Current smoothed pace in sec/km (used for distance-step countdown ETA) */
  currentPaceSecPerKm?: number;
  /** Current Grade Adjusted Pace in sec/km */
  currentGapSecPerKm?: number;
  /** True when GPS auto-pause detects the runner is stopped (ignored in treadmill mode) */
  isAutoPaused?: boolean;
  /** Optional instantaneous heart rate (bpm) */
  hrBpm?: number;
  /** Optional instantaneous cadence (spm) */
  cadenceSpm?: number;
}

export type StepCompletionReason = 'target_reached' | 'manual_lap' | 'workout_finished';

export type RunnerEvent =
  | {
      type: 'step_started';
      timestampMs: number;
      stepIndex: number;
      isFreeRun: boolean;
      label: string;
      step?: ExpandedStep;
    }
  | {
      type: 'countdown_beep';
      timestampMs: number;
      secondsRemaining: 3 | 2 | 1;
      stepIndex: number;
      step: ExpandedStep;
    }
  | {
      type: 'step_completed';
      timestampMs: number;
      stepIndex: number;
      isFreeRun: boolean;
      reason: StepCompletionReason;
      step?: ExpandedStep;
      lap: LapSplit;
    }
  | {
      type: 'km_split';
      timestampMs: number;
      splitNumber: number;
      splitDistanceMeters: number;
      totalDistanceMeters: number;
      splitElapsedSec: number;
      splitMovingSec: number;
      splitPaceSecPerKm: number;
    }
  | {
      type: 'workout_completed';
      timestampMs: number;
      totalDistanceMeters: number;
      totalElapsedSec: number;
      totalMovingSec: number;
      avgPaceSecPerKm: number;
      laps: LapSplit[];
    };

export interface WorkoutRunnerSnapshot {
  status: RunnerStatus;
  mode: RunnerMode;
  isFreeRun: boolean;
  currentStepIndex: number;
  totalSteps: number;
  currentStep?: ExpandedStep;
  nextStep?: ExpandedStep;
  stepElapsedSec: number;
  stepMovingSec: number;
  stepDistanceMeters: number;
  stepRemainingSec?: number;
  stepRemainingMeters?: number;
  /** Normalized progress in [0, 1] for timed/distance steps */
  stepProgress: number;
  totalElapsedSec: number;
  totalMovingSec: number;
  totalDistanceMeters: number;
  currentStepPaceSecPerKm?: number;
  overallPaceSecPerKm?: number;
  laps: LapSplit[];
}

export interface FinishWorkoutOptions {
  /** Optional post-run distance override (e.g., treadmill console final distance) */
  overrideDistanceMeters?: number;
}

interface LapAccumulator {
  hrSum: number;
  hrCount: number;
  maxHr: number;
  cadenceSum: number;
  cadenceCount: number;
  gapWeightedSum: number;
  gapWeightSum: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function createLapAccumulator(): LapAccumulator {
  return {
    hrSum: 0,
    hrCount: 0,
    maxHr: 0,
    cadenceSum: 0,
    cadenceCount: 0,
    gapWeightedSum: 0,
    gapWeightSum: 0,
  };
}

/**
 * Pure deterministic state machine driving structured interval workouts and free runs
 * in both outdoor GPS mode and indoor treadmill timer mode.
 */
export class WorkoutRunnerEngine {
  private readonly mode: RunnerMode;
  private readonly steps: ExpandedStep[];
  private readonly splitDistanceMeters: number;
  private readonly treadmillPaceSecPerKm?: number;

  private status: RunnerStatus = 'idle';
  private startedAtMs: number | null = null;
  private lastTickMs: number | null = null;

  private totalElapsedSec = 0;
  private totalMovingSec = 0;
  private totalDistanceMeters = 0;
  private lastReportedCumDistanceM = 0;

  // Current step / active lap state
  private currentStepIndex = 0;
  private stepStartedAtMs: number | null = null;
  private stepElapsedSec = 0;
  private stepMovingSec = 0;
  private stepDistanceMeters = 0;
  private lapAcc: LapAccumulator = createLapAccumulator();
  private firedCountdowns = new Set<number>();

  // Kilometer split tracking
  private nextSplitNumber = 1;
  private lastSplitElapsedSec = 0;
  private lastSplitMovingSec = 0;
  private lastSplitDistanceMeters = 0;

  private laps: LapSplit[] = [];

  constructor(config: WorkoutRunnerConfig) {
    this.mode = config.mode;
    this.steps = config.steps ? config.steps.slice() : [];
    this.splitDistanceMeters = config.splitDistanceMeters ?? 1000;
    this.treadmillPaceSecPerKm = config.treadmillPaceSecPerKm;
  }

  public start(startTimestampMs: number): RunnerEvent[] {
    if (this.status !== 'idle') {
      return [];
    }

    this.status = 'running';
    this.startedAtMs = startTimestampMs;
    this.lastTickMs = startTimestampMs;
    this.currentStepIndex = 0;
    this.stepStartedAtMs = startTimestampMs;
    this.resetCurrentStepState();

    const firstStep = this.steps[0];
    return [
      {
        type: 'step_started',
        timestampMs: startTimestampMs,
        stepIndex: 0,
        isFreeRun: this.steps.length === 0,
        label: firstStep ? firstStep.label : 'Free Run',
        step: firstStep,
      },
    ];
  }

  public tick(input: RunnerTickInput): RunnerEvent[] {
    if (this.status === 'idle' || this.status === 'completed') {
      return [];
    }

    const prevTickMs = this.lastTickMs ?? input.timestampMs;
    const dtSec = Math.max(0, (input.timestampMs - prevTickMs) / 1000);
    this.lastTickMs = input.timestampMs;

    // Strict elapsed time always advances until workout completes
    this.totalElapsedSec += dtSec;

    if (this.status === 'paused') {
      this.stepElapsedSec += dtSec;
      return [];
    }

    // Outdoor GPS auto-pause stops moving time & step progress; ignored in treadmill mode
    const autoPaused = this.mode === 'gps' && Boolean(input.isAutoPaused);
    if (autoPaused) {
      this.stepElapsedSec += dtSec;
      return [];
    }

    const events: RunnerEvent[] = [];

    // Determine distance increment
    const deltaDist = this.resolveDeltaDistance(input, dtSec);

    // Totals *before* this tick's moving contribution (elapsed was already advanced above).
    const prevTotalDist = this.totalDistanceMeters;
    const prevElapsedTotal = this.totalElapsedSec - dtSec;
    const prevMovingTotal = this.totalMovingSec;

    this.totalMovingSec += dtSec;
    this.totalDistanceMeters += deltaDist;

    // Emit any km splits crossed on this tick, interpolating the exact sub-tick crossing so
    // split times never accumulate 1-5s tick overshoot (fractional seconds carry to the next split).
    if (this.splitDistanceMeters > 0) {
      while (this.totalDistanceMeters >= this.nextSplitNumber * this.splitDistanceMeters - 1e-6) {
        const splitDist = this.splitDistanceMeters;
        const boundaryDist = this.nextSplitNumber * splitDist;
        const f =
          deltaDist > 0 ? clamp01((boundaryDist - prevTotalDist) / deltaDist) : 1;
        const crossTs = prevTickMs + f * (input.timestampMs - prevTickMs);
        const crossElapsed = prevElapsedTotal + f * dtSec;
        const crossMoving = prevMovingTotal + f * dtSec;

        const splitElapsed = Math.max(0, crossElapsed - this.lastSplitElapsedSec);
        const splitMoving = Math.max(0, crossMoving - this.lastSplitMovingSec);
        const splitPace =
          splitDist > 0 ? Math.round(((splitMoving > 0 ? splitMoving : splitElapsed) / splitDist) * 1000) : 0;

        events.push({
          type: 'km_split',
          timestampMs: Math.round(crossTs),
          splitNumber: this.nextSplitNumber,
          splitDistanceMeters: splitDist,
          totalDistanceMeters: Math.round(Math.max(boundaryDist, prevTotalDist) * 100) / 100,
          splitElapsedSec: Math.round(splitElapsed * 100) / 100,
          splitMovingSec: Math.round(splitMoving * 100) / 100,
          splitPaceSecPerKm: splitPace,
        });

        this.lastSplitElapsedSec = Math.max(this.lastSplitElapsedSec, crossElapsed);
        this.lastSplitMovingSec = Math.max(this.lastSplitMovingSec, crossMoving);
        this.lastSplitDistanceMeters = boundaryDist;
        this.nextSplitNumber++;
      }
    }

    // Step progression with exact sub-tick boundary interpolation. A single (possibly batched)
    // tick may complete several steps; leftover meters & seconds carry into the following step.
    let remDt = dtSec;
    let remDist = deltaDist;
    let segStartMs = prevTickMs;
    let endSampleRecorded = false;
    let advancedThisTick = false;
    const EPS = 1e-9;

    while (true) {
      const step = this.status === 'running' ? this.steps[this.currentStepIndex] : undefined;
      let fraction: number | null = null;

      if (step && step.duration.kind === 'distance') {
        const need = step.duration.meters - this.stepDistanceMeters;
        if (remDist >= need - 1e-6) {
          fraction = need <= 0 ? 0 : remDist > 0 ? clamp01(need / remDist) : 1;
        }
      } else if (step && step.duration.kind === 'time') {
        const need = step.duration.seconds - this.stepMovingSec;
        if (remDt >= need - 1e-6) {
          fraction = need <= 0 ? 0 : remDt > 0 ? clamp01(need / remDt) : 1;
        }
      }

      if (!step || fraction === null) {
        // Remainder of this tick stays inside the current step/lap.
        this.stepElapsedSec += remDt;
        this.stepMovingSec += remDt;
        this.stepDistanceMeters += remDist;
        this.recordGapTelemetry(input, remDt);
        if (!endSampleRecorded) {
          this.recordSampleTelemetry(input);
        }
        if (step && (!advancedThisTick || remDt > EPS)) {
          this.emitCountdownBeepsIfNeeded(step, input, events);
        }
        break;
      }

      const usedDt = remDt * fraction;
      const usedDist = remDist * fraction;
      if (step.duration.kind === 'distance') {
        this.stepDistanceMeters = Math.max(this.stepDistanceMeters, step.duration.meters);
        this.stepMovingSec += usedDt;
      } else if (step.duration.kind === 'time') {
        this.stepMovingSec = Math.max(this.stepMovingSec, step.duration.seconds);
        this.stepDistanceMeters += usedDist;
      }
      this.stepElapsedSec += usedDt;
      this.recordGapTelemetry(input, usedDt);

      remDt = Math.max(0, remDt - usedDt);
      remDist = Math.max(0, remDist - usedDist);
      // The tick's instantaneous HR/cadence sample belongs to the step active at `timestampMs`;
      // when the boundary lands exactly on the tick end it belongs to the completed step.
      if (remDt <= EPS && !endSampleRecorded) {
        this.recordSampleTelemetry(input);
        endSampleRecorded = true;
      }

      const crossMs =
        remDt <= EPS ? input.timestampMs : segStartMs + usedDt * 1000;
      segStartMs = crossMs;
      this.advanceStep(Math.round(crossMs), 'target_reached', events);
      advancedThisTick = true;

      if (this.status !== 'running') {
        break;
      }
    }

    return events;
  }

  public pressLap(timestampMs?: number): RunnerEvent[] {
    if (this.status !== 'running' && this.status !== 'paused') {
      return [];
    }

    const nowMs = timestampMs ?? this.lastTickMs ?? this.startedAtMs ?? 0;
    if (this.lastTickMs !== null && nowMs > this.lastTickMs) {
      const dtSec = (nowMs - this.lastTickMs) / 1000;
      this.totalElapsedSec += dtSec;
      this.stepElapsedSec += dtSec;
      if (this.status === 'running') {
        this.totalMovingSec += dtSec;
        this.stepMovingSec += dtSec;
      }
      this.lastTickMs = nowMs;
    }

    const events: RunnerEvent[] = [];

    if (this.steps.length === 0) {
      // Free-run manual lap split
      const lap = this.finalizeCurrentLap(`Lap ${this.laps.length + 1}`, undefined, nowMs);
      this.laps.push(lap);
      events.push({
        type: 'step_completed',
        timestampMs: nowMs,
        stepIndex: this.currentStepIndex,
        isFreeRun: true,
        reason: 'manual_lap',
        lap,
      });

      this.currentStepIndex++;
      this.stepStartedAtMs = nowMs;
      this.resetCurrentStepState();
      events.push({
        type: 'step_started',
        timestampMs: nowMs,
        stepIndex: this.currentStepIndex,
        isFreeRun: true,
        label: `Lap ${this.laps.length + 1}`,
      });
      return events;
    }

    this.advanceStep(nowMs, 'manual_lap', events);
    return events;
  }

  public pause(timestampMs?: number): void {
    if (this.status !== 'running') {
      return;
    }
    if (timestampMs !== undefined && this.lastTickMs !== null && timestampMs > this.lastTickMs) {
      const dtSec = (timestampMs - this.lastTickMs) / 1000;
      this.totalElapsedSec += dtSec;
      this.totalMovingSec += dtSec;
      this.stepElapsedSec += dtSec;
      this.stepMovingSec += dtSec;
      this.lastTickMs = timestampMs;
    }
    this.status = 'paused';
  }

  public resume(timestampMs?: number): void {
    if (this.status !== 'paused') {
      return;
    }
    if (timestampMs !== undefined && this.lastTickMs !== null && timestampMs > this.lastTickMs) {
      const dtSec = (timestampMs - this.lastTickMs) / 1000;
      this.totalElapsedSec += dtSec;
      this.stepElapsedSec += dtSec;
      this.lastTickMs = timestampMs;
    }
    this.status = 'running';
  }

  public finish(timestampMs?: number, options?: FinishWorkoutOptions): RunnerEvent[] {
    if (this.status === 'idle' || this.status === 'completed') {
      return [];
    }

    const nowMs = timestampMs ?? this.lastTickMs ?? this.startedAtMs ?? 0;
    if (this.lastTickMs !== null && nowMs > this.lastTickMs) {
      const dtSec = (nowMs - this.lastTickMs) / 1000;
      this.totalElapsedSec += dtSec;
      this.stepElapsedSec += dtSec;
      if (this.status === 'running') {
        this.totalMovingSec += dtSec;
        this.stepMovingSec += dtSec;
      }
      this.lastTickMs = nowMs;
    }

    const events: RunnerEvent[] = [];
    const currentStep = this.steps[this.currentStepIndex];

    // Record final partial step/lap if any time/distance accrued or no laps recorded yet
    if (this.stepElapsedSec > 0 || this.stepDistanceMeters > 0 || this.laps.length === 0) {
      const label = currentStep ? currentStep.label : `Lap ${this.laps.length + 1}`;
      const lap = this.finalizeCurrentLap(label, currentStep ? this.currentStepIndex : undefined, nowMs);
      this.laps.push(lap);
      events.push({
        type: 'step_completed',
        timestampMs: nowMs,
        stepIndex: this.currentStepIndex,
        isFreeRun: this.steps.length === 0,
        reason: 'workout_finished',
        step: currentStep,
        lap,
      });
    }

    if (
      options?.overrideDistanceMeters !== undefined &&
      Number.isFinite(options.overrideDistanceMeters) &&
      options.overrideDistanceMeters >= 0
    ) {
      this.totalDistanceMeters = options.overrideDistanceMeters;
    }

    this.status = 'completed';
    events.push(this.buildWorkoutCompletedEvent(nowMs));
    return events;
  }

  public getLaps(): LapSplit[] {
    return this.laps.slice();
  }

  public getSnapshot(): WorkoutRunnerSnapshot {
    const isFreeRun = this.steps.length === 0;
    const currentStep =
      this.status === 'completed' ? undefined : this.steps[this.currentStepIndex];
    const nextStep =
      this.status === 'completed' ? undefined : this.steps[this.currentStepIndex + 1];

    let stepRemainingSec: number | undefined;
    let stepRemainingMeters: number | undefined;
    let stepProgress = 0;

    if (currentStep) {
      if (currentStep.duration.kind === 'time') {
        stepRemainingSec = Math.max(0, currentStep.duration.seconds - this.stepMovingSec);
        stepProgress =
          currentStep.duration.seconds > 0
            ? Math.min(1, this.stepMovingSec / currentStep.duration.seconds)
            : 1;
      } else if (currentStep.duration.kind === 'distance') {
        stepRemainingMeters = Math.max(0, currentStep.duration.meters - this.stepDistanceMeters);
        stepProgress =
          currentStep.duration.meters > 0
            ? Math.min(1, this.stepDistanceMeters / currentStep.duration.meters)
            : 1;
      }
    }

    const currentStepPaceSecPerKm =
      this.stepDistanceMeters > 1 && this.stepMovingSec > 0
        ? Math.round((this.stepMovingSec / this.stepDistanceMeters) * 1000)
        : undefined;

    const overallPaceSecPerKm =
      this.totalDistanceMeters > 1 && this.totalMovingSec > 0
        ? Math.round((this.totalMovingSec / this.totalDistanceMeters) * 1000)
        : undefined;

    return {
      status: this.status,
      mode: this.mode,
      isFreeRun,
      currentStepIndex: this.currentStepIndex,
      totalSteps: this.steps.length,
      currentStep,
      nextStep,
      stepElapsedSec: Math.round(this.stepElapsedSec * 100) / 100,
      stepMovingSec: Math.round(this.stepMovingSec * 100) / 100,
      stepDistanceMeters: Math.round(this.stepDistanceMeters * 100) / 100,
      stepRemainingSec:
        stepRemainingSec !== undefined ? Math.round(stepRemainingSec * 100) / 100 : undefined,
      stepRemainingMeters:
        stepRemainingMeters !== undefined ? Math.round(stepRemainingMeters * 100) / 100 : undefined,
      stepProgress: Math.round(stepProgress * 1000) / 1000,
      totalElapsedSec: Math.round(this.totalElapsedSec * 100) / 100,
      totalMovingSec: Math.round(this.totalMovingSec * 100) / 100,
      totalDistanceMeters: Math.round(this.totalDistanceMeters * 100) / 100,
      currentStepPaceSecPerKm,
      overallPaceSecPerKm,
      laps: this.laps.slice(),
    };
  }

  private resolveDeltaDistance(input: RunnerTickInput, dtSec: number): number {
    if (this.mode === 'gps') {
      if (input.deltaDistanceM !== undefined) {
        return Math.max(0, input.deltaDistanceM);
      }
      if (input.cumDistanceM !== undefined) {
        const delta = Math.max(0, input.cumDistanceM - this.lastReportedCumDistanceM);
        this.lastReportedCumDistanceM = Math.max(this.lastReportedCumDistanceM, input.cumDistanceM);
        return delta;
      }
      return 0;
    }

    // Treadmill mode: no GPS dependency; accepts explicit footpod delta or optional configured pace
    if (input.deltaDistanceM !== undefined) {
      return Math.max(0, input.deltaDistanceM);
    }
    const pace = input.currentPaceSecPerKm ?? this.treadmillPaceSecPerKm;
    if (pace !== undefined && pace > 0 && dtSec > 0) {
      return (dtSec / pace) * 1000;
    }
    return 0;
  }

  private recordSampleTelemetry(input: RunnerTickInput): void {
    if (input.hrBpm !== undefined && input.hrBpm > 0) {
      this.lapAcc.hrSum += input.hrBpm;
      this.lapAcc.hrCount++;
      if (input.hrBpm > this.lapAcc.maxHr) {
        this.lapAcc.maxHr = input.hrBpm;
      }
    }
    if (input.cadenceSpm !== undefined && input.cadenceSpm > 0) {
      this.lapAcc.cadenceSum += input.cadenceSpm;
      this.lapAcc.cadenceCount++;
    }
  }

  private recordGapTelemetry(input: RunnerTickInput, dtSec: number): void {
    if (input.currentGapSecPerKm !== undefined && input.currentGapSecPerKm > 0 && dtSec > 0) {
      this.lapAcc.gapWeightedSum += input.currentGapSecPerKm * dtSec;
      this.lapAcc.gapWeightSum += dtSec;
    }
  }

  private emitCountdownBeepsIfNeeded(
    step: ExpandedStep,
    input: RunnerTickInput,
    events: RunnerEvent[],
  ): void {
    let remainingSec: number | undefined;

    if (step.duration.kind === 'time') {
      remainingSec = step.duration.seconds - this.stepMovingSec;
    } else if (step.duration.kind === 'distance') {
      const remainingMeters = step.duration.meters - this.stepDistanceMeters;
      let speedMps = 0;
      if (input.currentPaceSecPerKm && input.currentPaceSecPerKm > 0) {
        speedMps = 1000 / input.currentPaceSecPerKm;
      } else if (this.stepMovingSec > 0 && this.stepDistanceMeters > 0) {
        speedMps = this.stepDistanceMeters / this.stepMovingSec;
      }
      if (speedMps > 0.5) {
        remainingSec = remainingMeters / speedMps;
      }
    }

    if (remainingSec === undefined || remainingSec <= 0) {
      return;
    }

    const thresholds: ReadonlyArray<3 | 2 | 1> = [3, 2, 1];
    for (const sec of thresholds) {
      if (remainingSec <= sec + 1e-6 && !this.firedCountdowns.has(sec)) {
        this.firedCountdowns.add(sec);
        events.push({
          type: 'countdown_beep',
          timestampMs: input.timestampMs,
          secondsRemaining: sec,
          stepIndex: this.currentStepIndex,
          step,
        });
      }
    }
  }

  private advanceStep(
    timestampMs: number,
    reason: StepCompletionReason,
    events: RunnerEvent[],
  ): void {
    const finishedStep = this.steps[this.currentStepIndex];
    const label = finishedStep ? finishedStep.label : `Lap ${this.laps.length + 1}`;
    const lap = this.finalizeCurrentLap(label, this.currentStepIndex, timestampMs);
    this.laps.push(lap);

    events.push({
      type: 'step_completed',
      timestampMs,
      stepIndex: this.currentStepIndex,
      isFreeRun: false,
      reason,
      step: finishedStep,
      lap,
    });

    this.currentStepIndex++;
    this.stepStartedAtMs = timestampMs;
    this.resetCurrentStepState();

    const nextStep = this.steps[this.currentStepIndex];
    if (nextStep) {
      events.push({
        type: 'step_started',
        timestampMs,
        stepIndex: this.currentStepIndex,
        isFreeRun: false,
        label: nextStep.label,
        step: nextStep,
      });
    } else {
      this.status = 'completed';
      events.push(this.buildWorkoutCompletedEvent(timestampMs));
    }
  }

  private finalizeCurrentLap(label: string, stepIndex?: number, endedAtMs?: number): LapSplit {
    const dist = Math.round(this.stepDistanceMeters * 100) / 100;
    const elapsed = Math.round(this.stepElapsedSec * 100) / 100;
    const moving = Math.round(this.stepMovingSec * 100) / 100;
    const avgPaceSecPerKm =
      dist > 0 ? Math.round(((moving > 0 ? moving : elapsed) / dist) * 1000) : 0;

    return {
      lapIndex: this.laps.length,
      label,
      stepIndex,
      ...(this.stepStartedAtMs !== null ? { startedAtMs: Math.round(this.stepStartedAtMs) } : {}),
      ...(endedAtMs !== undefined ? { endedAtMs: Math.round(endedAtMs) } : {}),
      distanceMeters: dist,
      elapsedSec: elapsed,
      movingSec: moving,
      avgPaceSecPerKm,
      avgGapSecPerKm:
        this.lapAcc.gapWeightSum > 0
          ? Math.round(this.lapAcc.gapWeightedSum / this.lapAcc.gapWeightSum)
          : undefined,
      avgHr:
        this.lapAcc.hrCount > 0 ? Math.round(this.lapAcc.hrSum / this.lapAcc.hrCount) : undefined,
      maxHr: this.lapAcc.hrCount > 0 ? Math.round(this.lapAcc.maxHr) : undefined,
      avgCadenceSpm:
        this.lapAcc.cadenceCount > 0
          ? Math.round(this.lapAcc.cadenceSum / this.lapAcc.cadenceCount)
          : undefined,
    };
  }

  private buildWorkoutCompletedEvent(timestampMs: number): RunnerEvent {
    const dist = Math.round(this.totalDistanceMeters * 100) / 100;
    const elapsed = Math.round(this.totalElapsedSec * 100) / 100;
    const moving = Math.round(this.totalMovingSec * 100) / 100;
    const avgPaceSecPerKm =
      dist > 0 ? Math.round(((moving > 0 ? moving : elapsed) / dist) * 1000) : 0;

    return {
      type: 'workout_completed',
      timestampMs,
      totalDistanceMeters: dist,
      totalElapsedSec: elapsed,
      totalMovingSec: moving,
      avgPaceSecPerKm,
      laps: this.laps.slice(),
    };
  }

  private resetCurrentStepState(): void {
    this.stepElapsedSec = 0;
    this.stepMovingSec = 0;
    this.stepDistanceMeters = 0;
    this.lapAcc = createLapAccumulator();
    this.firedCountdowns.clear();
  }
}
