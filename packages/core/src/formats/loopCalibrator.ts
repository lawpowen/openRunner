import type { LoopCalibrationCandidate, TrackPoint } from '../types';

/**
 * Repeated-loop (400 m track / park loop / figure-8) distance calibrator.
 *
 * Pure, zero-dependency TypeScript. Strategy:
 *  1. Project moving geo points to a local ENU plane, drop isolated multipath spikes and lightly smooth.
 *  2. Pick an intersection-free anchor (never at a figure-8 crossing neck) in the first ~30 % of the run.
 *  3. Detect directed anchor-line crossings with hysteresis + incoming/outgoing 30-50 m trajectory context matching,
 *     so shallow-angle neck passes of a figure-8 never count as half laps.
 *  4. Filter healthy laps (no GPS gaps / jumps / corner cuts / route deviation) and compute a robust `L_ref`.
 *  5. Resolve fractional start / end partial laps with a *monotonic unwrapped arc coordinate* along the
 *     reference lap template (windowed tracking, never naive nearest-point that jumps branches at the neck).
 *
 * Returns `null` unless >= `minLaps` consistent laps exist (zero false positives for out-and-back / point-to-point).
 */

export interface LoopCalibrationOptions {
  /** Minimum number of consistent full laps (default 3) */
  minLaps?: number;
  /** Minimum plausible lap length in meters (default 200) */
  minLapMeters?: number;
  /** Maximum plausible lap length in meters (default 30000) */
  maxLapMeters?: number;
  /** Fraction of the run searched for an anchor (default 0.3) */
  anchorSearchFraction?: number;
  /** Max lateral offset of an anchor-line crossing in meters (default 12) */
  gateMeters?: number;
  /** Max mean deviation of the 30-50 m context from the anchor's context in meters (default 14) */
  contextMatchMeters?: number;
  /** Max relative dispersion (stddev / mean) of healthy lap lengths (default 0.05) */
  maxDispersion?: number;
}

export interface LoopCalibrationResult extends LoopCalibrationCandidate {
  fullLapCount: number;
  startPartialLoops: number;
  endPartialLoops: number;
  /** Raw path meters outside the loop (approach / cool-down) added verbatim to the calibrated total */
  offLoopMeters: number;
  lapLengthsMeters: number[];
}

const EARTH_RADIUS_METERS = 6371000;
const DEG_TO_RAD = Math.PI / 180;
const CONTEXT_OFFSETS = [-50, -40, -30, 30, 40, 50];

interface LoopPoint {
  x: number;
  y: number;
  tMs: number;
  /** Smoothed arc coordinate (m) */
  s: number;
  /** Raw (unsmoothed) step from previous point (m) */
  rawStep: number;
  gapSec: number;
}

interface CrossingEvent {
  /** Index of the first point at/after the crossing */
  after: number;
  s: number;
}

interface LapInfo {
  startEvent: CrossingEvent;
  endEvent: CrossingEvent;
  length: number;
  loops: number;
  hasGap: boolean;
  hasJump: boolean;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= 2 * Math.PI;
  while (r < -Math.PI) r += 2 * Math.PI;
  return r;
}

function dist2d(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

function buildPoints(trackpoints: readonly TrackPoint[]): LoopPoint[] | null {
  const geo = trackpoints.filter(
    (tp) =>
      tp.lat !== undefined &&
      tp.lon !== undefined &&
      Number.isFinite(tp.lat) &&
      Number.isFinite(tp.lon) &&
      Number.isFinite(tp.timestampMs) &&
      tp.isPaused !== true,
  );
  if (geo.length < 40) return null;

  const lat0 = geo[0]!.lat!;
  const lon0 = geo[0]!.lon!;
  const cosLat0 = Math.cos(lat0 * DEG_TO_RAD);
  let raw = geo.map((tp) => ({
    x: (tp.lon! - lon0) * DEG_TO_RAD * EARTH_RADIUS_METERS * cosLat0,
    y: (tp.lat! - lat0) * DEG_TO_RAD * EARTH_RADIUS_METERS,
    tMs: tp.timestampMs,
  }));

  // Drop isolated multipath spikes (jump out and straight back)
  raw = raw.filter((p, i) => {
    if (i === 0 || i === raw.length - 1) return true;
    const prev = raw[i - 1]!;
    const next = raw[i + 1]!;
    const d01 = dist2d(prev.x, prev.y, p.x, p.y);
    const d12 = dist2d(p.x, p.y, next.x, next.y);
    const d02 = dist2d(prev.x, prev.y, next.x, next.y);
    return !(d01 > 25 && d12 > 25 && d02 < 12);
  });
  if (raw.length < 40) return null;

  const steps: number[] = [];
  for (let i = 1; i < raw.length; i++) {
    steps.push(dist2d(raw[i - 1]!.x, raw[i - 1]!.y, raw[i]!.x, raw[i]!.y));
  }
  const k = median(steps) > 6 ? 1 : 2;

  const pts: LoopPoint[] = [];
  let s = 0;
  for (let i = 0; i < raw.length; i++) {
    let lo = i;
    while (lo > i - k && lo > 0 && raw[lo]!.tMs - raw[lo - 1]!.tMs <= 10_000) lo--;
    let hi = i;
    while (hi < i + k && hi < raw.length - 1 && raw[hi + 1]!.tMs - raw[hi]!.tMs <= 10_000) hi++;
    let sx = 0;
    let sy = 0;
    for (let j = lo; j <= hi; j++) {
      sx += raw[j]!.x;
      sy += raw[j]!.y;
    }
    const cnt = hi - lo + 1;
    const x = sx / cnt;
    const y = sy / cnt;
    const prev = pts[i - 1];
    if (prev) s += dist2d(prev.x, prev.y, x, y);
    pts.push({
      x,
      y,
      tMs: raw[i]!.tMs,
      s,
      rawStep: i > 0 ? steps[i - 1]! : 0,
      gapSec: i > 0 ? (raw[i]!.tMs - raw[i - 1]!.tMs) / 1000 : 0,
    });
  }
  return pts;
}

/** Index of the last point with `s <= target` (clamped) */
function indexAtArc(pts: LoopPoint[], target: number): number {
  let lo = 0;
  let hi = pts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pts[mid]!.s <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function posAtArc(pts: LoopPoint[], target: number): { x: number; y: number } | null {
  if (target < 0 || target > pts[pts.length - 1]!.s) return null;
  const i = indexAtArc(pts, target);
  const a = pts[i]!;
  const b = pts[Math.min(pts.length - 1, i + 1)]!;
  const span = b.s - a.s;
  const f = span > 1e-9 ? (target - a.s) / span : 0;
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

function computeHeadings(pts: LoopPoint[]): number[] {
  const n = pts.length;
  const headings: number[] = new Array<number>(n).fill(0);
  let j1 = 0;
  let j2 = 0;
  for (let i = 0; i < n; i++) {
    while (j1 < i && pts[i]!.s - pts[j1 + 1]!.s >= 8) j1++;
    if (j2 < i) j2 = i;
    while (j2 < n - 1 && pts[j2]!.s - pts[i]!.s < 8) j2++;
    const a = pts[j1]!;
    const b = pts[j2]!;
    headings[i] = Math.atan2(b.y - a.y, b.x - a.x);
  }
  return headings;
}

interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  arc: number;
}

function resample(pts: LoopPoint[], sStart: number, sEnd: number, spacing: number): Array<{ x: number; y: number; arc: number }> {
  const out: Array<{ x: number; y: number; arc: number }> = [];
  const total = sEnd - sStart;
  const n = Math.max(2, Math.ceil(total / spacing));
  for (let i = 0; i <= n; i++) {
    const arc = Math.min(total, (i * total) / n);
    const p = posAtArc(pts, Math.min(pts[pts.length - 1]!.s, sStart + arc));
    if (p) out.push({ x: p.x, y: p.y, arc });
  }
  return out;
}

function segmentIntersection(a: Segment, b: Segment): number | null {
  const rX = a.bx - a.ax;
  const rY = a.by - a.ay;
  const sX = b.bx - b.ax;
  const sY = b.by - b.ay;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-9) return null;
  const qpx = b.ax - a.ax;
  const qpy = b.ay - a.ay;
  const t = (qpx * sY - qpy * sX) / denom;
  const u = (qpx * rY - qpy * rX) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  const cos = Math.abs(rX * sX + rY * sY) / (Math.hypot(rX, rY) * Math.hypot(sX, sY));
  return Math.acos(Math.min(1, cos)) * (180 / Math.PI);
}

function hasSelfCrossing(template: Array<{ x: number; y: number; arc: number }>, lapLength: number): boolean {
  const segs: Segment[] = [];
  for (let i = 0; i + 1 < template.length; i++) {
    segs.push({
      ax: template[i]!.x,
      ay: template[i]!.y,
      bx: template[i + 1]!.x,
      by: template[i + 1]!.y,
      arc: template[i]!.arc,
    });
  }
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 2; j < segs.length; j++) {
      const sep = Math.abs(segs[j]!.arc - segs[i]!.arc);
      if (Math.min(sep, lapLength - sep) < 20) continue;
      const angle = segmentIntersection(segs[i]!, segs[j]!);
      if (angle !== null && angle > 30) return true;
    }
  }
  return false;
}

function convexHullArea(points: Array<{ x: number; y: number }>): number {
  const sorted = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return 0;
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Array<{ x: number; y: number }> = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Array<{ x: number; y: number }> = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  return polygonArea(hull);
}

function polygonArea(poly: Array<{ x: number; y: number }>): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2;
}

/** sqrt(lambda2 / lambda1) of the point cloud covariance: ~0 for out-and-back shuttles */
function principalAxisRatio(points: Array<{ x: number; y: number }>): number {
  const n = points.length;
  if (n < 3) return 0;
  let mx = 0;
  let my = 0;
  for (const p of points) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of points) {
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
    sxy += (p.x - mx) * (p.y - my);
  }
  const tr = sxx + syy;
  const det = sxx * syy - sxy * sxy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc;
  const l2 = Math.max(0, tr / 2 - disc);
  return l1 > 0 ? Math.sqrt(l2 / l1) : 0;
}

interface AnchorCandidate {
  index: number;
  neckCrossings: number;
  curvature: number;
  /** Number of distinct later/earlier passes through this spot with the same heading */
  passes: number;
}

function rankAnchors(pts: LoopPoint[], headings: number[], fraction: number): AnchorCandidate[] {
  const total = pts[pts.length - 1]!.s;
  const sMin = 60;
  const sMax = Math.min(total - 60, Math.max(fraction * total, 150));
  if (sMax <= sMin) return [];

  // Spatial hash grid (25 m cells)
  const cell = 25;
  const grid = new Map<string, number[]>();
  const key = (cx: number, cy: number): string => `${cx},${cy}`;
  pts.forEach((p, i) => {
    const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell));
    const bucket = grid.get(k);
    if (bucket) bucket.push(i);
    else grid.set(k, [i]);
  });

  const candidates: AnchorCandidate[] = [];
  for (let target = sMin; target <= sMax; target += 6) {
    const idx = indexAtArc(pts, target);
    const p = pts[idx]!;
    const h = headings[idx]!;
    let neck = 0;
    const alignedArcs: number[] = [];
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const bucket = grid.get(key(gx, gy));
        if (!bucket) continue;
        for (const j of bucket) {
          const q = pts[j]!;
          if (Math.abs(q.s - p.s) < 60) continue;
          const dd = dist2d(p.x, p.y, q.x, q.y);
          if (dd > 25) continue;
          const diff = Math.abs(wrapAngle(headings[j]! - h)) * (180 / Math.PI);
          if (diff >= 30 && diff <= 150) neck++;
          if (diff < 30 && dd <= 12) alignedArcs.push(q.s);
        }
      }
    }
    const before = indexAtArc(pts, Math.max(0, p.s - 15));
    const afterI = indexAtArc(pts, Math.min(total, p.s + 15));
    const curvature = Math.abs(wrapAngle(headings[afterI]! - headings[before]!));
    alignedArcs.sort((a, b) => a - b);
    let passes = 0;
    let lastArc = -Infinity;
    for (const arc of alignedArcs) {
      if (arc - lastArc > 40) passes++;
      lastArc = arc;
    }
    candidates.push({ index: idx, neckCrossings: neck, curvature, passes });
  }

  candidates.sort((a, b) => {
    const an = a.neckCrossings > 0 ? 1 : 0;
    const bn = b.neckCrossings > 0 ? 1 : 0;
    if (an !== bn) return an - bn;
    if (an === 1 && a.neckCrossings !== b.neckCrossings) return a.neckCrossings - b.neckCrossings;
    const ar = a.passes >= 2 ? 0 : 1;
    const br = b.passes >= 2 ? 0 : 1;
    if (ar !== br) return ar - br;
    if (Math.abs(a.curvature - b.curvature) > 0.05) return a.curvature - b.curvature;
    return a.index - b.index;
  });

  // Keep up to 3 anchors spaced >= 100 m apart
  const picked: AnchorCandidate[] = [];
  for (const c of candidates) {
    if (picked.every((q) => Math.abs(pts[q.index]!.s - pts[c.index]!.s) >= 100)) {
      picked.push(c);
      if (picked.length >= 3) break;
    }
  }
  return picked;
}

function detectCrossings(
  pts: LoopPoint[],
  headings: number[],
  anchorIdx: number,
  minLapMeters: number,
  gateMeters: number,
  ctxTolMeters: number,
): CrossingEvent[] {
  const anchor = pts[anchorIdx]!;
  const h = headings[anchorIdx]!;
  const hx = Math.cos(h);
  const hy = Math.sin(h);
  const nx = -hy;
  const ny = hx;
  const total = pts[pts.length - 1]!.s;
  const HYST = 3;

  const refCtx = new Map<number, { x: number; y: number }>();
  for (const off of CONTEXT_OFFSETS) {
    const p = posAtArc(pts, anchor.s + off);
    if (p) refCtx.set(off, p);
  }

  const contextMatches = (arc: number): boolean => {
    const devs: number[] = [];
    for (const off of CONTEXT_OFFSETS) {
      const ref = refCtx.get(off);
      if (!ref) continue;
      const p = posAtArc(pts, arc + off);
      if (!p) continue;
      devs.push(dist2d(p.x, p.y, ref.x, ref.y));
    }
    if (devs.length < 3) return false;
    const mean = devs.reduce((a, b) => a + b, 0) / devs.length;
    return mean <= ctxTolMeters && Math.max(...devs) <= ctxTolMeters * 2;
  };

  const d: number[] = new Array<number>(pts.length);
  const l: number[] = new Array<number>(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i]!.x - anchor.x;
    const dy = pts[i]!.y - anchor.y;
    d[i] = dx * hx + dy * hy;
    l[i] = dx * nx + dy * ny;
  }

  const events: CrossingEvent[] = [];
  let armed = false;
  for (let i = 1; i < pts.length; i++) {
    if (i === anchorIdx) {
      events.push({ after: i, s: anchor.s });
      armed = false;
      continue;
    }
    if (d[i]! <= -HYST) armed = true;
    if (armed && d[i - 1]! < 0 && d[i]! >= 0) {
      armed = false;
      const span = d[i]! - d[i - 1]!;
      const f = span > 1e-9 ? -d[i - 1]! / span : 1;
      const lateral = l[i - 1]! + (l[i]! - l[i - 1]!) * f;
      if (Math.abs(lateral) > gateMeters) continue;
      const arc = pts[i - 1]!.s + (pts[i]!.s - pts[i - 1]!.s) * f;
      const last = events[events.length - 1];
      if (last && arc - last.s < minLapMeters) continue;
      if (arc > total) continue;
      if (!contextMatches(arc)) continue;
      events.push({ after: i, s: arc });
    }
  }
  // events were appended in time order except the anchor which is inserted in order as well
  events.sort((a, b) => a.s - b.s);
  // Enforce min spacing after sorting
  const spaced: CrossingEvent[] = [];
  for (const e of events) {
    const last = spaced[spaced.length - 1];
    if (!last || e.s - last.s >= minLapMeters) spaced.push(e);
  }
  return spaced;
}

function windowNearest(
  template: Array<{ x: number; y: number; arc: number }>,
  px: number,
  py: number,
  loArc: number,
  hiArc: number,
): { arc: number; dist: number } | null {
  let best: { arc: number; dist: number } | null = null;
  for (const t of template) {
    if (t.arc < loArc || t.arc > hiArc) continue;
    const dd = dist2d(px, py, t.x, t.y);
    if (!best || dd < best.dist) best = { arc: t.arc, dist: dd };
  }
  return best;
}

function templateDistance(template: Array<{ x: number; y: number }>, px: number, py: number): number {
  let best = Infinity;
  for (const t of template) {
    const dd = dist2d(px, py, t.x, t.y);
    if (dd < best) best = dd;
  }
  return best;
}

function attemptAnchor(
  pts: LoopPoint[],
  headings: number[],
  anchorIdx: number,
  rawTotalMeters: number,
  opts: Required<LoopCalibrationOptions>,
): LoopCalibrationResult | null {
  const events = detectCrossings(pts, headings, anchorIdx, opts.minLapMeters, opts.gateMeters, opts.contextMatchMeters);
  if (events.length < opts.minLaps + 1) return null;

  // 1. Per-lap health (gaps / jumps)
  const laps: LapInfo[] = [];
  for (let k = 0; k + 1 < events.length; k++) {
    const a = events[k]!;
    const b = events[k + 1]!;
    let hasGap = false;
    let hasJump = false;
    for (let i = a.after; i < b.after && i < pts.length; i++) {
      const p = pts[i]!;
      if (p.gapSec > 20) hasGap = true;
      if (p.rawStep > 25 && p.gapSec > 0 && p.rawStep / p.gapSec > 12) hasJump = true;
    }
    laps.push({ startEvent: a, endEvent: b, length: b.s - a.s, loops: 1, hasGap, hasJump });
  }

  const medAll = median(laps.map((lap) => lap.length));
  if (medAll < opts.minLapMeters || medAll > opts.maxLapMeters) return null;

  // 2. Missed-crossing merged laps (~k * median) count as k loops but are damaged
  for (const lap of laps) {
    if (lap.length > 1.7 * medAll) {
      const kk = Math.round(lap.length / medAll);
      if (kk >= 2 && Math.abs(lap.length / kk - medAll) / medAll <= 0.08) {
        lap.loops = kk;
      }
    }
  }

  const clean = laps.filter((lap) => lap.loops === 1 && !lap.hasGap && !lap.hasJump);
  if (clean.length < opts.minLaps) return null;
  const medClean = median(clean.map((lap) => lap.length));

  // 3. Preliminary template for route-consistency filtering
  const prelim = clean.reduce((best, lap) =>
    Math.abs(lap.length - medClean) < Math.abs(best.length - medClean) ? lap : best,
  );
  const prelimTemplate = resample(pts, prelim.startEvent.s, prelim.endEvent.s, 2);

  const routeOk = (lap: LapInfo): boolean => {
    let sum = 0;
    let max = 0;
    const samples = 24;
    for (let i = 0; i < samples; i++) {
      const arc = lap.startEvent.s + (lap.length * (i + 0.5)) / samples;
      const p = posAtArc(pts, arc);
      if (!p) return false;
      const dd = templateDistance(prelimTemplate, p.x, p.y);
      sum += dd;
      if (dd > max) max = dd;
    }
    return sum / samples <= 10 && max <= 28;
  };

  const lengthBand = (lap: LapInfo): boolean =>
    lap.length >= 0.94 * medClean && lap.length <= 1.1 * medClean;

  const healthy = clean.filter((lap) => lengthBand(lap) && routeOk(lap));
  if (healthy.length < opts.minLaps) return null;
  // Too many damaged / non-matching laps: the loop hypothesis is not trustworthy
  if (healthy.length / laps.length < 0.7) return null;

  const healthyLengths = healthy.map((lap) => lap.length);
  const lRef = median(healthyLengths);
  const mean = healthyLengths.reduce((a, b) => a + b, 0) / healthyLengths.length;
  const variance = healthyLengths.reduce((a, b) => a + (b - mean) ** 2, 0) / healthyLengths.length;
  const dispersion = mean > 0 ? Math.sqrt(variance) / mean : 1;
  if (dispersion > opts.maxDispersion) return null;
  if (lRef < opts.minLapMeters || lRef > opts.maxLapMeters) return null;

  // 4. Final reference template (healthy lap closest to L_ref)
  const refLap = healthy.reduce((best, lap) =>
    Math.abs(lap.length - lRef) < Math.abs(best.length - lRef) ? lap : best,
  );
  const template = resample(pts, refLap.startEvent.s, refLap.endEvent.s, 2);
  const lt = refLap.length;

  // Degenerate (out-and-back shuttle) rejection
  if (principalAxisRatio(template) < 0.06) return null;

  // 5. Topology
  const coarse = resample(pts, refLap.startEvent.s, refLap.endEvent.s, 4);
  let topology: LoopCalibrationCandidate['topology'];
  if (hasSelfCrossing(coarse, lt)) {
    topology = 'figure_eight';
  } else {
    const hull = convexHullArea(coarse);
    const area = polygonArea(coarse);
    topology = hull > 0 && area / hull >= 0.85 ? 'oval' : 'closed_loop';
  }

  // 6. Fractional start / end partial laps along the unwrapped template arc
  const firstEvent = events[0]!;
  const lastEvent = events[events.length - 1]!;

  let startArc = lt;
  let offPre = 0;
  {
    let prevArc = lt;
    let prevS = firstEvent.s;
    let off = 0;
    let earliestOn = firstEvent.after;
    for (let p = firstEvent.after - 1; p >= 0; p--) {
      const pt = pts[p]!;
      const ds = Math.max(0, prevS - pt.s);
      const hit = windowNearest(template, pt.x, pt.y, Math.max(0, prevArc - (1.8 * ds + 15)), Math.min(lt, prevArc + 6));
      if (!hit || hit.dist > 20) {
        off++;
        if (off >= 3) break;
        continue;
      }
      off = 0;
      prevArc = hit.arc;
      prevS = pt.s;
      earliestOn = p;
      startArc = hit.arc;
    }
    offPre = Math.max(0, pts[earliestOn]!.s - pts[0]!.s);
  }

  let endArc = 0;
  let offPost = 0;
  {
    let prevArc = 0;
    let prevS = lastEvent.s;
    let off = 0;
    let latestOn = lastEvent.after - 1;
    for (let p = lastEvent.after; p < pts.length; p++) {
      const pt = pts[p]!;
      const ds = Math.max(0, pt.s - prevS);
      const hit = windowNearest(template, pt.x, pt.y, Math.max(0, prevArc - 6), Math.min(lt, prevArc + (1.8 * ds + 15)));
      if (!hit || hit.dist > 20) {
        off++;
        if (off >= 3) break;
        continue;
      }
      off = 0;
      prevArc = hit.arc;
      prevS = pt.s;
      latestOn = p;
      endArc = hit.arc;
    }
    offPost = Math.max(0, pts[pts.length - 1]!.s - pts[Math.max(latestOn, 0)]!.s);
  }

  const startFrac = Math.min(1, Math.max(0, (lt - startArc) / lt));
  const endFrac = Math.min(1, Math.max(0, endArc / lt));
  // Healthy / corner-cut / gap laps count as whole reference loops; missed-crossing laps as k loops;
  // genuinely longer laps (detours) keep their measured length so non-loop segments are never discarded.
  const healthySet = new Set<LapInfo>(healthy);
  let fullLoopMeters = 0;
  for (const lap of laps) {
    if (healthySet.has(lap)) fullLoopMeters += lRef;
    else if (lap.loops > 1) fullLoopMeters += lap.loops * lRef;
    else if (lap.length > 1.1 * lRef) fullLoopMeters += lap.length;
    else fullLoopMeters += lRef;
  }
  const fullLoops = fullLoopMeters / lRef;
  const totalLoops = fullLoops + startFrac + endFrac;
  const offLoop = offPre + offPost;
  const calibrated = fullLoopMeters + (startFrac + endFrac) * lRef + offLoop;

  // Safety: the calibrated total must stay consistent with the smoothed geometric path length
  const pathTotal = pts[pts.length - 1]!.s;
  if (!(pathTotal > 0) || Math.abs(calibrated - pathTotal) / pathTotal > 0.12) return null;

  const damagedLapIndices: number[] = [];
  laps.forEach((lap, idx) => {
    if (!healthy.includes(lap)) damagedLapIndices.push(idx);
  });

  const healthyFrac = healthy.length / laps.length;
  const dispScore = 1 - Math.min(1, dispersion / opts.maxDispersion);
  const countScore = Math.min(1, Math.max(0, (healthy.length - 2) / 6));
  const confidence = Math.min(0.99, 0.3 + 0.25 * healthyFrac + 0.25 * dispScore + 0.2 * countScore);

  const detectedLoops = Math.round(totalLoops * 100) / 100;
  const reason =
    `${laps.length} laps between anchor crossings (${healthy.length} healthy, ${damagedLapIndices.length} damaged), ` +
    `L_ref=${lRef.toFixed(1)} m, ${topology}, start partial ${startFrac.toFixed(2)} + end partial ${endFrac.toFixed(2)} laps` +
    (offLoop > 1 ? `, off-loop ${offLoop.toFixed(0)} m` : '');

  return {
    detectedLoops,
    topology,
    referenceLapMeters: Math.round(lRef * 10) / 10,
    healthyLapCount: healthy.length,
    damagedLapIndices,
    rawTotalMeters: Math.round(rawTotalMeters * 100) / 100,
    calibratedTotalMeters: Math.round(calibrated * 100) / 100,
    confidence: Math.round(confidence * 100) / 100,
    reason,
    fullLapCount: laps.length,
    startPartialLoops: Math.round(startFrac * 1000) / 1000,
    endPartialLoops: Math.round(endFrac * 1000) / 1000,
    offLoopMeters: Math.round(offLoop * 10) / 10,
    lapLengthsMeters: laps.map((lap) => Math.round(lap.length * 10) / 10),
  };
}

/**
 * Detects repeated closed loops (400 m oval, park loop, figure-8) in a GPS track and returns a
 * calibrated total distance candidate, or `null` when fewer than `minLaps` consistent laps exist.
 * Never mutates the input trackpoints.
 */
export function detectAndCalibrateRepeatedLoops(
  trackpoints: readonly TrackPoint[],
  options: LoopCalibrationOptions = {},
): LoopCalibrationResult | null {
  const opts: Required<LoopCalibrationOptions> = {
    minLaps: options.minLaps ?? 3,
    minLapMeters: options.minLapMeters ?? 200,
    maxLapMeters: options.maxLapMeters ?? 30_000,
    anchorSearchFraction: options.anchorSearchFraction ?? 0.3,
    gateMeters: options.gateMeters ?? 12,
    contextMatchMeters: options.contextMatchMeters ?? 14,
    maxDispersion: options.maxDispersion ?? 0.05,
  };

  const pts = buildPoints(trackpoints);
  if (!pts) return null;
  const total = pts[pts.length - 1]!.s;
  if (total < opts.minLaps * opts.minLapMeters) return null;

  const first = trackpoints[0];
  const last = trackpoints[trackpoints.length - 1];
  const cumRaw =
    first && last && Number.isFinite(last.cumDistanceM - first.cumDistanceM)
      ? last.cumDistanceM - first.cumDistanceM
      : 0;
  const rawTotalMeters = cumRaw > 0 ? cumRaw : total;

  const headings = computeHeadings(pts);
  const anchors = rankAnchors(pts, headings, opts.anchorSearchFraction);
  for (const anchor of anchors) {
    const result = attemptAnchor(pts, headings, anchor.index, rawTotalMeters, opts);
    if (result) return result;
  }
  return null;
}
