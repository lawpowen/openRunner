import type { PaceRangeSecPerKm, UnitSystem } from '../types';
import type { RunnerEvent } from './workoutRunner';

const METERS_PER_MILE = 1609.344;

export type PaceAlertKind = 'too_fast' | 'too_slow';

export type CoachCueType =
  | 'too_fast'
  | 'too_slow'
  | 'step_started'
  | 'countdown_beep'
  | 'step_completed'
  | 'km_split'
  | 'workout_completed';

export interface CoachCue {
  type: CoachCueType;
  priority: 'high' | 'normal' | 'low';
  timestampMs: number;
  i18nKey: string;
  params: Record<string, string | number>;
  text: {
    en: string;
    'zh-CN': string;
  };
  meta?: {
    stepIndex?: number;
    stepLabel?: string;
    metricUsed?: 'pace' | 'gap';
    actualPaceSecPerKm?: number;
    targetRangeSecPerKm?: PaceRangeSecPerKm;
    deltaSecPerKm?: number;
    secondsRemaining?: number;
  };
}

export interface PaceAlertPolicyConfig {
  /** Ignore pace deviations during the first N seconds of every step. Default: 15 */
  graceWindowSec?: number;
  /** Continuous seconds outside target+tolerance required before firing. Default: 12 */
  outOfZoneDurationSec?: number;
  /** Minimum cooldown seconds after firing a pace correction cue. Default: 45 */
  cooldownSec?: number;
  /** Tolerance margin (sec/km) around [min, max] target range. Default: 5 */
  toleranceSecPerKm?: number;
  /** Use Grade Adjusted Pace (GAP) instead of raw pace when provided. Default: false */
  useGapWhenAvailable?: boolean;
  /** Display unit system for spoken pace formatting. Default: 'metric' */
  unitSystem?: UnitSystem;
}

export interface PaceAlertEvaluationInput {
  timestampMs: number;
  stepIndex: number;
  stepLabel?: string;
  /** Active moving seconds elapsed within the current step */
  stepElapsedSec: number;
  /** Target pace range [fastestSecPerKm, slowestSecPerKm]; omit for free-pace steps */
  targetPaceRangeSecPerKm?: PaceRangeSecPerKm;
  /** Current smoothed pace in sec/km */
  currentPaceSecPerKm?: number;
  /** Current Grade Adjusted Pace in sec/km */
  currentGapSecPerKm?: number;
  /** Suppress evaluation while paused */
  isPaused?: boolean;
}

function formatSpokenPace(secPerKm: number, unitSystem: UnitSystem): {
  en: string;
  zh: string;
  formatted: string;
} {
  const secPerUnit =
    unitSystem === 'imperial' ? Math.round((secPerKm * METERS_PER_MILE) / 1000) : Math.round(secPerKm);
  const mins = Math.floor(secPerUnit / 60);
  const secs = secPerUnit % 60;
  const formatted = `${mins}:${secs.toString().padStart(2, '0')}`;
  const unitEn = unitSystem === 'imperial' ? 'per mile' : 'per kilometer';
  const unitZh = unitSystem === 'imperial' ? '每英里' : '每公里';
  return {
    formatted,
    en: `${mins} ${secs === 0 ? 'flat' : secs} ${unitEn}`,
    zh: `${unitZh}${mins}分${secs}秒`,
  };
}

function formatSpokenRange(range: PaceRangeSecPerKm, unitSystem: UnitSystem): {
  formatted: string;
  en: string;
  zh: string;
} {
  const fast = formatSpokenPace(range[0], unitSystem);
  const slow = formatSpokenPace(range[1], unitSystem);
  const unitLabel = unitSystem === 'imperial' ? '/mi' : '/km';
  return {
    formatted: `${fast.formatted}-${slow.formatted}${unitLabel}`,
    en: `${fast.formatted} to ${slow.formatted} ${unitSystem === 'imperial' ? 'per mile' : 'per kilometer'}`,
    zh: `${fast.formatted}到${slow.formatted}`,
  };
}

/**
 * Anti-spam voice coaching pace alert policy with:
 * - Step-start acceleration/deceleration grace window (default 15s)
 * - Hysteresis tolerance margin + continuous out-of-zone dwell timer (default 12s)
 * - Per-step cooldown enforcement (default 45s) with clean reset on step transitions
 * - Optional Grade Adjusted Pace (GAP) mode for hilly routes
 */
export class PaceAlertPolicy {
  private readonly graceWindowSec: number;
  private readonly outOfZoneDurationSec: number;
  private readonly cooldownSec: number;
  private readonly toleranceSecPerKm: number;
  private useGapWhenAvailable: boolean;
  private unitSystem: UnitSystem;

  private currentStepIndex: number | null = null;
  private violationKind: PaceAlertKind | null = null;
  private violationAccumulatedSec = 0;
  private lastEvalMs: number | null = null;
  private lastAlertAtMs: number | null = null;

  constructor(config: PaceAlertPolicyConfig = {}) {
    this.graceWindowSec = config.graceWindowSec ?? 15;
    this.outOfZoneDurationSec = config.outOfZoneDurationSec ?? 12;
    this.cooldownSec = config.cooldownSec ?? 45;
    this.toleranceSecPerKm = config.toleranceSecPerKm ?? 5;
    this.useGapWhenAvailable = config.useGapWhenAvailable ?? false;
    this.unitSystem = config.unitSystem ?? 'metric';
  }

  public setUseGapWhenAvailable(enabled: boolean): void {
    this.useGapWhenAvailable = enabled;
  }

  public setUnitSystem(unitSystem: UnitSystem): void {
    this.unitSystem = unitSystem;
  }

  public reset(): void {
    this.currentStepIndex = null;
    this.violationKind = null;
    this.violationAccumulatedSec = 0;
    this.lastEvalMs = null;
    this.lastAlertAtMs = null;
  }

  public resetForStep(stepIndex: number): void {
    this.currentStepIndex = stepIndex;
    this.violationKind = null;
    this.violationAccumulatedSec = 0;
    this.lastEvalMs = null;
    this.lastAlertAtMs = null;
  }

  public evaluate(input: PaceAlertEvaluationInput): CoachCue | null {
    // Cleanly reset grace, violation accumulator, and cooldown whenever the workout step changes
    if (this.currentStepIndex !== input.stepIndex) {
      this.resetForStep(input.stepIndex);
    }

    const prevEvalMs = this.lastEvalMs;
    this.lastEvalMs = input.timestampMs;

    if (input.isPaused || !input.targetPaceRangeSecPerKm) {
      this.clearViolation();
      return null;
    }

    // Select active pace metric (GAP if enabled and available, else raw smoothed pace)
    let metricUsed: 'pace' | 'gap' = 'pace';
    let measuredPace: number | undefined;
    if (
      this.useGapWhenAvailable &&
      input.currentGapSecPerKm !== undefined &&
      input.currentGapSecPerKm > 0
    ) {
      metricUsed = 'gap';
      measuredPace = input.currentGapSecPerKm;
    } else if (input.currentPaceSecPerKm !== undefined && input.currentPaceSecPerKm > 0) {
      metricUsed = 'pace';
      measuredPace = input.currentPaceSecPerKm;
    }

    if (measuredPace === undefined) {
      this.clearViolation();
      return null;
    }

    // Grace window at start of every step
    if (input.stepElapsedSec < this.graceWindowSec - 1e-6) {
      this.clearViolation();
      return null;
    }

    const [fastBound, slowBound] = input.targetPaceRangeSecPerKm;
    const minAllowed = Math.min(fastBound, slowBound) - this.toleranceSecPerKm;
    const maxAllowed = Math.max(fastBound, slowBound) + this.toleranceSecPerKm;

    let detected: PaceAlertKind | null = null;
    if (measuredPace < minAllowed) {
      detected = 'too_fast';
    } else if (measuredPace > maxAllowed) {
      detected = 'too_slow';
    }

    if (detected === null) {
      this.clearViolation();
      return null;
    }

    if (detected !== this.violationKind) {
      // Transitioned into a new violation direction: start continuous timer at 0s
      this.violationKind = detected;
      this.violationAccumulatedSec = 0;
      return null;
    }

    const dtSec = prevEvalMs !== null ? Math.max(0, (input.timestampMs - prevEvalMs) / 1000) : 0;
    this.violationAccumulatedSec += dtSec;

    if (this.violationAccumulatedSec < this.outOfZoneDurationSec - 1e-6) {
      return null;
    }

    // Enforce cooldown after firing a pace alert
    if (this.lastAlertAtMs !== null) {
      const sinceLastAlertSec = (input.timestampMs - this.lastAlertAtMs) / 1000;
      if (sinceLastAlertSec < this.cooldownSec - 1e-6) {
        return null;
      }
    }

    // Fire structured CoachCue
    this.lastAlertAtMs = input.timestampMs;
    this.clearViolation();

    const paceStr = formatSpokenPace(measuredPace, this.unitSystem);
    const rangeStr = formatSpokenRange(input.targetPaceRangeSecPerKm, this.unitSystem);
    const deltaSec =
      detected === 'too_fast'
        ? Math.round(Math.min(fastBound, slowBound) - measuredPace)
        : Math.round(measuredPace - Math.max(fastBound, slowBound));

    const metricLabelEn = metricUsed === 'gap' ? 'Grade adjusted pace' : 'Current pace';
    const metricLabelZh = metricUsed === 'gap' ? '等强配速' : '当前配速';

    if (detected === 'too_fast') {
      return {
        type: 'too_fast',
        priority: 'normal',
        timestampMs: input.timestampMs,
        i18nKey: 'coach.too_fast',
        params: {
          pace: paceStr.formatted,
          targetRange: rangeStr.formatted,
          deltaSec,
          metric: metricUsed,
        },
        text: {
          en: `Ease off slightly. ${metricLabelEn} ${paceStr.en}, target ${rangeStr.en}.`,
          'zh-CN': `配速偏快，请稍放慢。${metricLabelZh}${paceStr.zh}，目标${rangeStr.zh}。`,
        },
        meta: {
          stepIndex: input.stepIndex,
          stepLabel: input.stepLabel,
          metricUsed,
          actualPaceSecPerKm: Math.round(measuredPace),
          targetRangeSecPerKm: input.targetPaceRangeSecPerKm,
          deltaSecPerKm: deltaSec,
        },
      };
    }

    return {
      type: 'too_slow',
      priority: 'normal',
      timestampMs: input.timestampMs,
      i18nKey: 'coach.too_slow',
      params: {
        pace: paceStr.formatted,
        targetRange: rangeStr.formatted,
        deltaSec,
        metric: metricUsed,
      },
      text: {
        en: `Pick it up slightly. ${metricLabelEn} ${paceStr.en}, target ${rangeStr.en}.`,
        'zh-CN': `配速偏慢，请稍微提速。${metricLabelZh}${paceStr.zh}，目标${rangeStr.zh}。`,
      },
      meta: {
        stepIndex: input.stepIndex,
        stepLabel: input.stepLabel,
        metricUsed,
        actualPaceSecPerKm: Math.round(measuredPace),
        targetRangeSecPerKm: input.targetPaceRangeSecPerKm,
        deltaSecPerKm: deltaSec,
      },
    };
  }

  private clearViolation(): void {
    this.violationKind = null;
    this.violationAccumulatedSec = 0;
  }
}

/**
 * Converts a RunnerEvent from WorkoutRunnerEngine into a bilingual CoachCue ready for TTS/haptics.
 */
export function buildCoachCueFromRunnerEvent(
  event: RunnerEvent,
  unitSystem: UnitSystem = 'metric',
): CoachCue {
  switch (event.type) {
    case 'step_started': {
      const targetRange = event.step?.resolvedPaceRangeSecPerKm;
      const rangeStr = targetRange ? formatSpokenRange(targetRange, unitSystem) : undefined;
      const customCue = event.step?.audioCue;
      return {
        type: 'step_started',
        priority: 'high',
        timestampMs: event.timestampMs,
        i18nKey: 'coach.step_start',
        params: {
          label: event.label,
          targetRange: rangeStr?.formatted ?? '',
        },
        text: {
          en: customCue
            ? `${event.label}. ${customCue}`
            : rangeStr
              ? `Starting ${event.label}. Target pace ${rangeStr.en}.`
              : `Starting ${event.label}.`,
          'zh-CN': rangeStr
            ? `开始${event.label}，目标配速${rangeStr.zh}。`
            : `开始${event.label}。`,
        },
        meta: {
          stepIndex: event.stepIndex,
          stepLabel: event.label,
          targetRangeSecPerKm: targetRange,
        },
      };
    }

    case 'countdown_beep':
      return {
        type: 'countdown_beep',
        priority: 'high',
        timestampMs: event.timestampMs,
        i18nKey: 'coach.countdown',
        params: { seconds: event.secondsRemaining },
        text: {
          en: `${event.secondsRemaining}`,
          'zh-CN': `${event.secondsRemaining}`,
        },
        meta: {
          stepIndex: event.stepIndex,
          stepLabel: event.step.label,
          secondsRemaining: event.secondsRemaining,
        },
      };

    case 'step_completed': {
      const pace =
        event.lap.avgPaceSecPerKm > 0
          ? formatSpokenPace(event.lap.avgPaceSecPerKm, unitSystem)
          : undefined;
      return {
        type: 'step_completed',
        priority: 'normal',
        timestampMs: event.timestampMs,
        i18nKey: 'coach.step_complete',
        params: {
          label: event.lap.label,
          pace: pace?.formatted ?? '',
        },
        text: {
          en: pace
            ? `${event.lap.label} complete. Lap pace ${pace.en}.`
            : `${event.lap.label} complete.`,
          'zh-CN': pace
            ? `${event.lap.label}完成，本段配速${pace.zh}。`
            : `${event.lap.label}完成。`,
        },
        meta: {
          stepIndex: event.stepIndex,
          stepLabel: event.lap.label,
          actualPaceSecPerKm: event.lap.avgPaceSecPerKm || undefined,
        },
      };
    }

    case 'km_split': {
      const pace = formatSpokenPace(event.splitPaceSecPerKm, unitSystem);
      const unitEn = unitSystem === 'imperial' ? 'Mile' : 'Kilometer';
      const unitZh = unitSystem === 'imperial' ? '英里' : '公里';
      return {
        type: 'km_split',
        priority: 'low',
        timestampMs: event.timestampMs,
        i18nKey: 'coach.km_split',
        params: {
          splitNumber: event.splitNumber,
          pace: pace.formatted,
        },
        text: {
          en: `${unitEn} ${event.splitNumber}, pace ${pace.en}.`,
          'zh-CN': `第${event.splitNumber}${unitZh}，配速${pace.zh}。`,
        },
        meta: {
          actualPaceSecPerKm: event.splitPaceSecPerKm,
        },
      };
    }

    case 'workout_completed': {
      const distKm = (event.totalDistanceMeters / 1000).toFixed(2);
      const pace =
        event.avgPaceSecPerKm > 0
          ? formatSpokenPace(event.avgPaceSecPerKm, unitSystem)
          : undefined;
      return {
        type: 'workout_completed',
        priority: 'high',
        timestampMs: event.timestampMs,
        i18nKey: 'coach.workout_complete',
        params: {
          distanceKm: distKm,
          pace: pace?.formatted ?? '',
        },
        text: {
          en: pace
            ? `Workout complete. Total distance ${distKm} kilometers, average pace ${pace.en}.`
            : `Workout complete. Great job!`,
          'zh-CN': pace
            ? `训练完成！总距离${distKm}公里，平均配速${pace.zh}。`
            : `训练完成！干得漂亮！`,
        },
        meta: {
          actualPaceSecPerKm: event.avgPaceSecPerKm || undefined,
        },
      };
    }
  }
}
