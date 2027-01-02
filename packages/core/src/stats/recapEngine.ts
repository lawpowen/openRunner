import { computeFitnessCurve } from '../load/fitnessCurve';
import { formatDistance, formatDuration } from '../pace/units';
import { toActivityDayKey } from '../utils/localDate';
import type {
  ActivityRecord,
  AthleteProfile,
  DistanceCategory,
  OpenRunnerPlanV1,
  PersonalRecord,
  ShoeRecord,
} from '../types';
import { resolveLocationForLatLon } from './worldGeoData';

export type RecapPeriodType = 'week' | 'month' | 'year' | 'milestone' | 'block';

export type RecapRouteOverlayMode = 'geo_actual' | 'shape_stack';

export type RecapPosterTemplate =
  | 'heatmap_editorial'
  | 'world_footprint'
  | 'milestone_magazine'
  | 'minimal_postcard';

export interface ProjectedPoint {
  x: number;
  y: number;
}

export interface ProjectedRoutePolyline {
  activityId: string;
  points: ProjectedPoint[];
  weight: number;
}

export interface RecapHeatmapData {
  routes: ProjectedRoutePolyline[];
  includedRunCount: number;
  excludedOutlierCount: number;
}

export interface RecapLocationCluster {
  id: string;
  lat: number;
  lon: number;
  cityZh: string;
  cityEn: string;
  countryZh: string;
  countryEn: string;
  countryCode: string;
  runCount: number;
  totalDistanceMeters: number;
  labelZh: string;
  labelEn: string;
}

export interface RecapRhythmBar {
  label: string;
  distanceKm: number;
  runCount: number;
}

export interface RecapPrHighlight {
  category: DistanceCategory;
  durationSec: number;
  avgPaceSecPerKm: number;
  achievedAt: string;
  raceName?: string;
  isAllTimeBest: boolean;
}

export interface RecapSummary {
  id: string;
  period: RecapPeriodType;
  year?: number;
  month?: number;
  title: string;
  subtitle: string;
  periodRangeLabel: string;
  startDate: string;
  endDate: string;
  totalActivities: number;
  totalDistanceMeters: number;
  totalMovingSec: number;
  totalElevationGainMeters: number;
  avgPaceSecPerKm: number;
  longestRunMeters: number;
  longestRunKm: number;
  fastestPaceSecPerKm: number;
  activeDays: number;
  streakWeeks: number;
  topShoeName?: string;
  newPrCount: number;
  prHighlights: RecapPrHighlight[];
  ctlStart?: number;
  ctlEnd?: number;
  ctlDelta?: number;
  gpsActivityCount: number;
  heatmapRoutes: ProjectedRoutePolyline[];
  heatmap: RecapHeatmapData;
  stackedHeatmap: RecapHeatmapData;
  locations: RecapLocationCluster[];
  distinctCityCount: number;
  distinctCountryCount: number;
  countriesZh: string[];
  countriesEn: string[];
  recommendedTemplate: RecapPosterTemplate;
  rhythmBars: RecapRhythmBar[];
  suggestedCaption: string;
}

export type SmartRecapTriggerReason =
  | 'year_in_sport'
  | 'month_in_sport'
  | 'weekly_digest'
  | 'distance_milestone'
  | 'new_pr'
  | 'shoe_retirement';

export interface SmartRecapTrigger {
  id: string;
  period: RecapPeriodType;
  reason: SmartRecapTriggerReason;
  priority: number;
  title: string;
  subtitle: string;
  badgeLabel: string;
  year?: number;
  month?: number;
  milestoneKm?: number;
  shoeName?: string;
}

export interface BuildRecapSummaryParams {
  period: RecapPeriodType;
  year?: number;
  month?: number;
  referenceDateIso?: string;
  activities: ReadonlyArray<ActivityRecord>;
  prs: ReadonlyArray<PersonalRecord>;
  shoes: ReadonlyArray<ShoeRecord>;
  profile: AthleteProfile;
  activePlan?: OpenRunnerPlanV1 | null;
  heatmapWidth?: number;
  heatmapHeight?: number;
  heatmapPadding?: number;
  routeOverlayMode?: RecapRouteOverlayMode;
}

export interface DetectReadyRecapsParams {
  activities: ReadonlyArray<ActivityRecord>;
  prs: ReadonlyArray<PersonalRecord>;
  shoes: ReadonlyArray<ShoeRecord>;
  profile: AthleteProfile;
  activePlan?: OpenRunnerPlanV1 | null;
  dismissedIds?: ReadonlyArray<string>;
  referenceDateIso?: string;
}

const MS_PER_DAY = 86_400_000;
const MAX_SIMPLIFIED_POINTS = 90;
const MILESTONE_KM_THRESHOLDS = [50, 100, 250, 500, 1000, 1500, 2000, 3000, 5000] as const;
const MONTH_ABBR = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

interface RawGeoRoute {
  activityId: string;
  points: Array<{ lat: number; lon: number }>;
  centroidLat: number;
  centroidLon: number;
  distanceMeters: number;
}

function median(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >>> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function quantile(sorted: ReadonlyArray<number>, q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1];
  if (next !== undefined) {
    return sorted[base]! + rest * (next - sorted[base]!);
  }
  return sorted[base]!;
}

function localKmDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
  cosRefLat: number,
): number {
  const dy = (lat1 - lat2) * 111.32;
  const dx = (lon1 - lon2) * 111.32 * cosRefLat;
  return Math.hypot(dx, dy);
}

function perpendicularDistance(
  p: ProjectedPoint,
  a: ProjectedPoint,
  b: ProjectedPoint,
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function simplifyRdp(points: ReadonlyArray<ProjectedPoint>, epsilon: number): ProjectedPoint[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxDist = -1;
    let maxIdx = -1;
    const a = points[start]!;
    const b = points[end]!;
    for (let i = start + 1; i < end; i++) {
      const d = perpendicularDistance(points[i]!, a, b);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxDist > epsilon && maxIdx > start) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: ProjectedPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i] === 1) {
      out.push(points[i]!);
    }
  }
  return out;
}

function downsampleToMaxPoints(
  points: ReadonlyArray<ProjectedPoint>,
  maxPoints: number,
): ProjectedPoint[] {
  if (points.length <= maxPoints) {
    return points.slice();
  }
  // Binary search smallest RDP epsilon that brings point count <= maxPoints
  let lo = 0.05;
  let hi = 32;
  let best = points.slice();
  for (let iter = 0; iter < 12; iter++) {
    const mid = (lo + hi) / 2;
    const candidate = simplifyRdp(points, mid);
    if (candidate.length <= maxPoints) {
      best = candidate;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  if (best.length <= maxPoints) {
    return best;
  }
  // Hard uniform-stride safety fallback preserving endpoints
  const out: ProjectedPoint[] = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints - 1; i++) {
    out.push(points[Math.round(i * step)]!);
  }
  out.push(points[points.length - 1]!);
  return out;
}

function filterDominantGeoCluster(routes: ReadonlyArray<RawGeoRoute>): RawGeoRoute[] {
  if (routes.length <= 1) {
    return routes.slice();
  }
  if (routes.length === 2) {
    const a = routes[0]!;
    const b = routes[1]!;
    const cosLat = Math.max(0.1, Math.cos(((a.centroidLat + b.centroidLat) / 2) * (Math.PI / 180)));
    const distKm = localKmDistance(a.centroidLat, a.centroidLon, b.centroidLat, b.centroidLon, cosLat);
    if (distKm <= 60) {
      return [a, b];
    }
    // Two distant single runs: keep the richer / longer track
    if (a.points.length !== b.points.length) {
      return a.points.length > b.points.length ? [a] : [b];
    }
    return a.distanceMeters >= b.distanceMeters ? [a] : [b];
  }

  const medLat = median(routes.map((r) => r.centroidLat));
  const medLon = median(routes.map((r) => r.centroidLon));
  const cosMed = Math.max(0.1, Math.cos(medLat * (Math.PI / 180)));

  const distances = routes.map((r) =>
    localKmDistance(r.centroidLat, r.centroidLon, medLat, medLon, cosMed),
  );
  const medDist = median(distances);
  const absDevs = distances.map((d) => Math.abs(d - medDist));
  const mad = median(absDevs);
  const sortedDist = distances.slice().sort((a, b) => a - b);
  const iqr = quantile(sortedDist, 0.75) - quantile(sortedDist, 0.25);

  const robustSpread = Math.max(mad * 1.4826, iqr * 1.5, 5);
  const thresholdKm = Math.max(25, Math.min(80, medDist + 3 * robustSpread));

  const clustered = routes.filter((_r, idx) => distances[idx]! <= thresholdKm);
  if (clustered.length > 0) {
    return clustered;
  }

  // Fallback if median fell in an empty gap between clusters: pick densest route within 40 km
  let bestCluster: RawGeoRoute[] = [routes[0]!];
  for (const pivot of routes) {
    const cosP = Math.max(0.1, Math.cos(pivot.centroidLat * (Math.PI / 180)));
    const group = routes.filter(
      (r) =>
        localKmDistance(r.centroidLat, r.centroidLon, pivot.centroidLat, pivot.centroidLon, cosP) <= 40,
    );
    if (group.length > bestCluster.length) {
      bestCluster = group;
    }
  }
  return bestCluster;
}

function extractRawGeoRoutes(activities: ReadonlyArray<ActivityRecord>): RawGeoRoute[] {
  const rawRoutes: RawGeoRoute[] = [];
  for (const act of activities) {
    const pts: Array<{ lat: number; lon: number }> = [];
    for (const tp of act.trackpoints ?? []) {
      if (
        tp.lat !== undefined &&
        tp.lon !== undefined &&
        Number.isFinite(tp.lat) &&
        Number.isFinite(tp.lon) &&
        Math.abs(tp.lat) <= 90 &&
        Math.abs(tp.lon) <= 180
      ) {
        pts.push({ lat: tp.lat, lon: tp.lon });
      }
    }
    if (pts.length < 2) continue;

    let sumLat = 0;
    let sumLon = 0;
    for (const p of pts) {
      sumLat += p.lat;
      sumLon += p.lon;
    }
    rawRoutes.push({
      activityId: act.id,
      points: pts,
      centroidLat: sumLat / pts.length,
      centroidLon: sumLon / pts.length,
      distanceMeters: Number.isFinite(act.distanceMeters) ? Math.max(0, act.distanceMeters) : 0,
    });
  }
  return rawRoutes;
}

function projectSuperimposedRoutesWithStats(
  activities: ReadonlyArray<ActivityRecord>,
  width: number,
  height: number,
  padding = 16,
): RecapHeatmapData {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { routes: [], includedRunCount: 0, excludedOutlierCount: 0 };
  }

  const rawRoutes = extractRawGeoRoutes(activities);
  if (rawRoutes.length === 0) {
    return { routes: [], includedRunCount: 0, excludedOutlierCount: 0 };
  }

  const clustered = filterDominantGeoCluster(rawRoutes);

  // Guard against corrupted individual GPS glitch points (> 50 km from cluster median)
  const clusterLat = median(clustered.map((r) => r.centroidLat));
  const clusterLon = median(clustered.map((r) => r.centroidLon));
  const cosCluster = Math.max(0.1, Math.cos(clusterLat * (Math.PI / 180)));

  const sanitizedRoutes = clustered
    .map((r) => ({
      activityId: r.activityId,
      points: r.points.filter(
        (p) => localKmDistance(p.lat, p.lon, clusterLat, clusterLon, cosCluster) <= 50,
      ),
    }))
    .filter((r) => r.points.length >= 2);

  if (sanitizedRoutes.length === 0) {
    return {
      routes: [],
      includedRunCount: 0,
      excludedOutlierCount: rawRoutes.length,
    };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let latAcc = 0;
  let latCount = 0;

  for (const r of sanitizedRoutes) {
    for (const p of r.points) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
      latAcc += p.lat;
      latCount++;
    }
  }

  const meanLat = latCount > 0 ? latAcc / latCount : 0;
  const cosLat = Math.max(0.1, Math.cos(meanLat * (Math.PI / 180)));
  const spanX = (maxLon - minLon) * cosLat;
  const spanY = maxLat - minLat;

  if (spanX <= 1e-8 && spanY <= 1e-8) {
    return {
      routes: [],
      includedRunCount: 0,
      excludedOutlierCount: rawRoutes.length,
    };
  }

  const innerW = Math.max(1, width - padding * 2);
  const innerH = Math.max(1, height - padding * 2);
  const safeSpanX = Math.max(spanX, 1e-6);
  const safeSpanY = Math.max(spanY, 1e-6);
  const scale = Math.min(innerW / safeSpanX, innerH / safeSpanY);
  const drawW = spanX * scale;
  const drawH = spanY * scale;
  const offsetX = padding + (innerW - drawW) / 2;
  const offsetY = padding + (innerH - drawH) / 2;

  const weight =
    Math.round(Math.max(0.35, Math.min(1, 1.4 / Math.pow(sanitizedRoutes.length, 0.3))) * 100) /
    100;

  const routes = sanitizedRoutes.map((route) => {
    const projected: ProjectedPoint[] = route.points.map((p) => ({
      x: offsetX + (p.lon - minLon) * cosLat * scale,
      y: offsetY + (maxLat - p.lat) * scale,
    }));
    const simplified = downsampleToMaxPoints(projected, MAX_SIMPLIFIED_POINTS).map((p) => ({
      x: Math.round(p.x * 10) / 10,
      y: Math.round(p.y * 10) / 10,
    }));
    return {
      activityId: route.activityId,
      points: simplified,
      weight,
    };
  });

  return {
    routes,
    includedRunCount: routes.length,
    excludedOutlierCount: Math.max(0, rawRoutes.length - routes.length),
  };
}

/**
 * Projects multiple GPS running routes into a single superimposed SVG viewport
 * (`[padding..width-padding, padding..height-padding]`), rejecting outlier cities via
 * spatial median + MAD/IQR clustering, preserving aspect ratio with `cos(lat)` scaling,
 * simplifying each polyline to `<= 90` points, and assigning a density-aware stroke weight.
 */
export function projectSuperimposedRoutes(
  activities: ReadonlyArray<ActivityRecord>,
  width: number,
  height: number,
  padding = 16,
): ProjectedRoutePolyline[] {
  return projectSuperimposedRoutesWithStats(activities, width, height, padding).routes;
}

/**
 * Normalizes EVERY GPS route independently around its own center and bounding box
 * (preserving aspect ratio) and stacks all routes centered inside the viewport.
 * Unlike `projectSuperimposedRoutes`, zero remote cities are excluded as outliers.
 */
export function projectStackedRoutes(
  activities: ReadonlyArray<ActivityRecord>,
  width: number,
  height: number,
  padding = 16,
): ProjectedRoutePolyline[] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return [];
  }

  const rawRoutes = extractRawGeoRoutes(activities);
  if (rawRoutes.length === 0) {
    return [];
  }

  const innerW = Math.max(1, width - padding * 2);
  const innerH = Math.max(1, height - padding * 2);
  const prepared: Array<{ activityId: string; points: ProjectedPoint[] }> = [];

  for (const route of rawRoutes) {
    const medLat = median(route.points.map((p) => p.lat));
    const medLon = median(route.points.map((p) => p.lon));
    const cosMed = Math.max(0.1, Math.cos(medLat * (Math.PI / 180)));
    const cleanPts = route.points.filter(
      (p) => localKmDistance(p.lat, p.lon, medLat, medLon, cosMed) <= 50,
    );
    if (cleanPts.length < 2) continue;

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const p of cleanPts) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }

    const spanX = (maxLon - minLon) * cosMed;
    const spanY = maxLat - minLat;
    if (spanX <= 1e-8 && spanY <= 1e-8) continue;

    const scale = Math.min(innerW / Math.max(spanX, 1e-6), innerH / Math.max(spanY, 1e-6));
    const drawW = spanX * scale;
    const drawH = spanY * scale;
    const offsetX = padding + (innerW - drawW) / 2;
    const offsetY = padding + (innerH - drawH) / 2;

    const projected: ProjectedPoint[] = cleanPts.map((p) => ({
      x: offsetX + (p.lon - minLon) * cosMed * scale,
      y: offsetY + (maxLat - p.lat) * scale,
    }));
    const simplified = downsampleToMaxPoints(projected, MAX_SIMPLIFIED_POINTS).map((p) => ({
      x: Math.round(p.x * 10) / 10,
      y: Math.round(p.y * 10) / 10,
    }));
    prepared.push({
      activityId: route.activityId,
      points: simplified,
    });
  }

  if (prepared.length === 0) {
    return [];
  }

  const weight =
    Math.round(Math.max(0.35, Math.min(1, 1.4 / Math.pow(prepared.length, 0.3))) * 100) / 100;

  return prepared.map((route) => ({
    activityId: route.activityId,
    points: route.points,
    weight,
  }));
}

function slugifyId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'loc';
}

/**
 * Clusters GPS activities within ~45 km radius and resolves each cluster offline
 * to its city/country pin metadata, sorted by `runCount` desc.
 */
export function clusterActivityLocations(
  activities: ReadonlyArray<ActivityRecord>,
): RecapLocationCluster[] {
  const rawRoutes = extractRawGeoRoutes(activities);
  if (rawRoutes.length === 0) {
    return [];
  }

  interface InternalCluster {
    sumLat: number;
    sumLon: number;
    runCount: number;
    totalDistanceMeters: number;
  }

  const geoClusters: InternalCluster[] = [];
  for (const route of rawRoutes) {
    let matched: InternalCluster | null = null;
    for (const c of geoClusters) {
      const cLat = c.sumLat / c.runCount;
      const cLon = c.sumLon / c.runCount;
      const cosLat = Math.max(0.1, Math.cos(((cLat + route.centroidLat) / 2) * (Math.PI / 180)));
      if (localKmDistance(cLat, cLon, route.centroidLat, route.centroidLon, cosLat) <= 45) {
        matched = c;
        break;
      }
    }
    if (matched) {
      matched.sumLat += route.centroidLat;
      matched.sumLon += route.centroidLon;
      matched.runCount += 1;
      matched.totalDistanceMeters += route.distanceMeters;
    } else {
      geoClusters.push({
        sumLat: route.centroidLat,
        sumLon: route.centroidLon,
        runCount: 1,
        totalDistanceMeters: route.distanceMeters,
      });
    }
  }

  // Merge clusters resolving to the same city + country for crisp non-duplicated pins
  const merged = new Map<
    string,
    {
      sumLat: number;
      sumLon: number;
      runCount: number;
      totalDistanceMeters: number;
      cityZh: string;
      cityEn: string;
      countryZh: string;
      countryEn: string;
      countryCode: string;
    }
  >();

  for (const c of geoClusters) {
    const lat = c.sumLat / c.runCount;
    const lon = c.sumLon / c.runCount;
    const resolved = resolveLocationForLatLon(lat, lon);
    const key = resolved.matchedCity
      ? `${resolved.countryCode}:${resolved.cityEn.toLowerCase()}`
      : `${resolved.countryCode}:${resolved.cityEn.toLowerCase()}:${Math.round(lat)}:${Math.round(lon)}`;

    const existing = merged.get(key);
    if (existing) {
      existing.sumLat += c.sumLat;
      existing.sumLon += c.sumLon;
      existing.runCount += c.runCount;
      existing.totalDistanceMeters += c.totalDistanceMeters;
    } else {
      merged.set(key, {
        sumLat: c.sumLat,
        sumLon: c.sumLon,
        runCount: c.runCount,
        totalDistanceMeters: c.totalDistanceMeters,
        cityZh: resolved.cityZh,
        cityEn: resolved.cityEn,
        countryZh: resolved.countryZh,
        countryEn: resolved.countryEn,
        countryCode: resolved.countryCode,
      });
    }
  }

  return Array.from(merged.entries())
    .map(([key, item]) => {
      const lat = Math.round((item.sumLat / item.runCount) * 10000) / 10000;
      const lon = Math.round((item.sumLon / item.runCount) * 10000) / 10000;
      const sameName = item.cityEn === item.countryEn || item.cityZh === item.countryZh;
      return {
        id: slugifyId(key),
        lat,
        lon,
        cityZh: item.cityZh,
        cityEn: item.cityEn,
        countryZh: item.countryZh,
        countryEn: item.countryEn,
        countryCode: item.countryCode,
        runCount: item.runCount,
        totalDistanceMeters: Math.round(item.totalDistanceMeters),
        labelZh: sameName ? item.countryZh : `${item.cityZh} · ${item.countryZh}`,
        labelEn: sameName ? item.countryEn : `${item.cityEn}, ${item.countryEn}`,
      };
    })
    .sort((a, b) => b.runCount - a.runCount || b.totalDistanceMeters - a.totalDistanceMeters);
}

function buildRhythmBars(
  period: RecapPeriodType,
  startDate: string,
  endDate: string,
  year: number,
  month: number,
  periodActivities: ReadonlyArray<ActivityRecord>,
  isZh: boolean,
): RecapRhythmBar[] {
  const roundKm = (meters: number): number => Math.round((meters / 1000) * 100) / 100;

  if (period === 'week') {
    const labels = isZh
      ? ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
      : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const totals = Array.from({ length: 7 }, () => ({ meters: 0, count: 0 }));
    const startMs = parseYmdUtcMs(startDate);
    for (const act of periodActivities) {
      const dayIdx = Math.round((parseYmdUtcMs(toActivityDayKey(act.startedAt)) - startMs) / MS_PER_DAY);
      if (dayIdx >= 0 && dayIdx < 7) {
        totals[dayIdx]!.meters += Math.max(0, act.distanceMeters);
        totals[dayIdx]!.count += 1;
      }
    }
    return labels.map((label, i) => ({
      label,
      distanceKm: roundKm(totals[i]!.meters),
      runCount: totals[i]!.count,
    }));
  }

  if (period === 'month') {
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const bucketCount = lastDay > 28 ? 5 : 4;
    const totals = Array.from({ length: bucketCount }, () => ({ meters: 0, count: 0 }));
    for (const act of periodActivities) {
      const day = Number(toActivityDayKey(act.startedAt).slice(8, 10));
      const idx = Number.isFinite(day) && day >= 1
        ? Math.min(bucketCount - 1, Math.floor((day - 1) / 7))
        : 0;
      totals[idx]!.meters += Math.max(0, act.distanceMeters);
      totals[idx]!.count += 1;
    }
    return totals.map((b, i) => ({
      label: isZh ? `第${i + 1}周` : `W${i + 1}`,
      distanceKm: roundKm(b.meters),
      runCount: b.count,
    }));
  }

  if (period === 'year') {
    const totals = Array.from({ length: 12 }, () => ({ meters: 0, count: 0 }));
    for (const act of periodActivities) {
      const m = Number(toActivityDayKey(act.startedAt).slice(5, 7));
      if (Number.isFinite(m) && m >= 1 && m <= 12) {
        totals[m - 1]!.meters += Math.max(0, act.distanceMeters);
        totals[m - 1]!.count += 1;
      }
    }
    return totals.map((b, i) => ({
      label: isZh ? `${i + 1}月` : MONTH_ABBR[i]!,
      distanceKm: roundKm(b.meters),
      runCount: b.count,
    }));
  }

  // block / milestone
  const startMs = parseYmdUtcMs(startDate);
  const endMs = parseYmdUtcMs(endDate);
  const spanDays = Math.max(1, Math.round((endMs - startMs) / MS_PER_DAY) + 1);

  if (spanDays <= 84) {
    const weekCount = Math.max(1, Math.ceil(spanDays / 7));
    const totals = Array.from({ length: weekCount }, () => ({ meters: 0, count: 0 }));
    for (const act of periodActivities) {
      const dayOff = Math.max(0, Math.round((parseYmdUtcMs(toActivityDayKey(act.startedAt)) - startMs) / MS_PER_DAY));
      const idx = Math.min(weekCount - 1, Math.floor(dayOff / 7));
      totals[idx]!.meters += Math.max(0, act.distanceMeters);
      totals[idx]!.count += 1;
    }
    return totals.map((b, i) => ({
      label: isZh ? `第${i + 1}周` : `W${i + 1}`,
      distanceKm: roundKm(b.meters),
      runCount: b.count,
    }));
  }

  const startY = Number(startDate.slice(0, 4));
  const startM = Number(startDate.slice(5, 7));
  const endY = Number(endDate.slice(0, 4));
  const endM = Number(endDate.slice(5, 7));
  const totalMonths = Math.max(1, (endY - startY) * 12 + (endM - startM) + 1);

  if (totalMonths <= 12) {
    const bars: RecapRhythmBar[] = [];
    const indexByYm = new Map<string, number>();
    for (let i = 0; i < totalMonths; i++) {
      const absM = startY * 12 + (startM - 1) + i;
      const y = Math.floor(absM / 12);
      const m = (absM % 12) + 1;
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      indexByYm.set(ym, i);
      bars.push({
        label: isZh ? `${m}月` : MONTH_ABBR[m - 1]!,
        distanceKm: 0,
        runCount: 0,
      });
    }
    const meterTotals = new Array<number>(bars.length).fill(0);
    for (const act of periodActivities) {
      const idx = indexByYm.get(toActivityDayKey(act.startedAt).slice(0, 7));
      if (idx !== undefined) {
        meterTotals[idx] = meterTotals[idx]! + Math.max(0, act.distanceMeters);
        bars[idx]!.runCount += 1;
      }
    }
    return bars.map((bar, i) => ({ ...bar, distanceKm: roundKm(meterTotals[i]!) }));
  }

  // Multi-year span: group by year
  const byYear = new Map<number, { meters: number; count: number }>();
  for (let y = startY; y <= endY; y++) {
    byYear.set(y, { meters: 0, count: 0 });
  }
  for (const act of periodActivities) {
    const y = Number(toActivityDayKey(act.startedAt).slice(0, 4));
    const entry = byYear.get(y);
    if (entry) {
      entry.meters += Math.max(0, act.distanceMeters);
      entry.count += 1;
    }
  }
  return Array.from(byYear.entries()).map(([y, v]) => ({
    label: String(y),
    distanceKm: roundKm(v.meters),
    runCount: v.count,
  }));
}

function parseYmdUtcMs(ymd: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd.trim());
  if (!m) return Date.UTC(2026, 0, 1);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function formatYmdUtc(utcMs: number): string {
  const d = new Date(utcMs);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  return formatYmdUtc(parseYmdUtcMs(ymd) + deltaDays * MS_PER_DAY);
}

function isoWeekMondayYmd(ymd: string): string {
  const d = new Date(parseYmdUtcMs(ymd));
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diffToMon = day === 0 ? -6 : 1 - day;
  return formatYmdUtc(d.getTime() + diffToMon * MS_PER_DAY);
}

function resolveRefDateYmd(
  referenceDateIso: string | undefined,
  activities: ReadonlyArray<ActivityRecord>,
): string {
  if (referenceDateIso && /^\d{4}-\d{2}-\d{2}/.test(referenceDateIso)) {
    return toActivityDayKey(referenceDateIso);
  }
  if (activities.length > 0) {
    const latest = activities
      .map((a) => toActivityDayKey(a.startedAt))
      .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
      .sort()
      .pop();
    if (latest) return latest;
  }
  return toActivityDayKey(new Date());
}

function computeLongestWeekStreak(activityDates: ReadonlyArray<string>): number {
  if (activityDates.length === 0) return 0;
  const weekStarts = Array.from(new Set(activityDates.map((d) => isoWeekMondayYmd(d)))).sort();
  let longest = 1;
  let current = 1;
  for (let i = 1; i < weekStarts.length; i++) {
    const prevMs = parseYmdUtcMs(weekStarts[i - 1]!);
    const curMs = parseYmdUtcMs(weekStarts[i]!);
    const diffDays = Math.round((curMs - prevMs) / MS_PER_DAY);
    if (diffDays === 7) {
      current++;
      if (current > longest) longest = current;
    } else if (diffDays > 7) {
      current = 1;
    }
  }
  return longest;
}

function buildPeriodRangeLabel(
  period: RecapPeriodType,
  startDate: string,
  endDate: string,
  periodActivities: ReadonlyArray<ActivityRecord>,
  year: number,
  month: number,
  locale: AthleteProfile['locale'],
): string {
  if (period === 'year') {
    const months = Array.from(
      new Set(
        periodActivities
          .map((a) => Number(toActivityDayKey(a.startedAt).slice(5, 7)))
          .filter((m) => Number.isFinite(m) && m >= 1 && m <= 12),
      ),
    ).sort((a, b) => a - b);
    if (months.length === 0) return String(year);
    const first = MONTH_ABBR[months[0]! - 1]!;
    const last = MONTH_ABBR[months[months.length - 1]! - 1]!;
    return first === last ? `${first} ${year}` : `${first} — ${last}`;
  }
  if (period === 'month') {
    return `${year}-${String(month).padStart(2, '0')}`;
  }
  if (period === 'week' || period === 'block') {
    const s = startDate.slice(5).replace('-', '/');
    const e = endDate.slice(5).replace('-', '/');
    return `${s} — ${e}`;
  }
  if (periodActivities.length > 0) {
    const ys = periodActivities.map((a) => toActivityDayKey(a.startedAt).slice(0, 4)).sort();
    const firstY = ys[0]!;
    const lastY = ys[ys.length - 1]!;
    return firstY === lastY ? firstY : `${firstY} — ${lastY}`;
  }
  return locale === 'zh-CN' ? '累计记录' : 'ALL TIME';
}

function buildSuggestedCaption(
  params: {
    period: RecapPeriodType;
    totalActivities: number;
    totalDistanceMeters: number;
    totalMovingSec: number;
    streakWeeks: number;
    newPrCount: number;
    title: string;
  },
  profile: AthleteProfile,
): string {
  const distStr = formatDistance(params.totalDistanceMeters, profile.unitSystem, 1);
  const durStr = formatDuration(params.totalMovingSec);
  const isZh = profile.locale === 'zh-CN';

  if (params.totalActivities === 0) {
    return isZh
      ? '这一段时间还在蓄力，下一公里随时出发。'
      : 'Quiet legs for now — ready for the next mile.';
  }

  if (params.newPrCount > 0) {
    return isZh
      ? `${params.totalActivities} 次奔跑，累计 ${distStr}，刷新 ${params.newPrCount} 项个人最佳。`
      : `${params.totalActivities} runs, ${distStr}, and ${params.newPrCount} new personal best${params.newPrCount > 1 ? 's' : ''}.`;
  }

  if (params.period === 'year') {
    return isZh
      ? `${params.title} 年，用 ${durStr} 跑过 ${distStr}，最长连续 ${params.streakWeeks} 周不停步。`
      : `${params.title} in motion: ${distStr} across ${durStr}, peaking at a ${params.streakWeeks}-week streak.`;
  }

  if (params.period === 'month') {
    return isZh
      ? `这个月完成 ${params.totalActivities} 次训练，累计 ${distStr}，一步一个脚印。`
      : `${params.totalActivities} runs and ${distStr} logged this month — consistency compounds.`;
  }

  if (params.period === 'week') {
    return isZh
      ? `本周累计 ${distStr}（${params.totalActivities} 次），保持节奏，继续向前。`
      : `${distStr} over ${params.totalActivities} runs this week. Steady rhythm ahead.`;
  }

  return isZh
    ? `累计 ${distStr}，${params.totalActivities} 次出发，每一步都算数。`
    : `${distStr} across ${params.totalActivities} runs. Every mile counted.`;
}

/**
 * Builds a complete RecapSummary for a week, month, year, training block, or all-time milestone,
 * including superimposed multi-route heatmap polylines, CTL delta, PR highlights, and a bilingual caption.
 */
export function buildRecapSummary(params: BuildRecapSummaryParams): RecapSummary {
  const {
    period,
    activities,
    prs,
    shoes,
    profile,
    activePlan,
    heatmapWidth = 320,
    heatmapHeight = 320,
    heatmapPadding = 16,
  } = params;

  const refYmd = resolveRefDateYmd(params.referenceDateIso, activities);
  const refYear = Number(refYmd.slice(0, 4));
  const refMonth = Number(refYmd.slice(5, 7));

  const year = params.year ?? refYear;
  const month = Math.max(1, Math.min(12, params.month ?? refMonth));

  let startDate: string;
  let endDate: string;
  let title: string;
  let subtitle: string;
  const isZh = profile.locale === 'zh-CN';

  if (period === 'year') {
    startDate = `${year}-01-01`;
    endDate = `${year}-12-31`;
    title = String(year);
    subtitle = isZh ? '年度跑步总结' : 'YEAR IN SPORT';
  } else if (period === 'month') {
    const mm = String(month).padStart(2, '0');
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    startDate = `${year}-${mm}-01`;
    endDate = `${year}-${mm}-${String(lastDay).padStart(2, '0')}`;
    title = isZh ? `${year}年${month}月` : `${MONTH_ABBR[month - 1]} ${year}`;
    subtitle = isZh ? '月度跑步总结' : 'MONTH IN SPORT';
  } else if (period === 'week') {
    startDate = isoWeekMondayYmd(refYmd);
    endDate = addDaysYmd(startDate, 6);
    title = isZh ? '本周回顾' : 'WEEKLY RECAP';
    subtitle = isZh ? '周度训练摘要' : 'WEEK IN MOTION';
  } else if (period === 'block' && activePlan?.meta.startDate) {
    startDate = activePlan.meta.startDate.slice(0, 10);
    const totalWeeks = Math.max(1, activePlan.weeks.length);
    endDate = addDaysYmd(startDate, totalWeeks * 7 - 1);
    title = activePlan.meta.title || (isZh ? '训练周期' : 'TRAINING BLOCK');
    subtitle = isZh ? '周期总结' : 'BLOCK SUMMARY';
  } else if (period === 'block') {
    endDate = refYmd;
    startDate = addDaysYmd(refYmd, -27);
    title = isZh ? '近4周周期' : '4-WEEK BLOCK';
    subtitle = isZh ? '周期总结' : 'BLOCK SUMMARY';
  } else {
    const dates = activities.map((a) => toActivityDayKey(a.startedAt)).sort();
    startDate = dates[0] ?? refYmd;
    endDate = params.referenceDateIso ? refYmd : (dates[dates.length - 1] ?? refYmd);
    const allDist = activities.reduce((acc, a) => acc + Math.max(0, a.distanceMeters), 0);
    const totalKm = Math.round(allDist / 1000);
    title = `${totalKm.toLocaleString('en-US')} KM`;
    subtitle = isZh ? '里程碑纪念' : 'MILESTONE RECAP';
  }

  const periodActivities = activities.filter((act) => {
    const d = toActivityDayKey(act.startedAt);
    return d >= startDate && d <= endDate;
  });

  let totalDistanceMeters = 0;
  let totalMovingSec = 0;
  let totalElevationGainMeters = 0;
  let longestRunMeters = 0;
  let fastestPaceSecPerKm = 0;
  let fastestAnyPaceSecPerKm = 0;
  const activeDaySet = new Set<string>();
  const shoeDistance = new Map<string, number>();

  for (const act of periodActivities) {
    const dist = Number.isFinite(act.distanceMeters) ? Math.max(0, act.distanceMeters) : 0;
    const mov = Number.isFinite(act.movingSec) ? Math.max(0, act.movingSec) : 0;
    const elev = Number.isFinite(act.elevationGainMeters) ? Math.max(0, act.elevationGainMeters) : 0;
    const pace = Number.isFinite(act.avgPaceSecPerKm) ? act.avgPaceSecPerKm : 0;
    totalDistanceMeters += dist;
    totalMovingSec += mov;
    totalElevationGainMeters += elev;
    if (dist > longestRunMeters) longestRunMeters = dist;
    if (pace > 0) {
      if (fastestAnyPaceSecPerKm === 0 || pace < fastestAnyPaceSecPerKm) {
        fastestAnyPaceSecPerKm = pace;
      }
      if (dist >= 500 && (fastestPaceSecPerKm === 0 || pace < fastestPaceSecPerKm)) {
        fastestPaceSecPerKm = pace;
      }
    }
    activeDaySet.add(toActivityDayKey(act.startedAt));
    if (act.shoeId) {
      shoeDistance.set(act.shoeId, (shoeDistance.get(act.shoeId) ?? 0) + dist);
    }
  }
  const resolvedFastestPace = Math.round(fastestPaceSecPerKm || fastestAnyPaceSecPerKm);

  let topShoeName: string | undefined;
  let topShoeDist = 0;
  const shoeNameById = new Map(shoes.map((s) => [s.id, s.name]));
  for (const [shoeId, dist] of shoeDistance.entries()) {
    if (dist > topShoeDist && shoeNameById.has(shoeId)) {
      topShoeDist = dist;
      topShoeName = shoeNameById.get(shoeId);
    }
  }

  const avgPaceSecPerKm =
    totalDistanceMeters > 0 && totalMovingSec > 0
      ? Math.round((totalMovingSec / totalDistanceMeters) * 1000)
      : 0;

  const prHighlights: RecapPrHighlight[] = prs
    .filter((pr) => {
      const d = toActivityDayKey(pr.achievedAt);
      return d >= startDate && d <= endDate;
    })
    .sort((a, b) => b.achievedAt.localeCompare(a.achievedAt))
    .map((pr) => ({
      category: pr.distanceCategory,
      durationSec: pr.durationSec,
      avgPaceSecPerKm: pr.avgPaceSecPerKm,
      achievedAt: pr.achievedAt,
      raceName: pr.raceName,
      isAllTimeBest: pr.isAllTimeBest,
    }));

  // Compute CTL delta using full history so CTL warms up properly before startDate
  let ctlStart: number | undefined;
  let ctlEnd: number | undefined;
  let ctlDelta: number | undefined;
  if (activities.length > 0 && startDate <= endDate) {
    const curve = computeFitnessCurve(activities, startDate, endDate);
    if (curve.length > 0) {
      ctlStart = Math.round(curve[0]!.ctl * 10) / 10;
      ctlEnd = Math.round(curve[curve.length - 1]!.ctl * 10) / 10;
      ctlDelta = Math.round((ctlEnd - ctlStart) * 10) / 10;
    }
  }

  const gpsActivityCount = periodActivities.filter(
    (a) =>
      (a.trackpoints?.filter((tp) => tp.lat !== undefined && tp.lon !== undefined).length ?? 0) >= 2,
  ).length;

  const heatmap = projectSuperimposedRoutesWithStats(
    periodActivities,
    heatmapWidth,
    heatmapHeight,
    heatmapPadding,
  );
  const stackedRoutes = projectStackedRoutes(
    periodActivities,
    heatmapWidth,
    heatmapHeight,
    heatmapPadding,
  );
  const stackedHeatmap: RecapHeatmapData = {
    routes: stackedRoutes,
    includedRunCount: stackedRoutes.length,
    excludedOutlierCount: 0,
  };
  const heatmapRoutes =
    params.routeOverlayMode === 'shape_stack' ? stackedHeatmap.routes : heatmap.routes;

  const locations = clusterActivityLocations(periodActivities);
  const distinctCityCount = locations.length;
  const countryRunTotals = new Map<string, { zh: string; en: string; count: number }>();
  for (const loc of locations) {
    const prev = countryRunTotals.get(loc.countryCode);
    if (prev) {
      prev.count += loc.runCount;
    } else {
      countryRunTotals.set(loc.countryCode, {
        zh: loc.countryZh,
        en: loc.countryEn,
        count: loc.runCount,
      });
    }
  }
  const sortedCountries = Array.from(countryRunTotals.values()).sort((a, b) => b.count - a.count);
  const countriesZh = sortedCountries.map((c) => c.zh);
  const countriesEn = sortedCountries.map((c) => c.en);
  const distinctCountryCount = sortedCountries.length;

  const recommendedTemplate: RecapPosterTemplate =
    distinctCountryCount >= 2 || locations.length >= 2
      ? 'world_footprint'
      : gpsActivityCount === 0
        ? 'milestone_magazine'
        : period === 'week'
          ? 'minimal_postcard'
          : 'heatmap_editorial';

  const rhythmBars = buildRhythmBars(
    period,
    startDate,
    endDate,
    year,
    month,
    periodActivities,
    isZh,
  );

  const streakWeeks = computeLongestWeekStreak(periodActivities.map((a) => toActivityDayKey(a.startedAt)));
  const periodRangeLabel = buildPeriodRangeLabel(
    period,
    startDate,
    endDate,
    periodActivities,
    year,
    month,
    profile.locale,
  );

  const suggestedCaption = buildSuggestedCaption(
    {
      period,
      totalActivities: periodActivities.length,
      totalDistanceMeters,
      totalMovingSec,
      streakWeeks,
      newPrCount: prHighlights.length,
      title,
    },
    profile,
  );

  const id =
    period === 'year'
      ? `year-${year}`
      : period === 'month'
        ? `month-${year}-${String(month).padStart(2, '0')}`
        : period === 'week'
          ? `week-${startDate}`
          : period === 'block'
            ? `block-${startDate}`
            : `milestone-${Math.round(totalDistanceMeters / 1000)}`;

  return {
    id,
    period,
    year: period === 'year' || period === 'month' ? year : undefined,
    month: period === 'month' ? month : undefined,
    title,
    subtitle,
    periodRangeLabel,
    startDate,
    endDate,
    totalActivities: periodActivities.length,
    totalDistanceMeters: Math.round(totalDistanceMeters),
    totalMovingSec: Math.round(totalMovingSec),
    totalElevationGainMeters: Math.round(totalElevationGainMeters),
    avgPaceSecPerKm,
    longestRunMeters: Math.round(longestRunMeters),
    longestRunKm: Math.round((longestRunMeters / 1000) * 100) / 100,
    fastestPaceSecPerKm: resolvedFastestPace,
    activeDays: activeDaySet.size,
    streakWeeks,
    topShoeName,
    newPrCount: prHighlights.length,
    prHighlights,
    ctlStart,
    ctlEnd,
    ctlDelta,
    gpsActivityCount,
    heatmapRoutes,
    heatmap,
    stackedHeatmap,
    locations,
    distinctCityCount,
    distinctCountryCount,
    countriesZh,
    countriesEn,
    recommendedTemplate,
    rhythmBars,
    suggestedCaption,
  };
}

/**
 * Evaluates current training history to surface prioritized, dismissible smart recap triggers:
 * Year in Sport (Dec/Jan or >= 10 runs), Month in Sport (days 1-7 or >= 4 runs),
 * Weekly Digest (Mon/Tue or active week), Distance Milestones (50..5000 km),
 * recent PR breakthroughs (last 14 days), and Shoes approaching retirement (>= 90%).
 */
export function detectReadyRecaps(params: DetectReadyRecapsParams): SmartRecapTrigger[] {
  const { activities, prs, shoes, profile, dismissedIds = [] } = params;
  const dismissed = new Set(dismissedIds);
  const isZh = profile.locale === 'zh-CN';

  const refYmd = resolveRefDateYmd(params.referenceDateIso, activities);
  const refUtcMs = parseYmdUtcMs(refYmd);
  const refDate = new Date(refUtcMs);
  const refYear = refDate.getUTCFullYear();
  const refMonth = refDate.getUTCMonth() + 1; // 1..12
  const refDay = refDate.getUTCDate(); // 1..31
  const refDow = refDate.getUTCDay(); // 0=Sun, 1=Mon, 2=Tue

  const triggers: SmartRecapTrigger[] = [];

  // 1. Year in Sport
  const targetYear = refMonth === 1 && refDay <= 14 ? refYear - 1 : refYear;
  const yearRuns = activities.filter((a) => toActivityDayKey(a.startedAt).startsWith(`${targetYear}-`));
  const isYearSeason = refMonth === 12 || (refMonth === 1 && refDay <= 14);
  if (yearRuns.length > 0 && (isYearSeason || yearRuns.length >= 10)) {
    const yearDist = yearRuns.reduce((acc, a) => acc + Math.max(0, a.distanceMeters), 0);
    triggers.push({
      id: `year-${targetYear}`,
      period: 'year',
      reason: 'year_in_sport',
      priority: isYearSeason ? 100 : 75,
      year: targetYear,
      badgeLabel: isZh ? '年度总结' : 'YEAR IN SPORT',
      title: isZh ? `${targetYear} 年度跑步报告已就绪` : `Your ${targetYear} Year in Sport`,
      subtitle: isZh
        ? `${yearRuns.length} 次奔跑 · ${formatDistance(yearDist, profile.unitSystem, 1)}`
        : `${yearRuns.length} runs · ${formatDistance(yearDist, profile.unitSystem, 1)}`,
    });
  }

  // 2. Distance Milestones (highest crossed threshold)
  const totalDistMeters = activities.reduce((acc, a) => acc + Math.max(0, a.distanceMeters), 0);
  const totalKm = totalDistMeters / 1000;
  let highestMilestone: number | null = null;
  for (const m of MILESTONE_KM_THRESHOLDS) {
    if (totalKm >= m) {
      highestMilestone = m;
    }
  }
  if (highestMilestone !== null) {
    triggers.push({
      id: `milestone-km-${highestMilestone}`,
      period: 'milestone',
      reason: 'distance_milestone',
      priority: 95,
      milestoneKm: highestMilestone,
      badgeLabel: isZh ? '里程碑' : 'MILESTONE',
      title: isZh
        ? `累计里程突破 ${highestMilestone.toLocaleString('en-US')} km`
        : `${highestMilestone.toLocaleString('en-US')} km milestone unlocked`,
      subtitle: isZh
        ? `共完成 ${activities.length} 次跑步，生成你的专属海报`
        : `${activities.length} total runs — ready to share`,
    });
  }

  // 3. New PR within trailing 14 days
  const recentPrs = prs
    .filter((pr) => {
      const prMs = parseYmdUtcMs(toActivityDayKey(pr.achievedAt));
      const ageDays = (refUtcMs - prMs) / MS_PER_DAY;
      return ageDays >= 0 && ageDays <= 14;
    })
    .sort((a, b) => b.achievedAt.localeCompare(a.achievedAt));

  if (recentPrs.length > 0) {
    const latest = recentPrs[0]!;
    triggers.push({
      id: `milestone-pr-${latest.id}`,
      period: 'milestone',
      reason: 'new_pr',
      priority: 90,
      badgeLabel: isZh ? '新纪录' : 'NEW PR',
      title: isZh
        ? `恭喜刷新 ${latest.distanceCategory} 个人最佳`
        : `New ${latest.distanceCategory} Personal Record`,
      subtitle: isZh
        ? `${formatDuration(latest.durationSec)} · 制作纪念海报`
        : `${formatDuration(latest.durationSec)} — capture the moment`,
    });
  }

  // 4. Month in Sport (days 1-7 highlight previous month; otherwise current month if >= 4 runs)
  const prevMonthYear = refMonth === 1 ? refYear - 1 : refYear;
  const prevMonth = refMonth === 1 ? 12 : refMonth - 1;
  const prevMonthKey = `${prevMonthYear}-${String(prevMonth).padStart(2, '0')}`;
  const curMonthKey = `${refYear}-${String(refMonth).padStart(2, '0')}`;
  const prevMonthRuns = activities.filter((a) => toActivityDayKey(a.startedAt).startsWith(prevMonthKey));
  const curMonthRuns = activities.filter((a) => toActivityDayKey(a.startedAt).startsWith(curMonthKey));

  if (refDay <= 7 && prevMonthRuns.length > 0) {
    const dist = prevMonthRuns.reduce((acc, a) => acc + Math.max(0, a.distanceMeters), 0);
    triggers.push({
      id: `month-${prevMonthKey}`,
      period: 'month',
      reason: 'month_in_sport',
      priority: 85,
      year: prevMonthYear,
      month: prevMonth,
      badgeLabel: isZh ? '月度总结' : 'MONTH RECAP',
      title: isZh ? `${prevMonth} 月跑步报告已生成` : `${MONTH_ABBR[prevMonth - 1]} recap ready`,
      subtitle: isZh
        ? `${prevMonthRuns.length} 次 · ${formatDistance(dist, profile.unitSystem, 1)}`
        : `${prevMonthRuns.length} runs · ${formatDistance(dist, profile.unitSystem, 1)}`,
    });
  } else if (curMonthRuns.length >= 4) {
    const dist = curMonthRuns.reduce((acc, a) => acc + Math.max(0, a.distanceMeters), 0);
    triggers.push({
      id: `month-${curMonthKey}`,
      period: 'month',
      reason: 'month_in_sport',
      priority: 65,
      year: refYear,
      month: refMonth,
      badgeLabel: isZh ? '月度总结' : 'MONTH RECAP',
      title: isZh ? `${refMonth} 月轨迹热力海报` : `${MONTH_ABBR[refMonth - 1]} in Motion`,
      subtitle: isZh
        ? `${curMonthRuns.length} 次 · ${formatDistance(dist, profile.unitSystem, 1)}`
        : `${curMonthRuns.length} runs · ${formatDistance(dist, profile.unitSystem, 1)}`,
    });
  }

  // 5. Shoe Retirement >= 90%
  const retiringShoes = shoes
    .filter((s) => !s.isRetired && s.maxDistanceMeters > 0)
    .map((s) => ({
      shoe: s,
      ratio: (s.initialDistanceMeters + s.loggedDistanceMeters) / s.maxDistanceMeters,
    }))
    .filter((entry) => entry.ratio >= 0.9)
    .sort((a, b) => b.ratio - a.ratio);

  if (retiringShoes.length > 0) {
    const top = retiringShoes[0]!;
    const pct = Math.round(top.ratio * 100);
    triggers.push({
      id: `milestone-shoe-${top.shoe.id}`,
      period: 'milestone',
      reason: 'shoe_retirement',
      priority: 70,
      shoeName: top.shoe.name,
      badgeLabel: isZh ? '跑鞋退役' : 'SHOE MILESTONE',
      title: isZh
        ? `${top.shoe.name} 已达成 ${pct}% 寿命`
        : `${top.shoe.name} at ${pct}% lifespan`,
      subtitle: isZh
        ? `${formatDistance(top.shoe.initialDistanceMeters + top.shoe.loggedDistanceMeters, profile.unitSystem, 0)} · 纪念它陪你跑过的路`
        : `${formatDistance(top.shoe.initialDistanceMeters + top.shoe.loggedDistanceMeters, profile.unitSystem, 0)} logged together`,
    });
  }

  // 6. Weekly Digest (Mon/Tue highlights previous week; otherwise active current week)
  const curWeekStart = isoWeekMondayYmd(refYmd);
  const prevWeekStart = addDaysYmd(curWeekStart, -7);
  const prevWeekEnd = addDaysYmd(curWeekStart, -1);
  const isWeeklyWindow = refDow === 1 || refDow === 2;

  const prevWeekRuns = activities.filter((a) => {
    const d = toActivityDayKey(a.startedAt);
    return d >= prevWeekStart && d <= prevWeekEnd;
  });
  const curWeekRuns = activities.filter((a) => {
    const d = toActivityDayKey(a.startedAt);
    return d >= curWeekStart && d <= refYmd;
  });

  if (isWeeklyWindow && prevWeekRuns.length > 0) {
    const dist = prevWeekRuns.reduce((acc, a) => acc + Math.max(0, a.distanceMeters), 0);
    triggers.push({
      id: `week-${prevWeekStart}`,
      period: 'week',
      reason: 'weekly_digest',
      priority: 60,
      badgeLabel: isZh ? '周报' : 'WEEKLY DIGEST',
      title: isZh ? '上周跑步摘要已就绪' : 'Last Week in Running',
      subtitle: isZh
        ? `${prevWeekRuns.length} 次 · ${formatDistance(dist, profile.unitSystem, 1)}`
        : `${prevWeekRuns.length} runs · ${formatDistance(dist, profile.unitSystem, 1)}`,
    });
  } else if (curWeekRuns.length >= 2) {
    const dist = curWeekRuns.reduce((acc, a) => acc + Math.max(0, a.distanceMeters), 0);
    triggers.push({
      id: `week-${curWeekStart}`,
      period: 'week',
      reason: 'weekly_digest',
      priority: 45,
      badgeLabel: isZh ? '本周回顾' : 'WEEKLY RECAP',
      title: isZh ? '本周已跑出节奏' : 'This Week in Motion',
      subtitle: isZh
        ? `${curWeekRuns.length} 次 · ${formatDistance(dist, profile.unitSystem, 1)}`
        : `${curWeekRuns.length} runs · ${formatDistance(dist, profile.unitSystem, 1)}`,
    });
  }

  return triggers
    .filter((t) => !dismissed.has(t.id))
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
}
