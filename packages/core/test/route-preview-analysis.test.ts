import { describe, expect, it } from 'vitest';
import {
  CURRENT_ANALYSIS_VERSION,
  buildRoutePreview,
  computeCanonicalActivityAnalysis,
  computeTrackpointsHash,
  isValidTrackpointEntry,
  type ActivityRecord,
  type TrackPoint,
} from '../src/index';

const M_PER_DEG = (Math.PI / 180) * 6_371_000;
const LAT0 = 31.2304;
const LON0 = 121.4737;
const COS0 = Math.cos((LAT0 * Math.PI) / 180);

function toLatLon(x: number, y: number): { lat: number; lon: number } {
  return { lat: LAT0 + y / M_PER_DEG, lon: LON0 + x / (M_PER_DEG * COS0) };
}

function buildOvalTrack(pointCount: number, laps: number, eleFn?: (i: number) => number): TrackPoint[] {
  const S = 84.39;
  const R = 36.5;
  const P = 2 * S + 2 * Math.PI * R;
  const totalArc = laps * P;
  const t0 = Date.UTC(2026, 4, 1, 7, 0, 0);
  const pts: TrackPoint[] = [];
  let cum = 0;

  for (let i = 0; i < pointCount; i++) {
    const arc = (i / Math.max(1, pointCount - 1)) * totalArc;
    const u = ((arc % P) + P) % P;
    let x = 0;
    let y = 0;
    if (u < S) {
      x = u;
      y = 0;
    } else if (u < S + Math.PI * R) {
      const a = -Math.PI / 2 + (u - S) / R;
      x = S + R * Math.cos(a);
      y = R + R * Math.sin(a);
    } else if (u < 2 * S + Math.PI * R) {
      x = S - (u - S - Math.PI * R);
      y = 2 * R;
    } else {
      const a = Math.PI / 2 + (u - 2 * S - Math.PI * R) / R;
      x = R * Math.cos(a);
      y = R + R * Math.sin(a);
    }
    const { lat, lon } = toLatLon(x, y);
    if (i > 0) {
      const prev = pts[i - 1]!;
      const dy = (lat - prev.lat!) * M_PER_DEG;
      const dx = (lon - prev.lon!) * M_PER_DEG * COS0;
      cum += Math.hypot(dx, dy);
    }
    pts.push({
      seq: i,
      timestampMs: t0 + i * 1000,
      lat,
      lon,
      elevationM: eleFn ? eleFn(i) : 12,
      cumDistanceM: Math.round(cum * 100) / 100,
      hrBpm: 150 + (i % 10),
      cadenceSpm: 176,
    });
  }
  return pts;
}

function buildMarathonTrack(pointCount: number): TrackPoint[] {
  const t0 = Date.UTC(2026, 4, 2, 7, 0, 0);
  const totalMeters = 42_195;
  const pts: TrackPoint[] = [];
  for (let i = 0; i < pointCount; i++) {
    const frac = i / Math.max(1, pointCount - 1);
    const x = frac * totalMeters * 0.65;
    const y = Math.sin(frac * Math.PI * 12) * 800 + Math.cos(frac * Math.PI * 5) * 400;
    const { lat, lon } = toLatLon(x, y);
    pts.push({
      seq: i,
      timestampMs: t0 + i * 1000,
      lat,
      lon,
      elevationM: 20 + Math.sin(frac * Math.PI * 6) * 15,
      cumDistanceM: Math.round(frac * totalMeters * 100) / 100,
    });
  }
  return pts;
}

describe('buildRoutePreview', () => {
  it('handles undefined, empty, single-point, and invalid (0,0)/NaN coordinates', () => {
    expect(buildRoutePreview(undefined)).toEqual([]);
    expect(buildRoutePreview([])).toEqual([]);
    expect(
      buildRoutePreview([
        { seq: 0, timestampMs: 0, lat: LAT0, lon: LON0, cumDistanceM: 0 },
      ]),
    ).toEqual([]);
    expect(
      buildRoutePreview([
        { seq: 0, timestampMs: 0, lat: 0, lon: 0, cumDistanceM: 0 },
        { seq: 1, timestampMs: 1000, lat: Number.NaN, lon: LON0, cumDistanceM: 3 },
        { seq: 2, timestampMs: 2000, lat: LAT0, lon: Number.POSITIVE_INFINITY, cumDistanceM: 6 },
      ]),
    ).toEqual([]);
  });

  it('preserves a 2-point track rounded to 5 decimal places', () => {
    const pts: TrackPoint[] = [
      { seq: 0, timestampMs: 0, lat: 0, lon: 0, cumDistanceM: 0 },
      { seq: 1, timestampMs: 1000, lat: 31.2304123, lon: 121.4737189, cumDistanceM: 5 },
      { seq: 2, timestampMs: 2000, lat: 31.2399876, lon: 121.4812345, cumDistanceM: 1200 },
    ];
    const preview = buildRoutePreview(pts);
    expect(preview).toEqual([
      { lat: 31.23041, lon: 121.47372 },
      { lat: 31.23999, lon: 121.48123 },
    ]);
  });

  it('simplifies a 1,799-pt oval track to <= 64 pts, < 2.5 KB JSON, preserving endpoints without mutation', () => {
    const oval = buildOvalTrack(1799, 10.5);
    const snapshot = oval.map((p) => ({ ...p }));

    const preview = buildRoutePreview(oval);
    expect(preview.length).toBeGreaterThanOrEqual(2);
    expect(preview.length).toBeLessThanOrEqual(64);

    const first = oval[0]!;
    const last = oval[oval.length - 1]!;
    expect(preview[0]!.lat).toBeCloseTo(first.lat!, 5);
    expect(preview[0]!.lon).toBeCloseTo(first.lon!, 5);
    expect(preview[preview.length - 1]!.lat).toBeCloseTo(last.lat!, 5);
    expect(preview[preview.length - 1]!.lon).toBeCloseTo(last.lon!, 5);

    const jsonBytes = new TextEncoder().encode(JSON.stringify(preview)).byteLength;
    expect(jsonBytes).toBeLessThan(2500);

    // Original trackpoints array and contents must remain untouched.
    expect(oval).toEqual(snapshot);
  });

  it('simplifies a 10,800-pt marathon track in under 20 ms', () => {
    const marathon = buildMarathonTrack(10_800);
    // Warm JIT once on a tiny slice outside timing.
    buildRoutePreview(marathon.slice(0, 100));

    const start = performance.now();
    const preview = buildRoutePreview(marathon);
    const elapsedMs = performance.now() - start;

    expect(preview.length).toBeLessThanOrEqual(64);
    expect(preview[0]!.lat).toBeCloseTo(marathon[0]!.lat!, 5);
    expect(preview[preview.length - 1]!.lat).toBeCloseTo(marathon[marathon.length - 1]!.lat!, 5);
    expect(elapsedMs).toBeLessThan(20);
  });

  it('unwraps longitude across the antimeridian (179.999 -> -179.999) while preserving original coordinates', () => {
    const pts: TrackPoint[] = [];
    const n = 20;
    const t0 = Date.UTC(2026, 4, 3, 7, 0, 0);
    for (let i = 0; i < n; i++) {
      // Smoothly cross +179.999 -> -179.999 with a small genuine northern bend in the middle
      const frac = i / (n - 1);
      const rawLon = 179.999 + frac * 0.002;
      const lon = rawLon > 180 ? rawLon - 360 : rawLon;
      const lat = 10 + Math.sin(frac * Math.PI) * 0.001;
      pts.push({
        seq: i,
        timestampMs: t0 + i * 1000,
        lat,
        lon,
        cumDistanceM: i * 12,
      });
    }

    const preview = buildRoutePreview(pts, 5);
    expect(preview.length).toBeLessThanOrEqual(5);
    expect(preview.length).toBeGreaterThanOrEqual(3);
    expect(preview[0]!.lon).toBeCloseTo(179.999, 5);
    expect(preview[preview.length - 1]!.lon).toBeCloseTo(-179.999, 5);
    // The genuine latitude apex (~10.001) should be preserved (not drowned out by a 40,000 km wrap jump)
    const maxLat = Math.max(...preview.map((p) => p.lat));
    expect(maxLat).toBeCloseTo(10.001, 4);
  });
});

describe('computeTrackpointsHash & isValidTrackpointEntry', () => {
  it('validates trackpoint entries and throws TypeError on malformed entries like [null]', () => {
    expect(isValidTrackpointEntry(null)).toBe(false);
    expect(isValidTrackpointEntry(undefined)).toBe(false);
    expect(isValidTrackpointEntry([])).toBe(false);
    expect(isValidTrackpointEntry('bad')).toBe(false);
    expect(isValidTrackpointEntry(42)).toBe(false);
    expect(isValidTrackpointEntry({ seq: 0, timestampMs: 0, cumDistanceM: 0 })).toBe(true);

    expect(() => computeTrackpointsHash([null as unknown as TrackPoint])).toThrow(TypeError);
    expect(() => computeTrackpointsHash([undefined as unknown as TrackPoint])).toThrow(TypeError);
    expect(() => computeTrackpointsHash(['bad' as unknown as TrackPoint])).toThrow(TypeError);
    expect(() => computeTrackpointsHash([[] as unknown as TrackPoint])).toThrow(TypeError);
  });
});

describe('computeCanonicalActivityAnalysis', () => {
  it('sanitizes elevation, reconciles distance/splits/laps, stamps metadata, and is strictly idempotent', () => {
    const ovalPts = buildOvalTrack(1799, 10.0, (i) => (i % 120 < 60 ? 12 : 34));
    const rawTotal = ovalPts[ovalPts.length - 1]!.cumDistanceM;
    const rawSnapshot = ovalPts.map((p) => ({ ...p }));
    const authoritativeDistance = Math.round(rawTotal * 0.96);

    const input: ActivityRecord = {
      id: 'act-oval-1',
      source: 'phone_gps',
      startedAt: new Date(ovalPts[0]!.timestampMs).toISOString(),
      endedAt: new Date(ovalPts[ovalPts.length - 1]!.timestampMs).toISOString(),
      elapsedSec: 1798,
      movingSec: 1798,
      distanceMeters: authoritativeDistance,
      avgPaceSecPerKm: Math.round((1798 / authoritativeDistance) * 1000),
      elevationGainMeters: 165,
      elevationLossMeters: 160,
      laps: [
        {
          lapIndex: 0,
          label: 'Warmup',
          distanceMeters: 2000,
          elapsedSec: 900,
          movingSec: 900,
          avgPaceSecPerKm: 450,
        },
        {
          lapIndex: 1,
          label: 'Main',
          distanceMeters: rawTotal - 2000,
          elapsedSec: 898,
          movingSec: 898,
          avgPaceSecPerKm: Math.round((898 / (rawTotal - 2000)) * 1000),
        },
      ],
      trackpoints: ovalPts,
    };

    const firstPass = computeCanonicalActivityAnalysis(input);

    // Input must not be mutated.
    expect(input.trackpoints).toEqual(rawSnapshot);
    expect(input.elevationGainMeters).toBe(165);
    expect(input.analysisVersion).toBeUndefined();

    // Canonical metadata stamped.
    expect(firstPass.activity.analysisVersion).toBe(CURRENT_ANALYSIS_VERSION);
    expect(firstPass.trackpointCount).toBe(1799);
    expect(firstPass.activity.trackpointCount).toBe(1799);
    expect(firstPass.routePreview.length).toBeGreaterThanOrEqual(2);
    expect(firstPass.routePreview.length).toBeLessThanOrEqual(64);
    expect(firstPass.activity.routePreview).toEqual(firstPass.routePreview);

    // Oval track elevation sanitized flat.
    expect(firstPass.activity.elevationGainMeters).toBe(0);
    expect(firstPass.activity.elevationLossMeters).toBe(0);

    // Distance reconciled on trackpoints, km splits, and laps.
    const reconciledEnd =
      firstPass.activity.trackpoints![firstPass.activity.trackpoints!.length - 1]!.cumDistanceM;
    expect(reconciledEnd).toBeCloseTo(authoritativeDistance, 1);

    const kmSplitDist = firstPass.kmSplits.reduce((s, l) => s + l.distanceMeters, 0);
    expect(Math.abs(kmSplitDist - authoritativeDistance)).toBeLessThanOrEqual(50);

    const lapDist = firstPass.activity.laps.reduce((s, l) => s + l.distanceMeters, 0);
    expect(Math.abs(lapDist - authoritativeDistance)).toBeLessThanOrEqual(5);
    expect(firstPass.activity.laps.every((l) => (l.avgHr ?? 0) > 0)).toBe(true);

    // Strict idempotency on second pass.
    const secondPass = computeCanonicalActivityAnalysis(firstPass.activity);
    expect(secondPass.activity.elevationGainMeters).toBe(firstPass.activity.elevationGainMeters);
    expect(secondPass.activity.elevationLossMeters).toBe(firstPass.activity.elevationLossMeters);
    expect(secondPass.activity.avgGapSecPerKm).toBe(firstPass.activity.avgGapSecPerKm);
    expect(secondPass.activity.analysisVersion).toBe(CURRENT_ANALYSIS_VERSION);
    expect(secondPass.trackpointCount).toBe(firstPass.trackpointCount);
    expect(secondPass.routePreview).toEqual(firstPass.routePreview);
    expect(secondPass.kmSplits).toEqual(firstPass.kmSplits);
    expect(secondPass.activity.laps).toEqual(firstPass.activity.laps);
    expect(secondPass.activity.trackpoints).toEqual(firstPass.activity.trackpoints);
  });

  it('preserves existing summary-only routePreview and trackpointCount when trackpoints are undefined', () => {
    const preview = [
      { lat: 31.23041, lon: 121.47371 },
      { lat: 31.23512, lon: 121.47922 },
    ];
    const summary: ActivityRecord = {
      id: 'act-summary',
      source: 'phone_gps',
      startedAt: '2026-05-01T07:00:00.000Z',
      endedAt: '2026-05-01T07:30:00.000Z',
      elapsedSec: 1800,
      movingSec: 1800,
      distanceMeters: 5000,
      avgPaceSecPerKm: 360,
      elevationGainMeters: 10,
      elevationLossMeters: 10,
      laps: [
        {
          lapIndex: 0,
          label: 'Run',
          distanceMeters: 5000,
          elapsedSec: 1800,
          movingSec: 1800,
          avgPaceSecPerKm: 360,
        },
      ],
      routePreview: preview,
      trackpointCount: 1801,
    };

    const res = computeCanonicalActivityAnalysis(summary);
    expect(res.trackpointCount).toBe(1801);
    expect(res.routePreview).toEqual(preview);
    expect(res.kmSplits).toEqual([]);
    expect(res.activity.trackpoints).toBeUndefined();
    expect(res.activity.analysisVersion).toBeUndefined();

    // Explicit historical analysisVersion on summary-only activity is preserved verbatim
    const versioned = computeCanonicalActivityAnalysis({
      ...summary,
      analysisVersion: 0,
    });
    expect(versioned.activity.analysisVersion).toBe(0);
  });

  it('clears trackpointsHash, routePreview, kmSplits, and trackpointCount when loaded trackpoints is empty', () => {
    const emptyLoaded: ActivityRecord = {
      id: 'act-empty-loaded',
      source: 'phone_gps',
      startedAt: '2026-05-01T07:00:00.000Z',
      endedAt: '2026-05-01T07:00:00.000Z',
      elapsedSec: 0,
      movingSec: 0,
      distanceMeters: 0,
      avgPaceSecPerKm: 0,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
      laps: [],
      trackpoints: [],
      trackpointsHash: 'deadbeefcafebabe',
      routePreview: [{ lat: 31.23, lon: 121.47 }],
      kmSplits: [
        {
          lapIndex: 0,
          label: 'KM 1',
          distanceMeters: 1000,
          elapsedSec: 300,
          movingSec: 300,
          avgPaceSecPerKm: 300,
        },
      ],
      trackpointCount: 123,
    };

    const res = computeCanonicalActivityAnalysis(emptyLoaded);
    expect(res.activity.trackpointsHash).toBeUndefined();
    expect(res.activity.routePreview).toEqual([]);
    expect(res.routePreview).toEqual([]);
    expect(res.activity.kmSplits).toEqual([]);
    expect(res.kmSplits).toEqual([]);
    expect(res.activity.trackpointCount).toBe(0);
    expect(res.trackpointCount).toBe(0);
    expect(res.activity.analysisVersion).toBe(CURRENT_ANALYSIS_VERSION);
  });

  it('always recomputes trackpointsHash from loaded trackpoints instead of trusting stale hash', () => {
    const pts = buildOvalTrack(100, 1);
    const staleAct: ActivityRecord = {
      id: 'act-stale-hash',
      source: 'phone_gps',
      startedAt: new Date(pts[0]!.timestampMs).toISOString(),
      endedAt: new Date(pts[pts.length - 1]!.timestampMs).toISOString(),
      elapsedSec: 99,
      movingSec: 99,
      distanceMeters: pts[pts.length - 1]!.cumDistanceM,
      avgPaceSecPerKm: 250,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
      laps: [],
      trackpoints: pts,
      trackpointsHash: '0000000000000000',
    };

    const res = computeCanonicalActivityAnalysis(staleAct);
    expect(res.activity.trackpointsHash).toBeDefined();
    expect(res.activity.trackpointsHash).not.toBe('0000000000000000');
    expect(res.activity.trackpointsHash).toBe(computeTrackpointsHash(res.activity.trackpoints));
  });
});
