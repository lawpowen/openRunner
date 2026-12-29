import type { DistanceCategory, PersonalRecord } from '../types';

export interface PrTimelineEntry {
  pr: PersonalRecord;
  /** 1 = earliest chronologically, N = newest */
  chronologicalRank: number;
  /** Calendar days elapsed since the immediately previous PR (null for earliest) */
  daysSincePrevious: number | null;
  /** Duration improvement in seconds vs previous PR (`prev.durationSec - cur.durationSec`, positive = faster) */
  improvementSec: number | null;
  /** Average pace improvement in sec/km vs previous PR (`prev.avgPaceSecPerKm - cur.avgPaceSecPerKm`, positive = faster) */
  paceImprovementSecPerKm: number | null;
  /** VDOT delta vs previous PR rounded to 1 decimal (`cur.estimatedVdot - prev.estimatedVdot`) */
  vdotDelta: number | null;
  /** True if this entry set a new all-time fastest duration at the time it was achieved */
  wasNewBestAtTime: boolean;
}

export interface PrCategoryProgression {
  category: DistanceCategory;
  /** Oldest -> newest (for charts) */
  chronological: PrTimelineEntry[];
  /** Newest -> oldest (for timeline list) */
  entries: PrTimelineEntry[];
  recordCount: number;
  best: PersonalRecord | null;
  earliest: PersonalRecord | null;
  latest: PersonalRecord | null;
  /** `earliest.durationSec - best.durationSec` (0 if < 2 records) */
  totalImprovementSec: number;
  /** Calendar days between earliest and best (or earliest and latest if best === earliest; 0 if < 2 records) */
  totalSpanDays: number;
  /** `earliest.avgPaceSecPerKm - best.avgPaceSecPerKm` (0 if < 2 records) */
  totalPaceImprovementSecPerKm: number;
  /** `best.estimatedVdot - earliest.estimatedVdot` rounded to 1 decimal (0 if < 2 records) */
  totalVdotGain: number;
}

const MS_PER_DAY = 86_400_000;

function toUtcDayMs(iso: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
      return Date.UTC(year, month - 1, day);
    }
  }
  const parsed = Date.parse(iso);
  if (Number.isFinite(parsed)) {
    const d = new Date(parsed);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  return 0;
}

function calendarDaysBetween(olderIso: string, newerIso: string): number {
  const diffMs = toUtcDayMs(newerIso) - toUtcDayMs(olderIso);
  return Math.max(0, Math.round(diffMs / MS_PER_DAY));
}

function safeTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Formats an absolute time delta in seconds into a compact human string:
 * - `< 60` -> `"18s"`
 * - `< 3600` -> `"1:24"`
 * - `>= 3600` -> `"1:02:15"`
 */
export function formatPrDeltaSec(absSeconds: number): string {
  const total = Math.max(0, Math.round(Math.abs(absSeconds)));
  if (total < 60) {
    return `${total}s`;
  }
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const ss = String(secs).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${ss}`;
  }
  return `${mins}:${ss}`;
}

/**
 * Computes full chronological PR progression for a single distance category.
 */
export function computePrProgression(
  prs: readonly PersonalRecord[],
  category: DistanceCategory,
): PrCategoryProgression {
  const filtered = prs
    .filter((pr) => pr.distanceCategory === category)
    .slice()
    .sort((a, b) => {
      const timeDiff = safeTimestampMs(a.achievedAt) - safeTimestampMs(b.achievedAt);
      if (timeDiff !== 0) return timeDiff;
      // Tie-break same timestamp: slower first, faster second (progression order)
      const durDiff = b.durationSec - a.durationSec;
      if (durDiff !== 0) return durDiff;
      return a.id.localeCompare(b.id);
    });

  if (filtered.length === 0) {
    return {
      category,
      chronological: [],
      entries: [],
      recordCount: 0,
      best: null,
      earliest: null,
      latest: null,
      totalImprovementSec: 0,
      totalSpanDays: 0,
      totalPaceImprovementSecPerKm: 0,
      totalVdotGain: 0,
    };
  }

  let runningBestDuration = Infinity;
  let best: PersonalRecord = filtered[0]!;

  const chronological: PrTimelineEntry[] = filtered.map((pr, idx) => {
    const isBestSoFar = pr.durationSec < runningBestDuration;
    if (isBestSoFar) {
      runningBestDuration = pr.durationSec;
      best = pr;
    }

    if (idx === 0) {
      return {
        pr,
        chronologicalRank: 1,
        daysSincePrevious: null,
        improvementSec: null,
        paceImprovementSecPerKm: null,
        vdotDelta: null,
        wasNewBestAtTime: true,
      };
    }

    const prev = filtered[idx - 1]!;
    return {
      pr,
      chronologicalRank: idx + 1,
      daysSincePrevious: calendarDaysBetween(prev.achievedAt, pr.achievedAt),
      improvementSec: prev.durationSec - pr.durationSec,
      paceImprovementSecPerKm: prev.avgPaceSecPerKm - pr.avgPaceSecPerKm,
      vdotDelta: Math.round((pr.estimatedVdot - prev.estimatedVdot) * 10) / 10,
      wasNewBestAtTime: isBestSoFar,
    };
  });

  const earliest = filtered[0]!;
  const latest = filtered[filtered.length - 1]!;

  const totalImprovementSec =
    filtered.length >= 2 ? earliest.durationSec - best.durationSec : 0;
  const spanEnd = best.id === earliest.id ? latest : best;
  const totalSpanDays =
    filtered.length >= 2 ? calendarDaysBetween(earliest.achievedAt, spanEnd.achievedAt) : 0;
  const totalPaceImprovementSecPerKm =
    filtered.length >= 2 ? earliest.avgPaceSecPerKm - best.avgPaceSecPerKm : 0;
  const totalVdotGain =
    filtered.length >= 2
      ? Math.round((best.estimatedVdot - earliest.estimatedVdot) * 10) / 10
      : 0;

  return {
    category,
    chronological,
    entries: [...chronological].reverse(),
    recordCount: filtered.length,
    best,
    earliest,
    latest,
    totalImprovementSec,
    totalSpanDays,
    totalPaceImprovementSecPerKm,
    totalVdotGain,
  };
}
