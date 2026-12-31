import { describe, expect, it } from 'vitest';
import { consolidateCompanionActivities, mergeIntoExistingActivity } from '../src/formats/batchImport';
import {
  buildKmSplitsFromTrackpoints,
  parseGpxActivity,
  reconcileLapsWithActivity,
  reconcileTrackpointsToDistance,
  sanitizeActivityElevation,
} from '../src/formats/gpx';
import { detectAndCalibrateRepeatedLoops } from '../src/formats/loopCalibrator';
import { FIT_EPOCH_MS, computeFitCrc, parseFitActivity, parseTcxActivity } from '../src/formats/tcxFit';
import {
  applyUnifiedPauseSlicing,
  brandFromFitManufacturer,
  buildDistanceAudit,
  detectBrandFromText,
  detectSamplingMode,
  normalizeStreamCadence,
} from '../src/formats/watchAdapter';
import { detectBestEfforts } from '../src/pr/bestEfforts';
import type { ActivityRecord, TrackPoint } from '../src/types';

const M_PER_DEG = (Math.PI / 180) * 6371000;
const LAT0 = 31.2304;
const LON0 = 121.4737;
const COS0 = Math.cos((LAT0 * Math.PI) / 180);

function toLatLon(x: number, y: number): { lat: number; lon: number } {
  return { lat: LAT0 + y / M_PER_DEG, lon: LON0 + x / (M_PER_DEG * COS0) };
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(Math.max(1e-12, r()))) * Math.cos(2 * Math.PI * r());
}

type PathFn = (arc: number) => { x: number; y: number };

function ovalPath(): { path: PathFn; length: number } {
  const S = 84.39;
  const R = 36.5;
  const P = 2 * S + 2 * Math.PI * R;
  const path: PathFn = (arc) => {
    const u = ((arc % P) + P) % P;
    if (u < S) return { x: u, y: 0 };
    const u1 = u - S;
    const semi = Math.PI * R;
    if (u1 < semi) {
      const a = -Math.PI / 2 + u1 / R;
      return { x: S + R * Math.cos(a), y: R + R * Math.sin(a) };
    }
    const u2 = u1 - semi;
    if (u2 < S) return { x: S - u2, y: 2 * R };
    const u3 = u2 - S;
    const a = Math.PI / 2 + u3 / R;
    return { x: R * Math.cos(a), y: R + R * Math.sin(a) };
  };
  return { path, length: P };
}

/** Gerono lemniscate (figure-8 with a 90 degree crossing neck) parameterized by arc length */
function figureEightPath(a: number): { path: PathFn; length: number } {
  const N = 20000;
  const xs: number[] = [];
  const ys: number[] = [];
  const cum: number[] = [0];
  for (let i = 0; i <= N; i++) {
    const t = (2 * Math.PI * i) / N;
    xs.push(a * Math.sin(t));
    ys.push(a * Math.sin(t) * Math.cos(t));
    if (i > 0) cum.push(cum[i - 1]! + Math.hypot(xs[i]! - xs[i - 1]!, ys[i]! - ys[i - 1]!));
  }
  const L = cum[N]!;
  const path: PathFn = (arc) => {
    const u = ((arc % L) + L) % L;
    let lo = 0;
    let hi = N;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid]! <= u) lo = mid;
      else hi = mid - 1;
    }
    const i = Math.min(N - 1, lo);
    const f = (u - cum[i]!) / Math.max(1e-9, cum[i + 1]! - cum[i]!);
    return { x: xs[i]! + (xs[i + 1]! - xs[i]!) * f, y: ys[i]! + (ys[i + 1]! - ys[i]!) * f };
  };
  return { path, length: L };
}

function buildLoopTrack(opts: {
  pathAt: (arc: number, lapIndex: number) => { x: number; y: number };
  lapLength: number;
  startArc: number;
  totalArc: number;
  speed?: number;
  noise?: number;
  seed?: number;
  t0?: number;
}): TrackPoint[] {
  const speed = opts.speed ?? 3.5;
  const noise = opts.noise ?? 1.5;
  const r = rng(opts.seed ?? 7);
  const t0 = opts.t0 ?? Date.UTC(2026, 0, 10, 7, 0, 0);
  const n = Math.floor(opts.totalArc / speed);
  const tps: TrackPoint[] = [];
  let cum = 0;
  for (let k = 0; k <= n; k++) {
    const arc = opts.startArc + k * speed;
    const lapIndex = Math.floor((arc - opts.startArc) / opts.lapLength);
    const p = opts.pathAt(arc, lapIndex);
    const { lat, lon } = toLatLon(p.x + gauss(r) * noise, p.y + gauss(r) * noise);
    const prev = tps[tps.length - 1];
    if (prev) {
      const dy = (lat - prev.lat!) * M_PER_DEG;
      const dx = (lon - prev.lon!) * M_PER_DEG * COS0;
      cum += Math.hypot(dx, dy);
    }
    tps.push({ seq: k, timestampMs: t0 + k * 1000, lat, lon, cumDistanceM: Math.round(cum * 100) / 100 });
  }
  return tps;
}

describe('loopCalibrator: repeated loops', () => {
  it('calibrates a 400 m oval with partial start/end laps (~10.19 loops)', () => {
    const { path, length } = ovalPath();
    const tps = buildLoopTrack({
      pathAt: (arc) => path(arc),
      lapLength: length,
      startArc: 0.31 * length,
      totalArc: 10.19 * length,
    });
    const res = detectAndCalibrateRepeatedLoops(tps);
    expect(res).not.toBeNull();
    expect(res!.topology).toBe('oval');
    expect(res!.referenceLapMeters).toBeGreaterThan(length * 0.97);
    expect(res!.referenceLapMeters).toBeLessThan(length * 1.03);
    expect(res!.detectedLoops).toBeGreaterThan(10.0);
    expect(res!.detectedLoops).toBeLessThan(10.4);
    expect(Math.abs(res!.calibratedTotalMeters - 10.19 * length) / (10.19 * length)).toBeLessThan(0.02);
    expect(res!.calibratedTotalMeters).toBeLessThan(res!.rawTotalMeters);
    expect(res!.confidence).toBeGreaterThan(0.6);
  });

  it('classifies a figure-8 and flags a corner-cut damaged lap while keeping L_ref', () => {
    const fig = figureEightPath(95);
    const cut = 6;
    const tps = buildLoopTrack({
      pathAt: (arc, lap) => {
        const p = fig.path(arc);
        return lap === cut ? { x: p.x * 0.8, y: p.y * 0.7 } : p;
      },
      lapLength: fig.length,
      startArc: 0.2 * fig.length,
      totalArc: 10.19 * fig.length,
      noise: 1.2,
    });
    const res = detectAndCalibrateRepeatedLoops(tps);
    expect(res).not.toBeNull();
    expect(res!.topology).toBe('figure_eight');
    expect(res!.referenceLapMeters).toBeGreaterThan(fig.length * 0.97);
    expect(res!.referenceLapMeters).toBeLessThan(fig.length * 1.03);
    expect(res!.damagedLapIndices.length).toBeGreaterThanOrEqual(1);
    expect(res!.healthyLapCount).toBeGreaterThanOrEqual(7);
    expect(Math.abs(res!.detectedLoops - 10.19)).toBeLessThan(0.3);
    expect(Math.abs(res!.calibratedTotalMeters - 10.19 * fig.length) / (10.19 * fig.length)).toBeLessThan(0.03);
  });

  it('returns null for out-and-back, point-to-point and repeated shuttle runs', () => {
    // point-to-point 6 km straight line
    const p2p = buildLoopTrack({ pathAt: (arc) => ({ x: arc, y: 0 }), lapLength: 6000, startArc: 0, totalArc: 6000 });
    expect(detectAndCalibrateRepeatedLoops(p2p)).toBeNull();
    // single out-and-back 3 km each way
    const oab = buildLoopTrack({
      pathAt: (arc) => ({ x: arc <= 3000 ? arc : 6000 - arc, y: 0 }),
      lapLength: 6000,
      startArc: 0,
      totalArc: 6000,
    });
    expect(detectAndCalibrateRepeatedLoops(oab)).toBeNull();
    // 4 x 500 m shuttle (degenerate zero-area loop)
    const shuttle = buildLoopTrack({
      pathAt: (arc) => {
        const u = arc % 1000;
        return { x: u <= 500 ? u : 1000 - u, y: 0 };
      },
      lapLength: 1000,
      startArc: 0,
      totalArc: 4000,
    });
    expect(detectAndCalibrateRepeatedLoops(shuttle)).toBeNull();
  });

  it('adds off-loop approach / cool-down meters verbatim', () => {
    const { path, length } = ovalPath();
    const approach = 600;
    const tail = 400;
    const tps = buildLoopTrack({
      pathAt: (arc) => {
        if (arc < approach) return { x: -approach + arc, y: 0 };
        if (arc < approach + 8 * length) return path(arc - approach);
        const k = arc - approach - 8 * length;
        return { x: k * 0.7, y: -k * 0.7 };
      },
      lapLength: length,
      startArc: 0,
      totalArc: approach + 8 * length + tail,
    });
    const res = detectAndCalibrateRepeatedLoops(tps);
    expect(res).not.toBeNull();
    expect(res!.offLoopMeters).toBeGreaterThan(800);
    const truth = approach + 8 * length + tail;
    expect(Math.abs(res!.calibratedTotalMeters - truth) / truth).toBeLessThan(0.03);

  });
  it('attaches the loop candidate to distanceAudit but only applies it when opted in', () => {
    const { path, length } = ovalPath();
    const tps = buildLoopTrack({
      pathAt: (arc) => path(arc),
      lapLength: length,
      startArc: 0,
      totalArc: 8.4 * length,
    });
    const audit = buildDistanceAudit({
      rawTrackMeters: tps[tps.length - 1]!.cumDistanceM,
      reconstructedMeters: tps[tps.length - 1]!.cumDistanceM,
      trackpoints: tps,
    });
    expect(audit.loopCandidate).toBeDefined();
    expect(audit.selectedSource).not.toBe('loop_calibrated');
    const applied = buildDistanceAudit({
      rawTrackMeters: tps[tps.length - 1]!.cumDistanceM,
      reconstructedMeters: tps[tps.length - 1]!.cumDistanceM,
      trackpoints: tps,
      autoApplyLoopCalibration: true,
    });
    expect(applied.selectedSource).toBe('loop_calibrated');
    expect(Math.abs(applied.selectedDistanceMeters - 8.4 * length) / (8.4 * length)).toBeLessThan(0.02);
  });
});

describe('watchAdapter: brand, sampling, cadence', () => {
  it('maps verified FIT manufacturer ids and never maps 255 to Apple/Xiaomi', () => {
    expect(brandFromFitManufacturer(1)).toBe('garmin');
    expect(brandFromFitManufacturer(23)).toBe('suunto');
    expect(brandFromFitManufacturer(95)).toBe('stryd');
    expect(brandFromFitManufacturer(123)).toBe('polar');
    expect(brandFromFitManufacturer(129)).toBe('coros');
    expect(brandFromFitManufacturer(294)).toBe('coros');
    expect(brandFromFitManufacturer(339)).toBe('xiaomi_zepp');
    expect(brandFromFitManufacturer(348)).toBe('huawei');
    expect(brandFromFitManufacturer(255)).toBe('unknown');
    expect(detectBrandFromText('WorkOutDoors')).toBe('apple');
    expect(detectBrandFromText('com.apple.health')).toBe('apple');
    expect(detectBrandFromText('Mi Fitness')).toBe('xiaomi_zepp');
    expect(detectBrandFromText('Zepp')).toBe('xiaomi_zepp');
    expect(detectBrandFromText('HUAWEI Health')).toBe('huawei');
    expect(detectBrandFromText('Forerunner 965')).toBe('garmin');
    expect(detectBrandFromText('COROS PACE 3')).toBe('coros');
    expect(detectBrandFromText('Suunto 9')).toBe('suunto');
    expect(detectBrandFromText('Polar Vantage V2')).toBe('polar');
    expect(detectBrandFromText('StravaGPX')).toBe('unknown');
  });

  it('infers cadence units once per stream and never doubles a walk', () => {
    const run = (raw: number, speed: number, fmt: 'gpx' | 'fit', brand: 'garmin' | 'unknown' = 'unknown') =>
      normalizeStreamCadence({
        samples: Array.from({ length: 50 }, (_, i) => ({ rawCadence: raw + (i % 3), speedMps: speed })),
        sourceFormat: fmt,
        brand,
      });
    expect(run(88, 3.5, 'gpx').inferred).toBe('half_rpm_doubled');
    expect(run(176, 3.5, 'gpx').inferred).toBe('full_spm');
    expect(run(100, 1.3, 'gpx').cadenceSpm[0]).toBe(100);
    expect(run(100, 1.3, 'fit', 'garmin').cadenceSpm[0]).toBe(100);
    expect(run(82, 1.4, 'fit', 'garmin').inferred).toBe('half_rpm_doubled');
    // never oscillates: one stray high sample does not flip the stream
    const mixed = normalizeStreamCadence({
      samples: [...Array.from({ length: 30 }, () => ({ rawCadence: 86, speedMps: 3.4 })), { rawCadence: 170, speedMps: 3.4 }],
      sourceFormat: 'gpx',
      brand: 'unknown',
    });
    expect(mixed.cadenceSpm[0]).toBe(172);
    expect(mixed.cadenceSpm[30]).toBe(340);
  });

  it('classifies 1hz vs smart recording sampling', () => {
    const t0 = 1_700_000_000_000;
    const hz = Array.from({ length: 40 }, (_, i) => ({ timestampMs: t0 + i * 1000 }));
    expect(detectSamplingMode(hz)).toBe('1hz');
    let t = t0;
    const smart = Array.from({ length: 60 }, (_, i) => {
      t += [1, 3, 6, 2, 4, 1, 5][i % 7]! * 1000;
      return { timestampMs: t };
    });
    expect(detectSamplingMode(smart)).toBe('smart_recording');
  });
});

function tcxFromPoints(
  creator: string,
  points: Array<{ t: number; x: number; y: number; dist: number; cad?: number; hr?: number }>,
  lapDistance: number,
  lapSeconds: number,
): string {
  const tp = points
    .map((p) => {
      const { lat, lon } = toLatLon(p.x, p.y);
      return `<Trackpoint><Time>${new Date(p.t).toISOString()}</Time><Position><LatitudeDegrees>${lat}</LatitudeDegrees><LongitudeDegrees>${lon}</LongitudeDegrees></Position><AltitudeMeters>10</AltitudeMeters><DistanceMeters>${p.dist}</DistanceMeters>${p.hr ? `<HeartRateBpm><Value>${p.hr}</Value></HeartRateBpm>` : ''}${p.cad ? `<Extensions><ns3:TPX><ns3:RunCadence>${p.cad}</ns3:RunCadence></ns3:TPX></Extensions>` : ''}</Trackpoint>`;
    })
    .join('');
  return `<?xml version="1.0"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Running"><Id>${new Date(points[0]!.t).toISOString()}</Id><Lap StartTime="${new Date(points[0]!.t).toISOString()}"><TotalTimeSeconds>${lapSeconds}</TotalTimeSeconds><DistanceMeters>${lapDistance}</DistanceMeters><Track>${tp}</Track></Lap><Creator xsi:type="Device_t"><Name>${creator}</Name></Creator></Activity></Activities></TrainingCenterDatabase>`;
}

describe('TCX: implicit stops, multipath spikes, authoritative distance', () => {
  it('detects a 156 s water stop inside one lap and keeps 0 <= moving <= elapsed', () => {
    const t0 = Date.UTC(2026, 1, 1, 7, 0, 0);
    const pts: Array<{ t: number; x: number; y: number; dist: number; cad: number; hr: number }> = [];
    let x = 0;
    for (let s = 0; s <= 1200; s += 2) {
      const stopping = s > 600 && s <= 756;
      if (!stopping) x += 3.2 * 2;
      if (stopping && s % 2 === 0 && s !== 756) {
        pts.push({ t: t0 + s * 1000, x, y: 0, dist: Math.round(x), cad: 87, hr: 150 });
        continue;
      }
      pts.push({ t: t0 + s * 1000, x, y: 0, dist: Math.round(x), cad: 87, hr: 150 });
    }
    const total = pts[pts.length - 1]!.dist;
    const act = parseTcxActivity(tcxFromPoints('Forerunner 945', pts, total, 1200));
    expect(act.deviceMeta?.brand).toBe('garmin');
    expect(act.deviceMeta?.cadenceUnitInferred).toBe('half_rpm_doubled');
    expect(act.avgCadenceSpm).toBe(174);
    expect(act.elapsedSec).toBe(1200);
    expect(act.movingSec).toBeLessThanOrEqual(act.elapsedSec);
    expect(act.movingSec).toBeGreaterThan(1200 - 156 - 8);
    expect(act.movingSec).toBeLessThan(1200 - 156 + 8);
    expect(act.distanceAudit?.implicitPauseCount).toBe(1);
    expect(act.distanceAudit?.implicitPauseSec).toBeGreaterThanOrEqual(145);
    for (const lap of act.laps) {
      expect(lap.movingSec).toBeGreaterThanOrEqual(0);
      expect(lap.movingSec).toBeLessThanOrEqual(lap.elapsedSec);
    }
    expect(act.distanceAudit?.selectedSource).toBe('watch_authoritative');
  });

  it('keeps the watch distance over a multipath-inflated track and never fabricates fast 1K efforts', () => {
    const t0 = Date.UTC(2026, 1, 2, 7, 0, 0);
    const pts: Array<{ t: number; x: number; y: number; dist: number }> = [];
    const r = rng(42);
    let x = 0;
    let dist = 0;
    for (let s = 0; s <= 2400; s++) {
      x += 3.3; // 3.3 m/s, 5:03/km
      let px = x + gauss(r) * 2;
      // sporadic 45 m multipath teleports that revert on the next fix
      if (s % 211 === 100) px += 45;
      const prev = pts[pts.length - 1];
      if (prev) dist += Math.hypot(px - prev.x, 0);
      pts.push({ t: t0 + s * 1000, x: px, y: 0, dist: Math.round(dist * 100) / 100 });
    }
    const watchTotal = 7700;
    const act = parseTcxActivity(tcxFromPoints('COROS PACE 3', pts, watchTotal, 2400));
    expect(act.deviceMeta?.brand).toBe('coros');
    expect(act.distanceMeters).toBe(watchTotal);
    expect(act.distanceAudit?.selectedSource).toBe('watch_authoritative');
    expect(act.distanceAudit!.rawTrackMeters!).toBeGreaterThan(watchTotal);
    const efforts = detectBestEfforts(act.trackpoints ?? []);
    for (const e of efforts) {
      // fastest possible real pace is ~3.3 m/s; allow 6% margin
      expect(e.durationSec).toBeGreaterThan((e.distanceMeters / 3.3) * 0.94);
    }
  });

  it('uses Haversine-reconstructed distance when no watch summary exists (Apple GPX) and flags pre-run drift', () => {
    const t0 = Date.UTC(2026, 1, 3, 7, 0, 0);
    const rows: string[] = [];
    const r = rng(3);
    let x = 0;
    for (let s = 0; s <= 600; s++) {
      if (s > 40) x += 3.0;
      const jitter = s <= 40 ? gauss(r) * 0.6 : gauss(r) * 0.8;
      const { lat, lon } = toLatLon(x + jitter, gauss(r) * 0.6);
      rows.push(`<trkpt lat="${lat}" lon="${lon}"><ele>5</ele><time>${new Date(t0 + s * 1000).toISOString()}</time></trkpt>`);
    }
    const gpx = `<?xml version="1.0"?><gpx version="1.1" creator="WorkOutDoors" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Run</name><trkseg>${rows.join('')}</trkseg></trk></gpx>`;
    const act = parseGpxActivity(gpx);
    expect(act.deviceMeta?.brand).toBe('apple');
    expect(act.distanceAudit?.trimmedPreRunPoints).toBeGreaterThanOrEqual(30);
    expect(act.distanceAudit?.selectedSource === 'rts_reconstructed' || act.distanceAudit?.selectedSource === 'raw_track').toBe(true);
    expect(act.movingSec).toBeLessThan(act.elapsedSec);
    expect(act.movingSec).toBeGreaterThanOrEqual(540);
    expect(act.trackpoints!.filter((tp) => tp.isPaused).length).toBeGreaterThanOrEqual(30);
  });
});

describe('GPX: trkseg gaps, splits interpolation', () => {
  it('turns inter-<trkseg> gaps into half-open pauses', () => {
    const t0 = Date.UTC(2026, 1, 4, 7, 0, 0);
    const seg = (startS: number, endS: number, x0: number): string => {
      const rows: string[] = [];
      for (let s = startS; s <= endS; s += 2) {
        const { lat, lon } = toLatLon(x0 + (s - startS) * 3, 0);
        rows.push(`<trkpt lat="${lat}" lon="${lon}"><time>${new Date(t0 + s * 1000).toISOString()}</time></trkpt>`);
      }
      return `<trkseg>${rows.join('')}</trkseg>`;
    };
    const gpx = `<gpx version="1.1" creator="Polar Flow"><trk>${seg(0, 300, 0)}${seg(400, 700, 900)}</trk></gpx>`;
    const act = parseGpxActivity(gpx);
    expect(act.deviceMeta?.brand).toBe('polar');
    expect(act.elapsedSec).toBe(700);
    expect(act.movingSec).toBeLessThanOrEqual(act.elapsedSec - 95);
    expect(act.movingSec).toBeGreaterThanOrEqual(590);
  });

  it('interpolates km split boundaries on sparse points and keeps moving <= elapsed', () => {
    const t0 = 1_700_000_000_000;
    const tps: TrackPoint[] = [
      { seq: 0, timestampMs: t0, cumDistanceM: 0 },
      { seq: 1, timestampMs: t0 + 6000, cumDistanceM: 25 },
      { seq: 2, timestampMs: t0 + 606_000, cumDistanceM: 2500 }, // single sparse segment crosses 2 boundaries
      { seq: 3, timestampMs: t0 + 806_000, cumDistanceM: 3100 },
    ];
    const laps = buildKmSplitsFromTrackpoints(tps);
    expect(laps).toHaveLength(4);
    expect(laps[0]!.distanceMeters).toBe(1000);
    expect(laps[1]!.distanceMeters).toBe(1000);
    expect(laps[2]!.distanceMeters).toBe(1000);
    expect(laps[0]!.elapsedSec + laps[1]!.elapsedSec + laps[2]!.elapsedSec + laps[3]!.elapsedSec).toBeGreaterThanOrEqual(805);
    for (const l of laps) {
      expect(l.movingSec).toBeGreaterThanOrEqual(0);
      expect(l.movingSec).toBeLessThanOrEqual(l.elapsedSec);
    }
  });
  it('applies loop calibration through parseGpxActivity only when autoApplyLoopCalibration is true', () => {
    const { path, length } = ovalPath();
    const tps = buildLoopTrack({ pathAt: (arc) => path(arc), lapLength: length, startArc: 0, totalArc: 7.6 * length, noise: 2.5 });
    const rows = tps
      .map((p) => `<trkpt lat="${p.lat}" lon="${p.lon}"><time>${new Date(p.timestampMs).toISOString()}</time></trkpt>`)
      .join('');
    const gpx = `<gpx version="1.1" creator="Zepp"><trk><trkseg>${rows}</trkseg></trk></gpx>`;
    const plain = parseGpxActivity(gpx);
    expect(plain.deviceMeta?.brand).toBe('xiaomi_zepp');
    expect(plain.distanceAudit?.loopCandidate).toBeDefined();
    expect(plain.distanceAudit?.selectedSource).not.toBe('loop_calibrated');
    const applied = parseGpxActivity(gpx, { autoApplyLoopCalibration: true });
    expect(applied.distanceAudit?.selectedSource).toBe('loop_calibrated');
    expect(Math.abs(applied.distanceMeters - 7.6 * length) / (7.6 * length)).toBeLessThan(0.03);
    expect(applied.trackpoints![applied.trackpoints!.length - 1]!.cumDistanceM).toBeCloseTo(applied.distanceMeters, 1);
    // timestamps are never warped
    expect(applied.trackpoints!.map((tp) => tp.timestampMs)).toEqual(tps.map((tp) => tp.timestampMs));
  });
});

describe('applyUnifiedPauseSlicing', () => {
  it('honors explicit half-open intervals', () => {
    const t0 = 1_700_000_000_000;
    const tps: TrackPoint[] = [];
    let dist = 0;
    for (let s = 0; s <= 100; s += 5) {
      if (s <= 50 || s > 70) dist += 15;
      tps.push({ seq: tps.length, timestampMs: t0 + s * 1000, lat: dist / M_PER_DEG, lon: 0, cumDistanceM: dist });
    }
    const res = applyUnifiedPauseSlicing(tps, { explicitPauseIntervals: [{ startMs: t0 + 50_000, endMs: t0 + 70_000 }] });
    expect(res.elapsedSec).toBe(100);
    expect(res.pausedSec).toBe(20);
    expect(res.movingSec).toBeLessThanOrEqual(80);
  });
});

// ---------------------------------------------------------------------------
// FIT
// ---------------------------------------------------------------------------
function buildFit(opts: {
  startUnixMs: number;
  manufacturer: number;
  deviceManufacturers?: number[];
  events?: Array<{ offsetSec: number; event: number; type: number }>;
  records: Array<{ offsetSec: number; x: number; dist: number; cad: number; fracCad?: number; speedMps?: number }>;
  sessionDistanceM?: number;
  sessionElapsedSec?: number;
  sessionTimerSec?: number;
}): Uint8Array {
  const b: number[] = [];
  const u8 = (v: number) => b.push(v & 0xff);
  const u16 = (v: number) => b.push(v & 0xff, (v >> 8) & 0xff);
  const u32 = (v: number) => b.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  const startFit = Math.round((opts.startUnixMs - FIT_EPOCH_MS) / 1000);
  const semis = (deg: number) => Math.round((deg * 2147483648) / 180);

  // file_id (local 0): manufacturer(1,u16) product(2,u16)
  u8(0x40); u8(0); u8(0); u16(0); u8(2);
  u8(1); u8(2); u8(0x84);
  u8(2); u8(2); u8(0x84);
  u8(0); u16(opts.manufacturer); u16(1234);

  // device_info (local 1): device_index(0,u8) manufacturer(2,u16)
  u8(0x41); u8(0); u8(0); u16(23); u8(2);
  u8(0); u8(1); u8(0x02);
  u8(2); u8(2); u8(0x84);
  (opts.deviceManufacturers ?? []).forEach((m, i) => {
    u8(1); u8(i); u16(m);
  });

  // event (local 2): timestamp(253,u32) event(0,enum) event_type(1,enum)
  u8(0x42); u8(0); u8(0); u16(21); u8(3);
  u8(253); u8(4); u8(0x86);
  u8(0); u8(1); u8(0x00);
  u8(1); u8(1); u8(0x00);
  for (const ev of opts.events ?? []) {
    u8(2); u32(startFit + ev.offsetSec); u8(ev.event); u8(ev.type);
  }

  // record (local 3): ts, lat, lon, distance(5,u32 /100), cadence(4,u8), speed(6,u16 /1000), fractional_cadence(53,u8 /128), hr(3)
  u8(0x43); u8(0); u8(0); u16(20); u8(8);
  u8(253); u8(4); u8(0x86);
  u8(0); u8(4); u8(0x85);
  u8(1); u8(4); u8(0x85);
  u8(5); u8(4); u8(0x86);
  u8(4); u8(1); u8(0x02);
  u8(6); u8(2); u8(0x84);
  u8(53); u8(1); u8(0x02);
  u8(3); u8(1); u8(0x02);
  for (const r of opts.records) {
    const { lat, lon } = toLatLon(r.x, 0);
    u8(3);
    u32(startFit + r.offsetSec);
    u32(semis(lat) >>> 0);
    u32(semis(lon) >>> 0);
    u32(Math.round(r.dist * 100));
    u8(r.cad);
    u16(Math.round((r.speedMps ?? 0) * 1000));
    u8(Math.round((r.fracCad ?? 0) * 128));
    u8(150);
  }

  if (opts.sessionDistanceM !== undefined) {
    // session (local 4): ts, total_elapsed(7,u32 ms), total_timer(8,u32 ms), total_distance(9,u32 cm)
    u8(0x44); u8(0); u8(0); u16(18); u8(4);
    u8(253); u8(4); u8(0x86);
    u8(7); u8(4); u8(0x86);
    u8(8); u8(4); u8(0x86);
    u8(9); u8(4); u8(0x86);
    u8(4);
    u32(startFit + (opts.sessionElapsedSec ?? 0));
    u32((opts.sessionElapsedSec ?? 0) * 1000);
    u32((opts.sessionTimerSec ?? opts.sessionElapsedSec ?? 0) * 1000);
    u32(Math.round(opts.sessionDistanceM * 100));
  }

  const dataSize = b.length;
  const header = [14, 0x20, 0x6c, 0x08, dataSize & 0xff, (dataSize >> 8) & 0xff, (dataSize >> 16) & 0xff, (dataSize >>> 24) & 0xff, 0x2e, 0x46, 0x49, 0x54];
  const hdrBytes = new Uint8Array(header);
  const hcrc = computeFitCrc(hdrBytes, 0, 12);
  const out = new Uint8Array(14 + dataSize + 2);
  out.set(hdrBytes, 0);
  out[12] = hcrc & 0xff;
  out[13] = (hcrc >> 8) & 0xff;
  out.set(b, 14);
  const fcrc = computeFitCrc(out, 0, 14 + dataSize);
  out[14 + dataSize] = fcrc & 0xff;
  out[15 + dataSize] = (fcrc >> 8) & 0xff;
  return out;
}

describe('FIT: file_id / device_info / event decoding', () => {
  it('decodes brand, Stryd accessory, timer stops, fractional cadence and stream cadence', () => {
    const t0 = Date.UTC(2026, 1, 5, 7, 0, 0);
    const records: Array<{ offsetSec: number; x: number; dist: number; cad: number; fracCad: number; speedMps: number }> = [];
    let x = 0;
    for (let s = 0; s <= 600; s++) {
      if (s <= 300 || s >= 360) x += 3;
      records.push({ offsetSec: s, x, dist: x, cad: 86, fracCad: 0.5, speedMps: s <= 300 || s >= 360 ? 3 : 0 });
    }
    const fit = buildFit({
      startUnixMs: t0,
      manufacturer: 95,
      deviceManufacturers: [1, 95],
      events: [
        { offsetSec: 0, event: 0, type: 0 },
        { offsetSec: 300, event: 0, type: 4 },
        { offsetSec: 360, event: 0, type: 0 },
        { offsetSec: 600, event: 0, type: 4 },
      ],
      records,
      sessionDistanceM: x,
      sessionElapsedSec: 600,
      sessionTimerSec: 540,
    });
    const act = parseFitActivity(fit);
    expect(act.deviceMeta?.brand).toBe('garmin');
    expect(act.deviceMeta?.hasStrydAccessory).toBe(true);
    expect(act.deviceMeta?.manufacturerId).toBe(1);
    expect(act.deviceMeta?.cadenceUnitInferred).toBe('half_rpm_doubled');
    expect(act.trackpoints![10]!.cadenceSpm).toBe(173); // (86 + 0.5) * 2
    expect(act.elapsedSec).toBe(600);
    expect(act.movingSec).toBe(540);
    expect(act.distanceAudit?.selectedSource).toBe('watch_authoritative');
    expect(act.movingSec).toBeLessThanOrEqual(act.elapsedSec);

    // Without session timer: pause engine derives moving time from the timer stop interval
    const noSession = parseFitActivity(
      buildFit({
        startUnixMs: t0,
        manufacturer: 129,
        events: [
          { offsetSec: 300, event: 0, type: 1 },
          { offsetSec: 360, event: 0, type: 0 },
        ],
        records,
      }),
    );
    expect(noSession.deviceMeta?.brand).toBe('coros');
    expect(noSession.movingSec).toBeGreaterThanOrEqual(535);
    expect(noSession.movingSec).toBeLessThanOrEqual(541);
  });

  it('does not map development manufacturer 255 to Apple/Xiaomi', () => {
    const t0 = Date.UTC(2026, 1, 6, 7, 0, 0);
    const act = parseFitActivity(
      buildFit({
        startUnixMs: t0,
        manufacturer: 255,
        records: Array.from({ length: 30 }, (_, s) => ({ offsetSec: s, x: s * 3, dist: s * 3, cad: 170, speedMps: 3 })),
      }),
    );
    expect(act.deviceMeta?.brand).toBe('unknown');
    expect(act.deviceMeta?.cadenceUnitInferred).toBe('full_spm');
    expect(act.trackpoints![5]!.cadenceSpm).toBe(170);
  });
});

describe('batchImport: provenance preserved through companion fusion', () => {
  it('keeps deviceMeta and distanceAudit when fusing a watch TCX into a GPX track', () => {
    const t0 = Date.UTC(2026, 1, 7, 7, 0, 0);
    const rows: Array<{ t: number; x: number; y: number; dist: number; cad: number }> = [];
    for (let s = 0; s <= 300; s++) rows.push({ t: t0 + s * 1000, x: s * 3.3, y: 0, dist: s * 3.3, cad: 88 });
    const tcx = parseTcxActivity(tcxFromPoints('Forerunner 255', rows, 1000, 300));
    const gpxRows = rows
      .map((p) => {
        const { lat, lon } = toLatLon(p.x, p.y);
        return `<trkpt lat="${lat}" lon="${lon}"><time>${new Date(p.t).toISOString()}</time></trkpt>`;
      })
      .join('');
    const gpx = parseGpxActivity(`<gpx version="1.1" creator="WorkOutDoors"><trk><trkseg>${gpxRows}</trkseg></trk></gpx>`);
    const res = consolidateCompanionActivities([gpx, tcx]);
    expect(res.mergedCompanionCount).toBe(1);
    const fused = res.activities[0]!;
    expect(fused.deviceMeta).toBeDefined();
    expect(fused.distanceAudit).toBeDefined();
    expect(fused.distanceAudit!.selectedDistanceMeters).toBeCloseTo(fused.distanceMeters, 0);

    const base: ActivityRecord = { ...gpx, id: 'existing' };
    const { merged } = mergeIntoExistingActivity(base, tcx);
    expect(merged.deviceMeta?.brand).not.toBeUndefined();
    expect(merged.distanceAudit?.selectedDistanceMeters).toBeCloseTo(merged.distanceMeters, 0);
  });
});

describe('RTS integration in the watch import pipeline', () => {
  it('uses RTS-reconstructed curve distance for Smart Recording GPX (no chord clipping) and keeps timestamps', () => {
    const { path, length } = ovalPath();
    const dts = [1, 3, 6, 2, 4, 1, 5];
    const r = rng(11);
    const rows: string[] = [];
    let t = 0;
    let arc = 0;
    let i = 0;
    const t0 = Date.UTC(2026, 2, 1, 7, 0, 0);
    while (arc < 5 * length) {
      const dt = dts[i % dts.length]!;
      t += dt;
      arc += 4.2 * dt;
      const p = path(arc);
      const { lat, lon } = toLatLon(p.x + gauss(r) * 1.2, p.y + gauss(r) * 1.2);
      rows.push(`<trkpt lat="${lat}" lon="${lon}"><time>${new Date(t0 + t * 1000).toISOString()}</time></trkpt>`);
      i++;
    }
    const truth = arc - 4.2 * dts[(i - 1) % dts.length]!; // arc at first sample is already one step in
    const act = parseGpxActivity(`<gpx version="1.1" creator="Garmin Forerunner 255"><trk><trkseg>${rows.join('')}</trkseg></trk></gpx>`);
    expect(act.deviceMeta?.samplingMode).toBe('smart_recording');
    expect(act.deviceMeta?.brand).toBe('garmin');
    expect(act.distanceAudit?.selectedSource).toBe('rts_reconstructed');
    expect(act.distanceAudit?.reconstructedMeters).toBeCloseTo(act.distanceMeters, 0);
    expect(Math.abs(act.distanceMeters - truth) / truth).toBeLessThan(0.02);
    expect(act.movingSec).toBeLessThanOrEqual(act.elapsedSec);
  });

  it('keeps legacy Haversine distance for dense 1 Hz noisy GPX but records the RTS distance in the audit', () => {
    const r = rng(5);
    const t0 = Date.UTC(2026, 2, 2, 7, 0, 0);
    const rows: string[] = [];
    for (let s = 0; s <= 1500; s++) {
      const { lat, lon } = toLatLon(s * 3.3 + gauss(r) * 4, gauss(r) * 4);
      rows.push(`<trkpt lat="${lat}" lon="${lon}"><time>${new Date(t0 + s * 1000).toISOString()}</time></trkpt>`);
    }
    const act = parseGpxActivity(`<gpx version="1.1" creator="Apple Watch"><trk><trkseg>${rows.join('')}</trkseg></trk></gpx>`);
    expect(act.deviceMeta?.samplingMode).toBe('1hz');
    expect(act.distanceAudit?.rawTrackMeters).toBeGreaterThan(5500);
    // RTS curve distance recorded for audit is close to the true 4950 m
    expect(Math.abs(act.distanceAudit!.reconstructedMeters! - 4950) / 4950).toBeLessThan(0.08);
  });
});

describe('v1.0.3 split & lap reconciliation ("分段与记圈的配速不对")', () => {
  it('reconciles trackpoints to authoritative distance and suppresses tiny trailing stop-button slivers', () => {
    const t0 = 1_796_752_920_000;
    const rawPts: TrackPoint[] = [];
    // 4840 m track over 2073 s (~7:08/km raw) vs authoritative 5012 m (~6:54/km)
    for (let s = 0; s <= 2073; s += 1) {
      rawPts.push({
        seq: s,
        timestampMs: t0 + s * 1000,
        cumDistanceM: (s / 2073) * 4840,
      });
    }
    const rawSplits = buildKmSplitsFromTrackpoints(rawPts, 1000, 'KM');
    const rawAvg =
      rawSplits.reduce((sum, l) => sum + l.movingSec, 0) /
      (rawSplits.reduce((sum, l) => sum + l.distanceMeters, 0) / 1000);
    expect(Math.round(rawAvg)).toBe(428);

    const rec = reconcileTrackpointsToDistance(rawPts, 5012);
    const fixedSplits = buildKmSplitsFromTrackpoints(rec, 1000, 'KM');
    expect(fixedSplits).toHaveLength(5); // drops 12 m (< 50 m) trailing stop-button sliver
    const fixedAvg =
      fixedSplits.reduce((sum, l) => sum + l.movingSec, 0) /
      (fixedSplits.reduce((sum, l) => sum + l.distanceMeters, 0) / 1000);
    expect(Math.abs(Math.round(fixedAvg) - Math.round((2073 / 5012) * 1000))).toBeLessThanOrEqual(1);

    // Single short run (>= 5 m) still emits 1 split
    const shortPts: TrackPoint[] = [
      { seq: 0, timestampMs: t0, cumDistanceM: 0 },
      { seq: 1, timestampMs: t0 + 10_000, cumDistanceM: 30 },
    ];
    const shortSplits = buildKmSplitsFromTrackpoints(shortPts, 1000, 'KM');
    expect(shortSplits).toHaveLength(1);
    expect(shortSplits[0]!.distanceMeters).toBe(30);
  });

  it('reconciles legacy named workout laps without timestamps and fills missing per-lap HR', () => {
    const t0 = 1_798_710_804_000;
    const tps: TrackPoint[] = [];
    // Total 2265 s, 6865 m (~5:30/km): first 781 s warmup (2000 m, HR 143), next 1484 s threshold (4865 m, HR 169)
    for (let s = 0; s <= 2265; s += 1) {
      const cumDistanceM = s <= 781 ? (s / 781) * 2000 : 2000 + ((s - 781) / 1484) * 4865;
      const hrBpm = s <= 781 ? 143 : 169;
      tps.push({ seq: s, timestampMs: t0 + s * 1000, cumDistanceM, hrBpm });
    }
    const staleLaps = [
      {
        lapIndex: 0,
        label: '2 km 慢跑热身',
        distanceMeters: 2000,
        elapsedSec: 781,
        movingSec: 781,
        avgPaceSecPerKm: 391,
      },
      {
        lapIndex: 1,
        label: '连续 5 km 乳酸阈节奏跑',
        distanceMeters: 4523,
        elapsedSec: 1571,
        movingSec: 1484,
        avgPaceSecPerKm: 328,
      },
    ];
    const reconciled = reconcileLapsWithActivity(staleLaps, tps, 6865, 2265);
    expect(reconciled).toHaveLength(2);
    const totalDist = reconciled.reduce((sum, l) => sum + l.distanceMeters, 0);
    expect(Math.abs(totalDist - 6865)).toBeLessThanOrEqual(5);
    const weightedPace =
      reconciled.reduce((sum, l) => sum + l.movingSec, 0) / (totalDist / 1000);
    expect(Math.abs(weightedPace - (2265 / 6865) * 1000)).toBeLessThanOrEqual(1);
    expect(reconciled[0]!.avgHr).toBe(143);
    expect(reconciled[1]!.avgHr).toBe(169);
    expect(reconciled[1]!.label).toBe('连续 5 km 乳酸阈节奏跑');
  });

  it('slices explicit lap timestamps and proportionally scales no-trackpoint treadmill/manual laps', () => {
    const t0 = 1_798_800_000_000;
    const tps: TrackPoint[] = [];
    for (let s = 0; s <= 1000; s += 1) {
      tps.push({
        seq: s,
        timestampMs: t0 + s * 1000,
        cumDistanceM: s <= 400 ? s * 2.5 : 1000 + (s - 400) * 3.5, // total 3100 m
        hrBpm: s <= 400 ? 138 : 172,
      });
    }
    const tsLaps = [
      {
        lapIndex: 0,
        label: 'Warmup',
        startedAtMs: t0,
        endedAtMs: t0 + 400_000,
        distanceMeters: 900, // stale pre-RTS
        elapsedSec: 400,
        movingSec: 400,
        avgPaceSecPerKm: 444,
      },
      {
        lapIndex: 1,
        label: 'Tempo',
        startedAtMs: t0 + 400_000,
        endedAtMs: t0 + 1_000_000,
        distanceMeters: 1950, // stale pre-RTS
        elapsedSec: 600,
        movingSec: 600,
        avgPaceSecPerKm: 308,
      },
    ];
    const sliced = reconcileLapsWithActivity(tsLaps, tps, 3100, 1000);
    expect(sliced[0]!.distanceMeters).toBeCloseTo(1000, 1);
    expect(sliced[0]!.avgPaceSecPerKm).toBe(400);
    expect(sliced[0]!.avgHr).toBe(138);
    expect(sliced[1]!.distanceMeters).toBeCloseTo(2100, 1);
    expect(sliced[1]!.avgPaceSecPerKm).toBe(286);
    expect(sliced[1]!.avgHr).toBe(172);

    // No trackpoints (treadmill edit from 5.0 km -> 6.0 km)
    const manualLaps = [
      { lapIndex: 0, label: 'Warmup', distanceMeters: 1000, elapsedSec: 400, movingSec: 400, avgPaceSecPerKm: 400 },
      { lapIndex: 1, label: 'Main', distanceMeters: 4000, elapsedSec: 1400, movingSec: 1400, avgPaceSecPerKm: 350 },
    ];
    const scaled = reconcileLapsWithActivity(manualLaps, undefined, 6000, 1800);
    expect(scaled[0]!.distanceMeters).toBe(1200);
    expect(scaled[1]!.distanceMeters).toBe(4800);
    expect(scaled[0]!.avgPaceSecPerKm).toBe(Math.round((400 / 1200) * 1000));
    expect(scaled[1]!.avgPaceSecPerKm).toBe(Math.round((1400 / 4800) * 1000));
  });
});

describe('v1.0.4 automatic elevation sanitization ("海拔还是有问题")', () => {
  it('flattens 400m oval track dual-datum elevation jumps to 0 m gain/loss and is idempotent', () => {
    const t0 = 1_798_710_804_000;
    const { path, length } = ovalPath(); // 400 m oval
    const totalArc = 17 * length; // 6800 m
    const speed = 3.03; // ~5:30/km
    const totalSec = Math.round(totalArc / speed);
    const tps: TrackPoint[] = [];
    for (let s = 0; s <= totalSec; s += 1) {
      const xy = path(s * speed);
      const p = toLatLon(xy.x, xy.y);
      // Simulate dual-provider WGS84/geoid toggle (31 m <-> 49 m)
      const elevationM = s % 40 < 20 ? 31.2 : 48.9;
      tps.push({
        seq: s,
        timestampMs: t0 + s * 1000,
        lat: p.lat,
        lon: p.lon,
        elevationM,
        cumDistanceM: Math.min(totalArc, s * speed),
      });
    }
    const act: ActivityRecord = {
      id: 'act-track-dirty',
      source: 'phone_gps',
      startedAt: new Date(t0).toISOString(),
      endedAt: new Date(t0 + totalSec * 1000).toISOString(),
      elapsedSec: totalSec,
      movingSec: totalSec,
      distanceMeters: Math.round(totalArc),
      avgPaceSecPerKm: Math.round((totalSec / totalArc) * 1000),
      avgGapSecPerKm: 312,
      elevationGainMeters: 359,
      elevationLossMeters: 359,
      laps: [
        {
          lapIndex: 0,
          label: 'Warmup',
          distanceMeters: 2000,
          elapsedSec: 660,
          movingSec: 660,
          avgPaceSecPerKm: 330,
          avgGapSecPerKm: 300,
        },
        {
          lapIndex: 1,
          label: 'Main',
          distanceMeters: Math.round(totalArc) - 2000,
          elapsedSec: totalSec - 660,
          movingSec: totalSec - 660,
          avgPaceSecPerKm: 330,
          avgGapSecPerKm: 295,
        },
      ],
      trackpoints: tps,
    };

    const res1 = sanitizeActivityElevation(act);
    expect(res1.changed).toBe(true);
    expect(res1.isTrackOval).toBe(true);
    expect(res1.reason).toBe('track_oval_flat');
    expect(res1.activity.elevationGainMeters).toBe(0);
    expect(res1.activity.elevationLossMeters).toBe(0);
    expect(Math.abs((res1.activity.avgGapSecPerKm ?? 0) - act.avgPaceSecPerKm)).toBeLessThanOrEqual(1);
    expect(Math.abs((res1.activity.laps[0]!.avgGapSecPerKm ?? 0) - 330)).toBeLessThanOrEqual(2);
    expect(Math.abs((res1.activity.laps[1]!.avgGapSecPerKm ?? 0) - 330)).toBeLessThanOrEqual(2);

    // Strictly idempotent
    const res2 = sanitizeActivityElevation(res1.activity);
    expect(res2.changed).toBe(false);
  });

  it('heals non-oval datum step jumps on a flat road run and is idempotent', () => {
    const t0 = 1_798_800_000_000;
    const speed = 3.2;
    const tps: TrackPoint[] = [];
    for (let s = 0; s <= 600; s += 1) {
      const { lat, lon } = toLatLon(s * speed, 0);
      // 6 alternating +12 m / -12 m datum toggle jumps on straight road
      const block = Math.floor(s / 100);
      const elevationM = block % 2 === 0 ? 30 : 42;
      tps.push({ seq: s, timestampMs: t0 + s * 1000, lat, lon, elevationM, cumDistanceM: s * speed });
    }
    const act: ActivityRecord = {
      id: 'act-road-jumps',
      source: 'phone_gps',
      startedAt: new Date(t0).toISOString(),
      endedAt: new Date(t0 + 600_000).toISOString(),
      elapsedSec: 600,
      movingSec: 600,
      distanceMeters: 1920,
      avgPaceSecPerKm: 313,
      elevationGainMeters: 48,
      elevationLossMeters: 36,
      laps: [],
      trackpoints: tps,
    };

    const res1 = sanitizeActivityElevation(act);
    expect(res1.changed).toBe(true);
    expect(res1.reason).toBe('datum_step_jumps');
    expect(res1.activity.elevationGainMeters).toBeLessThanOrEqual(4);
    expect(Math.abs((res1.activity.avgGapSecPerKm ?? 0) - 313)).toBeLessThanOrEqual(2);
    expect(sanitizeActivityElevation(res1.activity).changed).toBe(false);
  });

  it('preserves genuine hilly road runs untouched', () => {
    const t0 = 1_798_900_000_000;
    const speed = 3.0;
    const tps: TrackPoint[] = [];
    // Smooth 3000 m rolling hills (+90 m total climb, 0 step jumps)
    for (let s = 0; s <= 1000; s += 1) {
      const d = s * speed;
      const { lat, lon } = toLatLon(d, 0);
      const elevationM = 50 + 45 * Math.sin((d / 1500) * Math.PI * 2);
      tps.push({ seq: s, timestampMs: t0 + s * 1000, lat, lon, elevationM, cumDistanceM: d });
    }
    const act: ActivityRecord = {
      id: 'act-hilly-clean',
      source: 'phone_gps',
      startedAt: new Date(t0).toISOString(),
      endedAt: new Date(t0 + 1_000_000).toISOString(),
      elapsedSec: 1000,
      movingSec: 1000,
      distanceMeters: 3000,
      avgPaceSecPerKm: 333,
      elevationGainMeters: 180,
      elevationLossMeters: 180,
      laps: [],
      trackpoints: tps,
    };

    const res = sanitizeActivityElevation(act);
    expect(res.changed).toBe(false);
    expect(res.stepJumps).toBe(0);
    expect(res.activity.elevationGainMeters).toBe(180);
  });
});