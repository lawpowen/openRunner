import type { ActivityRecord, ShoeRecord } from '../types';
import { toActivityDayKey } from '../utils/localDate';

export interface ShoeMileageStats {
  baselineMeters: number;
  baselineRuns: number;
  postBaselineMeters: number;
  postBaselineRuns: number;
  totalMeters: number;
  totalRuns: number;
  remainingMeters: number;
  wearPct: number;
  isLocked: boolean;
  baselineDate?: string;
}

export interface LockShoeMileageParams {
  totalDistanceMeters: number;
  baselineDate: string;
  baselineRuns?: number;
  nowIso?: string;
}

function normalizeDateKey(iso?: string): string | undefined {
  if (!iso) return undefined;
  const trimmed = toActivityDayKey(iso);
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : undefined;
}

function normalizeShoeName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Single source of truth for shoe mileage & run counts.
 * When `shoe.mileageBaselineDate` (`YYYY-MM-DD`) is set, `initialDistanceMeters`
 * and `mileageBaselineRuns` represent the authoritative inclusive baseline up to
 * and including that date; only activities strictly after that date are summed.
 */
export function computeShoeMileageStats(
  shoe: ShoeRecord,
  activities: ReadonlyArray<ActivityRecord>,
): ShoeMileageStats {
  const baselineDate = normalizeDateKey(shoe.mileageBaselineDate);
  const baselineMeters = Math.max(
    0,
    Number.isFinite(shoe.initialDistanceMeters) ? shoe.initialDistanceMeters : 0,
  );
  const baselineRuns = Math.max(0, Math.round(shoe.mileageBaselineRuns ?? 0));

  let postBaselineMeters = 0;
  let postBaselineRuns = 0;

  for (const act of activities) {
    if (act.shoeId !== shoe.id) continue;
    if (baselineDate) {
      const actDate = normalizeDateKey(act.startedAt);
      if (!actDate || actDate <= baselineDate) continue;
    }
    const dist = Number.isFinite(act.distanceMeters) ? Math.max(0, act.distanceMeters) : 0;
    postBaselineMeters += dist;
    postBaselineRuns += 1;
  }

  const roundedPostMeters = Math.round(postBaselineMeters);
  const totalMeters = Math.round(baselineMeters + postBaselineMeters);
  const totalRuns = baselineRuns + postBaselineRuns;
  const maxMeters = Number.isFinite(shoe.maxDistanceMeters) ? shoe.maxDistanceMeters : 0;
  const remainingMeters = maxMeters > 0 ? Math.max(0, Math.round(maxMeters - totalMeters)) : 0;
  const wearPct = maxMeters > 0 ? Math.round((totalMeters / maxMeters) * 1000) / 10 : 0;

  return {
    baselineMeters: Math.round(baselineMeters),
    baselineRuns,
    postBaselineMeters: roundedPostMeters,
    postBaselineRuns,
    totalMeters,
    totalRuns,
    remainingMeters,
    wearPct,
    isLocked: Boolean(shoe.mileageLocked),
    ...(baselineDate ? { baselineDate } : {}),
  };
}

/**
 * Deterministically recomputes `loggedDistanceMeters` on every shoe from its
 * baseline cutoff and linked activities.
 */
export function reconcileShoesWithActivities(
  shoes: ReadonlyArray<ShoeRecord>,
  activities: ReadonlyArray<ActivityRecord>,
): ShoeRecord[] {
  return shoes.map((shoe) => {
    const stats = computeShoeMileageStats(shoe, activities);
    return {
      ...shoe,
      loggedDistanceMeters: Math.round(stats.postBaselineMeters),
    };
  });
}

/**
 * Freezes a shoe's mileage checkpoint up to and including `baselineDate` so
 * linked historical activities cannot double-count against it.
 */
export function lockShoeMileageCheckpoint(
  shoe: ShoeRecord,
  params: LockShoeMileageParams,
): ShoeRecord {
  const baselineDate = toActivityDayKey(params.baselineDate) || params.baselineDate.trim().slice(0, 10);
  const totalDistanceMeters = Math.max(0, Math.round(params.totalDistanceMeters));
  const baselineRuns =
    params.baselineRuns !== undefined
      ? Math.max(0, Math.round(params.baselineRuns))
      : shoe.mileageBaselineRuns;

  return {
    ...shoe,
    initialDistanceMeters: totalDistanceMeters,
    loggedDistanceMeters: 0,
    mileageBaselineDate: baselineDate,
    mileageBaselineRuns: baselineRuns,
    mileageLocked: true,
    updatedAt: params.nowIso ?? new Date().toISOString(),
  };
}

/**
 * Resolves a shoe ID by name: exact case-insensitive match first, then
 * normalized substring match (stripping spaces and punctuation). Prefers
 * non-retired shoes when ambiguous while still matching retired shoes if exact.
 */
export function resolveShoeIdByName(
  shoes: ReadonlyArray<ShoeRecord>,
  recommendedShoeName?: string,
): string | undefined {
  if (!recommendedShoeName || shoes.length === 0) return undefined;
  const queryLower = recommendedShoeName.trim().toLowerCase();
  if (!queryLower) return undefined;

  // 1. Exact case-insensitive match (prefer non-retired if duplicated)
  const exactMatches = shoes.filter((s) => s.name.trim().toLowerCase() === queryLower);
  if (exactMatches.length > 0) {
    return (exactMatches.find((s) => !s.isRetired) ?? exactMatches[0]!).id;
  }

  // 2. Normalized exact match (ignoring spaces & punctuation)
  const normQuery = normalizeShoeName(recommendedShoeName);
  if (!normQuery) return undefined;

  const normExact = shoes.filter((s) => normalizeShoeName(s.name) === normQuery);
  if (normExact.length > 0) {
    return (normExact.find((s) => !s.isRetired) ?? normExact[0]!).id;
  }

  // 3. Normalized substring match (prefer non-retired, then closest length)
  const subMatches = shoes
    .map((shoe) => ({ shoe, norm: normalizeShoeName(shoe.name) }))
    .filter(
      ({ norm }) =>
        norm.length > 0 &&
        (norm.includes(normQuery) || (norm.length >= 2 && normQuery.includes(norm))),
    );

  if (subMatches.length === 0) return undefined;

  subMatches.sort((a, b) => {
    if (a.shoe.isRetired !== b.shoe.isRetired) {
      return a.shoe.isRetired ? 1 : -1;
    }
    const diffA = Math.abs(a.norm.length - normQuery.length);
    const diffB = Math.abs(b.norm.length - normQuery.length);
    return diffA - diffB;
  });

  return subMatches[0]!.shoe.id;
}
