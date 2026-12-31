import { describe, expect, it } from 'vitest';
import { parseGpxActivity } from '../src/formats/gpx';
import { detectAndCalibrateRepeatedLoops } from '../src/formats/loopCalibrator';
import { FIT_EPOCH_MS, computeFitCrc, parseFitActivity, parseTcxActivity } from '../src/formats/tcxFit';
import {
  brandFromFitManufacturer,
  detectBrandFromText,
  detectSamplingMode,
  normalizeStreamCadence,
  resolveDeviceMeta,
} from '../src/formats/watchAdapter';
import { detectBestEfforts } from '../src/pr/bestEfforts';
import type { TrackPoint } from '../src/types';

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

/** Minimal spec-accurate binary FIT encoder supporting file_id, device_info, event, record, session. */
function buildFitBinary(opts: {
  startUnixMs: number;
  manufacturer: number;
  deviceManufacturers?: number[];
  events?: Array<{ offsetSec: number; event: number; type: number }>;
  records: Array<{ offsetSec: number; x: number; y?: number; dist: number; cad: number; fracCad?: number; speedMps?: number; hr?: number }>;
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

  // file_id (local 0)
  u8(0x40); u8(0); u8(0); u16(0); u8(2);
  u8(1); u8(2); u8(0x84);
  u8(2); u8(2); u8(0x84);
  u8(0); u16(opts.manufacturer); u16(4321);

  // device_info (local 1)
  u8(0x41); u8(0); u8(0); u16(23); u8(2);
  u8(0); u8(1); u8(0x02);
  u8(2); u8(2); u8(0x84);
  (opts.deviceManufacturers ?? []).forEach((m, i) => {
    u8(1); u8(i); u16(m);
  });

  // event (local 2)
  u8(0x42); u8(0); u8(0); u16(21); u8(3);
  u8(253); u8(4); u8(0x86);
  u8(0); u8(1); u8(0x00);
  u8(1); u8(1); u8(0x00);
  for (const ev of opts.events ?? []) {
    u8(2); u32(startFit + ev.offsetSec); u8(ev.event); u8(ev.type);
  }

  // record (local 3): ts, lat, lon, distance(5), cadence(4), speed(6), fractional_cadence(53), hr(3)
  u8(0x43); u8(0); u8(0); u16(20); u8(8);
  u8(253); u8(4); u8(0x86);
  u8(0); u8(4); u8(0x85);
  u8(1); u8(4); u8(0x85);
  u8(5); u8(4); u8(0x86);
  u8(4); u8(1); u8(0x02);
  u8(6); u8(2); u8(0x84);
  u8(53); u8(1); u8(0x02);
  u8(3); u8(1); u8(0x02);
  for (const rec of opts.records) {
    const { lat, lon } = toLatLon(rec.x, rec.y ?? 0);
    u8(3);
    u32(startFit + rec.offsetSec);
    u32(semis(lat) >>> 0);
    u32(semis(lon) >>> 0);
    u32(Math.round(rec.dist * 100));
    u8(rec.cad);
    u16(Math.round((rec.speedMps ?? 0) * 1000));
    u8(Math.round((rec.fracCad ?? 0) * 128));
    u8(rec.hr ?? 150);
  }

  if (opts.sessionDistanceM !== undefined) {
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

function buildTcx(opts: {
  creator: string;
  lapDistanceM: number;
  lapTimeSec: number;
  points: Array<{ tMs: number; x: number; y: number; dist: number; hr?: number; cad?: number; alt?: number }>;
  author?: string;
}): string {
  const startIso = new Date(opts.points[0]!.tMs).toISOString();
  const body = opts.points
    .map((p) => {
      const { lat, lon } = toLatLon(p.x, p.y);
      return [
        '<Trackpoint>',
        `<Time>${new Date(p.tMs).toISOString()}</Time>`,
        `<Position><LatitudeDegrees>${lat.toFixed(7)}</LatitudeDegrees><LongitudeDegrees>${lon.toFixed(7)}</LongitudeDegrees></Position>`,
        `<AltitudeMeters>${(p.alt ?? 12).toFixed(1)}</AltitudeMeters>`,
        `<DistanceMeters>${p.dist.toFixed(2)}</DistanceMeters>`,
        p.hr !== undefined ? `<HeartRateBpm><Value>${Math.round(p.hr)}</Value></HeartRateBpm>` : '',
        p.cad !== undefined ? `<Extensions><ns3:TPX><ns3:RunCadence>${Math.round(p.cad)}</ns3:RunCadence></ns3:TPX></Extensions>` : '',
        '</Trackpoint>',
      ].join('');
    })
    .join('');
  const authorXml = opts.author ? `<Author xsi:type="Application_t"><Name>${opts.author}</Name></Author>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Activities>
    <Activity Sport="Running">
      <Id>${startIso}</Id>
      <Lap StartTime="${startIso}">
        <TotalTimeSeconds>${opts.lapTimeSec}</TotalTimeSeconds>
        <DistanceMeters>${opts.lapDistanceM}</DistanceMeters>
        <Track>${body}</Track>
      </Lap>
      <Creator xsi:type="Device_t"><Name>${opts.creator}</Name></Creator>
    </Activity>
  </Activities>
  ${authorXml}
</TrainingCenterDatabase>`;
}

// ---------------------------------------------------------------------------
// 1. Garmin FIT / TCX
// ---------------------------------------------------------------------------
describe('Garmin FIT & TCX: Smart Recording, fractional cadence & walking guard', () => {
  it('detects Smart Recording on a curved 1-6s Garmin FIT, scales 86+0.5 rpm once to 173 spm', () => {
    const t0 = Date.UTC(2026, 3, 1, 6, 30, 0);
    const intervals = [1, 3, 5, 2, 6, 4, 2, 5];
    const records: Array<{ offsetSec: number; x: number; y: number; dist: number; cad: number; fracCad: number; speedMps: number }> = [];
    let s = 0;
    let arc = 0;
    const R = 60;
    for (let i = 0; i < 80; i++) {
      if (i > 0) {
        const dt = intervals[i % intervals.length]!;
        s += dt;
        arc += dt * 3.6;
      }
      const theta = arc / R;
      records.push({
        offsetSec: s,
        x: R * Math.cos(theta),
        y: R * Math.sin(theta),
        dist: arc,
        cad: 86,
        fracCad: 0.5,
        speedMps: 3.6,
      });
    }
    const fit = buildFitBinary({
      startUnixMs: t0,
      manufacturer: 1,
      records,
      sessionDistanceM: arc,
      sessionElapsedSec: s,
      sessionTimerSec: s,
    });
    const act = parseFitActivity(fit);
    expect(act.deviceMeta?.brand).toBe('garmin');
    expect(act.deviceMeta?.samplingMode).toBe('smart_recording');
    expect(act.deviceMeta?.cadenceUnitInferred).toBe('half_rpm_doubled');
    expect(act.trackpoints![10]!.cadenceSpm).toBe(173); // (86 + 0.5) * 2
    expect(act.distanceMeters).toBeCloseTo(arc, 0);
    expect(act.movingSec).toBeLessThanOrEqual(act.elapsedSec);
    expect(detectSamplingMode(act.trackpoints!)).toBe('smart_recording');
  });

  it('does NOT double a slow walking cadence stream (100 spm @ 1.3 m/s)', () => {
    const t0 = Date.UTC(2026, 3, 1, 8, 0, 0);
    const records = Array.from({ length: 60 }, (_, s) => ({
      offsetSec: s,
      x: s * 1.3,
      dist: s * 1.3,
      cad: 100,
      speedMps: 1.3,
    }));
    const fit = buildFitBinary({ startUnixMs: t0, manufacturer: 1, records });
    const act = parseFitActivity(fit);
    expect(act.deviceMeta?.cadenceUnitInferred).toBe('full_spm');
    expect(act.trackpoints![10]!.cadenceSpm).toBe(100);
    expect(act.avgCadenceSpm).toBe(100);

    // Direct watchAdapter check too (both FIT and GPX)
    for (const sourceFormat of ['fit', 'gpx'] as const) {
      const res = normalizeStreamCadence({
        samples: Array.from({ length: 40 }, () => ({ rawCadence: 100, speedMps: 1.3 })),
        sourceFormat,
        brand: 'garmin',
      });
      expect(res.multiplier).toBe(1);
      expect(res.cadenceSpm.every((v) => v === 100)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. COROS (129 / 294), Suunto (23), Polar (123), Stryd (95)
// ---------------------------------------------------------------------------
describe('Multi-brand FIT manufacturer IDs & Stryd accessory preservation', () => {
  const cases: Array<{ id: number; brand: string }> = [
    { id: 129, brand: 'coros' },
    { id: 294, brand: 'coros' },
    { id: 23, brand: 'suunto' },
    { id: 123, brand: 'polar' },
    { id: 339, brand: 'xiaomi_zepp' },
    { id: 348, brand: 'huawei' },
  ];

  for (const c of cases) {
    it(`decodes manufacturer ${c.id} -> ${c.brand} in parseFitActivity`, () => {
      const t0 = Date.UTC(2026, 3, 2, 7, 0, 0);
      const records = Array.from({ length: 30 }, (_, s) => ({
        offsetSec: s,
        x: s * 3.5,
        dist: s * 3.5,
        cad: 88,
        speedMps: 3.5,
      }));
      const act = parseFitActivity(buildFitBinary({ startUnixMs: t0, manufacturer: c.id, records }));
      expect(brandFromFitManufacturer(c.id)).toBe(c.brand);
      expect(act.deviceMeta?.brand).toBe(c.brand);
      expect(act.deviceMeta?.manufacturerId).toBe(c.id);
      expect(act.trackpoints![5]!.cadenceSpm).toBe(176);
    });
  }

  it('keeps brand=garmin and sets hasStrydAccessory=true when Stryd (95) is paired with Garmin (1)', () => {
    const t0 = Date.UTC(2026, 3, 2, 7, 30, 0);
    const records = Array.from({ length: 30 }, (_, s) => ({
      offsetSec: s,
      x: s * 3.8,
      dist: s * 3.8,
      cad: 91,
      speedMps: 3.8,
    }));
    const fit = buildFitBinary({
      startUnixMs: t0,
      manufacturer: 95,
      deviceManufacturers: [1, 95],
      records,
    });
    const act = parseFitActivity(fit);
    expect(act.deviceMeta?.brand).toBe('garmin');
    expect(act.deviceMeta?.manufacturerId).toBe(1);
    expect(act.deviceMeta?.hasStrydAccessory).toBe(true);

    // Reverse order: primary Garmin + Stryd device_info
    const meta = resolveDeviceMeta({
      sourceFormat: 'fit',
      fitManufacturerId: 1,
      fitDeviceManufacturerIds: [1, 95],
    });
    expect(meta.brand).toBe('garmin');
    expect(meta.hasStrydAccessory).toBe(true);
    // Standalone Stryd file stays 'stryd'
    expect(resolveDeviceMeta({ sourceFormat: 'fit', fitManufacturerId: 95 }).brand).toBe('stryd');
  });
});

// ---------------------------------------------------------------------------
// 3. Xiaomi / Zepp (339) TCX — 2 real-world degradation scenarios
// ---------------------------------------------------------------------------
describe('Xiaomi / Zepp (339) real-world degradation scenarios', () => {
  it('Scenario 1: park figure-8 loop (10.19 laps, ~722 m/lap) with Lap 8 north lobe cut short by ~120 m', () => {
    // Build a figure-8 lemniscate scaled to ~722 m perimeter with a ~53 deg crossing neck.
    const a = 124;
    const b = 62;
    const N = 20000;
    const xs: number[] = [];
    const ys: number[] = [];
    const cum: number[] = [0];
    for (let i = 0; i <= N; i++) {
      const t = (2 * Math.PI * i) / N;
      // Asymmetric figure-8: sin(t) along X, b*sin(2t)/2 along Y -> crossing angle = 2*atan(b/a) ~ 53 deg
      xs.push(a * Math.sin(t));
      ys.push(b * Math.sin(t) * Math.cos(t));
      if (i > 0) cum.push(cum[i - 1]! + Math.hypot(xs[i]! - xs[i - 1]!, ys[i]! - ys[i - 1]!));
    }
    const rawPerim = cum[N]!;
    const scale = 722 / rawPerim;
    const L = rawPerim * scale;
    const sampleFig8 = (arc: number): { x: number; y: number } => {
      const u = ((arc % L) + L) % L;
      const target = u / scale;
      let lo = 0;
      let hi = N;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (cum[mid]! <= target) lo = mid;
        else hi = mid - 1;
      }
      const i = Math.min(N - 1, lo);
      const f = (target - cum[i]!) / Math.max(1e-9, cum[i + 1]! - cum[i]!);
      return { x: (xs[i]! + (xs[i + 1]! - xs[i]!) * f) * scale, y: (ys[i]! + (ys[i + 1]! - ys[i]!) * f) * scale };
    };

    const t0 = Date.UTC(2026, 3, 3, 6, 30, 0);
    const totalLaps = 10.19;
    const speed = 3.2;
    const r = rng(339);
    const tps: TrackPoint[] = [];
    let cumM = 0;
    const totalSteps = Math.floor((totalLaps * L) / speed);
    for (let k = 0; k <= totalSteps; k++) {
      const arc = k * speed;
      const lapIdx = Math.floor(arc / L);
      let p = sampleFig8(arc);
      // Lap 8 (0-based index 7): cut north lobe (y > 0) short by ~150+ m toward the crossing neck
      if (lapIdx === 7 && p.y > 0) {
        p = { x: p.x * 0.42, y: p.y * 0.35 };
      }
      const { lat, lon } = toLatLon(p.x + gauss(r) * 0.15, p.y + gauss(r) * 0.15);
      if (k > 0) {
        const prev = tps[k - 1]!;
        cumM += Math.hypot((lon - prev.lon!) * M_PER_DEG * COS0, (lat - prev.lat!) * M_PER_DEG);
      }
      tps.push({ seq: k, timestampMs: t0 + k * 1000, lat, lon, cumDistanceM: cumM });
    }

    const res = detectAndCalibrateRepeatedLoops(tps);
    expect(res).not.toBeNull();
    expect(res!.topology).toBe('figure_eight');
    expect(Math.abs(res!.detectedLoops - 10.19)).toBeLessThan(0.25);
    expect(res!.damagedLapIndices.length).toBeGreaterThanOrEqual(1);
    expect(res!.calibratedTotalMeters).toBeGreaterThanOrEqual(7300);
    expect(res!.calibratedTotalMeters).toBeLessThanOrEqual(7420);
    expect(res!.rawTotalMeters).toBeLessThan(res!.calibratedTotalMeters);
  });

  it('Scenario 2: Half Marathon (21,461 m / 8,339 s) + 156 s water stop + multipath spikes', () => {
    const t0 = Date.UTC(2026, 3, 4, 7, 0, 0);
    const totalSec = 8339;
    const stopStart = 4000;
    const stopEnd = 4156;
    const r = rng(21461);
    const pts: Array<{ tMs: number; x: number; y: number; dist: number; hr: number; cad: number }> = [];
    let x = 0;
    let rawDist = 0;
    const baseSpeed = 21461 / (totalSec - 156); // ~2.62 m/s
    for (let s = 0; s <= totalSec; s += 2) {
      const stopping = s > stopStart && s <= stopEnd;
      if (!stopping && s > 0) x += baseSpeed * 2;
      let px = x + gauss(r) * 0.6;
      let py = gauss(r) * 0.6;
      // Add multipath cross-track jumps to push raw Haversine distance above ~24.9 km
      if (!stopping && s % 10 === 0) {
        py += s % 20 === 0 ? 11 : -11;
      }
      if (pts.length > 0) {
        const prev = pts[pts.length - 1]!;
        rawDist += Math.hypot(px - prev.x, py - prev.y);
      }
      pts.push({ tMs: t0 + s * 1000, x: px, y: py, dist: rawDist, hr: stopping ? 132 : 162, cad: stopping ? 0 : 88 });
    }
    if (pts[pts.length - 1]!.tMs < t0 + totalSec * 1000) {
      x += baseSpeed;
      rawDist += baseSpeed;
      pts.push({ tMs: t0 + totalSec * 1000, x, y: 0, dist: rawDist, hr: 162, cad: 88 });
    }
    expect(rawDist).toBeGreaterThan(24000);

    const tcx = buildTcx({
      creator: 'Xiaomi Watch S3 (Mi Fitness)',
      lapDistanceM: 21461,
      lapTimeSec: 8339,
      points: pts,
    });
    const act = parseTcxActivity(tcx);
    expect(act.deviceMeta?.brand).toBe('xiaomi_zepp');
    expect(act.distanceMeters).toBe(21461);
    expect(act.elapsedSec).toBe(8339);
    expect(act.movingSec).toBeLessThanOrEqual(act.elapsedSec);
    expect(act.movingSec).toBeLessThan(8339 - 100);
    expect(act.distanceAudit?.selectedSource).toBe('watch_authoritative');
    expect(act.distanceAudit?.implicitPauseCount).toBeGreaterThanOrEqual(1);
    expect(act.distanceAudit?.implicitPauseSec).toBeGreaterThanOrEqual(140);

    // Best efforts must not report impossible sub-15min 5K or sub-30min 10K PRs
    const efforts = detectBestEfforts(act.trackpoints ?? []);
    const best5k = efforts.find((e) => e.distanceCategory === '5K');
    const best10k = efforts.find((e) => e.distanceCategory === '10K');
    if (best5k) expect(best5k.durationSec).toBeGreaterThan(15 * 60);
    if (best10k) expect(best10k.durationSec).toBeGreaterThan(30 * 60);
  });
});

// ---------------------------------------------------------------------------
// 4. Apple Watch GPX & Huawei (348) TCX/FIT
// ---------------------------------------------------------------------------
describe('Apple Watch GPX & Huawei (348) TCX/FIT compatibility', () => {
  it('Apple Watch GPX: multi-<trkseg> pauses, pre-run drift marked paused, custom HR/cadence XML tags', () => {
    const t0 = Date.UTC(2026, 3, 5, 7, 0, 0);
    const r = rng(17);
    const mkPt = (s: number, x: number, y: number, hr: number, cad: number) => {
      const { lat, lon } = toLatLon(x, y);
      return `<trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"><ele>15</ele><time>${new Date(t0 + s * 1000).toISOString()}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${hr}</gpxtpx:hr><gpxtpx:cad>${cad}</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>`;
    };
    const seg1: string[] = [];
    let x = 0;
    // 45s leading stationary GPS warm-up drift
    for (let s = 0; s <= 45; s++) seg1.push(mkPt(s, gauss(r) * 0.6, gauss(r) * 0.6, 85, 0));
    // Run segment 1: 46..300s
    for (let s = 46; s <= 300; s++) {
      x += 3.1;
      seg1.push(mkPt(s, x, gauss(r) * 0.4, 152, 86));
    }
    // 90s pause gap between trksegs, then run segment 2: 390..600s
    const seg2: string[] = [];
    for (let s = 390; s <= 600; s++) {
      x += 3.1;
      seg2.push(mkPt(s, x, gauss(r) * 0.4, 158, 88));
    }
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="WorkOutDoors Apple Watch" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <trk><name>Morning Easy</name><trkseg>${seg1.join('')}</trkseg><trkseg>${seg2.join('')}</trkseg></trk>
</gpx>`;
    const act = parseGpxActivity(gpx);
    expect(act.deviceMeta?.brand).toBe('apple');
    expect(act.distanceAudit?.trimmedPreRunPoints).toBeGreaterThanOrEqual(30);
    expect(act.movingSec).toBeGreaterThanOrEqual(0);
    expect(act.movingSec).toBeLessThanOrEqual(act.elapsedSec);
    expect(act.movingSec).toBeLessThan(act.elapsedSec - 120);
    // Custom HR / cadence XML extensions extracted and cadence doubled cleanly
    expect(act.avgHr).toBeGreaterThan(140);
    expect(act.avgCadenceSpm).toBeGreaterThanOrEqual(168);
    expect(act.avgCadenceSpm).toBeLessThanOrEqual(180);
    // Non-destructive: pre-run points remain in trackpoints flagged isPaused
    expect(act.trackpoints!.filter((tp) => tp.isPaused).length).toBeGreaterThanOrEqual(30);
    for (const lap of act.laps) {
      expect(lap.movingSec).toBeGreaterThanOrEqual(0);
      expect(lap.movingSec).toBeLessThanOrEqual(lap.elapsedSec);
    }
  });

  it('Huawei (348) TCX with non-standard namespace HR/cadence & Health creator fallback', () => {
    const t0 = Date.UTC(2026, 3, 6, 7, 0, 0);
    const pts = Array.from({ length: 150 }, (_, i) => {
      const s = i * 2;
      return { tMs: t0 + s * 1000, x: s * 3.0, y: 0, dist: s * 3.0, hr: 148, cad: 85 };
    });
    const tcx = buildTcx({
      creator: 'Health',
      lapDistanceM: 894,
      lapTimeSec: 298,
      points: pts,
    });
    expect(detectBrandFromText('HUAWEI Health')).toBe('huawei');
    expect(detectBrandFromText('Health')).toBe('huawei');
    const act = parseTcxActivity(tcx);
    expect(act.deviceMeta?.brand).toBe('huawei');
    expect(act.avgHr).toBe(148);
    expect(act.avgCadenceSpm).toBe(170);
    expect(act.movingSec).toBeGreaterThanOrEqual(0);
    expect(act.movingSec).toBeLessThanOrEqual(act.elapsedSec);
    for (const lap of act.laps) {
      expect(lap.movingSec).toBeGreaterThanOrEqual(0);
      expect(lap.movingSec).toBeLessThanOrEqual(lap.elapsedSec);
    }
  });
});
