import type {
  ActivityRecord,
  AiProposal,
  AiProviderConfig,
  AthleteProfile,
  DailyFitnessMetric,
  HrMergeSource,
  LapSplit,
  Locale,
  OpenRunnerPatchV1,
  OpenRunnerPlanV1,
  PersonalRecord,
  PlannedWorkout,
  PlanWeek,
  ShoeRecord,
  TrackPoint,
  UnitSystem,
} from '@openrunner/core';

import { toActivityDayKey } from '@openrunner/core';
import { localizeSeedStateZh } from './seedDataZh';

export interface StoredTrainingPlan {
  id: string;
  status: 'draft' | 'active' | 'completed' | 'archived';
  plan: OpenRunnerPlanV1;
  rawSourceJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppStateSnapshot {
  profile: AthleteProfile;
  plans: StoredTrainingPlan[];
  activities: ActivityRecord[];
  prs: PersonalRecord[];
  shoes: ShoeRecord[];
  dailyFitness: DailyFitnessMetric[];
  aiProviders: AiProviderConfig[];
  proposals: AiProposal[];
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function addDaysToDate(date: Date, days: number): Date {
  const next = new Date(date.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

export function addDaysIso(isoDate: string, days: number): string {
  const parts = isoDate.split('-').map((p) => Number(p));
  const year = parts[0] ?? 2026;
  const month = (parts[1] ?? 1) - 1;
  const day = parts[2] ?? 1;
  const base = new Date(year, month, day, 12, 0, 0);
  return formatIsoDate(addDaysToDate(base, days));
}

function getMondayOfWeek(reference: Date): Date {
  const d = new Date(reference.getFullYear(), reference.getMonth(), reference.getDate(), 12, 0, 0);
  const jsDay = d.getDay(); // 0=Sun..6=Sat
  const offset = jsDay === 0 ? -6 : 1 - jsDay;
  d.setDate(d.getDate() + offset);
  return d;
}

type RouteProfileKind = 'waterfront_loop' | 'park_oval' | 'hill_bridge';

interface GeneratedRoute {
  trackpoints: TrackPoint[];
  laps: LapSplit[];
  elevationGainMeters: number;
  elevationLossMeters: number;
  avgGapSecPerKm: number;
  avgHr?: number;
  maxHr?: number;
  avgCadenceSpm?: number;
}

/**
 * Generates realistic GPS trackpoints, rolling elevation, GAP, and km splits
 * for seeded activities so Route Maps, GAP stats, Watch HR Merge, and Share Cards
 * work immediately out of the box.
 */
function buildSyntheticRoute(params: {
  routeKind: RouteProfileKind;
  distanceMeters: number;
  avgPaceSecPerKm: number;
  startedAtMs: number;
  includeHr: boolean;
  baseHr?: number;
  baseCadence?: number;
  hilliness?: number;
}): GeneratedRoute {
  const {
    routeKind,
    distanceMeters,
    avgPaceSecPerKm,
    startedAtMs,
    includeHr,
    baseHr = 152,
    baseCadence = 176,
    hilliness = 1.0,
  } = params;

  const pointCount = Math.max(24, Math.min(72, Math.round(distanceMeters / 220)));
  const stepDistM = distanceMeters / (pointCount - 1);
  const totalSec = Math.round((distanceMeters / 1000) * avgPaceSecPerKm);

  // Scenic San Francisco Marina / Crissy Field / Presidio waterfront center
  const baseLat = routeKind === 'waterfront_loop' ? 37.8048 : routeKind === 'park_oval' ? 37.7694 : 37.8075;
  const baseLon = routeKind === 'waterfront_loop' ? -122.4545 : routeKind === 'park_oval' ? -122.4820 : -122.4730;

  const metersPerDegLat = 111320;
  const metersPerDegLon = 111320 * Math.cos((baseLat * Math.PI) / 180);

  const trackpoints: TrackPoint[] = [];
  let prevEle = 12;
  let elevationGain = 0;
  let elevationLoss = 0;
  let hrSum = 0;
  let hrMax = 0;
  let cadenceSum = 0;
  let gapSum = 0;

  // Approximate scale radius to match total route perimeter
  const loopScaleM = Math.max(450, Math.min(2600, distanceMeters / (2 * Math.PI)));

  for (let i = 0; i < pointCount; i++) {
    const progress = i / (pointCount - 1);
    const angle = progress * Math.PI * 2;

    let offsetNorthM = 0;
    let offsetEastM = 0;
    let eleM = 12;

    if (routeKind === 'waterfront_loop') {
      // Elongated coastal waterfront loop with subtle cape undulation
      offsetEastM = loopScaleM * 1.35 * Math.cos(angle) + 95 * Math.sin(angle * 2);
      offsetNorthM = loopScaleM * 0.58 * Math.sin(angle) + 55 * Math.cos(angle * 3);
      eleM = 10 + hilliness * (14 * Math.sin(progress * Math.PI * 2.5) + 6 * Math.sin(progress * Math.PI * 6) + 12);
    } else if (routeKind === 'park_oval') {
      // Stadium/park rounded rectangle loop
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      offsetEastM = loopScaleM * 1.15 * Math.sign(cosA) * Math.pow(Math.abs(cosA), 0.72);
      offsetNorthM = loopScaleM * 0.62 * Math.sign(sinA) * Math.pow(Math.abs(sinA), 0.72);
      eleM = 28 + hilliness * (11 * Math.sin(progress * Math.PI * 3) + 5 * Math.cos(progress * Math.PI * 5));
    } else {
      // Rolling bridge & bluff figure-eight climb
      offsetEastM = loopScaleM * 1.2 * Math.sin(angle);
      offsetNorthM = loopScaleM * 0.85 * Math.sin(angle) * Math.cos(angle) + loopScaleM * 0.45 * Math.cos(angle);
      eleM = 16 + hilliness * (38 * Math.sin(progress * Math.PI) + 12 * Math.sin(progress * Math.PI * 5));
    }

    eleM = Math.max(2, Math.round(eleM * 10) / 10);
    if (i > 0) {
      const deltaEle = eleM - prevEle;
      if (deltaEle > 0) elevationGain += deltaEle;
      else elevationLoss += Math.abs(deltaEle);
    }
    const grade = i > 0 ? (eleM - prevEle) / Math.max(10, stepDistM) : 0;
    prevEle = eleM;

    const paceWave = Math.round(Math.sin(progress * Math.PI * 4) * 6 + grade * 120);
    const instPace = Math.max(195, Math.min(440, avgPaceSecPerKm + paceWave));
    // GAP compensates uphill cost (faster GAP on uphills)
    const gapAdj = Math.round(grade * 260);
    const instGap = Math.max(190, Math.min(420, instPace - gapAdj));
    gapSum += instGap;

    const hrDrift = Math.round(progress * 11 + grade * 90 + Math.sin(progress * Math.PI * 5) * 3);
    const hrBpm = includeHr ? Math.max(115, Math.min(189, baseHr + hrDrift)) : undefined;
    const cadenceSpm = includeHr
      ? Math.max(162, Math.min(194, baseCadence + Math.round(Math.cos(progress * Math.PI * 3) * 3)))
      : undefined;

    if (hrBpm !== undefined) {
      hrSum += hrBpm;
      if (hrBpm > hrMax) hrMax = hrBpm;
    }
    if (cadenceSpm !== undefined) {
      cadenceSum += cadenceSpm;
    }

    trackpoints.push({
      seq: i,
      timestampMs: startedAtMs + Math.round(progress * totalSec * 1000),
      lat: Number((baseLat + offsetNorthM / metersPerDegLat).toFixed(6)),
      lon: Number((baseLon + offsetEastM / metersPerDegLon).toFixed(6)),
      elevationM: eleM,
      accuracyM: 4.5,
      cumDistanceM: Math.round(i * stepDistM),
      isPaused: false,
      smoothedPaceSecPerKm: instPace,
      gapSecPerKm: instGap,
      hrBpm,
      cadenceSpm,
    });
  }

  // Build per-km splits
  const fullKms = Math.floor(distanceMeters / 1000);
  const remainderM = Math.round(distanceMeters - fullKms * 1000);
  const laps: LapSplit[] = [];
  const totalLaps = fullKms + (remainderM >= 150 ? 1 : 0);

  for (let k = 0; k < totalLaps; k++) {
    const isLastPartial = k === fullKms && remainderM >= 150;
    const lapDist = isLastPartial ? remainderM : 1000;
    const lapBias = Math.round(Math.sin((k + 1) * 1.1) * 5 - (k / Math.max(1, totalLaps)) * 4);
    const lapPace = Math.max(200, avgPaceSecPerKm + lapBias);
    const lapSec = Math.round((lapDist / 1000) * lapPace);
    const lapGap = Math.max(195, lapPace - Math.round(hilliness * 4));
    const lapHr = includeHr ? Math.min(188, baseHr + Math.round((k / Math.max(1, totalLaps)) * 12)) : undefined;

    laps.push({
      lapIndex: k + 1,
      label: isLastPartial ? `Final ${lapDist}m` : `KM ${k + 1}`,
      distanceMeters: lapDist,
      elapsedSec: lapSec,
      movingSec: lapSec,
      avgPaceSecPerKm: lapPace,
      avgGapSecPerKm: lapGap,
      avgHr: lapHr,
      maxHr: lapHr !== undefined ? Math.min(191, lapHr + 6) : undefined,
      avgCadenceSpm: includeHr ? baseCadence : undefined,
    });
  }

  return {
    trackpoints,
    laps,
    elevationGainMeters: Math.round(elevationGain),
    elevationLossMeters: Math.round(elevationLoss),
    avgGapSecPerKm: Math.round(gapSum / pointCount),
    avgHr: includeHr ? Math.round(hrSum / pointCount) : undefined,
    maxHr: includeHr ? hrMax : undefined,
    avgCadenceSpm: includeHr ? Math.round(cadenceSum / pointCount) : undefined,
  };
}

/**
 * Pure Banister Fitness (CTL 42d) / Fatigue (ATL 7d) / Form (TSB) computation
 * kept decoupled from @openrunner/core runtime exports for Wave 1 independence.
 */
export function computeDailyFitnessSeries(
  activities: ActivityRecord[],
  endDateIso: string,
  days = 28,
  initialCtl = 40.5,
  initialAtl = 37.0,
): DailyFitnessMetric[] {
  const byDate = new Map<string, { distanceMeters: number; load: number }>();

  for (const act of activities) {
    const dateKey = toActivityDayKey(act.startedAt);
    const existing = byDate.get(dateKey) ?? { distanceMeters: 0, load: 0 };
    const load = act.computedTrimp ?? act.computedRtss ?? Math.round((act.movingSec / 3600) * 65);
    existing.distanceMeters += act.distanceMeters;
    existing.load += load;
    byDate.set(dateKey, existing);
  }

  const startIso = addDaysIso(endDateIso, -(days - 1));
  const series: DailyFitnessMetric[] = [];
  let ctl = initialCtl;
  let atl = initialAtl;

  for (let i = 0; i < days; i++) {
    const date = addDaysIso(startIso, i);
    const dayTotals = byDate.get(date) ?? { distanceMeters: 0, load: 0 };
    const tsb = Number((ctl - atl).toFixed(1));
    ctl = ctl + (dayTotals.load - ctl) / 42;
    atl = atl + (dayTotals.load - atl) / 7;

    series.push({
      date,
      totalDistanceMeters: Math.round(dayTotals.distanceMeters),
      dailyLoad: Math.round(dayTotals.load * 10) / 10,
      ctl: Number(ctl.toFixed(1)),
      atl: Number(atl.toFixed(1)),
      tsb,
    });
  }

  return series;
}

export interface CleanStateOptions {
  displayName?: string;
  locale?: Locale;
  unitSystem?: UnitSystem;
  fitnessVdot?: number;
  thresholdPaceSecPerKm?: number;
  maxHr?: number;
  restingHr?: number;
  allowOsAiDirectWrite?: boolean;
}

/**
 * Detects whether the runtime defaults to Chinese (zh-CN) or English (en).
 */
export function detectDefaultLocale(): Locale {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().locale ?? '';
    if (/^en\b/i.test(resolved)) {
      return 'en';
    }
  } catch {
    // Fallback to zh-CN
  }
  return 'zh-CN';
}

/**
 * Creates a completely clean, production-ready initial state with zero demo runs,
 * zero demo plans, zero fake PRs, zero demo shoes, and zeroed CTL/ATL/TSB baseline.
 */
export function createCleanState(options: CleanStateOptions = {}): AppStateSnapshot {
  const now = new Date();
  const nowIso = now.toISOString();
  const todayIso = formatIsoDate(now);
  const locale: Locale = options.locale ?? detectDefaultLocale();
  const unitSystem: UnitSystem = options.unitSystem ?? 'metric';

  const profile: AthleteProfile = {
    id: 'athlete-primary',
    displayName:
      options.displayName?.trim() || (locale === 'zh-CN' ? '跑者' : 'Runner'),
    unitSystem,
    locale,
    fitnessVdot:
      typeof options.fitnessVdot === 'number' && Number.isFinite(options.fitnessVdot)
        ? Math.round(Math.max(20, Math.min(85, options.fitnessVdot)) * 10) / 10
        : 45.0,
    thresholdPaceSecPerKm: options.thresholdPaceSecPerKm,
    maxHr: options.maxHr,
    restingHr: options.restingHr,
    allowOsAiDirectWrite: options.allowOsAiDirectWrite ?? false,
    updatedAt: nowIso,
  };

  return {
    profile,
    plans: [],
    activities: [],
    prs: [],
    shoes: [],
    dailyFitness: computeDailyFitnessSeries([], todayIso, 28, 0, 0),
    aiProviders: [],
    proposals: [],
  };
}

/**
 * Detects whether an existing install still holds the untouched legacy demo seed
 * so upgrading users are cleanly routed into the first-run onboarding wizard.
 */
export function isUntouchedDemoState(state: AppStateSnapshot): boolean {
  if (state.profile.id !== 'athlete-01' || state.profile.displayName !== 'Alex Chen') {
    return false;
  }
  const hasSeedPlan = state.plans.length === 1 && state.plans[0]?.id === 'plan-hm-sub92';
  const onlySeedActivities = state.activities.every((act) => /^act-0[1-9]$/.test(act.id));
  return hasSeedPlan && onlySeedActivities;
}

export function createSeedState(
  referenceDate: Date = new Date(),
  locale: Locale = 'en',
): AppStateSnapshot {
  const nowIso = referenceDate.toISOString();
  const todayIso = formatIsoDate(referenceDate);
  const thisMonday = getMondayOfWeek(referenceDate);
  // Start 4-week plan 2 Mondays ago so the user lands right in Week 3 (Peak Build)
  const planStartIso = formatIsoDate(addDaysToDate(thisMonday, -14));
  const raceDateIso = addDaysIso(planStartIso, 27); // Sunday of Week 4

  const profile: AthleteProfile = {
    id: 'athlete-default',
    displayName: 'Alex Chen',
    unitSystem: 'metric',
    locale: 'en',
    fitnessVdot: 49.5,
    maxHr: 191,
    restingHr: 50,
    allowOsAiDirectWrite: false,
    updatedAt: nowIso,
  };

  // Helper to build dated PlannedWorkouts cleanly
  const makeWorkout = (
    weekNumber: number,
    dayOfWeek: number,
    workout: Omit<PlannedWorkout, 'date' | 'dayOfWeek' | 'activeVariant' | 'status'> & {
      status?: PlannedWorkout['status'];
    },
  ): PlannedWorkout => {
    const date = addDaysIso(planStartIso, (weekNumber - 1) * 7 + (dayOfWeek - 1));
    const isPast = date < todayIso;
    return {
      ...workout,
      dayOfWeek,
      date,
      activeVariant: 'A',
      status: workout.status ?? (isPast && workout.type !== 'rest' ? 'completed' : 'planned'),
    };
  };

  const weeks: PlanWeek[] = [
    {
      weekNumber: 1,
      phaseId: 'phase-base',
      targetDistanceMeters: 46000,
      maxDistanceMeters: 52000,
      targetTss: 285,
      notes: 'Establish aerobic rhythm, crisp strides, and introduce lactate threshold pacing.',
      workouts: [
        makeWorkout(1, 1, {
          id: 'wk1-mon-easy',
          type: 'strides',
          estimatedTss: 44,
          primary: {
            title: 'Easy Aerobic 8km + 4×20s Strides',
            summary: 'Relaxed conversational aerobic run finished with fast, relaxed strides.',
            surface: 'road',
            estimatedDistanceMeters: 8000,
            estimatedDurationSec: 2520,
            steps: [
              { kind: 'step', role: 'work', label: 'Easy Aerobic Run', duration: { kind: 'distance', meters: 7200 }, target: { paceZone: 'E', hrZone: 'Z2' } },
              {
                kind: 'repeat',
                label: 'Neuromuscular Strides',
                repeats: 4,
                steps: [
                  { kind: 'step', role: 'strides', label: 'Fast Stride', duration: { kind: 'time', seconds: 20 }, target: { paceZone: 'R' }, audioCue: 'Tall posture, quick turnover!' },
                  { kind: 'step', role: 'recovery', label: 'Easy Walk/Jog', duration: { kind: 'time', seconds: 45 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
            ],
          },
          alternative: {
            title: '35 min Recovery Flush',
            summary: 'Shorter shakeout option if legs feel stiff.',
            surface: 'any',
            estimatedDistanceMeters: 6000,
            estimatedDurationSec: 2100,
            steps: [
              { kind: 'step', role: 'work', label: 'Easy Flush Jog', duration: { kind: 'time', seconds: 2100 }, target: { paceZone: 'RECOVERY', hrZone: 'Z1' } },
            ],
          },
        }),
        makeWorkout(1, 2, {
          id: 'wk1-tue-tempo',
          type: 'threshold',
          estimatedTss: 68,
          primary: {
            title: 'Threshold Cruise 4 × 1500m @ T',
            summary: 'Classic Jack Daniels cruise intervals with 60s float jog recoveries.',
            surface: 'road',
            estimatedDistanceMeters: 10500,
            estimatedDurationSec: 2940,
            steps: [
              { kind: 'step', role: 'warmup', label: 'Easy Warmup', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
              {
                kind: 'repeat',
                label: 'Threshold Cruise Block',
                repeats: 4,
                steps: [
                  { kind: 'step', role: 'work', label: '1500m Threshold', duration: { kind: 'distance', meters: 1500 }, target: { paceZone: 'T', hrZone: 'Z4' } },
                  { kind: 'step', role: 'recovery', label: '60s Float Jog', duration: { kind: 'time', seconds: 60 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
              { kind: 'step', role: 'cooldown', label: 'Easy Cooldown', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
            ],
          },
          alternative: {
            title: '20 min Continuous Tempo (Treadmill)',
            summary: 'Indoor-friendly steady tempo block.',
            surface: 'treadmill',
            estimatedDistanceMeters: 8500,
            estimatedDurationSec: 2400,
            steps: [
              { kind: 'step', role: 'warmup', label: 'Warmup', duration: { kind: 'time', seconds: 600 }, target: { paceZone: 'E' } },
              { kind: 'step', role: 'work', label: '20 min Tempo', duration: { kind: 'time', seconds: 1200 }, target: { paceZone: 'T' } },
              { kind: 'step', role: 'cooldown', label: 'Cooldown', duration: { kind: 'time', seconds: 600 }, target: { paceZone: 'E' } },
            ],
          },
        }),
        makeWorkout(1, 3, {
          id: 'wk1-wed-rest',
          type: 'rest',
          estimatedTss: 0,
          status: 'completed',
          primary: {
            title: 'Rest & Mobility',
            summary: 'Full recovery day with hip & calf mobility.',
            surface: 'any',
            estimatedDistanceMeters: 0,
            estimatedDurationSec: 0,
            steps: [],
          },
        }),
        makeWorkout(1, 4, {
          id: 'wk1-thu-easy',
          type: 'easy',
          estimatedTss: 48,
          primary: {
            title: 'Midweek Aerobic 9km',
            summary: 'Controlled Zone 2 aerobic run.',
            surface: 'road',
            estimatedDistanceMeters: 9000,
            estimatedDurationSec: 2820,
            steps: [
              { kind: 'step', role: 'work', label: 'Steady Easy Run', duration: { kind: 'distance', meters: 9000 }, target: { paceZone: 'E', hrZone: 'Z2' } },
            ],
          },
          alternative: {
            title: '45 min Easy Spin / Cross-Train',
            summary: 'Low-impact aerobic alternative.',
            surface: 'any',
            estimatedDistanceMeters: 0,
            estimatedDurationSec: 2700,
            steps: [
              { kind: 'step', role: 'work', label: 'Zone 2 Cycling', duration: { kind: 'time', seconds: 2700 }, target: { paceZone: 'FREE', hrZone: 'Z2' } },
            ],
          },
        }),
        makeWorkout(1, 5, {
          id: 'wk1-fri-recovery',
          type: 'recovery',
          estimatedTss: 28,
          primary: {
            title: 'Recovery Shakeout 5.5km',
            summary: 'Keep effort effortless ahead of the weekend long run.',
            surface: 'road',
            estimatedDistanceMeters: 5500,
            estimatedDurationSec: 1815,
            steps: [
              { kind: 'step', role: 'work', label: 'Recovery Jog', duration: { kind: 'distance', meters: 5500 }, target: { paceZone: 'RECOVERY', hrZone: 'Z1' } },
            ],
          },
        }),
        makeWorkout(1, 6, {
          id: 'wk1-sat-long',
          type: 'long',
          estimatedTss: 82,
          primary: {
            title: 'Long Aerobic Run 14km',
            summary: 'Steady rolling waterfront long run.',
            surface: 'road',
            estimatedDistanceMeters: 14000,
            estimatedDurationSec: 4340,
            steps: [
              { kind: 'step', role: 'work', label: 'Aerobic Long Run', duration: { kind: 'distance', meters: 14000 }, target: { paceZone: 'E', hrZone: 'Z2' } },
            ],
          },
          alternative: {
            title: '11km Shortened Long Run',
            summary: 'Reduced volume option if short on time.',
            surface: 'road',
            estimatedDistanceMeters: 11000,
            estimatedDurationSec: 3410,
            steps: [
              { kind: 'step', role: 'work', label: 'Steady Easy Run', duration: { kind: 'distance', meters: 11000 }, target: { paceZone: 'E' } },
            ],
          },
        }),
        makeWorkout(1, 7, {
          id: 'wk1-sun-rest',
          type: 'rest',
          estimatedTss: 0,
          status: 'completed',
          primary: {
            title: 'Rest Day',
            summary: 'Full rest before Week 2 Build.',
            surface: 'any',
            estimatedDistanceMeters: 0,
            estimatedDurationSec: 0,
            steps: [],
          },
        }),
      ],
    },
    {
      weekNumber: 2,
      phaseId: 'phase-build',
      targetDistanceMeters: 52000,
      maxDistanceMeters: 58000,
      targetTss: 332,
      notes: 'Introduce VO2max 800m intervals and race-specific Half Marathon tempo miles.',
      workouts: [
        makeWorkout(2, 1, {
          id: 'wk2-mon-easy',
          type: 'easy',
          estimatedTss: 44,
          primary: {
            title: 'Easy Base 8km',
            summary: 'Relaxed start to build week.',
            surface: 'road',
            estimatedDistanceMeters: 8000,
            estimatedDurationSec: 2520,
            steps: [
              { kind: 'step', role: 'work', label: 'Easy Base', duration: { kind: 'distance', meters: 8000 }, target: { paceZone: 'E', hrZone: 'Z2' } },
            ],
          },
        }),
        makeWorkout(2, 2, {
          id: 'wk2-tue-intervals',
          type: 'interval',
          estimatedTss: 78,
          primary: {
            title: 'VO2max 6 × 800m @ I-Pace',
            summary: 'Fast aerobic power intervals on track or flat path with 400m jog recoveries.',
            surface: 'track',
            estimatedDistanceMeters: 11200,
            estimatedDurationSec: 3060,
            steps: [
              { kind: 'step', role: 'warmup', label: 'Warmup Jog', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
              {
                kind: 'repeat',
                label: '800m VO2max Repeats',
                repeats: 6,
                steps: [
                  { kind: 'step', role: 'work', label: '800m @ Interval', duration: { kind: 'distance', meters: 800 }, target: { paceZone: 'I', hrZone: 'Z5' }, audioCue: 'Smooth power, stay tall!' },
                  { kind: 'step', role: 'recovery', label: '400m Easy Jog', duration: { kind: 'distance', meters: 400 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
              { kind: 'step', role: 'cooldown', label: 'Cooldown', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
            ],
          },
          alternative: {
            title: 'Fartlek 8 × (2min Hard / 2min Easy)',
            summary: 'No-track road alternative by time.',
            surface: 'road',
            estimatedDistanceMeters: 10000,
            estimatedDurationSec: 2940,
            steps: [
              { kind: 'step', role: 'warmup', label: 'Warmup', duration: { kind: 'time', seconds: 600 }, target: { paceZone: 'E' } },
              {
                kind: 'repeat',
                label: '2min On / 2min Off',
                repeats: 8,
                steps: [
                  { kind: 'step', role: 'work', label: '2min Hard', duration: { kind: 'time', seconds: 120 }, target: { paceZone: 'I' } },
                  { kind: 'step', role: 'recovery', label: '2min Easy', duration: { kind: 'time', seconds: 120 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
              { kind: 'step', role: 'cooldown', label: 'Cooldown', duration: { kind: 'time', seconds: 420 }, target: { paceZone: 'E' } },
            ],
          },
        }),
        makeWorkout(2, 3, {
          id: 'wk2-wed-recovery',
          type: 'recovery',
          estimatedTss: 32,
          primary: {
            title: 'Recovery Jog 6.5km',
            summary: 'Easy aerobic flush after Tuesday intervals.',
            surface: 'road',
            estimatedDistanceMeters: 6500,
            estimatedDurationSec: 2110,
            steps: [
              { kind: 'step', role: 'work', label: 'Recovery Jog', duration: { kind: 'distance', meters: 6500 }, target: { paceZone: 'RECOVERY', hrZone: 'Z1' } },
            ],
          },
        }),
        makeWorkout(2, 4, {
          id: 'wk2-thu-tempo',
          type: 'tempo',
          estimatedTss: 74,
          primary: {
            title: '10km Fast-Finish Tempo (4km @ T)',
            summary: 'Settle into easy rhythm, then lock onto 4:15/km threshold pace.',
            surface: 'road',
            estimatedDistanceMeters: 10000,
            estimatedDurationSec: 2780,
            steps: [
              { kind: 'step', role: 'warmup', label: 'Easy Opening', duration: { kind: 'distance', meters: 4000 }, target: { paceZone: 'E' } },
              { kind: 'step', role: 'work', label: '4km Threshold Block', duration: { kind: 'distance', meters: 4000 }, target: { paceZone: 'T', paceRangeSecPerKm: [250, 260] } },
              { kind: 'step', role: 'cooldown', label: 'Easy Cooldown', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
            ],
          },
          alternative: {
            title: '8km Steady Marathon Pace',
            summary: 'Slightly gentler aerobic substitute.',
            surface: 'road',
            estimatedDistanceMeters: 8000,
            estimatedDurationSec: 2240,
            steps: [
              { kind: 'step', role: 'warmup', label: 'Warmup', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
              { kind: 'step', role: 'work', label: '5km @ M-Pace', duration: { kind: 'distance', meters: 5000 }, target: { paceZone: 'M' } },
              { kind: 'step', role: 'cooldown', label: 'Cooldown', duration: { kind: 'distance', meters: 1000 }, target: { paceZone: 'E' } },
            ],
          },
        }),
        makeWorkout(2, 5, {
          id: 'wk2-fri-rest',
          type: 'rest',
          estimatedTss: 0,
          status: 'completed',
          primary: {
            title: 'Rest & Foam Roll',
            summary: 'Absorb the midweek quality sessions.',
            surface: 'any',
            estimatedDistanceMeters: 0,
            estimatedDurationSec: 0,
            steps: [],
          },
        }),
        makeWorkout(2, 6, {
          id: 'wk2-sat-long',
          type: 'progression',
          estimatedTss: 98,
          primary: {
            title: '16km Progression Long Run',
            summary: '12km Easy + final 4km dialed into Marathon Pace.',
            surface: 'road',
            estimatedDistanceMeters: 16000,
            estimatedDurationSec: 4760,
            steps: [
              { kind: 'step', role: 'work', label: '12km Aerobic Base', duration: { kind: 'distance', meters: 12000 }, target: { paceZone: 'E', hrZone: 'Z2' } },
              { kind: 'step', role: 'work', label: '4km Strong Finish @ M', duration: { kind: 'distance', meters: 4000 }, target: { paceZone: 'M', hrZone: 'Z3' }, audioCue: 'Pick up cadence to Marathon pace!' },
            ],
          },
          alternative: {
            title: '13km All-Easy Long Run',
            summary: 'Keep it strictly Zone 2 if fatigued.',
            surface: 'road',
            estimatedDistanceMeters: 13000,
            estimatedDurationSec: 4030,
            steps: [
              { kind: 'step', role: 'work', label: '13km Easy', duration: { kind: 'distance', meters: 13000 }, target: { paceZone: 'E' } },
            ],
          },
        }),
        makeWorkout(2, 7, {
          id: 'wk2-sun-rest',
          type: 'rest',
          estimatedTss: 0,
          status: 'completed',
          primary: {
            title: 'Rest Day',
            summary: 'Full rest day.',
            surface: 'any',
            estimatedDistanceMeters: 0,
            estimatedDurationSec: 0,
            steps: [],
          },
        }),
      ],
    },
    {
      weekNumber: 3,
      phaseId: 'phase-peak',
      targetDistanceMeters: 58000,
      maxDistanceMeters: 64000,
      targetTss: 368,
      notes: 'Peak HM specificity week: 5×1000m VO2max, 3×2km HM Threshold Cruise, and 18km progression long run.',
      workouts: [
        makeWorkout(3, 1, {
          id: 'wk3-mon-strides',
          type: 'strides',
          estimatedTss: 46,
          primary: {
            title: 'Easy 8km + 6×20s Strides',
            summary: 'Prime leg turnover for peak week.',
            surface: 'road',
            estimatedDistanceMeters: 8000,
            estimatedDurationSec: 2520,
            steps: [
              { kind: 'step', role: 'work', label: 'Easy 7km', duration: { kind: 'distance', meters: 7000 }, target: { paceZone: 'E', hrZone: 'Z2' } },
              {
                kind: 'repeat',
                label: '6×20s Strides',
                repeats: 6,
                steps: [
                  { kind: 'step', role: 'strides', label: '20s Stride', duration: { kind: 'time', seconds: 20 }, target: { paceZone: 'R' } },
                  { kind: 'step', role: 'recovery', label: '40s Walk/Jog', duration: { kind: 'time', seconds: 40 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
            ],
          },
          alternative: {
            title: '6km Easy Recovery',
            summary: 'Skip strides if calves feel tight.',
            surface: 'any',
            estimatedDistanceMeters: 6000,
            estimatedDurationSec: 1920,
            steps: [
              { kind: 'step', role: 'work', label: '6km Easy', duration: { kind: 'distance', meters: 6000 }, target: { paceZone: 'RECOVERY' } },
            ],
          },
        }),
        makeWorkout(3, 2, {
          id: 'wk3-tue-intervals',
          type: 'interval',
          estimatedTss: 84,
          primary: {
            title: 'Peak Intervals: 5 × 1000m @ I-Pace',
            summary: 'Key VO2max session — 5 crisp 1km repeats at 3:52–3:59/km with 400m jog recoveries.',
            surface: 'track',
            estimatedDistanceMeters: 11000,
            estimatedDurationSec: 3000,
            steps: [
              { kind: 'step', role: 'warmup', label: '2km Easy Warmup', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
              {
                kind: 'repeat',
                label: '5 × 1000m VO2max',
                repeats: 5,
                steps: [
                  { kind: 'step', role: 'work', label: '1000m @ I-Pace', duration: { kind: 'distance', meters: 1000 }, target: { paceZone: 'I', hrZone: 'Z5' }, audioCue: 'Strong and rhythmic! Hold Interval pace.' },
                  { kind: 'step', role: 'recovery', label: '400m Recovery Jog', duration: { kind: 'distance', meters: 400 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
              { kind: 'step', role: 'cooldown', label: '2km Easy Cooldown', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
            ],
          },
          alternative: {
            title: 'Treadmill 6 × 3min @ T-Pace',
            summary: 'Controlled indoor option for bad weather or heavy legs.',
            surface: 'treadmill',
            estimatedDistanceMeters: 9200,
            estimatedDurationSec: 2700,
            steps: [
              { kind: 'step', role: 'warmup', label: '10min Warmup', duration: { kind: 'time', seconds: 600 }, target: { paceZone: 'E' } },
              {
                kind: 'repeat',
                label: '6 × 3min Threshold',
                repeats: 6,
                steps: [
                  { kind: 'step', role: 'work', label: '3min @ T-Pace', duration: { kind: 'time', seconds: 180 }, target: { paceZone: 'T' } },
                  { kind: 'step', role: 'recovery', label: '90s Easy Jog', duration: { kind: 'time', seconds: 90 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
              { kind: 'step', role: 'cooldown', label: '10min Cooldown', duration: { kind: 'time', seconds: 600 }, target: { paceZone: 'E' } },
            ],
          },
        }),
        makeWorkout(3, 3, {
          id: 'wk3-wed-aerobic',
          type: 'easy',
          estimatedTss: 48,
          primary: {
            title: 'Midweek Aerobic 9km',
            summary: 'Keep HR strictly in Zone 2 to absorb Tuesday intervals.',
            surface: 'road',
            estimatedDistanceMeters: 9000,
            estimatedDurationSec: 2840,
            steps: [
              { kind: 'step', role: 'work', label: '9km Easy Aerobic', duration: { kind: 'distance', meters: 9000 }, target: { paceZone: 'E', hrZone: 'Z2' } },
            ],
          },
          alternative: {
            title: '35 min Recovery Flush',
            summary: 'Light spin or 5.5km recovery jog.',
            surface: 'any',
            estimatedDistanceMeters: 5500,
            estimatedDurationSec: 2100,
            steps: [
              { kind: 'step', role: 'work', label: '35min Recovery', duration: { kind: 'time', seconds: 2100 }, target: { paceZone: 'RECOVERY', hrZone: 'Z1' } },
            ],
          },
        }),
        makeWorkout(3, 4, {
          id: 'wk3-thu-threshold',
          type: 'threshold',
          estimatedTss: 78,
          primary: {
            title: 'HM Cruise Intervals: 3 × 2000m @ T',
            summary: 'Lock into controlled Half Marathon / Threshold pace (4:12–4:20/km) with 2min easy float.',
            surface: 'road',
            estimatedDistanceMeters: 11000,
            estimatedDurationSec: 3060,
            steps: [
              { kind: 'step', role: 'warmup', label: '2km Easy Warmup', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
              {
                kind: 'repeat',
                label: '3 × 2km Threshold Cruise',
                repeats: 3,
                steps: [
                  { kind: 'step', role: 'work', label: '2000m @ T-Pace', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'T', paceRangeSecPerKm: [252, 260], hrZone: 'Z4' }, audioCue: 'Cruise smoothly at threshold pace.' },
                  { kind: 'step', role: 'recovery', label: '2min Easy Float', duration: { kind: 'time', seconds: 120 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
              { kind: 'step', role: 'cooldown', label: '2km Easy Cooldown', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
            ],
          },
          alternative: {
            title: 'Easy 8km Aerobic Protect',
            summary: 'Plan B fatigue shield — keep legs fresh for Saturday long run.',
            surface: 'road',
            estimatedDistanceMeters: 8000,
            estimatedDurationSec: 2560,
            steps: [
              { kind: 'step', role: 'work', label: '8km Easy', duration: { kind: 'distance', meters: 8000 }, target: { paceZone: 'E', hrZone: 'Z2' } },
            ],
          },
        }),
        makeWorkout(3, 5, {
          id: 'wk3-fri-recovery',
          type: 'recovery',
          estimatedTss: 28,
          primary: {
            title: 'Shakeout 5.5km',
            summary: 'Short conversational shakeout before peak long run.',
            surface: 'road',
            estimatedDistanceMeters: 5500,
            estimatedDurationSec: 1815,
            steps: [
              { kind: 'step', role: 'work', label: '5.5km Recovery', duration: { kind: 'distance', meters: 5500 }, target: { paceZone: 'RECOVERY', hrZone: 'Z1' } },
            ],
          },
          alternative: {
            title: 'Full Rest & Stretch',
            summary: 'Take a full rest day if TSB dips below -15.',
            surface: 'any',
            estimatedDistanceMeters: 0,
            estimatedDurationSec: 0,
            steps: [],
          },
        }),
        makeWorkout(3, 6, {
          id: 'wk3-sat-long',
          type: 'long',
          estimatedTss: 108,
          primary: {
            title: '18km HM Dress Rehearsal Long Run',
            summary: '12km Easy + 5km @ Half Marathon/M-Pace + 1km easy cooldown. Practice race fueling!',
            surface: 'road',
            estimatedDistanceMeters: 18000,
            estimatedDurationSec: 5310,
            steps: [
              { kind: 'step', role: 'work', label: '12km Aerobic Base', duration: { kind: 'distance', meters: 12000 }, target: { paceZone: 'E', hrZone: 'Z2' } },
              { kind: 'step', role: 'work', label: '5km Race Rhythm @ M', duration: { kind: 'distance', meters: 5000 }, target: { paceZone: 'M', hrZone: 'Z3' }, audioCue: 'Dial into smooth race rhythm!' },
              { kind: 'step', role: 'cooldown', label: '1km Easy Flush', duration: { kind: 'distance', meters: 1000 }, target: { paceZone: 'RECOVERY' } },
            ],
          },
          alternative: {
            title: '14km All-Easy Long Run',
            summary: 'Skip race-pace finish if legs feel heavy.',
            surface: 'road',
            estimatedDistanceMeters: 14000,
            estimatedDurationSec: 4340,
            steps: [
              { kind: 'step', role: 'work', label: '14km Easy', duration: { kind: 'distance', meters: 14000 }, target: { paceZone: 'E' } },
            ],
          },
        }),
        makeWorkout(3, 7, {
          id: 'wk3-sun-easy',
          type: 'easy',
          estimatedTss: 32,
          primary: {
            title: '6km Easy Recovery Miles',
            summary: 'Light aerobic movement to close out Peak Week.',
            surface: 'road',
            estimatedDistanceMeters: 6000,
            estimatedDurationSec: 1950,
            steps: [
              { kind: 'step', role: 'work', label: '6km Easy', duration: { kind: 'distance', meters: 6000 }, target: { paceZone: 'RECOVERY', hrZone: 'Z1' } },
            ],
          },
          alternative: {
            title: 'Rest Day',
            summary: 'Full rest before Taper Week.',
            surface: 'any',
            estimatedDistanceMeters: 0,
            estimatedDurationSec: 0,
            steps: [],
          },
        }),
      ],
    },
    {
      weekNumber: 4,
      phaseId: 'phase-taper',
      targetDistanceMeters: 40000,
      maxDistanceMeters: 45000,
      targetTss: 265,
      notes: 'Cut volume 35%, preserve leg snap with short tune-up pace work, and arrive fresh on race morning.',
      workouts: [
        makeWorkout(4, 1, {
          id: 'wk4-mon-rest',
          type: 'rest',
          estimatedTss: 0,
          primary: {
            title: 'Taper Rest Day',
            summary: 'Prioritize 8+ hours sleep and hydration.',
            surface: 'any',
            estimatedDistanceMeters: 0,
            estimatedDurationSec: 0,
            steps: [],
          },
        }),
        makeWorkout(4, 2, {
          id: 'wk4-tue-sharpener',
          type: 'tempo',
          estimatedTss: 48,
          primary: {
            title: 'Race Sharpener: 3 × 1000m @ T',
            summary: 'Short crisp tune-up to keep legs snappy without building fatigue.',
            surface: 'road',
            estimatedDistanceMeters: 7500,
            estimatedDurationSec: 2160,
            steps: [
              { kind: 'step', role: 'warmup', label: '2km Warmup', duration: { kind: 'distance', meters: 2000 }, target: { paceZone: 'E' } },
              {
                kind: 'repeat',
                label: '3 × 1000m Tune-Up',
                repeats: 3,
                steps: [
                  { kind: 'step', role: 'work', label: '1000m @ T-Pace', duration: { kind: 'distance', meters: 1000 }, target: { paceZone: 'T' } },
                  { kind: 'step', role: 'recovery', label: '2min Easy Jog', duration: { kind: 'time', seconds: 120 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
              { kind: 'step', role: 'cooldown', label: '1.5km Cooldown', duration: { kind: 'distance', meters: 1500 }, target: { paceZone: 'E' } },
            ],
          },
          alternative: {
            title: '6km Easy + 4 Strides',
            summary: 'Even lighter taper option.',
            surface: 'road',
            estimatedDistanceMeters: 6000,
            estimatedDurationSec: 1860,
            steps: [
              { kind: 'step', role: 'work', label: '6km Easy', duration: { kind: 'distance', meters: 6000 }, target: { paceZone: 'E' } },
            ],
          },
        }),
        makeWorkout(4, 3, {
          id: 'wk4-wed-easy',
          type: 'easy',
          estimatedTss: 32,
          primary: {
            title: 'Easy 6km',
            summary: 'Light aerobic cruise.',
            surface: 'road',
            estimatedDistanceMeters: 6000,
            estimatedDurationSec: 1890,
            steps: [
              { kind: 'step', role: 'work', label: '6km Easy', duration: { kind: 'distance', meters: 6000 }, target: { paceZone: 'E' } },
            ],
          },
        }),
        makeWorkout(4, 4, {
          id: 'wk4-thu-strides',
          type: 'strides',
          estimatedTss: 28,
          primary: {
            title: '5km Easy + 4×15s Strides',
            summary: 'Final neuromuscular pop before race weekend.',
            surface: 'road',
            estimatedDistanceMeters: 5000,
            estimatedDurationSec: 1620,
            steps: [
              { kind: 'step', role: 'work', label: '4.5km Easy', duration: { kind: 'distance', meters: 4500 }, target: { paceZone: 'E' } },
              {
                kind: 'repeat',
                label: '4×15s Strides',
                repeats: 4,
                steps: [
                  { kind: 'step', role: 'strides', label: '15s Stride', duration: { kind: 'time', seconds: 15 }, target: { paceZone: 'R' } },
                  { kind: 'step', role: 'recovery', label: '45s Walk', duration: { kind: 'time', seconds: 45 }, target: { paceZone: 'RECOVERY' } },
                ],
              },
            ],
          },
        }),
        makeWorkout(4, 5, {
          id: 'wk4-fri-rest',
          type: 'rest',
          estimatedTss: 0,
          primary: {
            title: 'Rest & Carb Load',
            summary: 'Stay off your feet, lay out race kit & Vaporfly 3.',
            surface: 'any',
            estimatedDistanceMeters: 0,
            estimatedDurationSec: 0,
            steps: [],
          },
        }),
        makeWorkout(4, 6, {
          id: 'wk4-sat-shakeout',
          type: 'recovery',
          estimatedTss: 16,
          primary: {
            title: 'Pre-Race Shakeout 3km',
            summary: '15 min easy jog + 2 light strides.',
            surface: 'road',
            estimatedDistanceMeters: 3000,
            estimatedDurationSec: 960,
            steps: [
              { kind: 'step', role: 'work', label: '3km Shakeout', duration: { kind: 'distance', meters: 3000 }, target: { paceZone: 'RECOVERY' } },
            ],
          },
        }),
        makeWorkout(4, 7, {
          id: 'wk4-sun-race',
          type: 'race',
          estimatedTss: 145,
          primary: {
            title: 'City Waterfront Half Marathon (21.1km)',
            summary: 'Target 1:34:00 (4:27/km). Controlled first 5km, lock in rhythm 5–16km, finish strong!',
            surface: 'road',
            estimatedDistanceMeters: 21097.5,
            estimatedDurationSec: 5640,
            steps: [
              { kind: 'step', role: 'work', label: 'Opening 5km Controlled', duration: { kind: 'distance', meters: 5000 }, target: { paceRangeSecPerKm: [267, 272] }, audioCue: 'Stay patient, bank energy early.' },
              { kind: 'step', role: 'work', label: 'Middle 11km Cruise', duration: { kind: 'distance', meters: 11000 }, target: { paceRangeSecPerKm: [264, 269] } },
              { kind: 'step', role: 'work', label: 'Final 5.1km Push', duration: { kind: 'distance', meters: 5097.5 }, target: { paceRangeSecPerKm: [255, 265] }, audioCue: 'Empty the tank to the finish!' },
            ],
          },
        }),
      ],
    },
  ];

  const plan: OpenRunnerPlanV1 = {
    schemaVersion: '1.0.0',
    meta: {
      title: 'Waterfront Half Marathon Sub-1:35 Build',
      description: '4-week peak mesocycle targeting a sub-1:35 Half Marathon with VDOT 49.5 dynamic paces and A/B fatigue protection.',
      author: 'openRunner Coach',
      startDate: planStartIso,
      goalRace: {
        name: 'City Waterfront Half Marathon',
        date: raceDateIso,
        distanceMeters: 21097.5,
        targetTimeSec: 5640,
      },
      paceSystem: 'vdot',
      pacePolicy: 'dynamic',
      referenceVdot: 49.5,
      tags: ['half-marathon', 'sub-1:35', 'jack-daniels', 'vdot'],
    },
    phases: [
      { id: 'phase-base', name: 'Aerobic Base', type: 'base', startWeek: 1, endWeek: 1, focus: 'Aerobic rhythm & light threshold intro' },
      { id: 'phase-build', name: 'Threshold & VO2 Build', type: 'build', startWeek: 2, endWeek: 2, focus: 'Build lactate clearance & 800m speed' },
      { id: 'phase-peak', name: 'HM Race Specificity Peak', type: 'peak', startWeek: 3, endWeek: 3, focus: 'Peak weekly volume & 2km cruise intervals' },
      { id: 'phase-taper', name: 'Race Taper', type: 'taper', startWeek: 4, endWeek: 4, focus: 'Shed fatigue while staying snappy for race day' },
    ],
    weeks,
  };

  // 10 realistic recent activities spanning the last 21 days
  // (2 activities intentionally lack HR so Watch HR Merge can be tested immediately!)
  const activitySpecs: Array<{
    id: string;
    daysAgo: number;
    title: string;
    shoeId: string;
    plannedWorkoutId?: string;
    distanceMeters: number;
    avgPaceSecPerKm: number;
    routeKind: RouteProfileKind;
    includeHr: boolean;
    hrSource?: HrMergeSource;
    baseHr?: number;
    baseCadence?: number;
    hilliness: number;
    rpe: number;
    rtss: number;
    trimp?: number;
    notes: string;
  }> = [
    {
      id: 'act-01',
      daysAgo: 20,
      title: 'Waterfront Easy 8km',
      shoeId: 'shoe-novablast-4',
      distanceMeters: 8120,
      avgPaceSecPerKm: 314,
      routeKind: 'waterfront_loop',
      includeHr: true,
      hrSource: 'fit_merge',
      baseHr: 141,
      baseCadence: 174,
      hilliness: 0.7,
      rpe: 4,
      rtss: 43,
      trimp: 46,
      notes: 'Cool morning breeze along the bay, legs felt bouncy.',
    },
    {
      id: 'act-02',
      daysAgo: 18,
      title: 'Hill Progression 10km',
      shoeId: 'shoe-novablast-4',
      distanceMeters: 10080,
      avgPaceSecPerKm: 292,
      routeKind: 'hill_bridge',
      includeHr: true,
      hrSource: 'fit_merge',
      baseHr: 154,
      baseCadence: 177,
      hilliness: 1.4,
      rpe: 6,
      rtss: 62,
      trimp: 68,
      notes: 'Strong climbs over the bluff, GAP stayed right on target.',
    },
    {
      id: 'act-03',
      daysAgo: 16,
      title: 'Park Easy Aerobic 7.5km',
      shoeId: 'shoe-novablast-4',
      distanceMeters: 7540,
      avgPaceSecPerKm: 318,
      routeKind: 'park_oval',
      includeHr: true,
      hrSource: 'health_connect_merge',
      baseHr: 139,
      baseCadence: 173,
      hilliness: 0.5,
      rpe: 3,
      rtss: 39,
      trimp: 41,
      notes: 'Relaxed Zone 2 conversational miles.',
    },
    {
      id: 'act-04',
      daysAgo: 14,
      title: 'Easy 8km + 4×20s Strides',
      shoeId: 'shoe-novablast-4',
      plannedWorkoutId: 'wk1-mon-easy',
      distanceMeters: 8060,
      avgPaceSecPerKm: 311,
      routeKind: 'waterfront_loop',
      includeHr: true,
      hrSource: 'fit_merge',
      baseHr: 144,
      baseCadence: 176,
      hilliness: 0.7,
      rpe: 4,
      rtss: 45,
      trimp: 49,
      notes: 'Strides felt sharp and controlled at the end.',
    },
    {
      id: 'act-05',
      daysAgo: 13,
      title: 'Threshold Cruise 4 × 1500m @ T',
      shoeId: 'shoe-vaporfly-3',
      plannedWorkoutId: 'wk1-tue-tempo',
      distanceMeters: 10540,
      avgPaceSecPerKm: 274,
      routeKind: 'park_oval',
      includeHr: true,
      hrSource: 'ble_hr',
      baseHr: 166,
      baseCadence: 183,
      hilliness: 0.4,
      rpe: 7,
      rtss: 71,
      trimp: 79,
      notes: 'Hit 4:14/km average across all four 1500m threshold reps!',
    },
    {
      id: 'act-06',
      daysAgo: 11,
      title: 'Fast-Finish 10K Threshold Effort',
      shoeId: 'shoe-vaporfly-3',
      plannedWorkoutId: 'wk1-thu-easy',
      distanceMeters: 10180,
      avgPaceSecPerKm: 250,
      routeKind: 'waterfront_loop',
      includeHr: true,
      hrSource: 'fit_merge',
      baseHr: 171,
      baseCadence: 185,
      hilliness: 0.6,
      rpe: 8,
      rtss: 84,
      trimp: 92,
      notes: 'Felt phenomenal and rolled into a 41:42 GPS 10K best effort!',
    },
    {
      id: 'act-07',
      daysAgo: 9,
      title: 'Long Aerobic Run 14km',
      shoeId: 'shoe-novablast-4',
      plannedWorkoutId: 'wk1-sat-long',
      distanceMeters: 14120,
      avgPaceSecPerKm: 306,
      routeKind: 'hill_bridge',
      includeHr: true,
      hrSource: 'health_connect_merge',
      baseHr: 149,
      baseCadence: 175,
      hilliness: 1.2,
      rpe: 6,
      rtss: 83,
      trimp: 88,
      notes: 'Rolling coastal route, fueled with 1 gel at 45 min.',
    },
    {
      id: 'act-08',
      daysAgo: 6,
      title: 'VO2max 6 × 800m @ I-Pace',
      shoeId: 'shoe-vaporfly-3',
      plannedWorkoutId: 'wk2-tue-intervals',
      distanceMeters: 11220,
      avgPaceSecPerKm: 271,
      routeKind: 'park_oval',
      includeHr: false, // Deliberately missing HR for Watch HR Merge demo!
      hilliness: 0.3,
      rpe: 8,
      rtss: 81,
      notes: 'Phone GPS voice pacing was spot-on — ready to merge external .gpx/.fit HR.',
    },
    {
      id: 'act-09',
      daysAgo: 4,
      title: '10km Fast-Finish Tempo (4km @ T)',
      shoeId: 'shoe-vaporfly-3',
      plannedWorkoutId: 'wk2-thu-tempo',
      distanceMeters: 10050,
      avgPaceSecPerKm: 275,
      routeKind: 'waterfront_loop',
      includeHr: true,
      hrSource: 'fit_merge',
      baseHr: 164,
      baseCadence: 182,
      hilliness: 0.6,
      rpe: 7,
      rtss: 74,
      trimp: 80,
      notes: 'Held 4:13/km on the 4km tempo section with steady breathing.',
    },
    {
      id: 'act-10',
      daysAgo: 2,
      title: '16km Progression Long Run',
      shoeId: 'shoe-novablast-4',
      plannedWorkoutId: 'wk2-sat-long',
      distanceMeters: 16080,
      avgPaceSecPerKm: 294,
      routeKind: 'hill_bridge',
      includeHr: false, // Deliberately missing HR for Watch HR Merge demo!
      hilliness: 1.3,
      rpe: 7,
      rtss: 99,
      notes: 'Closed final 4km at 4:28/km marathon pace — ready to merge .gpx/.fit HR & cadence.',
    },
    {
      id: 'act-11',
      daysAgo: 1,
      title: 'Easy Aerobic 9km + Strides',
      shoeId: 'shoe-novablast-4',
      plannedWorkoutId: 'wk3-mon-easy',
      distanceMeters: 9060,
      avgPaceSecPerKm: 315,
      routeKind: 'waterfront_loop',
      includeHr: true,
      hrSource: 'health_connect_merge',
      baseHr: 142,
      baseCadence: 176,
      hilliness: 0.4,
      rpe: 4,
      rtss: 48,
      trimp: 52,
      notes: 'Smooth Week 3 opener with crisp strides; legs ready for Tuesday intervals.',
    },
  ];

  const activities: ActivityRecord[] = activitySpecs
    .map((spec) => {
      const dateIso = addDaysIso(todayIso, -spec.daysAgo);
      const startDate = new Date(`${dateIso}T07:15:00.000Z`);
      const startedAtMs = startDate.getTime();
      const movingSec = Math.round((spec.distanceMeters / 1000) * spec.avgPaceSecPerKm);
      const elapsedSec = movingSec + 42; // 42s traffic light pause
      const endedAt = new Date(startedAtMs + elapsedSec * 1000).toISOString();

      const route = buildSyntheticRoute({
        routeKind: spec.routeKind,
        distanceMeters: spec.distanceMeters,
        avgPaceSecPerKm: spec.avgPaceSecPerKm,
        startedAtMs,
        includeHr: spec.includeHr,
        baseHr: spec.baseHr,
        baseCadence: spec.baseCadence,
        hilliness: spec.hilliness,
      });

      return {
        id: spec.id,
        plannedWorkoutId: spec.plannedWorkoutId,
        shoeId: spec.shoeId,
        source: 'phone_gps' as const,
        hrSource: spec.includeHr ? spec.hrSource : undefined,
        title: spec.title,
        startedAt: startDate.toISOString(),
        endedAt,
        elapsedSec,
        movingSec,
        distanceMeters: spec.distanceMeters,
        avgPaceSecPerKm: spec.avgPaceSecPerKm,
        avgGapSecPerKm: route.avgGapSecPerKm,
        elevationGainMeters: route.elevationGainMeters,
        elevationLossMeters: route.elevationLossMeters,
        avgHr: route.avgHr,
        maxHr: route.maxHr,
        avgCadenceSpm: route.avgCadenceSpm,
        rpe: spec.rpe,
        computedRtss: spec.rtss,
        computedTrimp: spec.trimp,
        laps: route.laps,
        trackpoints: route.trackpoints,
        notes: spec.notes,
      };
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  // Link completed workouts in the plan to matching seeded activities
  const activityByWorkout = new Map<string, string>();
  for (const act of activities) {
    if (act.plannedWorkoutId) {
      activityByWorkout.set(act.plannedWorkoutId, act.id);
    }
  }
  for (const week of plan.weeks) {
    for (const workout of week.workouts) {
      const linked = activityByWorkout.get(workout.id);
      if (linked) {
        workout.linkedActivityId = linked;
        workout.status = 'completed';
      }
    }
  }

  const storedPlan: StoredTrainingPlan = {
    id: 'plan-hm-build-v1',
    status: 'active',
    plan,
    rawSourceJson: JSON.stringify(plan, null, 2),
    createdAt: `${planStartIso}T08:00:00.000Z`,
    updatedAt: nowIso,
  };

  // Compute shoe logged mileage from seeded activities
  const shoeDistanceMap = new Map<string, number>();
  for (const act of activities) {
    if (act.shoeId) {
      shoeDistanceMap.set(act.shoeId, (shoeDistanceMap.get(act.shoeId) ?? 0) + act.distanceMeters);
    }
  }

  const shoes: ShoeRecord[] = [
    {
      id: 'shoe-novablast-4',
      name: 'ASICS Novablast 4',
      brand: 'ASICS',
      initialDistanceMeters: 248000,
      loggedDistanceMeters: Math.round(shoeDistanceMap.get('shoe-novablast-4') ?? 0),
      maxDistanceMeters: 600000,
      defaultForTypes: ['easy', 'recovery', 'long', 'progression', 'strides'],
      isRetired: false,
      createdAt: `${addDaysIso(todayIso, -110)}T08:00:00.000Z`,
    },
    {
      id: 'shoe-vaporfly-3',
      name: 'Nike Vaporfly 3',
      brand: 'Nike',
      initialDistanceMeters: 342000,
      loggedDistanceMeters: Math.round(shoeDistanceMap.get('shoe-vaporfly-3') ?? 0),
      maxDistanceMeters: 450000,
      defaultForTypes: ['interval', 'repetition', 'tempo', 'threshold', 'race'],
      isRetired: false,
      createdAt: `${addDaysIso(todayIso, -165)}T08:00:00.000Z`,
    },
  ];

  // PR Wall (5K / 10K / HM)
  const act10k = activities.find((a) => a.id === 'act-06');
  const prs: PersonalRecord[] = [
    {
      id: 'pr-5k-race',
      distanceCategory: '5K',
      distanceMeters: 5000,
      durationSec: 1196, // 19:56
      avgPaceSecPerKm: 239,
      estimatedVdot: 49.9,
      achievedAt: `${addDaysIso(todayIso, -52)}T08:30:00.000Z`,
      source: 'manual_race',
      raceName: 'Spring Waterfront 5K',
      isAllTimeBest: true,
    },
    {
      id: 'pr-10k-gps',
      distanceCategory: '10K',
      distanceMeters: 10000,
      durationSec: 2502, // 41:42
      avgPaceSecPerKm: 250,
      estimatedVdot: 49.4,
      achievedAt: act10k?.startedAt ?? `${addDaysIso(todayIso, -11)}T07:15:00.000Z`,
      source: 'gps_auto',
      activityId: act10k?.id,
      isAllTimeBest: true,
    },
    {
      id: 'pr-hm-race',
      distanceCategory: 'HM',
      distanceMeters: 21097.5,
      durationSec: 5558, // 1:32:38
      avgPaceSecPerKm: 263,
      estimatedVdot: 49.3,
      achievedAt: `${addDaysIso(todayIso, -135)}T07:00:00.000Z`,
      source: 'manual_race',
      raceName: 'Harbor Bridge Half Marathon',
      isAllTimeBest: true,
    },
    {
      id: 'pr-5k-gps',
      distanceCategory: '5K',
      distanceMeters: 5000,
      durationSec: 1218, // 20:18
      avgPaceSecPerKm: 244,
      estimatedVdot: 48.9,
      achievedAt: act10k?.startedAt ?? `${addDaysIso(todayIso, -11)}T07:15:00.000Z`,
      source: 'gps_auto',
      activityId: act10k?.id,
      isAllTimeBest: false,
    },
  ];

  const dailyFitness = computeDailyFitnessSeries(activities, todayIso, 28, 41.2, 37.8);

  const aiProviders: AiProviderConfig[] = [
    {
      id: 'provider-openai-default',
      name: 'OpenAI GPT-4o mini',
      providerType: 'openai_compat',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      isDefault: true,
    },
    {
      id: 'provider-ollama-lan',
      name: 'Home Ollama (LAN)',
      providerType: 'openai_compat',
      baseUrl: 'http://192.168.1.50:11434/v1',
      modelId: 'qwen2.5:14b',
      isDefault: false,
    },
    {
      id: 'provider-anthropic',
      name: 'Anthropic Claude 3.5 Sonnet',
      providerType: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      modelId: 'claude-3-5-sonnet-latest',
      isDefault: false,
    },
    {
      id: 'provider-gemini',
      name: 'Google Gemini 2.5 Flash',
      providerType: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      modelId: 'gemini-2.5-flash',
      isDefault: false,
    },
  ];

  const samplePatch: OpenRunnerPatchV1 = {
    schemaVersion: '1.0.0',
    planId: storedPlan.id,
    rationale:
      'Elevated 7-day acute load after the 16km progression run. Switching Thursday Threshold Cruise to Plan B (Easy 8km) and trimming Week 3 mileage by 10% keeps legs fresh for Saturday Dress Rehearsal.',
    operations: [
      { op: 'swap_variant', workoutId: 'wk3-thu-threshold', variant: 'B' },
      { op: 'scale_week_volume', weekNumber: 3, scaleFactor: 0.9 },
    ],
  };

  const proposals: AiProposal[] = [
    {
      id: 'proposal-gemini-fatigue-shield',
      origin: 'android_appfunction',
      proposalType: 'plan_patch',
      targetPlanId: storedPlan.id,
      summary: 'Fatigue Shield: Switch Thu Threshold to Plan B & trim Week 3 by 10%',
      payloadJson: JSON.stringify(samplePatch, null, 2),
      status: 'pending',
      createdAt: nowIso,
    },
  ];

  const state: AppStateSnapshot = {
    profile,
    plans: [storedPlan],
    activities,
    prs,
    shoes,
    dailyFitness,
    aiProviders,
    proposals,
  };
  return locale === 'zh-CN' ? localizeSeedStateZh(state) : state;
}
