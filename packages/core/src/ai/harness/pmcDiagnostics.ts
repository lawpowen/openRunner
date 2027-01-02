import { computeFitnessCurve } from '../../load/fitnessCurve';
import type {
  ActivityRecord,
  AthleteProfile,
  DailyFitnessMetric,
  Locale,
} from '../../types';
import { toActivityDayKey, toLocalIsoDate } from '../../utils/localDate';

export type PmcMaturity =
  | 'uninitialized'
  | 'cold_start'
  | 'low_chronic_base'
  | 'mature';

export type TsbZone =
  | 'detraining_transition'
  | 'race_peak_fresh'
  | 'neutral_maintenance'
  | 'productive_build'
  | 'high_fatigue_overreach';

export type EffectiveAcwrStatus =
  | 'unavailable'
  | 'exempt_small_denominator'
  | 'underload'
  | 'sweet_spot'
  | 'caution'
  | 'high_risk';

export type EfTrend =
  | 'improving'
  | 'stable'
  | 'declining'
  | 'insufficient_data';

export interface PmcDiagnosticsSnapshot {
  referenceDate: string;
  historySpanDays: number;
  validActivityCount: number;
  earliestActivityDate: string | null;
  latestMetricDate: string | null;
  hasFitnessData: boolean;
  isStaleMetrics: boolean;
  /** End-of-day CTL (42d EMA, includes referenceDate load when present). */
  ctl: number;
  /** End-of-day ATL (7d EMA, includes referenceDate load when present). */
  atl: number;
  /** Morning pre-session Form: prevDayCTL - prevDayATL. */
  tsb: number;
  /** Next-day morning projected Form: ctl - atl. */
  projectedNextDayTsb: number;
  pmcMaturity: PmcMaturity;
  tsbZone: TsbZone | null;
  rawAcwr: number | null;
  effectiveAcwrStatus: EffectiveAcwrStatus;
  allowVolumeCutFromPmcOrAcwr: boolean;
  decisionPriority: readonly string[];
  efTrend: EfTrend;
  efSampleCount: number;
  efEarlyMean: number | null;
  efLateMean: number | null;
  efDeltaPct: number | null;
}

const MS_PER_DAY = 86_400_000;
const ISO_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})/;

function parseIsoDayUtc(raw: string): number | null {
  const m = ISO_PREFIX_RE.exec(raw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isFinitePositive(n: number | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/**
 * Shared activity validity predicate for both `uninitialized` detection
 * and `historySpanDays` calculation so the 42-day clock and activity count
 * can never drift apart.
 */
export function isValidRunActivity(
  activity: Pick<ActivityRecord, 'startedAt' | 'distanceMeters' | 'movingSec'>,
  referenceDateIso: string,
): boolean {
  if (!activity.startedAt || activity.startedAt.length < 10) return false;
  const actDay = toActivityDayKey(activity.startedAt);
  const actMs = parseIsoDayUtc(actDay);
  const refMs = parseIsoDayUtc(referenceDateIso);
  if (actMs === null || refMs === null || actMs > refMs) return false;
  return isFinitePositive(activity.distanceMeters) || isFinitePositive(activity.movingSec);
}

/**
 * Standard Banister/Coggan TSB zone mapping (strictly `TSB = prevCTL - prevATL`):
 *   > +20         : detraining_transition
 *   > +5 .. <=+20 : race_peak_fresh (taper / race readiness, NOT daily build)
 *   -5 .. +5      : neutral_maintenance
 *   -20 .. < -5   : productive_build (acute > chronic pushes 42d CTL upward)
 *   < -20         : high_fatigue_overreach
 */
export function classifyTsbZone(tsb: number): TsbZone {
  if (tsb > 20) return 'detraining_transition';
  if (tsb > 5) return 'race_peak_fresh';
  if (tsb >= -5) return 'neutral_maintenance';
  if (tsb >= -20) return 'productive_build';
  return 'high_fatigue_overreach';
}

function computeEfTrend(
  validActivities: readonly ActivityRecord[],
  refMs: number,
  maxHr?: number,
): {
  efTrend: EfTrend;
  efSampleCount: number;
  efEarlyMean: number | null;
  efLateMean: number | null;
  efDeltaPct: number | null;
} {
  const cutoffMs = refMs - 42 * MS_PER_DAY;
  const aerobicSamples: Array<{ dateMs: number; ef: number }> = [];

  for (const act of validActivities) {
    const dayMs = parseIsoDayUtc(toActivityDayKey(act.startedAt));
    if (dayMs === null || dayMs < cutoffMs || dayMs > refMs) continue;
    if (!Number.isFinite(act.distanceMeters) || act.distanceMeters < 3000) continue;
    if (!Number.isFinite(act.movingSec) || act.movingSec < 900) continue;
    if (
      typeof act.avgHr !== 'number' ||
      !Number.isFinite(act.avgHr) ||
      act.avgHr < 100 ||
      act.avgHr > 220
    ) {
      continue;
    }
    if (typeof maxHr === 'number' && Number.isFinite(maxHr) && maxHr >= 120) {
      if (act.avgHr >= maxHr * 0.88) continue;
    }
    const speedMPerMin = act.distanceMeters / (act.movingSec / 60);
    const ef = speedMPerMin / act.avgHr;
    if (!Number.isFinite(ef) || ef <= 0) continue;
    aerobicSamples.push({ dateMs: Date.parse(act.startedAt) || dayMs, ef });
  }

  aerobicSamples.sort((a, b) => a.dateMs - b.dateMs);
  const n = aerobicSamples.length;
  if (n < 3) {
    return {
      efTrend: 'insufficient_data',
      efSampleCount: n,
      efEarlyMean: null,
      efLateMean: null,
      efDeltaPct: null,
    };
  }

  const mid = Math.floor(n / 2);
  const earlySlice = aerobicSamples.slice(0, mid);
  const lateSlice = aerobicSamples.slice(mid);
  const earlyMean =
    earlySlice.reduce((sum, s) => sum + s.ef, 0) / earlySlice.length;
  const lateMean =
    lateSlice.reduce((sum, s) => sum + s.ef, 0) / lateSlice.length;
  const deltaPct = earlyMean > 0 ? ((lateMean - earlyMean) / earlyMean) * 100 : 0;

  let efTrend: EfTrend = 'stable';
  if (deltaPct >= 2.5) {
    efTrend = 'improving';
  } else if (deltaPct <= -2.5) {
    efTrend = 'declining';
  }

  return {
    efTrend,
    efSampleCount: n,
    efEarlyMean: round2(earlyMean),
    efLateMean: round2(lateMean),
    efDeltaPct: round1(deltaPct),
  };
}

const EXEMPT_PRIORITY: readonly string[] = [
  'Subjective legs/RPE/tendon + resting HR + aerobic EF trend',
  'Actual week-over-week running volume delta',
  'PMC/ACWR (informational only while denominator is small)',
];

const MATURE_PRIORITY: readonly string[] = [
  'Subjective legs/RPE/tendon + resting HR + aerobic EF trend',
  'Banister PMC (CTL/ATL/TSB) & ACWR',
  'Actual week-over-week running volume delta',
];

/**
 * Computes a deterministic physiological & small-denominator diagnostic snapshot
 * from recorded activities and the Banister/Coggan daily fitness curve.
 */
export function diagnosePmcState(params: {
  activities: readonly ActivityRecord[];
  dailyFitness: readonly DailyFitnessMetric[];
  referenceDateIso?: string;
  profile?: Pick<
    AthleteProfile,
    'maxHr' | 'restingHr' | 'fitnessVdot' | 'thresholdPaceSecPerKm'
  >;
}): PmcDiagnosticsSnapshot {
  const refIso = params.referenceDateIso
    ? toActivityDayKey(params.referenceDateIso)
    : toLocalIsoDate(new Date());
  const refMs = parseIsoDayUtc(refIso) ?? parseIsoDayUtc(toLocalIsoDate(new Date()))!;

  const validActivities = params.activities.filter((a) =>
    isValidRunActivity(a, refIso),
  );

  let earliestMs: number | null = null;
  let earliestActivityDate: string | null = null;
  for (const act of validActivities) {
    const dayStr = toActivityDayKey(act.startedAt);
    const ms = parseIsoDayUtc(dayStr);
    if (ms !== null && (earliestMs === null || ms < earliestMs)) {
      earliestMs = ms;
      earliestActivityDate = dayStr;
    }
  }

  const historySpanDays =
    earliestMs !== null ? Math.max(0, Math.round((refMs - earliestMs) / MS_PER_DAY)) : 0;

  // Pick the latest finite DailyFitnessMetric with date <= refIso
  const eligibleMetrics = params.dailyFitness
    .filter((m) => {
      if (!m?.date || m.date.length < 10) return false;
      const ms = parseIsoDayUtc(m.date.slice(0, 10));
      if (ms === null || ms > refMs) return false;
      return (
        Number.isFinite(m.ctl) &&
        Number.isFinite(m.atl) &&
        Number.isFinite(m.tsb)
      );
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  let latestMetric: DailyFitnessMetric | undefined =
    eligibleMetrics[eligibleMetrics.length - 1];

  // If no dailyFitness rows were provided yet but valid runs exist, compute on the fly
  if (!latestMetric && validActivities.length > 0 && earliestActivityDate) {
    const computed = computeFitnessCurve(
      validActivities.map((a) => ({
        startedAt: a.startedAt,
        distanceMeters: a.distanceMeters,
        computedTrimp: a.computedTrimp,
        computedRtss: a.computedRtss,
      })),
      earliestActivityDate,
      refIso,
    );
    latestMetric = computed[computed.length - 1];
  }

  const hasFitnessData = Boolean(latestMetric);
  const ctl = latestMetric ? round1(Math.max(0, latestMetric.ctl)) : 0;
  const atl = latestMetric ? round1(Math.max(0, latestMetric.atl)) : 0;
  const tsb = latestMetric ? round1(latestMetric.tsb) : 0;
  const projectedNextDayTsb = round1(ctl - atl);

  const latestMetricDate = latestMetric ? latestMetric.date.slice(0, 10) : null;
  const latestMetricMs = latestMetricDate ? parseIsoDayUtc(latestMetricDate) : null;
  const isStaleMetrics =
    latestMetricMs !== null ? (refMs - latestMetricMs) / MS_PER_DAY > 3 : validActivities.length > 0;

  let pmcMaturity: PmcMaturity;
  if (validActivities.length === 0) {
    pmcMaturity = 'uninitialized';
  } else if (historySpanDays < 42) {
    pmcMaturity = 'cold_start';
  } else if (ctl < 22) {
    pmcMaturity = 'low_chronic_base';
  } else {
    pmcMaturity = 'mature';
  }

  const tsbZone: TsbZone | null =
    pmcMaturity === 'uninitialized' || !hasFitnessData ? null : classifyTsbZone(tsb);

  const rawAcwr = hasFitnessData && ctl > 0.5 ? round2(atl / ctl) : null;

  let effectiveAcwrStatus: EffectiveAcwrStatus;
  let allowVolumeCutFromPmcOrAcwr: boolean;

  if (pmcMaturity === 'uninitialized' || !hasFitnessData || rawAcwr === null) {
    effectiveAcwrStatus =
      pmcMaturity === 'uninitialized' || !hasFitnessData
        ? 'unavailable'
        : 'exempt_small_denominator';
    allowVolumeCutFromPmcOrAcwr = false;
  } else if (pmcMaturity !== 'mature') {
    effectiveAcwrStatus = 'exempt_small_denominator';
    allowVolumeCutFromPmcOrAcwr = false;
  } else {
    if (rawAcwr < 0.8) effectiveAcwrStatus = 'underload';
    else if (rawAcwr <= 1.3) effectiveAcwrStatus = 'sweet_spot';
    else if (rawAcwr <= 1.5) effectiveAcwrStatus = 'caution';
    else effectiveAcwrStatus = 'high_risk';

    allowVolumeCutFromPmcOrAcwr =
      tsbZone === 'high_fatigue_overreach' || effectiveAcwrStatus === 'high_risk';
  }

  const efStats = computeEfTrend(validActivities, refMs, params.profile?.maxHr);

  return {
    referenceDate: refIso,
    historySpanDays,
    validActivityCount: validActivities.length,
    earliestActivityDate,
    latestMetricDate,
    hasFitnessData,
    isStaleMetrics,
    ctl,
    atl,
    tsb,
    projectedNextDayTsb,
    pmcMaturity,
    tsbZone,
    rawAcwr,
    effectiveAcwrStatus,
    allowVolumeCutFromPmcOrAcwr,
    decisionPriority:
      pmcMaturity === 'mature' ? MATURE_PRIORITY : EXEMPT_PRIORITY,
    ...efStats,
  };
}

function getTsbZoneLabel(zone: TsbZone | null, isZh: boolean): string {
  if (!zone) return isZh ? '暂无' : 'N/A';
  switch (zone) {
    case 'detraining_transition':
      return isZh
        ? '过渡/体能回落区 (> +20，减量过久或休跑)'
        : 'detraining_transition (> +20, extended taper/rest)';
    case 'race_peak_fresh':
      return isZh
        ? '赛前巅峰/新鲜兑现区 (+5 ~ +20，适合比赛/测验，非日常涨体能进步区)'
        : 'race_peak_fresh (+5 to +20, taper/race readiness — NOT daily build zone)';
    case 'neutral_maintenance':
      return isZh
        ? '维持/恢复灰区 (-5 ~ +5)'
        : 'neutral_maintenance (-5 to +5)';
    case 'productive_build':
      return isZh
        ? '业余路跑有效进步甜点区 (-20 ~ -5，短期刺激高于长期均值，推动 CTL 上升)'
        : 'productive_build (-20 to -5, acute load > chronic load pushing CTL upward)';
    case 'high_fatigue_overreach':
      return isZh
        ? '高冲击疲劳预警区 (< -20，需结合腿感/静息心率/EF 评估)'
        : 'high_fatigue_overreach (< -20, evaluate with legs/RHR/EF)';
  }
}

function getEfTrendLabel(diag: PmcDiagnosticsSnapshot, isZh: boolean): string {
  if (diag.efTrend === 'insufficient_data') {
    return isZh
      ? `样本不足（n=${diag.efSampleCount}，需 >= 3 次近 42 天有效有氧跑）`
      : `insufficient_data (n=${diag.efSampleCount}, need >= 3 aerobic runs in 42d)`;
  }
  const deltaStr =
    diag.efDeltaPct !== null
      ? `${diag.efDeltaPct >= 0 ? '+' : ''}${diag.efDeltaPct.toFixed(1)}%`
      : '';
  const mapZh: Record<Exclude<EfTrend, 'insufficient_data'>, string> = {
    improving: '上升（有氧适应良好）',
    stable: '平稳',
    declining: '下降（留意累积疲劳或湿热漂移）',
  };
  return isZh
    ? `${mapZh[diag.efTrend]}（n=${diag.efSampleCount}, Δ${deltaStr}）`
    : `${diag.efTrend} (n=${diag.efSampleCount}, Δ${deltaStr})`;
}

/**
 * Formats deterministic PMC & small-denominator diagnostics for system prompt injection.
 * Strictly avoids saying "< 42 days" when `pmcMaturity === 'low_chronic_base'`.
 */
export function formatPmcDiagnosticsForPrompt(
  diag: PmcDiagnosticsSnapshot,
  locale: Locale,
): string {
  const isZh = locale === 'zh-CN';
  const lines: string[] = [
    isZh
      ? '## Deterministic PMC & Physiological Diagnostics (Source of Truth)'
      : '## Deterministic PMC & Physiological Diagnostics (Source of Truth)',
  ];

  if (diag.pmcMaturity === 'uninitialized') {
    lines.push(
      isZh
        ? '- 曲线状态：未初始化（暂无有效跑步记录）。ACWR 与 TSB 暂不用于判断过劳或砍跑量。'
        : '- Maturity: uninitialized (no valid running activities yet). Do NOT use ACWR/TSB to cut volume.',
    );
    return lines.join('\n');
  }

  const tsbSign = diag.tsb > 0 ? `+${diag.tsb.toFixed(1)}` : diag.tsb.toFixed(1);
  const nextTsbSign =
    diag.projectedNextDayTsb > 0
      ? `+${diag.projectedNextDayTsb.toFixed(1)}`
      : diag.projectedNextDayTsb.toFixed(1);
  const acwrText = diag.rawAcwr !== null ? diag.rawAcwr.toFixed(2) : 'N/A';

  if (isZh) {
    if (diag.pmcMaturity === 'cold_start') {
      lines.push(
        `- 曲线成熟度：冷启动期（最早记录距参考日 ${diag.historySpanDays} 天，共 ${diag.validActivityCount} 次有效跑，记录跨度短于 42 天）。`,
      );
    } else if (diag.pmcMaturity === 'low_chronic_base') {
      lines.push(
        `- 曲线成熟度：低慢性基数起量期（历史跨度 ${diag.historySpanDays} 天，但当前 CTL 仅 ${diag.ctl.toFixed(1)} < 22，慢性负荷基数尚低导致分母敏感）。`,
      );
    } else {
      lines.push(
        `- 曲线成熟度：成熟期（历史跨度 ${diag.historySpanDays} 天，当前 CTL ${diag.ctl.toFixed(1)} >= 22）。`,
      );
    }
    lines.push(
      `- 数值口径（截至 ${diag.latestMetricDate ?? diag.referenceDate}${diag.isStaleMetrics ? '，曲线较参考日已陈旧' : ''}）：当日课后 CTL=${diag.ctl.toFixed(1)}，ATL=${diag.atl.toFixed(1)}；晨间课前 TSB(=prevCTL-prevATL)=${tsbSign}；次日晨间预计 TSB(=CTL-ATL)=${nextTsbSign}；原始比值 ATL/CTL=${acwrText}。`,
    );
    lines.push(`- TSB 分区：${getTsbZoneLabel(diag.tsbZone, true)}`);
    if (!diag.allowVolumeCutFromPmcOrAcwr) {
      lines.push(
        diag.pmcMaturity === 'mature'
          ? `- ACWR 状态：${diag.effectiveAcwrStatus}（当前不允许仅凭 PMC/ACWR 强行砍跑量）。`
          : `- ACWR 护栏：小分母豁免态（exempt_small_denominator）。禁止以 ACWR 超标或偏高为由拉响过劳警报、强压 ATL 或要求大幅砍跑量。`,
      );
    } else {
      lines.push(
        `- ACWR 状态：${diag.effectiveAcwrStatus}（已进入高负荷区间，可结合主观体感与静息心率建议主动减量恢复）。`,
      );
    }
    lines.push(`- 有氧效率 EF 走势：${getEfTrendLabel(diag, true)}`);
    lines.push(
      `- 评估优先级：${
        diag.pmcMaturity === 'mature'
          ? '主观腿感/RPE与局部肌腱反应 + 静息心率 + EF 走势 >= Banister PMC/ACWR > 周跑量环比增幅。'
          : '主观腿感/RPE与局部肌腱反应 + 静息心率 + 有氧效率(EF)走势 > 实际周跑量环比增幅 > PMC/ACWR（仅作参考）。'
      }`,
    );
  } else {
    if (diag.pmcMaturity === 'cold_start') {
      lines.push(
        `- Maturity: cold_start (earliest valid run is ${diag.historySpanDays} days before ${diag.referenceDate}; span < 42 days, ${diag.validActivityCount} valid runs).`,
      );
    } else if (diag.pmcMaturity === 'low_chronic_base') {
      lines.push(
        `- Maturity: low_chronic_base (history spans ${diag.historySpanDays} days, yet current CTL is ${diag.ctl.toFixed(1)} < 22 — small chronic base makes the ACWR denominator highly sensitive).`,
      );
    } else {
      lines.push(
        `- Maturity: mature (history spans ${diag.historySpanDays} days, current CTL ${diag.ctl.toFixed(1)} >= 22).`,
      );
    }
    lines.push(
      `- Metrics (as of ${diag.latestMetricDate ?? diag.referenceDate}${diag.isStaleMetrics ? ', stale relative to reference date' : ''}): end-of-day CTL=${diag.ctl.toFixed(1)}, ATL=${diag.atl.toFixed(1)}; morning pre-session TSB (=prevCTL-prevATL)=${tsbSign}; projected next-day morning TSB (=CTL-ATL)=${nextTsbSign}; raw ATL/CTL=${acwrText}.`,
    );
    lines.push(`- TSB Zone: ${getTsbZoneLabel(diag.tsbZone, false)}`);
    if (!diag.allowVolumeCutFromPmcOrAcwr) {
      lines.push(
        diag.pmcMaturity === 'mature'
          ? `- ACWR Status: ${diag.effectiveAcwrStatus} (do NOT prescribe volume cuts from PMC/ACWR alone).`
          : `- ACWR Guardrail: exempt_small_denominator. Do NOT trigger overtraining alarms, suppress ATL, or force major volume cuts based on ACWR/PMC.`,
      );
    } else {
      lines.push(
        `- ACWR Status: ${diag.effectiveAcwrStatus} (mature high-load zone — volume moderation is warranted if corroborated by fatigue/RHR/EF).`,
      );
    }
    lines.push(`- Aerobic Efficiency (EF) Trend: ${getEfTrendLabel(diag, false)}`);
    lines.push(
      `- Evaluation Priority: ${diag.decisionPriority.join(' > ')}.`,
    );
  }

  return lines.join('\n');
}
