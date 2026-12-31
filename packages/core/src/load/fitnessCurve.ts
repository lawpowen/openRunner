import type { DailyFitnessMetric } from '../types';
import { toActivityDayKey } from '../utils/localDate';

export const DEFAULT_CTL_DAYS = 42;
export const DEFAULT_ATL_DAYS = 7;

export interface FitnessActivityInput {
  /** Calendar date `YYYY-MM-DD` (takes precedence if provided). */
  date?: string;
  /** ISO-8601 timestamp (e.g. from `ActivityRecord.startedAt`); bucketed by local calendar day. */
  startedAt?: string;
  distanceMeters?: number;
  /** Direct daily load override; otherwise prefers `computedTrimp` then `computedRtss`. */
  dailyLoad?: number;
  computedTrimp?: number;
  computedRtss?: number;
}

export interface FitnessCurveOptions {
  /** Minutes east of UTC used to bucket `startedAt` into days (defaults to host local time zone). */
  tzOffsetMinutes?: number;
  ctlDays?: number;
  atlDays?: number;
  initialCtl?: number;
  initialAtl?: number;
}

function parseIsoDateUtc(dateStr: string): number {
  const match = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) {
    throw new RangeError(`Invalid YYYY-MM-DD date string: "${dateStr}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Date.UTC(year, month - 1, day);
}

function formatIsoDateUtc(utcMs: number): string {
  const d = new Date(utcMs);
  const year = d.getUTCFullYear().toString().padStart(4, '0');
  const month = (d.getUTCMonth() + 1).toString().padStart(2, '0');
  const day = d.getUTCDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const MS_PER_DAY = 86_400_000;

/**
 * Compute daily Banister / Coggan Fitness (CTL, 42-day), Fatigue (ATL, 7-day),
 * and Form (TSB = prevCTL - prevATL) curve from `startDate` to `endDate` (inclusive).
 *
 * Uses continuous-to-discrete exponential moving averages:
 *   alpha_CTL = 1 - exp(-1 / ctlDays)
 *   alpha_ATL = 1 - exp(-1 / atlDays)
 *   TSB[d]    = CTL[d - 1] - ATL[d - 1]
 *   CTL[d]    = CTL[d - 1] + (load[d] - CTL[d - 1]) * alpha_CTL
 *   ATL[d]    = ATL[d - 1] + (load[d] - ATL[d - 1]) * alpha_ATL
 *
 * If activities exist prior to `startDate` and explicit `initialCtl`/`initialAtl` are not
 * supplied, the curve automatically warms up from the earliest activity date.
 */
export function computeFitnessCurve(
  dailyActivities: readonly FitnessActivityInput[],
  startDate: string,
  endDate: string,
  options: FitnessCurveOptions = {},
): DailyFitnessMetric[] {
  const startUtc = parseIsoDateUtc(startDate);
  const endUtc = parseIsoDateUtc(endDate);

  if (startUtc > endUtc) {
    return [];
  }

  const ctlDays = options.ctlDays ?? DEFAULT_CTL_DAYS;
  const atlDays = options.atlDays ?? DEFAULT_ATL_DAYS;
  if (!Number.isFinite(ctlDays) || ctlDays <= 0 || !Number.isFinite(atlDays) || atlDays <= 0) {
    throw new RangeError('ctlDays and atlDays must be positive finite numbers');
  }

  const alphaCtl = 1 - Math.exp(-1 / ctlDays);
  const alphaAtl = 1 - Math.exp(-1 / atlDays);

  const loadByDate = new Map<string, number>();
  const distByDate = new Map<string, number>();
  let earliestActivityUtc: number | null = null;

  for (const item of dailyActivities) {
    const rawDate = item.date ?? item.startedAt;
    if (!rawDate || rawDate.length < 10) {
      continue;
    }
    const dayKey = toActivityDayKey(rawDate, options.tzOffsetMinutes);
    let itemUtc: number;
    try {
      itemUtc = parseIsoDateUtc(dayKey);
    } catch {
      continue;
    }

    if (earliestActivityUtc === null || itemUtc < earliestActivityUtc) {
      earliestActivityUtc = itemUtc;
    }

    const loadVal = item.dailyLoad ?? item.computedTrimp ?? item.computedRtss ?? 0;
    const cleanLoad = Number.isFinite(loadVal) && loadVal > 0 ? loadVal : 0;
    const cleanDist =
      item.distanceMeters !== undefined && Number.isFinite(item.distanceMeters) && item.distanceMeters > 0
        ? item.distanceMeters
        : 0;

    loadByDate.set(dayKey, (loadByDate.get(dayKey) ?? 0) + cleanLoad);
    distByDate.set(dayKey, (distByDate.get(dayKey) ?? 0) + cleanDist);
  }

  const hasExplicitInitial = options.initialCtl !== undefined || options.initialAtl !== undefined;
  let ctl = options.initialCtl ?? 0;
  let atl = options.initialAtl ?? 0;

  const simStartUtc =
    !hasExplicitInitial && earliestActivityUtc !== null && earliestActivityUtc < startUtc
      ? earliestActivityUtc
      : startUtc;

  const results: DailyFitnessMetric[] = [];

  for (let utc = simStartUtc; utc <= endUtc; utc += MS_PER_DAY) {
    const dateKey = formatIsoDateUtc(utc);
    const dailyLoad = loadByDate.get(dateKey) ?? 0;
    const totalDistanceMeters = distByDate.get(dateKey) ?? 0;

    const tsb = ctl - atl;
    ctl = ctl + (dailyLoad - ctl) * alphaCtl;
    atl = atl + (dailyLoad - atl) * alphaAtl;

    if (utc >= startUtc) {
      results.push({
        date: dateKey,
        totalDistanceMeters,
        dailyLoad,
        ctl,
        atl,
        tsb,
      });
    }
  }

  return results;
}
