import {
  buildKmSplitsFromTrackpoints,
  reconcileLapsWithActivity,
  reconcileTrackpointsToDistance,
  sanitizeActivityElevation,
} from '../formats/gpx';
import type { ActivityRecord, LapSplit, RoutePreviewPoint, TrackPoint } from '../types';

export const CURRENT_ANALYSIS_VERSION = 1;

export interface CanonicalActivityAnalysis {
  activity: ActivityRecord;
  kmSplits: LapSplit[];
  routePreview: RoutePreviewPoint[];
  trackpointCount: number;
}

const HASH_BUF = new ArrayBuffer(8);
const HASH_DV = new DataView(HASH_BUF);
const FNV_OFFSET_1 = 0x811c9dc5;
const FNV_OFFSET_2 = 0x9e3779b9;
const FNV_PRIME = 0x01000193;

/**
 * Validates that a trackpoint entry is a non-null plain object (not an array or primitive).
 */
export function isValidTrackpointEntry(pt: unknown): pt is TrackPoint {
  return pt !== null && typeof pt === 'object' && !Array.isArray(pt);
}

/**
 * Computes a deterministic 64-bit hex content hash (two independent FNV-1a 32-bit lanes)
 * over the canonical trackpoint fields:
 *   seq, timestampMs, lat, lon, elevationM, cumDistanceM, isPaused, hrBpm, cadenceSpm, stepIndex
 * Pure, zero-dependency, < 1 ms for 2,000 points, identical across Node, Hermes, and browsers.
 * Returns `undefined` when `trackpoints` is missing or empty.
 * Throws `TypeError` if any element is not a non-null object.
 */
export function computeTrackpointsHash(
  trackpoints: readonly TrackPoint[] | undefined,
): string | undefined {
  if (!trackpoints || trackpoints.length === 0) {
    return undefined;
  }

  let h1 = FNV_OFFSET_1;
  let h2 = FNV_OFFSET_2;

  const mixByte = (b: number): void => {
    const byte = b & 0xff;
    h1 ^= byte;
    h1 = Math.imul(h1, FNV_PRIME);
    h2 ^= (byte + 0x9e) & 0xff;
    h2 = Math.imul(h2, FNV_PRIME);
  };

  const mixU32 = (v: number): void => {
    mixByte(v);
    mixByte(v >>> 8);
    mixByte(v >>> 16);
    mixByte(v >>> 24);
  };

  const mixOptionalF64 = (v: number | undefined): void => {
    if (v === undefined || typeof v !== 'number' || !Number.isFinite(v)) {
      mixByte(0);
      return;
    }
    mixByte(1);
    const normalized = v === 0 ? 0 : v;
    HASH_DV.setFloat64(0, normalized, true);
    mixU32(HASH_DV.getUint32(0, true));
    mixU32(HASH_DV.getUint32(4, true));
  };

  mixU32(trackpoints.length);

  for (let i = 0; i < trackpoints.length; i++) {
    const tp = trackpoints[i];
    if (!isValidTrackpointEntry(tp)) {
      throw new TypeError(
        `Invalid trackpoint entry at index ${i}: expected a non-null object`,
      );
    }
    mixOptionalF64(tp.seq);
    mixOptionalF64(tp.timestampMs);
    mixOptionalF64(tp.lat);
    mixOptionalF64(tp.lon);
    mixOptionalF64(tp.elevationM);
    mixOptionalF64(tp.cumDistanceM);
    // Canonicalize `isPaused` to a boolean so `undefined` and `false` produce identical hashes
    // across SQLite/JSON round-trips (matches apps/sync-server/src/server.mjs).
    mixByte(Boolean(tp.isPaused) ? 2 : 1);
    mixOptionalF64(tp.hrBpm);
    mixOptionalF64(tp.cadenceSpm);
    mixOptionalF64(tp.stepIndex);
  }

  return (
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0')
  );
}

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_M = 6_371_000;
const M_PER_DEG_LAT = DEG_TO_RAD * EARTH_RADIUS_M;

function roundCoord5(value: number): number {
  const rounded = Math.round(value * 100_000) / 100_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function isValidGeoPoint(tp: TrackPoint): tp is TrackPoint & { lat: number; lon: number } {
  if (typeof tp.lat !== 'number' || typeof tp.lon !== 'number') return false;
  if (!Number.isFinite(tp.lat) || !Number.isFinite(tp.lon)) return false;
  if (Math.abs(tp.lat) > 90 || Math.abs(tp.lon) > 180) return false;
  if (tp.lat === 0 && tp.lon === 0) return false;
  return true;
}

interface SegmentCandidate {
  start: number;
  end: number;
  splitIdx: number;
  maxDistSq: number;
}

function findBestSplit(
  xs: Float64Array,
  ys: Float64Array,
  start: number,
  end: number,
): SegmentCandidate | null {
  if (end - start <= 1) return null;
  const ax = xs[start]!;
  const ay = ys[start]!;
  const bx = xs[end]!;
  const by = ys[end]!;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;

  let bestIdx = -1;
  let bestDistSq = -1;

  if (lenSq <= 1e-12) {
    // Degenerate closed-loop chord (start == end): measure point-to-point distance from start.
    for (let i = start + 1; i < end; i++) {
      const px = xs[i]! - ax;
      const py = ys[i]! - ay;
      const dSq = px * px + py * py;
      if (dSq > bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
  } else {
    for (let i = start + 1; i < end; i++) {
      const px = xs[i]! - ax;
      const py = ys[i]! - ay;
      let t = (px * dx + py * dy) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const ex = px - t * dx;
      const ey = py - t * dy;
      const dSq = ex * ex + ey * ey;
      if (dSq > bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
  }

  if (bestIdx < 0) return null;
  return { start, end, splitIdx: bestIdx, maxDistSq: bestDistSq };
}

function heapPush(heap: SegmentCandidate[], item: SegmentCandidate): void {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent]!.maxDistSq >= heap[i]!.maxDistSq) break;
    const tmp = heap[parent]!;
    heap[parent] = heap[i]!;
    heap[i] = tmp;
    i = parent;
  }
}

function heapPop(heap: SegmentCandidate[]): SegmentCandidate | undefined {
  if (heap.length === 0) return undefined;
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let i = 0;
    const n = heap.length;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let largest = i;
      if (left < n && heap[left]!.maxDistSq > heap[largest]!.maxDistSq) largest = left;
      if (right < n && heap[right]!.maxDistSq > heap[largest]!.maxDistSq) largest = right;
      if (largest === i) break;
      const tmp = heap[i]!;
      heap[i] = heap[largest]!;
      heap[largest] = tmp;
      i = largest;
    }
  }
  return top;
}

function decimateEvenly(indices: readonly number[], maxPoints: number): number[] {
  if (indices.length <= maxPoints) return [...indices];
  const out: number[] = [];
  const lastIdx = indices.length - 1;
  for (let i = 0; i < maxPoints; i++) {
    const pos = Math.round((i * lastIdx) / (maxPoints - 1));
    out.push(indices[pos]!);
  }
  return out;
}

/**
 * Builds a compact L0 route preview (strictly for thumbnail rendering, NEVER for math).
 * Filters invalid/(0,0) coordinates, simplifies with top-down max-heap Douglas-Peucker in
 * local planar meters (always preserving first and last valid points), enforces <= maxPoints,
 * and rounds coordinates to 5 decimal places (~1.1 m precision).
 */
export function buildRoutePreview(
  trackpoints: readonly TrackPoint[] | undefined,
  maxPoints = 64,
): RoutePreviewPoint[] {
  if (!trackpoints || trackpoints.length < 2 || !Number.isFinite(maxPoints)) {
    return [];
  }
  const cap = Math.floor(maxPoints);
  if (cap < 2) {
    return [];
  }

  const valid: Array<{ lat: number; lon: number }> = [];
  for (let i = 0; i < trackpoints.length; i++) {
    const tp = trackpoints[i]!;
    if (isValidGeoPoint(tp)) {
      valid.push({ lat: tp.lat, lon: tp.lon });
    }
  }

  const n = valid.length;
  if (n < 2) {
    return [];
  }

  if (n <= cap) {
    return valid.map((p) => ({
      lat: roundCoord5(p.lat),
      lon: roundCoord5(p.lon),
    }));
  }

  if (cap === 2) {
    const first = valid[0]!;
    const last = valid[n - 1]!;
    return [
      { lat: roundCoord5(first.lat), lon: roundCoord5(first.lon) },
      { lat: roundCoord5(last.lat), lon: roundCoord5(last.lon) },
    ];
  }

  // Project to local planar meters relative to the first valid point,
  // unwrapping consecutive longitude differences across the antimeridian (±180°).
  const refLat = valid[0]!.lat;
  const mPerDegLon = M_PER_DEG_LAT * Math.max(0.01, Math.cos(refLat * DEG_TO_RAD));
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  let unwrappedLonOffset = 0;
  xs[0] = 0;
  ys[0] = 0;
  for (let i = 1; i < n; i++) {
    const prev = valid[i - 1]!;
    const p = valid[i]!;
    let dlon = p.lon - prev.lon;
    while (dlon > 180) dlon -= 360;
    while (dlon < -180) dlon += 360;
    unwrappedLonOffset += dlon;
    xs[i] = unwrappedLonOffset * mPerDegLon;
    ys[i] = (p.lat - refLat) * M_PER_DEG_LAT;
  }

  // Top-down Douglas-Peucker via max-heap: splits highest-error segments until cap is reached.
  // Guarantees <= cap points while keeping geometric extrema in exact error order.
  const kept = new Uint8Array(n);
  kept[0] = 1;
  kept[n - 1] = 1;
  let keptCount = 2;

  const heap: SegmentCandidate[] = [];
  const root = findBestSplit(xs, ys, 0, n - 1);
  if (root) {
    heapPush(heap, root);
  }

  while (keptCount < cap && heap.length > 0) {
    const seg = heapPop(heap)!;
    if (seg.maxDistSq <= 0) {
      break;
    }
    kept[seg.splitIdx] = 1;
    keptCount++;
    const left = findBestSplit(xs, ys, seg.start, seg.splitIdx);
    if (left && left.maxDistSq > 0) {
      heapPush(heap, left);
    }
    const right = findBestSplit(xs, ys, seg.splitIdx, seg.end);
    if (right && right.maxDistSq > 0) {
      heapPush(heap, right);
    }
  }

  let selectedIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (kept[i] === 1) {
      selectedIndices.push(i);
    }
  }

  if (selectedIndices.length > cap) {
    selectedIndices = decimateEvenly(selectedIndices, cap);
  }

  return selectedIndices.map((idx) => {
    const p = valid[idx]!;
    return {
      lat: roundCoord5(p.lat),
      lon: roundCoord5(p.lon),
    };
  });
}

/**
 * Single canonical pure analysis pipeline for an activity.
 * Reuses elevation sanitization, distance reconciliation, km split generation,
 * lap reconciliation, and compact L0 route preview generation.
 * Strictly idempotent and does not mutate input arrays.
 */
export function computeCanonicalActivityAnalysis(
  activity: ActivityRecord,
): CanonicalActivityAnalysis {
  const sanitization = sanitizeActivityElevation(activity);
  const sanitized = sanitization.activity;
  const hasLoadedTrackpoints = Array.isArray(sanitized.trackpoints);

  if (!hasLoadedTrackpoints) {
    const laps = reconcileLapsWithActivity(
      sanitized.laps,
      undefined,
      sanitized.distanceMeters,
      sanitized.movingSec || sanitized.elapsedSec,
    );
    const kmSplits = activity.kmSplits
      ? activity.kmSplits.map((l) => ({ ...l }))
      : [];
    const routePreview = activity.routePreview
      ? activity.routePreview.map((p) => ({ lat: p.lat, lon: p.lon }))
      : [];
    const trackpointCount = activity.trackpointCount ?? 0;
    const trackpointsHash = activity.trackpointsHash;

    return {
      activity: {
        ...sanitized,
        laps,
        kmSplits,
        ...(trackpointsHash !== undefined ? { trackpointsHash } : {}),
        routePreview,
        trackpointCount,
        analysisVersion: activity.analysisVersion,
      },
      kmSplits,
      routePreview,
      trackpointCount,
    };
  }

  const rawTrackpoints = sanitized.trackpoints!;
  const trackpointCount = rawTrackpoints.length;
  if (trackpointCount === 0) {
    const laps = reconcileLapsWithActivity(
      sanitized.laps,
      [],
      sanitized.distanceMeters,
      sanitized.movingSec || sanitized.elapsedSec,
    );
    const nextActivity: ActivityRecord = {
      ...sanitized,
      laps,
      kmSplits: [],
      trackpointsHash: undefined,
      trackpoints: [],
      routePreview: [],
      trackpointCount: 0,
      analysisVersion: CURRENT_ANALYSIS_VERSION,
    };
    return {
      activity: nextActivity,
      kmSplits: [],
      routePreview: [],
      trackpointCount: 0,
    };
  }

  const reconciledTrackpoints =
    sanitized.distanceMeters > 0
      ? reconcileTrackpointsToDistance(rawTrackpoints, sanitized.distanceMeters)
      : [...rawTrackpoints];
  const kmSplits = buildKmSplitsFromTrackpoints(reconciledTrackpoints, 1000, 'KM');
  const laps = reconcileLapsWithActivity(
    sanitized.laps,
    reconciledTrackpoints,
    sanitized.distanceMeters,
    sanitized.movingSec || sanitized.elapsedSec,
  );
  const routePreview = buildRoutePreview(reconciledTrackpoints);
  const trackpointsHash = computeTrackpointsHash(reconciledTrackpoints);

  const nextActivity: ActivityRecord = {
    ...sanitized,
    laps,
    kmSplits,
    trackpointsHash,
    trackpoints: reconciledTrackpoints,
    routePreview,
    trackpointCount,
    analysisVersion: CURRENT_ANALYSIS_VERSION,
  };

  return {
    activity: nextActivity,
    kmSplits,
    routePreview,
    trackpointCount,
  };
}
