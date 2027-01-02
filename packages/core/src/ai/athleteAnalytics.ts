import {
  estimateRealisticFitnessAndRaces,
  type RealisticFitnessForecast,
} from '../pace/racePredictor';
import { calculatePaceZonesFromVdot } from '../pace/vdot';
import { computeShoeMileageStats } from '../stats/shoeMileage';
import { toActivityDayKey } from '../utils/localDate';
import {
  diagnosePmcState,
  type PmcDiagnosticsSnapshot,
} from './harness/pmcDiagnostics';
import type {
  ActivityRecord,
  AthleteProfile,
  DailyFitnessMetric,
  DistanceCategory,
  PaceZone,
  PersonalRecord,
  ShoeRecord,
  UnitSystem,
} from '../types';

const MS_PER_DAY = 86_400_000;
const KM_PER_MILE = 1.609344;
const PR_CATEGORIES: readonly DistanceCategory[] = ['5K', '10K', 'HM', 'FM'];
const ZONE_ORDER: ReadonlyArray<Exclude<PaceZone, 'FREE'>> = [
  'RECOVERY',
  'E',
  'M',
  'T',
  'I',
  'R',
];

export interface WeeklyVolumePoint {
  weekStart: string;
  runs: number;
  distanceKm: number;
  avgPaceSecPerKm: number;
  totalLoad: number;
  avgHr?: number;
}

export interface MonthlyVolumePoint {
  month: string;
  runs: number;
  distanceKm: number;
}

export interface PaceZoneDistributionItem {
  zone: Exclude<PaceZone, 'FREE'>;
  runs: number;
  distanceKm: number;
  sharePct: number;
}

export interface DataQualityAlert {
  code:
    | 'missing_hr_runs'
    | 'unassigned_shoe_runs'
    | 'vdot_drift'
    | 'shoe_near_retire'
    | 'stale_fitness_metrics';
  severity: 'info' | 'warning';
  count?: number;
  detail: string;
}

export interface ShoeDigestItem {
  id: string;
  name: string;
  totalKm: number;
  maxKm: number;
  totalRuns: number;
  wearPct: number;
  isRetired: boolean;
  isLocked: boolean;
  baselineDate?: string;
}

export interface FullAthleteDigest {
  referenceDate: string;
  totalActivities: number;
  totalDistanceKm: number;
  totalMovingHours: number;
  firstRunDate: string | null;
  lastRunDate: string | null;
  weeklyVolumeTrend: WeeklyVolumePoint[];
  monthlyVolumeTrend: MonthlyVolumePoint[];
  paceZoneDistribution: PaceZoneDistributionItem[];
  consistency: {
    activeWeeksLast8: number;
    avgRunsPerWeek4w: number;
    longestRunKmAllTime: number;
    longestRunKm42d: number;
  };
  realisticForecast: RealisticFitnessForecast;
  prProgression: Record<
    DistanceCategory,
    Array<{
      id: string;
      date: string;
      durationSec: number;
      estimatedVdot: number;
      source: PersonalRecord['source'];
      raceName?: string;
      isAllTimeBest: boolean;
    }>
  >;
  shoeSummary?: ShoeDigestItem[];
  pmcDiagnostics: PmcDiagnosticsSnapshot;
  dataQualityAlerts: DataQualityAlert[];
}

function formatUtcDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
}

function ymdToDayOrdinal(ymd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / MS_PER_DAY);
}

function getIsoMondayUtc(dateIso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateIso);
  if (!m) return dateIso.slice(0, 10);
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const dow = new Date(utc).getUTCDay(); // 0=Sun..6=Sat
  const offset = dow === 0 ? -6 : 1 - dow;
  return formatUtcDate(utc + offset * MS_PER_DAY);
}

function parseDateMs(iso?: string): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

function formatPaceCompact(secPerKm: number, unit: UnitSystem): string {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0) return '—';
  const sec = unit === 'imperial' ? Math.round(secPerKm * KM_PER_MILE) : Math.round(secPerKm);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}/${unit === 'imperial' ? 'mi' : 'km'}`;
}

function formatDurationCompact(totalSec: number): string {
  const rounded = Math.max(0, Math.round(totalSec));
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function classifyPaceZone(
  paceSecPerKm: number,
  zones: Record<Exclude<PaceZone, 'FREE'>, [number, number]>,
): Exclude<PaceZone, 'FREE'> {
  if (paceSecPerKm >= zones.RECOVERY[0]) return 'RECOVERY';
  if (paceSecPerKm >= zones.E[0]) return 'E';
  if (paceSecPerKm >= zones.M[0]) return 'M';
  if (paceSecPerKm >= zones.T[0]) return 'T';
  if (paceSecPerKm >= zones.I[0]) return 'I';
  return 'R';
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Pure deterministic full-history digest computed over ALL recorded runs,
 * PRs, shoes, and daily fitness metrics so the AI Coach understands the
 * runner completely before even issuing tool queries.
 */
export function buildFullAthleteDigest(params: {
  profile: AthleteProfile;
  prs: readonly PersonalRecord[];
  activities: readonly ActivityRecord[];
  dailyFitness: readonly DailyFitnessMetric[];
  shoes: readonly ShoeRecord[];
  activePlanTitle?: string;
  referenceDateIso?: string;
}): FullAthleteDigest {
  const { profile, prs, activities, dailyFitness, shoes } = params;
  const refIso = toActivityDayKey(params.referenceDateIso ?? new Date());
  const refOrdinal = ymdToDayOrdinal(refIso);
  const safeVdot =
    Number.isFinite(profile.fitnessVdot) && profile.fitnessVdot >= 20
      ? profile.fitnessVdot
      : 45;
  const paceZones = calculatePaceZonesFromVdot(safeVdot).zones;

  const sortedActs = [...activities].sort(
    (a, b) => parseDateMs(a.startedAt) - parseDateMs(b.startedAt),
  );

  let totalMeters = 0;
  let totalMovingSec = 0;
  let longestAllTimeM = 0;
  let longest42dM = 0;
  let missingHrRuns = 0;
  let unassignedShoeRuns = 0;
  let staleMetricsRuns = 0;
  let runsLast28d = 0;

  const weekBuckets = new Map<
    string,
    { runs: number; meters: number; movingSec: number; load: number; hrSum: number; hrCount: number }
  >();
  const monthBuckets = new Map<string, { runs: number; meters: number }>();
  const zoneBuckets = new Map<Exclude<PaceZone, 'FREE'>, { runs: number; meters: number }>();
  for (const z of ZONE_ORDER) {
    zoneBuckets.set(z, { runs: 0, meters: 0 });
  }

  for (const act of sortedActs) {
    const meters = Math.max(0, act.distanceMeters || 0);
    const moving = Math.max(0, act.movingSec || act.elapsedSec || 0);
    totalMeters += meters;
    totalMovingSec += moving;
    if (meters > longestAllTimeM) longestAllTimeM = meters;

    const actDayKey = toActivityDayKey(act.startedAt);
    const actOrdinal = ymdToDayOrdinal(actDayKey);
    const isFutureDay = refOrdinal !== null && actOrdinal !== null && actOrdinal > refOrdinal;
    const daysAgo = refOrdinal !== null && actOrdinal !== null ? refOrdinal - actOrdinal : null;
    if (daysAgo !== null && !isFutureDay) {
      if (daysAgo < 42 && meters > longest42dM) {
        longest42dM = meters;
      }
      if (daysAgo < 28) {
        runsLast28d += 1;
      }
    }

    if (!act.avgHr || act.avgHr <= 0) {
      missingHrRuns += 1;
    }
    if (!act.shoeId) {
      unassignedShoeRuns += 1;
    }
    if (
      (act.computedRtss === undefined && act.avgPaceSecPerKm > 0 && moving > 0) ||
      (act.computedTrimp === undefined && act.avgHr !== undefined && act.avgHr > 0)
    ) {
      staleMetricsRuns += 1;
    }

    const wkKey = getIsoMondayUtc(toActivityDayKey(act.startedAt));
    const wb = weekBuckets.get(wkKey) ?? {
      runs: 0,
      meters: 0,
      movingSec: 0,
      load: 0,
      hrSum: 0,
      hrCount: 0,
    };
    wb.runs += 1;
    wb.meters += meters;
    wb.movingSec += moving;
    wb.load += act.computedTrimp ?? act.computedRtss ?? 0;
    if (act.avgHr && act.avgHr > 0) {
      wb.hrSum += act.avgHr;
      wb.hrCount += 1;
    }
    weekBuckets.set(wkKey, wb);

    const monthKey = toActivityDayKey(act.startedAt).slice(0, 7);
    const mb = monthBuckets.get(monthKey) ?? { runs: 0, meters: 0 };
    mb.runs += 1;
    mb.meters += meters;
    monthBuckets.set(monthKey, mb);

    const effectivePace =
      act.avgGapSecPerKm && act.avgGapSecPerKm > 0
        ? act.avgGapSecPerKm
        : act.avgPaceSecPerKm > 0
          ? act.avgPaceSecPerKm
          : meters > 0 && moving > 0
            ? (moving / meters) * 1000
            : 0;
    if (effectivePace > 0 && meters > 0) {
      const z = classifyPaceZone(effectivePace, paceZones);
      const zb = zoneBuckets.get(z)!;
      zb.runs += 1;
      zb.meters += meters;
    }
  }

  // Last 8 ISO weeks ending with current week
  const currentMondayIso = getIsoMondayUtc(refIso);
  const currentMondayMs = Date.parse(`${currentMondayIso}T12:00:00.000Z`);
  const weeklyVolumeTrend: WeeklyVolumePoint[] = [];
  let activeWeeksLast8 = 0;
  for (let i = 7; i >= 0; i -= 1) {
    const wkIso = formatUtcDate(currentMondayMs - i * 7 * MS_PER_DAY);
    const b = weekBuckets.get(wkIso);
    if (b && b.runs > 0) activeWeeksLast8 += 1;
    weeklyVolumeTrend.push({
      weekStart: wkIso,
      runs: b?.runs ?? 0,
      distanceKm: round1((b?.meters ?? 0) / 1000),
      avgPaceSecPerKm:
        b && b.meters > 0 && b.movingSec > 0 ? Math.round((b.movingSec / b.meters) * 1000) : 0,
      totalLoad: round1(b?.load ?? 0),
      ...(b && b.hrCount > 0 ? { avgHr: Math.round(b.hrSum / b.hrCount) } : {}),
    });
  }

  // Last 6 YYYY-MM months ending with current month
  const refDateObj = new Date(`${refIso}T12:00:00.000Z`);
  const monthlyVolumeTrend: MonthlyVolumePoint[] = [];
  for (let i = 5; i >= 0; i -= 1) {
    const dt = new Date(
      Date.UTC(refDateObj.getUTCFullYear(), refDateObj.getUTCMonth() - i, 1),
    );
    const monthKey = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
    const b = monthBuckets.get(monthKey);
    monthlyVolumeTrend.push({
      month: monthKey,
      runs: b?.runs ?? 0,
      distanceKm: round1((b?.meters ?? 0) / 1000),
    });
  }

  const paceZoneDistribution: PaceZoneDistributionItem[] = ZONE_ORDER.map((zone) => {
    const b = zoneBuckets.get(zone)!;
    return {
      zone,
      runs: b.runs,
      distanceKm: round1(b.meters / 1000),
      sharePct: totalMeters > 0 ? Math.round((b.meters / totalMeters) * 1000) / 10 : 0,
    };
  });

  const realisticForecast = estimateRealisticFitnessAndRaces({
    prs: [...prs],
    activities: [...activities],
    anchorVdot: safeVdot,
    maxHr: profile.maxHr,
    dailyFitness: [...dailyFitness],
    referenceDateIso: refIso,
  });

  const prProgression = {
    '5K': [] as FullAthleteDigest['prProgression']['5K'],
    '10K': [] as FullAthleteDigest['prProgression']['10K'],
    HM: [] as FullAthleteDigest['prProgression']['HM'],
    FM: [] as FullAthleteDigest['prProgression']['FM'],
  };
  for (const cat of PR_CATEGORIES) {
    prProgression[cat] = prs
      .filter((p) => p.distanceCategory === cat)
      .sort((a, b) => a.achievedAt.localeCompare(b.achievedAt))
      .map((p) => ({
        id: p.id,
        date: toActivityDayKey(p.achievedAt),
        durationSec: p.durationSec,
        estimatedVdot: round1(p.estimatedVdot),
        source: p.source,
        raceName: p.raceName,
        isAllTimeBest: p.isAllTimeBest,
      }));
  }

  const dataQualityAlerts: DataQualityAlert[] = [];
  if (missingHrRuns > 0) {
    dataQualityAlerts.push({
      code: 'missing_hr_runs',
      severity: 'info',
      count: missingHrRuns,
      detail: `${missingHrRuns} run(s) missing heart rate data (merge .tcx/.fit/.gpx or update manually).`,
    });
  }
  if (unassignedShoeRuns > 0 && shoes.some((s) => !s.isRetired)) {
    dataQualityAlerts.push({
      code: 'unassigned_shoe_runs',
      severity: 'info',
      count: unassignedShoeRuns,
      detail: `${unassignedShoeRuns} run(s) have no shoe assigned.`,
    });
  }
  if (staleMetricsRuns > 0) {
    dataQualityAlerts.push({
      code: 'stale_fitness_metrics',
      severity: 'warning',
      count: staleMetricsRuns,
      detail: `${staleMetricsRuns} run(s) missing derived rTSS/TRIMP load; run recalculate_metrics.`,
    });
  }
  const vdotDrift = realisticForecast.effectiveVdot - safeVdot;
  if (prs.length > 0 && Math.abs(vdotDrift) >= 1.2) {
    dataQualityAlerts.push({
      code: 'vdot_drift',
      severity: 'warning',
      detail: `Stored VDOT ${safeVdot.toFixed(1)} differs from calibrated effective VDOT ${realisticForecast.effectiveVdot.toFixed(1)} (${vdotDrift >= 0 ? '+' : ''}${vdotDrift.toFixed(1)}).`,
    });
  }
  const shoeSummary: ShoeDigestItem[] = [];
  for (const shoe of shoes) {
    const stats = computeShoeMileageStats(shoe, activities);
    const totalKm = Math.round(stats.totalMeters / 10) / 100;
    const maxKm = Math.round(shoe.maxDistanceMeters / 10) / 100;
    shoeSummary.push({
      id: shoe.id,
      name: shoe.name,
      totalKm,
      maxKm,
      totalRuns: stats.totalRuns,
      wearPct: stats.wearPct,
      isRetired: shoe.isRetired,
      isLocked: stats.isLocked,
      ...(stats.baselineDate ? { baselineDate: stats.baselineDate } : {}),
    });

    if (shoe.isRetired || shoe.maxDistanceMeters <= 0) continue;
    const ratio = stats.totalMeters / shoe.maxDistanceMeters;
    if (ratio >= 0.85) {
      dataQualityAlerts.push({
        code: 'shoe_near_retire',
        severity: ratio >= 1 ? 'warning' : 'info',
        detail: `${shoe.name} is at ${Math.round(ratio * 100)}% lifespan (${(stats.totalMeters / 1000).toFixed(2)}/${(shoe.maxDistanceMeters / 1000).toFixed(0)} km).`,
      });
    }
  }

  const pmcDiagnostics = diagnosePmcState({
    activities: sortedActs,
    dailyFitness,
    referenceDateIso: refIso,
    profile,
  });

  const firstAct = sortedActs[0];
  const lastAct = sortedActs[sortedActs.length - 1];

  return {
    referenceDate: refIso,
    totalActivities: sortedActs.length,
    totalDistanceKm: round1(totalMeters / 1000),
    totalMovingHours: round1(totalMovingSec / 3600),
    firstRunDate: firstAct ? toActivityDayKey(firstAct.startedAt) : null,
    lastRunDate: lastAct ? toActivityDayKey(lastAct.startedAt) : null,
    weeklyVolumeTrend,
    monthlyVolumeTrend,
    paceZoneDistribution,
    consistency: {
      activeWeeksLast8,
      avgRunsPerWeek4w: round1(runsLast28d / 4),
      longestRunKmAllTime: round1(longestAllTimeM / 1000),
      longestRunKm42d: round1(longest42dM / 1000),
    },
    realisticForecast,
    prProgression,
    shoeSummary,
    pmcDiagnostics,
    dataQualityAlerts,
  };
}

/**
 * Formats a compact, token-efficient Markdown digest of the runner's entire
 * training history for injection into the AI Coach system prompt.
 */
export function formatFullDigestForPrompt(
  digest: FullAthleteDigest,
  unit: UnitSystem,
): string {
  const fmtDist = (km: number) =>
    unit === 'imperial' ? `${(km / KM_PER_MILE).toFixed(1)} mi` : `${km.toFixed(1)} km`;

  const lines: string[] = [];
  if (digest.totalActivities === 0) {
    lines.push('- No recorded runs yet.');
  } else {
    lines.push(
      `- All-Time Totals: ${digest.totalActivities} runs, ${fmtDist(digest.totalDistanceKm)}, ${digest.totalMovingHours.toFixed(1)} hrs (${digest.firstRunDate} -> ${digest.lastRunDate})`,
    );
    lines.push(
      `- Consistency: ${digest.consistency.activeWeeksLast8}/8 active wks, ${digest.consistency.avgRunsPerWeek4w.toFixed(1)} runs/wk (4w), longest 42d=${fmtDist(digest.consistency.longestRunKm42d)}, longest all-time=${fmtDist(digest.consistency.longestRunKmAllTime)}`,
    );
  }

  const activeWeeks = digest.weeklyVolumeTrend.filter((w) => w.runs > 0 || w.distanceKm > 0);
  if (activeWeeks.length > 0) {
    const trendStr = digest.weeklyVolumeTrend
      .slice(-6)
      .map(
        (w) =>
          `${w.weekStart.slice(5)}:${w.distanceKm.toFixed(1)}km/${w.runs}r` +
          (w.totalLoad > 0 ? `/L${Math.round(w.totalLoad)}` : ''),
      )
      .join(' | ');
    lines.push(`- 6-Week Volume/Load Trend: ${trendStr}`);
  }

  const nonZeroZones = digest.paceZoneDistribution.filter((z) => z.distanceKm > 0);
  if (nonZeroZones.length > 0) {
    lines.push(
      `- Pace Zone Mix: ${nonZeroZones.map((z) => `${z.zone} ${z.sharePct.toFixed(0)}%`).join(', ')}`,
    );
  }

  const rf = digest.realisticForecast;
  const pred = rf.predictions;
  lines.push(
    `- Realistic Calibrated Fitness: Effective VDOT ${rf.effectiveVdot.toFixed(1)} (Peak ${rf.peakVdot.toFixed(1)}, Δ${rf.vdotDelta >= 0 ? '+' : ''}${rf.vdotDelta.toFixed(1)}, Maintenance ${Math.round(rf.maintenanceScorePct)}%, Suggested T=${formatPaceCompact(rf.suggestedThresholdPaceSecPerKm, unit)})`,
  );
  lines.push(
    `- Predicted Finish Times: 5K ${formatDurationCompact(pred['5K'].predictedSec)} (${pred['5K'].readiness}), 10K ${formatDurationCompact(pred['10K'].predictedSec)} (${pred['10K'].readiness}), HM ${formatDurationCompact(pred.HM.predictedSec)} (${pred.HM.readiness}), FM ${formatDurationCompact(pred.FM.predictedSec)} (${pred.FM.readiness})`,
  );

  if (digest.shoeSummary && digest.shoeSummary.length > 0) {
    const shoeItems = digest.shoeSummary.map((s) => {
      const statusTags: string[] = [];
      if (s.isLocked) {
        statusTags.push(s.baselineDate ? `[LOCKED thru ${s.baselineDate}]` : '[LOCKED]');
      }
      if (s.isRetired) {
        statusTags.push('[RETIRED]');
      }
      const suffix = statusTags.length > 0 ? ` ${statusTags.join(' ')}` : '';
      return `${s.name}: ${s.totalKm.toFixed(2)}/${s.maxKm.toFixed(0)}km (${s.totalRuns}r)${suffix}`;
    });
    lines.push(`- Shoe Rotation Ledger: ${shoeItems.join(' | ')}`);
  }

  const pmc = digest.pmcDiagnostics;
  lines.push(
    `- PMC Diagnostics: maturity=${pmc.pmcMaturity}, span=${pmc.historySpanDays}d, CTL=${pmc.ctl.toFixed(1)}, ATL=${pmc.atl.toFixed(1)}, TSB=${pmc.tsb >= 0 ? '+' : ''}${pmc.tsb.toFixed(1)}${pmc.tsbZone ? ` (${pmc.tsbZone})` : ''}, ACWR=${pmc.effectiveAcwrStatus}, EF=${pmc.efTrend}(n=${pmc.efSampleCount})`,
  );

  if (digest.dataQualityAlerts.length > 0) {
    lines.push(
      `- Data Quality Flags: ${digest.dataQualityAlerts.map((a) => `[${a.severity}] ${a.detail}`).join(' ; ')}`,
    );
  }

  return lines.join('\n');
}
