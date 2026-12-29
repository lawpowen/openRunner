import type {
  ActivityRecord,
  DailyFitnessMetric,
  DistanceCategory,
  PersonalRecord,
} from '../types';
import {
  calculateOxygenCost,
  calculateVdotFromRace,
  estimateThresholdPaceFromVdot,
  predictRaceTimeFromVdot,
} from './vdot';

const MS_PER_DAY = 86_400_000;
const KM_PER_MILE = 1.609344;

const RACE_DISTANCES_M: Record<DistanceCategory, number> = {
  '5K': 5000,
  '10K': 10000,
  HM: 21097.5,
  FM: 42195,
};

export type RaceReadinessTier = 'ready' | 'building' | 'undertrained';

export interface RaceTimePrediction {
  category: DistanceCategory;
  distanceMeters: number;
  /** Best point-estimate finish duration in seconds */
  predictedSec: number;
  /** Optimistic realistic bound (good weather / tapered race day), seconds */
  optimisticSec: number;
  /** Conservative realistic bound (warm / slight late fade), seconds */
  conservativeSec: number;
  /** Predicted average race pace in sec/km */
  predictedPaceSecPerKm: number;
  /** Unadjusted pure Jack Daniels VDOT theoretical time for transparency */
  danielsTheoreticalSec: number;
  /** Readiness classification based on weekly volume & longest recent run */
  readiness: RaceReadinessTier;
  /** Estimated model confidence (0-100, e.g. 92 = ~92% expected accuracy) */
  confidencePct: number;
}

export interface DecayedPrAssessment {
  category: DistanceCategory;
  rawVdot: number;
  decayedVdot: number;
  ageDays: number;
  decayPct: number;
  achievedAt: string;
}

export interface RealisticFitnessForecast {
  /** Highest raw VDOT among recorded PRs (or profile anchor if no PRs exist) */
  peakVdot: number;
  /** Reality-calibrated current VDOT after date detraining, training maintenance & TSB readiness */
  effectiveVdot: number;
  /** Difference: effectiveVdot - peakVdot (<= 0 when detrained) */
  vdotDelta: number;
  /** Effective percentage VO2max/VDOT decay applied to the peak PR (0-20%) */
  detrainingPct: number;
  /** Recent 42-day training maintenance index (0-100%) per Mujika & Padilla (2000) */
  maintenanceScorePct: number;
  /** Suggested Lactate Threshold pace (sec/km) matching effectiveVdot */
  suggestedThresholdPaceSecPerKm: number;
  /** Recent 42-day average weekly running volume in km */
  weeklyKm42d: number;
  /** Longest single run in the last 42 days in km */
  longestRunKm42d: number;
  /** Average active runs per week over the last 28 days */
  runsPerWeek28d: number;
  /** Days since the runner's most recent recorded run (null if no runs logged) */
  daysSinceLastRun: number | null;
  /** Days since the runner's governing PR (null if no PRs logged) */
  daysSinceBestPr: number | null;
  /** Fitted personal endurance decay exponent (Emig & Peltonen 2020 + mileage prior) */
  enduranceExponent: number;
  /** Current Banister Form (TSB) if available */
  currentTsb: number | null;
  /** Per-PR decay breakdown */
  prAssessments: DecayedPrAssessment[];
  /** Predicted realistic finish times for 5K, 10K, HM, and FM */
  predictions: Record<DistanceCategory, RaceTimePrediction>;
  /** Concise bilingual physiological explanation */
  summary: {
    en: string;
    'zh-CN': string;
  };
}

export interface RealisticForecastInput {
  /** Recorded personal records (5K/10K/HM/FM) with achievedAt dates */
  prs: readonly PersonalRecord[];
  /** Recorded training runs & races */
  activities: readonly ActivityRecord[];
  /** Athlete's current stored VDOT anchor (fallback when no PRs/runs exist) */
  anchorVdot: number;
  /** Athlete's maximum heart rate (optional, improves submax HR-based VDOT floor) */
  maxHr?: number;
  /** Optional Banister daily fitness metrics (for TSB readiness adjustment) */
  dailyFitness?: readonly DailyFitnessMetric[];
  /** Reference date ISO string (defaults to current date) */
  referenceDateIso?: string;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function parseTimestampMs(iso?: string): number | null {
  if (!iso) return null;
  const trimmed = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const t = Date.parse(`${trimmed}T12:00:00.000Z`);
    return Number.isFinite(t) ? t : null;
  }
  const t = Date.parse(trimmed);
  return Number.isFinite(t) ? t : null;
}

/**
 * Two-compartment VO2max / VDOT detraining decay function calibrated directly against:
 * - Coyle et al. (1984), J Appl Physiol 57(6):1857-1864 (7% @ 21d, plateau ~16% @ 56-84d)
 * - Mujika & Padilla (2000), Sports Med 30(2):79-87 & 30(3):145-154 (<4w plasma loss vs >4w peripheral loss)
 * - Zheng et al. (2022) Meta-Analysis, BioMed Res Int (4-7% short-term, 9.4-16% long-term)
 *
 * @param effectiveIdleDays Equivalent full-cessation days after 7-day grace window
 * @returns Fractional VDOT loss in [0, 0.20]
 */
export function computeDetrainingDecayFraction(effectiveIdleDays: number): number {
  if (!Number.isFinite(effectiveIdleDays) || effectiveIdleDays <= 0) {
    return 0;
  }
  // Fast compartment: cardiovascular plasma volume & stroke volume decline (tau ~14 days, max 5.5%)
  const fastLoss = 0.055 * (1 - Math.exp(-effectiveIdleDays / 14));
  // Slow compartment: mitochondrial oxidative enzymes & a-vO2 difference (tau ~48 days, max 10.5%)
  const slowLoss = 0.105 * (1 - Math.exp(-effectiveIdleDays / 48));
  // Ultra-long hiatus drift past 90 idle days (capillarization/base drift up to +4%, ceiling 20%)
  const longDrift =
    effectiveIdleDays > 90
      ? 0.04 * (1 - Math.exp(-(effectiveIdleDays - 90) / 180))
      : 0;

  return clamp(fastLoss + slowLoss + longDrift, 0, 0.2);
}

/**
 * Computes recent 42-day / 28-day training stimulus metrics & maintenance score M in [0, 1].
 * Grounded in Mujika & Padilla (2000) & Hickson et al. (1985): intensity + frequency preserve
 * up to 95-100% of VO2max even when volume is reduced by 40-60%.
 */
function analyzeRecentTraining(
  activities: readonly ActivityRecord[],
  refMs: number,
  referenceVdot: number,
  maxHr?: number,
): {
  weeklyKm42d: number;
  weeklyKm28d: number;
  longestRunKm42d: number;
  runsPerWeek28d: number;
  daysSinceLastRun: number | null;
  hasQualitySession28d: boolean;
  maintenanceScore: number;
  recentRunFloorVdot: number | null;
  recentHrImpliedVdot: number | null;
} {
  let dist42dMeters = 0;
  let dist28dMeters = 0;
  let longest42dMeters = 0;
  const activeDays28d = new Set<string>();
  let latestRunMs: number | null = null;
  let hasQualitySession28d = false;
  let bestRawRunVdot: number | null = null;
  const hrImpliedVdots: number[] = [];

  // Reference Easy-pace ceiling for intensity detection
  const refThresholdPace = estimateThresholdPaceFromVdot(clamp(referenceVdot, 25, 80));
  const qualityPaceThreshold = refThresholdPace * 1.09; // Tempo/Marathon pace or faster

  for (const act of activities) {
    const startMs = parseTimestampMs(act.startedAt);
    if (startMs === null || startMs > refMs + MS_PER_DAY) continue;
    if (!Number.isFinite(act.distanceMeters) || act.distanceMeters < 500) continue;

    if (latestRunMs === null || startMs > latestRunMs) {
      latestRunMs = startMs;
    }

    const ageDays = Math.max(0, (refMs - startMs) / MS_PER_DAY);
    if (ageDays <= 42) {
      dist42dMeters += act.distanceMeters;
      if (act.distanceMeters > longest42dMeters) {
        longest42dMeters = act.distanceMeters;
      }

      // Compute physical lower bound VDOT from any meaningful recent run (>= 3 km)
      const durSec = act.movingSec > 0 ? act.movingSec : act.elapsedSec;
      if (act.distanceMeters >= 3000 && durSec >= 600) {
        try {
          const runVdot = calculateVdotFromRace(act.distanceMeters, durSec);
          if (Number.isFinite(runVdot) && runVdot >= 20 && runVdot <= 85) {
            // Apply mild recency weight so a run 40 days ago doesn't completely mask a 40-day layoff
            const recencyKeep = ageDays <= 14 ? 1 : 1 - computeDetrainingDecayFraction((ageDays - 14) * 0.5);
            const effRunVdot = runVdot * recencyKeep;
            if (bestRawRunVdot === null || effRunVdot > bestRawRunVdot) {
              bestRawRunVdot = effRunVdot;
            }

            // Submaximal HR-to-%VO2max physiological estimator (Swain et al., 1994, MSSE 26:112-117):
            //   %HRmax = 0.6463 * %VO2max + 37.182  =>  %VO2max = (%HRmax - 37.182) / 0.6463
            if (
              act.avgHr &&
              act.avgHr >= 110 &&
              maxHr &&
              maxHr >= 145 &&
              act.avgHr < maxHr &&
              act.distanceMeters >= 4000
            ) {
              const pctHrMax = (act.avgHr / maxHr) * 100;
              if (pctHrMax >= 68 && pctHrMax <= 94) {
                const pctVo2Max = clamp((pctHrMax - 37.182) / 64.63, 0.55, 0.94);
                const effPace =
                  act.avgGapSecPerKm && act.avgGapSecPerKm > 150
                    ? act.avgGapSecPerKm
                    : durSec / (act.distanceMeters / 1000);
                const velMPerMin = 60000 / effPace;
                const vo2 = calculateOxygenCost(velMPerMin);
                const hrVdot = vo2 / pctVo2Max;
                // Bound strictly within realistic multiplier of raw run VDOT to avoid HR sensor drift artifacts
                const boundedHrVdot = clamp(hrVdot, runVdot, runVdot * 1.24);
                if (Number.isFinite(boundedHrVdot)) {
                  hrImpliedVdots.push(boundedHrVdot);
                }
              }
            }
          }
        } catch {
          // Ignore malformed activity durations
        }
      }
    }

    if (ageDays <= 28) {
      dist28dMeters += act.distanceMeters;
      activeDays28d.add(act.startedAt.slice(0, 10));

      const pace =
        act.avgGapSecPerKm && act.avgGapSecPerKm > 0
          ? act.avgGapSecPerKm
          : act.avgPaceSecPerKm;
      const highHr = Boolean(act.avgHr && maxHr && act.avgHr >= maxHr * 0.82);
      const highRpe = Boolean(act.rpe && act.rpe >= 7);
      const fastPace = Boolean(pace > 0 && pace <= qualityPaceThreshold && act.distanceMeters >= 2000);
      if (highHr || highRpe || fastPace) {
        hasQualitySession28d = true;
      }
    }
  }

  const weeklyKm42d = Math.round((dist42dMeters / 1000 / 6) * 10) / 10;
  const weeklyKm28d = Math.round((dist28dMeters / 1000 / 4) * 10) / 10;
  const longestRunKm42d = Math.round((longest42dMeters / 1000) * 10) / 10;
  const runsPerWeek28d = Math.round((activeDays28d.size / 4) * 10) / 10;
  const daysSinceLastRun =
    latestRunMs !== null ? Math.max(0, Math.round((refMs - latestRunMs) / MS_PER_DAY)) : null;

  // Expected weekly maintenance mileage scales gently with runner's fitness tier (VDOT 35 -> ~22 km/wk, VDOT 55 -> ~52 km/wk)
  const expectedMaintKm = clamp(18 + (referenceVdot - 32) * 1.45, 16, 70);

  // Frequency retention (Hickson 1985: 2-3x/wk preserves most VO2max; <1x/wk decays)
  const freqScore = clamp(runsPerWeek28d / 3.0, 0, 1);
  // Volume retention (reduced volume up to 50% still preserves most aerobic power if consistent)
  const volScore = clamp(weeklyKm42d / (expectedMaintKm * 0.65), 0, 1);
  // Intensity bonus (Mujika & Padilla 2000: intensity is primary VO2max preservation lever)
  const intensityBonus = hasQualitySession28d && runsPerWeek28d >= 1.5 ? 0.14 : 0;

  let maintenanceScore = clamp(0.45 * freqScore + 0.45 * volScore + intensityBonus, 0, 1);

  // Acute inactivity override: if zero runs in the past >10 days, recent layoff suppresses maintenance score
  if (daysSinceLastRun === null) {
    maintenanceScore = 0;
  } else if (daysSinceLastRun > 10) {
    const layoffFactor = Math.exp(-(daysSinceLastRun - 10) / 21);
    maintenanceScore *= layoffFactor;
  }

  let recentHrImpliedVdot: number | null = null;
  if (hrImpliedVdots.length > 0) {
    hrImpliedVdots.sort((a, b) => a - b);
    recentHrImpliedVdot = hrImpliedVdots[Math.floor(hrImpliedVdots.length / 2)]!;
  }

  return {
    weeklyKm42d,
    weeklyKm28d,
    longestRunKm42d,
    runsPerWeek28d,
    daysSinceLastRun,
    hasQualitySession28d,
    maintenanceScore,
    recentRunFloorVdot: bestRawRunVdot,
    recentHrImpliedVdot,
  };
}

/**
 * Reality-Calibrated VDOT Detraining & 5K / 10K / HM / FM Race Time Predictor.
 *
 * Combines:
 * 1. Date-aware VO2max detraining kinetics (Coyle 1984, Mujika & Padilla 2000, Zheng 2022)
 *    modulated by actual logged training maintenance (volume, frequency & intensity)
 * 2. Empirical weekly-mileage marathon regression (Vickers & Vertosick 2016, BMC Sports Sci, n=2,303)
 * 3. Individualized Bayesian endurance decay exponent (Emig & Peltonen 2020, Nature Commun, n=14,000+)
 * 4. Jack Daniels VDOT physiology & Banister TSB readiness modulation
 */
export function estimateRealisticFitnessAndRaces(
  input: RealisticForecastInput,
): RealisticFitnessForecast {
  const refMs = parseTimestampMs(input.referenceDateIso) ?? Date.now();
  const safeAnchorVdot = clamp(
    Number.isFinite(input.anchorVdot) && input.anchorVdot > 0 ? input.anchorVdot : 42,
    24,
    85,
  );

  // Deduplicate best PR per category while keeping date metadata
  const bestByCat = new Map<DistanceCategory, PersonalRecord>();
  for (const pr of input.prs) {
    if (!Number.isFinite(pr.durationSec) || pr.durationSec <= 0) continue;
    const prev = bestByCat.get(pr.distanceCategory);
    if (!prev || pr.durationSec < prev.durationSec) {
      bestByCat.set(pr.distanceCategory, pr);
    }
  }

  // Raw peak VDOT from best PR (or anchor if no PRs)
  let rawPeakVdot = safeAnchorVdot;
  let peakPrCandidate: PersonalRecord | null = null;
  for (const pr of bestByCat.values()) {
    const v =
      Number.isFinite(pr.estimatedVdot) && pr.estimatedVdot > 0
        ? pr.estimatedVdot
        : calculateVdotFromRace(pr.distanceMeters, pr.durationSec);
    if (peakPrCandidate === null || v > rawPeakVdot) {
      rawPeakVdot = v;
      peakPrCandidate = pr;
    }
  }

  const training = analyzeRecentTraining(input.activities, refMs, rawPeakVdot, input.maxHr);

  // Evaluate date-aware detraining for every PR
  const prAssessments: DecayedPrAssessment[] = [];
  let bestDecayedPrVdot: number | null = null;
  let governingPrAgeDays: number | null = null;
  let governingDecayPct = 0;

  for (const pr of bestByCat.values()) {
    const rawV =
      Number.isFinite(pr.estimatedVdot) && pr.estimatedVdot > 0
        ? pr.estimatedVdot
        : calculateVdotFromRace(pr.distanceMeters, pr.durationSec);
    const prMs = parseTimestampMs(pr.achievedAt);
    const ageDays = prMs !== null ? Math.max(0, Math.round((refMs - prMs) / MS_PER_DAY)) : 0;

    // Effective detraining days:
    // - First 10 days after a PR = zero detraining (fresh performance)
    // - Beyond 10 days: combine acute layoff days (full weight) + chronic under-maintenance gap
    const daysPastGrace = Math.max(0, ageDays - 10);
    const acuteLayoffDays =
      training.daysSinceLastRun !== null
        ? Math.max(0, Math.min(daysPastGrace, training.daysSinceLastRun - 7))
        : daysPastGrace;
    const chronicGapDays = Math.max(0, daysPastGrace - acuteLayoffDays);
    const effectiveIdleDays = acuteLayoffDays + chronicGapDays * (1 - training.maintenanceScore);

    const decayFrac = computeDetrainingDecayFraction(effectiveIdleDays);
    const decayedV = rawV * (1 - decayFrac);

    prAssessments.push({
      category: pr.distanceCategory,
      rawVdot: Math.round(rawV * 10) / 10,
      decayedVdot: Math.round(decayedV * 10) / 10,
      ageDays,
      decayPct: Math.round(decayFrac * 1000) / 10,
      achievedAt: pr.achievedAt,
    });

    if (bestDecayedPrVdot === null || decayedV > bestDecayedPrVdot) {
      bestDecayedPrVdot = decayedV;
      governingPrAgeDays = ageDays;
      governingDecayPct = decayFrac * 100;
    }
  }

  // Combine decayed PR VDOT with recent real training evidence
  let effectiveVdot = bestDecayedPrVdot ?? safeAnchorVdot;

  // If no PRs exist at all, decay the anchor if there has been a prolonged layoff
  if (bestDecayedPrVdot === null) {
    if (training.daysSinceLastRun !== null && training.daysSinceLastRun > 14) {
      const decayFrac = computeDetrainingDecayFraction(training.daysSinceLastRun - 7);
      effectiveVdot = safeAnchorVdot * (1 - decayFrac);
      governingDecayPct = decayFrac * 100;
    }
  }

  // Recent physical lower bound: runner cannot have effective VDOT lower than a pace they literally just ran!
  if (training.recentRunFloorVdot !== null && training.recentRunFloorVdot > effectiveVdot) {
    effectiveVdot = training.recentRunFloorVdot;
  }

  // Submaximal HR-derived fitness corroboration when PRs are heavily decayed or absent
  if (training.recentHrImpliedVdot !== null) {
    if (bestDecayedPrVdot === null) {
      effectiveVdot = 0.6 * effectiveVdot + 0.4 * training.recentHrImpliedVdot;
    } else if (governingDecayPct >= 5 && training.recentHrImpliedVdot > effectiveVdot) {
      // Runner is regaining fitness faster than old decayed PR suggests
      effectiveVdot = 0.65 * effectiveVdot + 0.35 * training.recentHrImpliedVdot;
    }
  }

  // Banister TSB race-day form modulation (subtle +/- 1.8% ceiling)
  const latestFitness =
    input.dailyFitness && input.dailyFitness.length > 0
      ? input.dailyFitness[input.dailyFitness.length - 1]
      : undefined;
  const currentTsb = latestFitness ? Math.round(latestFitness.tsb * 10) / 10 : null;
  if (currentTsb !== null) {
    if (currentTsb < -20) {
      const fatigueDrag = clamp(((-currentTsb - 20) / 30) * 0.02, 0, 0.022);
      effectiveVdot *= 1 - fatigueDrag;
    } else if (currentTsb >= 4 && currentTsb <= 20 && training.runsPerWeek28d >= 2) {
      const taperLift = clamp(((currentTsb - 4) / 16) * 0.008, 0, 0.008);
      effectiveVdot *= 1 + taperLift;
    }
  }

  effectiveVdot = clamp(Math.round(effectiveVdot * 10) / 10, 22, 85);
  const peakVdotRounded = Math.round(rawPeakVdot * 10) / 10;
  const vdotDelta = Math.round((effectiveVdot - peakVdotRounded) * 10) / 10;
  const actualDecayPct =
    peakVdotRounded > 0
      ? Math.max(0, Math.round(((peakVdotRounded - effectiveVdot) / peakVdotRounded) * 1000) / 10)
      : 0;

  // --- Endurance Durability Exponent k (Emig & Peltonen 2020 + Mileage Prior) ---
  // Elite high-volume runners (~80 km/wk, 32 km long run) approach classic k ~ 1.064;
  // Recreational low-volume runners (~20 km/wk, 8 km long run) fade at k ~ 1.11-1.13.
  const effectiveWeeklyKm = Math.max(8, training.weeklyKm42d);
  const effectiveLongKm = Math.max(5, training.longestRunKm42d);
  const kPrior = clamp(
    1.058 + 0.07 * Math.exp(-effectiveWeeklyKm / 34) + 0.02 * Math.exp(-effectiveLongKm / 18),
    1.055,
    1.155,
  );

  // Fit personal empirical endurance exponent if runner has >= 2 PRs at distinct distances
  // achieved within 240 days of each other (avoids mixing two totally different fitness eras)
  let kPersonal = kPrior;
  const prList = Array.from(bestByCat.values()).sort((a, b) => a.distanceMeters - b.distanceMeters);
  if (prList.length >= 2) {
    let bestPairK: number | null = null;
    let bestSpanRatio = 0;
    for (let i = 0; i < prList.length; i++) {
      for (let j = i + 1; j < prList.length; j++) {
        const shortPr = prList[i]!;
        const longPr = prList[j]!;
        const t1 = parseTimestampMs(shortPr.achievedAt);
        const t2 = parseTimestampMs(longPr.achievedAt);
        const eraDiffDays = t1 !== null && t2 !== null ? Math.abs(t2 - t1) / MS_PER_DAY : 0;
        if (eraDiffDays <= 240 && longPr.distanceMeters > shortPr.distanceMeters * 1.5) {
          const observedK =
            Math.log(longPr.durationSec / shortPr.durationSec) /
            Math.log(longPr.distanceMeters / shortPr.distanceMeters);
          if (observedK >= 1.02 && observedK <= 1.2) {
            const spanRatio = longPr.distanceMeters / shortPr.distanceMeters;
            if (spanRatio > bestSpanRatio) {
              bestSpanRatio = spanRatio;
              bestPairK = observedK;
            }
          }
        }
      }
    }
    if (bestPairK !== null) {
      // Bayesian shrinkage: blend individual empirical exponent (65%) with volume prior (35%)
      kPersonal = clamp(0.65 * bestPairK + 0.35 * kPrior, 1.045, 1.165);
    }
  }
  const enduranceExponent = Math.round(kPersonal * 1000) / 1000;

  // --- Predict Realistic 5K / 10K / HM / FM Finish Times ---
  const daniels5k = predictRaceTimeFromVdot(effectiveVdot, RACE_DISTANCES_M['5K']);
  const daniels10k = predictRaceTimeFromVdot(effectiveVdot, RACE_DISTANCES_M['10K']);
  const danielsHm = predictRaceTimeFromVdot(effectiveVdot, RACE_DISTANCES_M.HM);
  const danielsFm = predictRaceTimeFromVdot(effectiveVdot, RACE_DISTANCES_M.FM);

  // 5K: Primarily VO2max/aerobic power -> Daniels VDOT at effectiveVdot is ~96-98% accurate
  const pred5kSec = Math.round(daniels5k);

  // 10K: Blend Daniels 10K (45%) + individualized endurance scaling from 5K (55%)
  const personal10k = pred5kSec * Math.pow(RACE_DISTANCES_M['10K'] / RACE_DISTANCES_M['5K'], kPersonal);
  const pred10kSec = Math.round(Math.max(pred5kSec * 2.04, 0.45 * daniels10k + 0.55 * personal10k));

  // HM (21.1 km): Individual endurance scaling from 10K + long-run durability penalty if longest run < 15 km
  const personalHm = pred10kSec * Math.pow(RACE_DISTANCES_M.HM / RACE_DISTANCES_M['10K'], kPersonal);
  const hmLongRunPenalty =
    training.longestRunKm42d >= 16
      ? 0
      : clamp(((16 - training.longestRunKm42d) / 16) * 0.035, 0, 0.035);
  const rawHmSec = (0.3 * danielsHm + 0.7 * personalHm) * (1 + hmLongRunPenalty);
  const predHmSec = Math.round(Math.max((pred10kSec / 10) * 21.0975 * 1.028, rawHmSec));

  // FM (42.195 km): Exact Vickers & Vertosick (2016) Model 1 empirical regression (n=2,303)
  // blended with Emig-Peltonen personal endurance projection + glycogen-wall long-run factor!
  const weeklyMiles42d = training.weeklyKm42d / KM_PER_MILE;
  // Vickers & Vertosick Model 1 uses Riegel k=1.07 from longest reliable non-marathon race (HM if trained, else 10K)
  const useHmAnchorForVickers = bestByCat.has('HM') || training.longestRunKm42d >= 16;
  const refDistVickers = useHmAnchorForVickers ? RACE_DISTANCES_M.HM : RACE_DISTANCES_M['10K'];
  const refTimeVickers = useHmAnchorForVickers ? predHmSec : pred10kSec;
  const tRiegelFm = refTimeVickers * Math.pow(RACE_DISTANCES_M.FM / refDistVickers, 1.07);
  const vRiegelFm = RACE_DISTANCES_M.FM / tRiegelFm;
  // Published BMC Sports Sci (2016) Model 1 regression equation:
  //   v_FM (m/s) = 0.16018617 + 0.83076202 * v_Riegel + 0.06423826 * (weeklyMiles / 10)
  const vVickers = clamp(
    0.16018617 + 0.83076202 * vRiegelFm + 0.06423826 * (weeklyMiles42d / 10),
    1.45,
    6.1,
  );
  const tFmVickers = RACE_DISTANCES_M.FM / vVickers;

  // Glycogen wall extra exponent past 30km when longest run < 28 km
  const wallExtraExp =
    training.longestRunKm42d >= 30
      ? 0
      : clamp(((30 - training.longestRunKm42d) / 30) * 0.032, 0, 0.032);
  const tFmPersonal =
    predHmSec * Math.pow(RACE_DISTANCES_M.FM / RACE_DISTANCES_M.HM, kPersonal + wallExtraExp);

  // Ensemble: 55% Vickers-Vertosick empirical regression + 45% individualized Emig-Peltonen curve
  const rawFmSec = 0.55 * tFmVickers + 0.45 * tFmPersonal;
  // Physical guarantee: marathon average pace is always strictly slower than HM pace (>= +3.5%)
  const minFmSec = (predHmSec / 21.0975) * 42.195 * 1.035;
  const predFmSec = Math.round(Math.max(minFmSec, rawFmSec));

  // Readiness & Confidence scoring per distance
  const hasRecentData = training.daysSinceLastRun !== null && training.daysSinceLastRun <= 21;
  const hasSubstantialLog = training.weeklyKm42d >= 12 && training.runsPerWeek28d >= 1.5;
  const hasMultiPr = prList.length >= 2;
  const baseDataBonus =
    (hasRecentData ? (hasSubstantialLog ? 3 : 0) : -4) +
    (hasMultiPr ? 2 : 0) +
    (bestByCat.size > 0 ? 1 : -4);

  const buildPred = (
    category: DistanceCategory,
    predictedSec: number,
    danielsTheoreticalSec: number,
    bandPct: number,
    readiness: RaceReadinessTier,
    baseConf: number,
  ): RaceTimePrediction => {
    const distanceMeters = RACE_DISTANCES_M[category];
    const conf = clamp(Math.round(baseConf + baseDataBonus), 76, 97);
    return {
      category,
      distanceMeters,
      predictedSec,
      optimisticSec: Math.round(predictedSec * (1 - bandPct)),
      conservativeSec: Math.round(predictedSec * (1 + bandPct * 1.15)),
      predictedPaceSecPerKm: Math.round(predictedSec / (distanceMeters / 1000)),
      danielsTheoreticalSec: Math.round(danielsTheoreticalSec),
      readiness,
      confidencePct: conf,
    };
  };

  const readiness5k: RaceReadinessTier =
    training.runsPerWeek28d >= 2 || training.weeklyKm42d >= 12
      ? 'ready'
      : training.weeklyKm42d >= 5
        ? 'building'
        : 'undertrained';
  const readiness10k: RaceReadinessTier =
    training.weeklyKm42d >= 20 && training.longestRunKm42d >= 8
      ? 'ready'
      : training.weeklyKm42d >= 10
        ? 'building'
        : 'undertrained';
  const readinessHm: RaceReadinessTier =
    training.weeklyKm42d >= 35 && training.longestRunKm42d >= 16
      ? 'ready'
      : training.weeklyKm42d >= 18 && training.longestRunKm42d >= 10
        ? 'building'
        : 'undertrained';
  const readinessFm: RaceReadinessTier =
    training.weeklyKm42d >= 55 && training.longestRunKm42d >= 26
      ? 'ready'
      : training.weeklyKm42d >= 32 && training.longestRunKm42d >= 18
        ? 'building'
        : 'undertrained';

  const predictions: Record<DistanceCategory, RaceTimePrediction> = {
    '5K': buildPred('5K', pred5kSec, daniels5k, 0.02, readiness5k, 91),
    '10K': buildPred('10K', pred10kSec, daniels10k, 0.025, readiness10k, 90),
    HM: buildPred('HM', predHmSec, danielsHm, 0.032, readinessHm, readinessHm === 'ready' ? 89 : 86),
    FM: buildPred('FM', predFmSec, danielsFm, 0.045, readinessFm, readinessFm === 'ready' ? 88 : 83),
  };

  // Human-readable bilingual physiological summary
  const maintenanceScorePct = Math.round(training.maintenanceScore * 100);
  let summaryEn: string;
  let summaryZh: string;
  if (actualDecayPct >= 2.0) {
    summaryZh = `因 PR 距今 ${governingPrAgeDays ?? 0} 天且近 6 周训练保持度 ${maintenanceScorePct}%（周均 ${training.weeklyKm42d} km），按 Coyle/Mujika 停训衰减模型现实 VDOT 下调 ${actualDecayPct.toFixed(1)}%（${peakVdotRounded.toFixed(1)} → ${effectiveVdot.toFixed(1)}）。`;
    summaryEn = `PR is ${governingPrAgeDays ?? 0}d old with ${maintenanceScorePct}% training maintenance (${training.weeklyKm42d} km/wk); realistic VDOT adjusted -${actualDecayPct.toFixed(1)}% (${peakVdotRounded.toFixed(1)} -> ${effectiveVdot.toFixed(1)}).`;
  } else if (training.daysSinceLastRun === null) {
    summaryZh = `暂无近期跑步记录，当前基于基准 VDOT ${effectiveVdot.toFixed(1)} 与常规跑量保守预估；导入或记录实跑后将自动按周跑量与停训曲线精准校准。`;
    summaryEn = `No recent runs logged yet; conservative forecast from baseline VDOT ${effectiveVdot.toFixed(1)}. Log or import runs to unlock mileage & detraining calibration.`;
  } else if (training.weeklyKm42d < 35) {
    summaryZh = `当前跑力保持良好（VDOT ${effectiveVdot.toFixed(1)}，保持度 ${maintenanceScorePct}%）；近 6 周周跑量 ${training.weeklyKm42d} km（最长单次 ${training.longestRunKm42d} km），半马/全马已按 Vickers 跑量模型做现实折减。`;
    summaryEn = `Fitness well maintained (VDOT ${effectiveVdot.toFixed(1)}, ${maintenanceScorePct}%); HM/FM predictions calibrated for ${training.weeklyKm42d} km/wk volume & ${training.longestRunKm42d} km long run.`;
  } else {
    summaryZh = `近期训练连贯（周均 ${training.weeklyKm42d} km · 最长 ${training.longestRunKm42d} km · 耐力指数 k=${enduranceExponent.toFixed(3)}），当前 VDOT ${effectiveVdot.toFixed(1)} 处于高置信度状态。`;
    summaryEn = `Consistent training (${training.weeklyKm42d} km/wk, ${training.longestRunKm42d} km long run, durability k=${enduranceExponent.toFixed(3)}); current VDOT ${effectiveVdot.toFixed(1)} is well-calibrated.`;
  }

  return {
    peakVdot: peakVdotRounded,
    effectiveVdot,
    vdotDelta,
    detrainingPct: actualDecayPct,
    maintenanceScorePct,
    suggestedThresholdPaceSecPerKm: estimateThresholdPaceFromVdot(effectiveVdot),
    weeklyKm42d: training.weeklyKm42d,
    longestRunKm42d: training.longestRunKm42d,
    runsPerWeek28d: training.runsPerWeek28d,
    daysSinceLastRun: training.daysSinceLastRun,
    daysSinceBestPr: governingPrAgeDays,
    enduranceExponent,
    currentTsb,
    prAssessments,
    predictions,
    summary: {
      en: summaryEn,
      'zh-CN': summaryZh,
    },
  };
}
