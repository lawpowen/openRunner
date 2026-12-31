import type { HrZone, Locale, PaceRangeSecPerKm, UnitSystem } from '../types';
import type { RunnerEvent } from './workoutRunner';

const METERS_PER_MILE = 1609.344;

export type PaceAlertKind = 'too_fast' | 'too_slow';

export type CoachCueType =
  | 'too_fast'
  | 'too_slow'
  | 'hr_too_high'
  | 'hr_too_low'
  | 'cadence_too_low'
  | 'step_started'
  | 'countdown_beep'
  | 'step_completed'
  | 'km_split'
  | 'workout_completed';

export interface HrZoneInfo {
  zone: HrZone;
  zoneNumber: 1 | 2 | 3 | 4 | 5;
  labelZh: string;
  labelEn: string;
  minBpm: number;
  maxBpm: number;
}

export interface CoachCueBiometrics {
  avgHr?: number;
  hrZone?: string;
  avgCadenceSpm?: number;
  announceHr?: boolean;
  announceCadence?: boolean;
}

export interface BiometricAlertConfig {
  /** Ignore HR alerts during the first N seconds of the run. Default: 60 */
  hrGraceSec?: number;
  /** Continuous seconds outside target HR range + margin before firing. Default: 15 */
  hrDwellSec?: number;
  /** Minimum cooldown seconds between HR alerts. Default: 45 */
  hrCooldownSec?: number;
  /** Ignore cadence alerts during the first N seconds of the run. Default: 45 */
  cadenceGraceSec?: number;
  /** Continuous seconds below target cadence - margin before firing. Default: 15 */
  cadenceDwellSec?: number;
  /** Minimum cooldown seconds between cadence alerts. Default: 60 */
  cadenceCooldownSec?: number;
  /** Hysteresis margin in BPM outside [min, max] target HR range. Default: 3 */
  hrMarginBpm?: number;
  /** Hysteresis margin in SPM below targetMinCadenceSpm. Default: 4 */
  cadenceMarginSpm?: number;
}

export interface BiometricAlertInput {
  elapsedSec: number;
  locale: Locale;
  liveHrBpm?: number;
  targetHrRange?: [number, number];
  hrZoneLabel?: string;
  hrAlertEnabled: boolean;
  liveCadenceSpm?: number;
  targetMinCadenceSpm?: number;
  cadenceAlertEnabled: boolean;
  moving: boolean;
}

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
    hrBpm?: number;
    hrZone?: string;
    targetHrRange?: [number, number];
    cadenceSpm?: number;
    targetMinCadenceSpm?: number;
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
  /** Suppress evaluation when live GPS/pace confidence is warming or low */
  isLowConfidence?: boolean;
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

    if (input.isPaused || input.isLowConfidence || !input.targetPaceRangeSecPerKm) {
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
 * Computes the heart rate zone (Z1–Z5) and BPM boundaries for a given heart rate.
 *
 * Uses Karvonen Heart Rate Reserve (`restingHr + pct * (maxHr - restingHr)`) when
 * valid `restingHr` (35..95) and `maxHr` (130..230) are provided; otherwise uses
 * `%maxHr` (default `maxHr = 190`).
 *
 * Zone thresholds:
 * - Z1: <60% HRR / <65% maxHr
 * - Z2: 60–70% HRR / 65–75% maxHr
 * - Z3: 70–80% HRR / 75–84% maxHr
 * - Z4: 80–90% HRR / 84–92% maxHr
 * - Z5: >=90% HRR / >=92% maxHr
 */
export function computeHrZoneForBpm(
  hrBpm: number,
  maxHr?: number,
  restingHr?: number,
): HrZoneInfo {
  const validMax =
    maxHr !== undefined && Number.isFinite(maxHr) && maxHr >= 130 && maxHr <= 230
      ? Math.round(maxHr)
      : undefined;
  const validRest =
    restingHr !== undefined && Number.isFinite(restingHr) && restingHr >= 35 && restingHr <= 95
      ? Math.round(restingHr)
      : undefined;

  const useKarvonen = validMax !== undefined && validRest !== undefined && validMax > validRest;
  const effectiveMax = validMax ?? 190;

  const bpmAt = (pct: number): number =>
    useKarvonen
      ? Math.round(validRest! + pct * (validMax! - validRest!))
      : Math.round(pct * effectiveMax);

  const z1Min = useKarvonen ? validRest! : 0;
  const z2Min = bpmAt(useKarvonen ? 0.6 : 0.65);
  const z3Min = bpmAt(useKarvonen ? 0.7 : 0.75);
  const z4Min = bpmAt(useKarvonen ? 0.8 : 0.84);
  const z5Min = bpmAt(useKarvonen ? 0.9 : 0.92);

  if (hrBpm < z2Min) {
    return {
      zone: 'Z1',
      zoneNumber: 1,
      labelZh: '恢复',
      labelEn: 'Recovery',
      minBpm: z1Min,
      maxBpm: z2Min - 1,
    };
  }
  if (hrBpm < z3Min) {
    return {
      zone: 'Z2',
      zoneNumber: 2,
      labelZh: '有氧',
      labelEn: 'Aerobic',
      minBpm: z2Min,
      maxBpm: z3Min - 1,
    };
  }
  if (hrBpm < z4Min) {
    return {
      zone: 'Z3',
      zoneNumber: 3,
      labelZh: '节奏',
      labelEn: 'Tempo',
      minBpm: z3Min,
      maxBpm: z4Min - 1,
    };
  }
  if (hrBpm < z5Min) {
    return {
      zone: 'Z4',
      zoneNumber: 4,
      labelZh: '阈值',
      labelEn: 'Threshold',
      minBpm: z4Min,
      maxBpm: z5Min - 1,
    };
  }
  return {
    zone: 'Z5',
    zoneNumber: 5,
    labelZh: '最大摄氧',
    labelEn: 'VO2 Max',
    minBpm: z5Min,
    maxBpm: effectiveMax,
  };
}

type HrViolationKind = 'hr_too_high' | 'hr_too_low';

/**
 * Pure stateful anti-spam voice coaching policy for live heart rate and cadence alerts.
 *
 * Enforces separate grace periods, continuous out-of-zone dwell timers with hysteresis
 * recovery, and cooldowns for both HR and cadence cues.
 */
export class BiometricAlertPolicy {
  private readonly hrGraceSec: number;
  private readonly hrDwellSec: number;
  private readonly hrCooldownSec: number;
  private readonly cadenceGraceSec: number;
  private readonly cadenceDwellSec: number;
  private readonly cadenceCooldownSec: number;
  private readonly hrMarginBpm: number;
  private readonly cadenceMarginSpm: number;

  private lastElapsedSec: number | null = null;
  private hrViolationKind: HrViolationKind | null = null;
  private hrViolationSec = 0;
  private lastHrAlertSec: number | null = null;

  private cadenceViolationActive = false;
  private cadenceViolationSec = 0;
  private lastCadenceAlertSec: number | null = null;

  constructor(config: BiometricAlertConfig = {}) {
    this.hrGraceSec = config.hrGraceSec ?? 60;
    this.hrDwellSec = config.hrDwellSec ?? 15;
    this.hrCooldownSec = config.hrCooldownSec ?? 45;
    this.cadenceGraceSec = config.cadenceGraceSec ?? 45;
    this.cadenceDwellSec = config.cadenceDwellSec ?? 15;
    this.cadenceCooldownSec = config.cadenceCooldownSec ?? 60;
    this.hrMarginBpm = config.hrMarginBpm ?? 3;
    this.cadenceMarginSpm = config.cadenceMarginSpm ?? 4;
  }

  public reset(): void {
    this.lastElapsedSec = null;
    this.hrViolationKind = null;
    this.hrViolationSec = 0;
    this.lastHrAlertSec = null;
    this.cadenceViolationActive = false;
    this.cadenceViolationSec = 0;
    this.lastCadenceAlertSec = null;
  }

  public evaluate(input: BiometricAlertInput): CoachCue | null {
    const dtSec =
      this.lastElapsedSec !== null ? Math.max(0, input.elapsedSec - this.lastElapsedSec) : 0;
    this.lastElapsedSec = input.elapsedSec;

    if (!input.moving) {
      this.clearHrViolation();
      this.clearCadenceViolation();
      return null;
    }

    const hrCue = this.evaluateHr(input, dtSec);
    const cadenceCue = this.evaluateCadence(input, dtSec);

    return hrCue ?? cadenceCue;
  }

  private evaluateHr(input: BiometricAlertInput, dtSec: number): CoachCue | null {
    if (
      !input.hrAlertEnabled ||
      input.liveHrBpm === undefined ||
      !Number.isFinite(input.liveHrBpm) ||
      input.liveHrBpm <= 0 ||
      !input.targetHrRange
    ) {
      this.clearHrViolation();
      return null;
    }

    if (input.elapsedSec < this.hrGraceSec - 1e-6) {
      this.clearHrViolation();
      return null;
    }

    const hr = input.liveHrBpm;
    const lowBound = Math.min(input.targetHrRange[0], input.targetHrRange[1]);
    const highBound = Math.max(input.targetHrRange[0], input.targetHrRange[1]);
    const highTrigger = highBound + this.hrMarginBpm;
    const lowTrigger = lowBound - this.hrMarginBpm;

    let detected: HrViolationKind | null = null;
    if (hr > highTrigger) {
      detected = 'hr_too_high';
    } else if (hr < lowTrigger) {
      detected = 'hr_too_low';
    } else if (this.hrViolationKind === 'hr_too_high' && hr > highBound) {
      // Hysteresis: remain in violation until recovered inside target range
      detected = 'hr_too_high';
    } else if (this.hrViolationKind === 'hr_too_low' && hr < lowBound) {
      detected = 'hr_too_low';
    }

    if (detected === null) {
      this.clearHrViolation();
      return null;
    }

    if (detected !== this.hrViolationKind) {
      this.hrViolationKind = detected;
      this.hrViolationSec = 0;
      return null;
    }

    this.hrViolationSec += dtSec;
    if (this.hrViolationSec < this.hrDwellSec - 1e-6) {
      return null;
    }

    if (
      this.lastHrAlertSec !== null &&
      input.elapsedSec - this.lastHrAlertSec < this.hrCooldownSec - 1e-6
    ) {
      return null;
    }

    this.lastHrAlertSec = input.elapsedSec;
    this.clearHrViolation();

    const roundedHr = Math.round(hr);
    const zoneLabel = input.hrZoneLabel?.trim();
    const targetDescZh = zoneLabel ? `${zoneLabel} 区间` : `${Math.round(lowBound)} 到 ${Math.round(highBound)} 区间`;
    const targetDescEn = zoneLabel ? `${zoneLabel} zone` : 'target zone';

    if (detected === 'hr_too_high') {
      return {
        type: 'hr_too_high',
        priority: 'normal',
        timestampMs: Math.round(input.elapsedSec * 1000),
        i18nKey: 'coach.hr_too_high',
        params: {
          hr: roundedHr,
          targetZone: zoneLabel ?? `${Math.round(lowBound)}-${Math.round(highBound)}`,
          locale: input.locale,
        },
        text: {
          'zh-CN': `心率 ${roundedHr}，偏高，放慢脚步回到 ${targetDescZh}`,
          en: `Heart rate ${roundedHr}, above ${targetDescEn}, ease back`,
        },
        meta: {
          hrBpm: roundedHr,
          hrZone: zoneLabel,
          targetHrRange: [Math.round(lowBound), Math.round(highBound)],
        },
      };
    }

    return {
      type: 'hr_too_low',
      priority: 'normal',
      timestampMs: Math.round(input.elapsedSec * 1000),
      i18nKey: 'coach.hr_too_low',
      params: {
        hr: roundedHr,
        targetZone: zoneLabel ?? `${Math.round(lowBound)}-${Math.round(highBound)}`,
        locale: input.locale,
      },
      text: {
        'zh-CN': `心率 ${roundedHr}，偏低，适当提速进入 ${targetDescZh}`,
        en: `Heart rate ${roundedHr}, below ${targetDescEn}, lift the effort`,
      },
      meta: {
        hrBpm: roundedHr,
        hrZone: zoneLabel,
        targetHrRange: [Math.round(lowBound), Math.round(highBound)],
      },
    };
  }

  private evaluateCadence(input: BiometricAlertInput, dtSec: number): CoachCue | null {
    if (
      !input.cadenceAlertEnabled ||
      input.liveCadenceSpm === undefined ||
      !Number.isFinite(input.liveCadenceSpm) ||
      input.liveCadenceSpm <= 0 ||
      input.targetMinCadenceSpm === undefined ||
      !Number.isFinite(input.targetMinCadenceSpm) ||
      input.targetMinCadenceSpm <= 0
    ) {
      this.clearCadenceViolation();
      return null;
    }

    if (input.elapsedSec < this.cadenceGraceSec - 1e-6) {
      this.clearCadenceViolation();
      return null;
    }

    const cadence = input.liveCadenceSpm;
    const target = input.targetMinCadenceSpm;
    const triggerBelow = target - this.cadenceMarginSpm;

    const isLow = this.cadenceViolationActive
      ? cadence < target
      : cadence < triggerBelow;

    if (!isLow) {
      this.clearCadenceViolation();
      return null;
    }

    if (!this.cadenceViolationActive) {
      this.cadenceViolationActive = true;
      this.cadenceViolationSec = 0;
      return null;
    }

    this.cadenceViolationSec += dtSec;
    if (this.cadenceViolationSec < this.cadenceDwellSec - 1e-6) {
      return null;
    }

    if (
      this.lastCadenceAlertSec !== null &&
      input.elapsedSec - this.lastCadenceAlertSec < this.cadenceCooldownSec - 1e-6
    ) {
      return null;
    }

    this.lastCadenceAlertSec = input.elapsedSec;
    this.clearCadenceViolation();

    const roundedCad = Math.round(cadence);
    const roundedTarget = Math.round(target);

    return {
      type: 'cadence_too_low',
      priority: 'normal',
      timestampMs: Math.round(input.elapsedSec * 1000),
      i18nKey: 'coach.cadence_too_low',
      params: {
        cadence: roundedCad,
        targetCadence: roundedTarget,
        locale: input.locale,
      },
      text: {
        'zh-CN': `步频 ${roundedCad}，偏低，尝试小步快频提升到 ${roundedTarget} 以上`,
        en: `Cadence ${roundedCad}, low, shorten stride toward ${roundedTarget}`,
      },
      meta: {
        cadenceSpm: roundedCad,
        targetMinCadenceSpm: roundedTarget,
      },
    };
  }

  private clearHrViolation(): void {
    this.hrViolationKind = null;
    this.hrViolationSec = 0;
  }

  private clearCadenceViolation(): void {
    this.cadenceViolationActive = false;
    this.cadenceViolationSec = 0;
  }
}

function formatBiometricSuffix(biometrics?: CoachCueBiometrics): {
  en: string;
  zh: string;
  avgHr?: number;
  hrZone?: string;
  avgCadenceSpm?: number;
} {
  if (!biometrics) {
    return { en: '', zh: '' };
  }

  const enParts: string[] = [];
  const zhParts: string[] = [];
  let avgHr: number | undefined;
  let hrZone: string | undefined;
  let avgCadenceSpm: number | undefined;

  if (
    biometrics.announceHr &&
    biometrics.avgHr !== undefined &&
    Number.isFinite(biometrics.avgHr) &&
    biometrics.avgHr > 0
  ) {
    avgHr = Math.round(biometrics.avgHr);
    hrZone = biometrics.hrZone?.trim() || undefined;
    enParts.push(hrZone ? `Heart rate ${avgHr}, ${hrZone}.` : `Heart rate ${avgHr}.`);
    zhParts.push(hrZone ? `，心率${avgHr}（${hrZone}）` : `，心率${avgHr}`);
  }

  if (
    biometrics.announceCadence &&
    biometrics.avgCadenceSpm !== undefined &&
    Number.isFinite(biometrics.avgCadenceSpm) &&
    biometrics.avgCadenceSpm > 0
  ) {
    avgCadenceSpm = Math.round(biometrics.avgCadenceSpm);
    enParts.push(`Cadence ${avgCadenceSpm}.`);
    zhParts.push(`，步频${avgCadenceSpm}`);
  }

  return {
    en: enParts.length > 0 ? ` ${enParts.join(' ')}` : '',
    zh: zhParts.join(''),
    avgHr,
    hrZone,
    avgCadenceSpm,
  };
}

/**
 * Converts a RunnerEvent from WorkoutRunnerEngine into a bilingual CoachCue ready for TTS/haptics.
 */
export function buildCoachCueFromRunnerEvent(
  event: RunnerEvent,
  unitSystem: UnitSystem = 'metric',
  biometrics?: CoachCueBiometrics,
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
      const bio = formatBiometricSuffix(biometrics);
      const baseEn = pace
        ? `${event.lap.label} complete. Lap pace ${pace.en}.`
        : `${event.lap.label} complete.`;
      const baseZh = pace
        ? `${event.lap.label}完成，本段配速${pace.zh}`
        : `${event.lap.label}完成`;
      return {
        type: 'step_completed',
        priority: 'normal',
        timestampMs: event.timestampMs,
        i18nKey: 'coach.step_complete',
        params: {
          label: event.lap.label,
          pace: pace?.formatted ?? '',
          ...(bio.avgHr !== undefined ? { avgHr: bio.avgHr } : {}),
          ...(bio.hrZone !== undefined ? { hrZone: bio.hrZone } : {}),
          ...(bio.avgCadenceSpm !== undefined ? { avgCadenceSpm: bio.avgCadenceSpm } : {}),
        },
        text: {
          en: `${baseEn}${bio.en}`,
          'zh-CN': `${baseZh}${bio.zh}。`,
        },
        meta: {
          stepIndex: event.stepIndex,
          stepLabel: event.lap.label,
          actualPaceSecPerKm: event.lap.avgPaceSecPerKm || undefined,
          ...(bio.avgHr !== undefined ? { hrBpm: bio.avgHr } : {}),
          ...(bio.hrZone !== undefined ? { hrZone: bio.hrZone } : {}),
          ...(bio.avgCadenceSpm !== undefined ? { cadenceSpm: bio.avgCadenceSpm } : {}),
        },
      };
    }

    case 'km_split': {
      const pace = formatSpokenPace(event.splitPaceSecPerKm, unitSystem);
      const secPerUnit =
        unitSystem === 'imperial'
          ? Math.round((event.splitPaceSecPerKm * METERS_PER_MILE) / 1000)
          : Math.round(event.splitPaceSecPerKm);
      const mins = Math.floor(secPerUnit / 60);
      const secs = secPerUnit % 60;
      const unitEn = unitSystem === 'imperial' ? 'Mile' : 'Kilometer';
      const unitZh = unitSystem === 'imperial' ? '英里' : '公里';
      const bio = formatBiometricSuffix(biometrics);
      return {
        type: 'km_split',
        priority: 'low',
        timestampMs: event.timestampMs,
        i18nKey: 'coach.km_split',
        params: {
          splitNumber: event.splitNumber,
          pace: pace.formatted,
          ...(bio.avgHr !== undefined ? { avgHr: bio.avgHr } : {}),
          ...(bio.hrZone !== undefined ? { hrZone: bio.hrZone } : {}),
          ...(bio.avgCadenceSpm !== undefined ? { avgCadenceSpm: bio.avgCadenceSpm } : {}),
        },
        text: {
          en: `${unitEn} ${event.splitNumber} complete. Last ${unitEn.toLowerCase()} pace ${mins} ${secs === 0 ? 'flat' : secs}.${bio.en}`,
          'zh-CN': `已完成第${event.splitNumber}${unitZh}，上一${unitZh}配速${mins}分${secs === 0 ? '整' : `${secs}秒`}${bio.zh}。`,
        },
        meta: {
          actualPaceSecPerKm: event.splitPaceSecPerKm,
          ...(bio.avgHr !== undefined ? { hrBpm: bio.avgHr } : {}),
          ...(bio.hrZone !== undefined ? { hrZone: bio.hrZone } : {}),
          ...(bio.avgCadenceSpm !== undefined ? { cadenceSpm: bio.avgCadenceSpm } : {}),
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
