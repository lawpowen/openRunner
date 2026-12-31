import { haversineMeters } from '../running/paceSmoother';
import { reconstructTrajectoryRts } from '../running/trajectoryReconstructor';
import type {
  ActivityDeviceMeta,
  ActivityDistanceAudit,
  SamplingMode,
  TrackPoint,
  WatchBrand,
} from '../types';
import { detectAndCalibrateRepeatedLoops, type LoopCalibrationOptions } from './loopCalibrator';

export type WatchSourceFormat = 'gpx' | 'tcx' | 'fit';

// ---------------------------------------------------------------------------
// Brand identification
// ---------------------------------------------------------------------------

/**
 * Official Garmin FIT SDK `manufacturer` profile ids.
 * NOTE: id 255 (`development`) is deliberately NOT mapped to any brand.
 */
export const FIT_MANUFACTURER_BRANDS: Readonly<Record<number, WatchBrand>> = {
  1: 'garmin',
  23: 'suunto',
  95: 'stryd',
  123: 'polar',
  129: 'coros',
  294: 'coros',
  339: 'xiaomi_zepp',
  348: 'huawei',
};

export const FIT_MANUFACTURER_STRYD = 95;

export function brandFromFitManufacturer(manufacturerId: number | undefined): WatchBrand {
  if (manufacturerId === undefined) return 'unknown';
  return FIT_MANUFACTURER_BRANDS[manufacturerId] ?? 'unknown';
}

/**
 * Identifies the watch brand from free-form hints: TCX `<Creator><Name>` / `<Author><Name>`,
 * GPX `creator="..."` / brand-specific XML namespaces, activity title or file name.
 * Generic Garmin schema namespaces (shared by every TCX/GPX writer) must NOT be passed here.
 */
export function detectBrandFromText(...hints: Array<string | undefined>): WatchBrand {
  const text = hints
    .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
    .join(' | ')
    .toLowerCase();
  if (text.length === 0) return 'unknown';

  if (/\bstryd\b/.test(text)) return 'stryd';
  if (/xiaomi|mi fitness|huami|zepp|amazfit|mi[_ ]watch|mi band/.test(text)) return 'xiaomi_zepp';
  if (/huawei|com\.huawei|honor/.test(text)) return 'huawei';
  if (/coros|\bpace 2\b|\bpace 3\b|\bapex\b|\bvertix\b|\bdura\b/.test(text)) return 'coros';
  if (/apple|healthkit|workoutdoors|com\.apple\.|iphone|apple watch/.test(text)) return 'apple';
  if (/suunto|sports-tracker|spartan/.test(text)) return 'suunto';
  if (/polar|vantage|grit x|pacer pro|polar flow/.test(text)) return 'polar';
  if (/garmin|forerunner|fenix|epix|vivoactive|venu|enduro|instinct|edge \d|connect\.garmin/.test(text)) {
    return 'garmin';
  }
  // Lowest priority, ambiguous generic label: Huawei Health exports use a bare "Health" creator
  if (/\bhealth\b/.test(text) && !/connect|samsung|google|fit\b|kit/.test(text)) return 'huawei';
  return 'unknown';
}

const FIT_CADENCE_HALF_BRANDS: readonly WatchBrand[] = [
  'garmin',
  'coros',
  'suunto',
  'polar',
  'xiaomi_zepp',
  'huawei',
];

export interface ResolveDeviceMetaInput {
  sourceFormat: WatchSourceFormat;
  creator?: string;
  productName?: string;
  /** TCX/GPX hint strings (title, file name, namespaces) */
  textHints?: Array<string | undefined>;
  /** Primary FIT manufacturer (file_id) */
  fitManufacturerId?: number;
  /** All FIT device_info manufacturer ids (creator device first) */
  fitDeviceManufacturerIds?: number[];
  samplingMode?: SamplingMode;
  hasElevation?: boolean;
  cadenceUnitInferred?: ActivityDeviceMeta['cadenceUnitInferred'];
}

export function resolveDeviceMeta(input: ResolveDeviceMetaInput): ActivityDeviceMeta {
  const deviceIds = input.fitDeviceManufacturerIds ?? [];
  let brand: WatchBrand = brandFromFitManufacturer(input.fitManufacturerId);
  let manufacturerId = input.fitManufacturerId;
  let hasStrydAccessory = false;

  // Stryd is a foot pod: when seen next to a watch manufacturer it is only an accessory.
  const watchDeviceId = deviceIds.find(
    (id) => brandFromFitManufacturer(id) !== 'unknown' && id !== FIT_MANUFACTURER_STRYD,
  );
  if (deviceIds.includes(FIT_MANUFACTURER_STRYD)) {
    if (brand === 'stryd' && watchDeviceId !== undefined) {
      brand = brandFromFitManufacturer(watchDeviceId);
      manufacturerId = watchDeviceId;
      hasStrydAccessory = true;
    } else if (brand !== 'stryd' && brand !== 'unknown') {
      hasStrydAccessory = true;
    } else if (brand === 'unknown' && watchDeviceId !== undefined) {
      brand = brandFromFitManufacturer(watchDeviceId);
      manufacturerId = watchDeviceId;
      hasStrydAccessory = true;
    }
  } else if (brand === 'unknown' && watchDeviceId !== undefined) {
    brand = brandFromFitManufacturer(watchDeviceId);
    manufacturerId = watchDeviceId;
  }

  if (brand === 'unknown') {
    brand = detectBrandFromText(input.creator, input.productName, ...(input.textHints ?? []));
  }
  if (/\bstryd\b/i.test(input.creator ?? '') && brand !== 'stryd' && brand !== 'unknown') {
    hasStrydAccessory = true;
  }

  const barometricBrands: WatchBrand[] = ['garmin', 'coros', 'suunto', 'polar', 'huawei', 'xiaomi_zepp'];
  const elevationSource: ActivityDeviceMeta['elevationSource'] = !input.hasElevation
    ? 'unknown'
    : input.sourceFormat === 'fit' && barometricBrands.includes(brand)
      ? 'barometric'
      : 'unknown';

  const meta: ActivityDeviceMeta = { brand };
  if (manufacturerId !== undefined) meta.manufacturerId = manufacturerId;
  if (input.productName) meta.productName = input.productName;
  if (input.creator) meta.creator = input.creator;
  if (input.samplingMode) meta.samplingMode = input.samplingMode;
  meta.elevationSource = elevationSource;
  if (input.cadenceUnitInferred) meta.cadenceUnitInferred = input.cadenceUnitInferred;
  if (hasStrydAccessory) meta.hasStrydAccessory = true;
  return meta;
}

// ---------------------------------------------------------------------------
// Sampling mode
// ---------------------------------------------------------------------------

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx]!;
}

export function detectSamplingMode(
  trackpoints: ReadonlyArray<Pick<TrackPoint, 'timestampMs' | 'isPaused'>>,
): SamplingMode {
  const dts: number[] = [];
  for (let i = 1; i < trackpoints.length; i++) {
    const curr = trackpoints[i]!;
    if (curr.isPaused) continue;
    const dt = (curr.timestampMs - trackpoints[i - 1]!.timestampMs) / 1000;
    // Ignore recording gaps (stops) when characterizing the recording cadence
    if (dt > 0 && dt < 30) dts.push(dt);
  }
  if (dts.length < 5) return 'unknown';
  dts.sort((a, b) => a - b);
  const p90 = percentile(dts, 0.9);
  const p10 = percentile(dts, 0.1);
  if (p90 <= 1.5) return '1hz';
  if (p90 >= 2.5 && p90 >= 1.5 * Math.max(0.5, p10)) return 'smart_recording';
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Stream-level cadence normalization
// ---------------------------------------------------------------------------

export interface StreamCadenceSample {
  rawCadence?: number;
  /** Instantaneous moving speed (m/s) at this sample when known */
  speedMps?: number;
}

export interface StreamCadenceInput {
  samples: ReadonlyArray<StreamCadenceSample>;
  sourceFormat: WatchSourceFormat;
  brand: WatchBrand;
  /** When false the stream is never doubled (default true) */
  normalizeHalfCadence?: boolean;
}

export interface StreamCadenceResult {
  multiplier: 1 | 2;
  inferred: NonNullable<ActivityDeviceMeta['cadenceUnitInferred']>;
  medianRawCadence?: number;
  medianSpeedMps?: number;
  /** Per-sample normalized steps/min (undefined when the raw sample is absent / non-positive) */
  cadenceSpm: Array<number | undefined>;
}

function medianOf(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Infers half-cadence (cycles/min, rpm) vs full-cadence (steps/min, spm) ONCE for the whole coherent
 * stream and applies the same multiplier to every sample (never oscillates sample-by-sample).
 */
export function normalizeStreamCadence(input: StreamCadenceInput): StreamCadenceResult {
  const normalize = input.normalizeHalfCadence ?? true;
  const raws: number[] = [];
  const speeds: number[] = [];
  for (const s of input.samples) {
    if (s.rawCadence !== undefined && Number.isFinite(s.rawCadence) && s.rawCadence > 0) {
      raws.push(s.rawCadence);
    }
    if (s.speedMps !== undefined && Number.isFinite(s.speedMps) && s.speedMps > 0.5) {
      speeds.push(s.speedMps);
    }
  }

  const medianRaw = medianOf(raws);
  const medianSpeed = medianOf(speeds);

  let multiplier: 1 | 2 = 1;
  let inferred: StreamCadenceResult['inferred'] = 'none';

  if (medianRaw !== undefined && normalize) {
    inferred = 'full_spm';
    if (medianRaw >= 130) {
      multiplier = 1;
    } else if (medianRaw >= 55 && medianRaw <= 112) {
      const speedKnown = medianSpeed !== undefined;
      const briskWalk =
        speedKnown && medianSpeed! < 1.65 && medianRaw >= 88 && medianRaw <= 115;
      const slowWalkNonFit =
        input.sourceFormat !== 'fit' &&
        speedKnown &&
        medianSpeed! < 1.65 &&
        medianRaw >= 85 &&
        medianRaw <= 125;
      const fitHalfBrand =
        input.sourceFormat === 'fit' && FIT_CADENCE_HALF_BRANDS.includes(input.brand);
      const evidence = fitHalfBrand || !speedKnown || medianSpeed! >= 1.85;
      if (!briskWalk && !slowWalkNonFit && evidence) {
        multiplier = 2;
        inferred = 'half_rpm_doubled';
      }
    }
  }

  const cadenceSpm = input.samples.map((s) =>
    s.rawCadence !== undefined && Number.isFinite(s.rawCadence) && s.rawCadence > 0
      ? Math.round(s.rawCadence * multiplier)
      : undefined,
  );

  return {
    multiplier,
    inferred,
    medianRawCadence: medianRaw,
    medianSpeedMps: medianSpeed,
    cadenceSpm,
  };
}

/** Convenience: apply a stream decision multiplier to a single summary cadence (lap / session average) */
export function applyCadenceMultiplier(rawCadence: number | undefined, multiplier: 1 | 2): number | undefined {
  if (rawCadence === undefined || !Number.isFinite(rawCadence) || rawCadence <= 0) return undefined;
  return Math.round(rawCadence * multiplier);
}

// ---------------------------------------------------------------------------
// Multipath spike suppression
// ---------------------------------------------------------------------------

export interface SpikeSuppressionResult {
  trackpoints: TrackPoint[];
  cappedSegmentCount: number;
  rawMeters: number;
  cleanedMeters: number;
}

/**
 * Caps interval distances that imply physically implausible running speed (multipath teleports) so
 * they can never manufacture fake 5K/10K PRs. Returns the input array unchanged when nothing is capped.
 * Non-running (> 6.5 m/s median) streams are left untouched.
 */
export function suppressMultipathSpikes(
  trackpoints: readonly TrackPoint[],
): SpikeSuppressionResult {
  const n = trackpoints.length;
  const rawMeters = n > 0 ? Math.max(0, trackpoints[n - 1]!.cumDistanceM - trackpoints[0]!.cumDistanceM) : 0;
  const unchanged: SpikeSuppressionResult = {
    trackpoints: trackpoints.slice(),
    cappedSegmentCount: 0,
    rawMeters,
    cleanedMeters: rawMeters,
  };
  if (n < 3) return unchanged;

  const dd: number[] = new Array<number>(n).fill(0);
  const dtEff: number[] = new Array<number>(n).fill(1);
  const speed: number[] = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const dt = (trackpoints[i]!.timestampMs - trackpoints[i - 1]!.timestampMs) / 1000;
    dtEff[i] = Math.max(dt, 1);
    dd[i] = Math.max(0, trackpoints[i]!.cumDistanceM - trackpoints[i - 1]!.cumDistanceM);
    speed[i] = dd[i]! / dtEff[i]!;
  }

  const moving = speed.slice(1).filter((v) => v >= 0.5 && v <= 15);
  const globalMedian = medianOf(moving);
  if (globalMedian === undefined || globalMedian > 6.5) return unchanged;

  const half = 12;
  const newDd = dd.slice();
  let capped = 0;
  for (let i = 1; i < n; i++) {
    if (speed[i]! <= 5.5) continue;
    const window: number[] = [];
    for (let j = Math.max(1, i - half); j <= Math.min(n - 1, i + half); j++) {
      if (j !== i && speed[j]! >= 0.5 && speed[j]! <= 15) window.push(speed[j]!);
    }
    const ref = medianOf(window) ?? globalMedian;
    const cap = Math.min(9.5, Math.max(5.5, 1.8 * ref));
    if (speed[i]! > cap) {
      newDd[i] = cap * dtEff[i]!;
      capped++;
    }
  }
  if (capped === 0) return unchanged;

  const out: TrackPoint[] = [];
  let cum = trackpoints[0]!.cumDistanceM;
  for (let i = 0; i < n; i++) {
    if (i > 0) cum += newDd[i]!;
    out.push({ ...trackpoints[i]!, cumDistanceM: Math.round(cum * 100) / 100 });
  }
  return {
    trackpoints: out,
    cappedSegmentCount: capped,
    rawMeters,
    cleanedMeters: Math.max(0, out[n - 1]!.cumDistanceM - out[0]!.cumDistanceM),
  };
}

// ---------------------------------------------------------------------------
// Unified half-open pause interval engine
// ---------------------------------------------------------------------------

export type PauseIntervalKind =
  | 'explicit'
  | 'segment_gap'
  | 'implicit_gap'
  | 'implicit_dwell'
  | 'pre_run';

/** Half-open `[startMs, endMs)` stopped-timer interval */
export interface PauseInterval {
  startMs: number;
  endMs: number;
  kind: PauseIntervalKind;
}

export interface PauseSliceOptions {
  /** Explicit timer stop intervals (FIT event mesg 21 stop/start pairs), half-open ms */
  explicitPauseIntervals?: ReadonlyArray<{ startMs: number; endMs: number }>;
  /** Indices (in `trackpoints`) of the first point of every `<trkseg>` after the first */
  segmentStartIndices?: ReadonlyArray<number>;
  /** Skip all implicit detection (gaps, dwell, pre-run); use when the track is too sparse vs. a watch summary */
  disableImplicitDetection?: boolean;
  /** Minimum inter-`<trkseg>` gap treated as a pause (default 5 s) */
  minSegmentGapSec?: number;
  /** Implicit stop gap: dt >= this with speed < implicitGapMaxSpeedMps (default 15 s) */
  implicitGapSec?: number;
  implicitGapMaxSpeedMps?: number;
  /** Sustained stationary GPS cluster minimum duration (default 10 s) and speed bound (default 0.4 m/s) */
  dwellMinSec?: number;
  dwellMaxSpeedMps?: number;
  /** Pre-run warm-up drift: speed bound (default 0.5 m/s) and minimum duration (default 5 s) */
  preRunMaxSpeedMps?: number;
  preRunMinSec?: number;
}

export interface PauseSliceResult {
  trackpoints: TrackPoint[];
  pauseIntervals: PauseInterval[];
  elapsedSec: number;
  movingSec: number;
  /** Union of all pause intervals clipped to the track (seconds) */
  pausedSec: number;
  trimmedPreRunPoints: number;
  implicitPauseCount: number;
  implicitPauseSec: number;
  /** Per-point flag: the interval ending at this point lies inside an implicit dwell / pre-run cluster */
  stationaryMask: boolean[];
}

function hasGeo(tp: TrackPoint): boolean {
  return (
    tp.lat !== undefined && tp.lon !== undefined && Number.isFinite(tp.lat) && Number.isFinite(tp.lon)
  );
}

function mergeIntervals(
  intervals: ReadonlyArray<{ startMs: number; endMs: number }>,
): Array<{ startMs: number; endMs: number }> {
  const sorted = intervals
    .filter((iv) => iv.endMs > iv.startMs)
    .slice()
    .sort((a, b) => a.startMs - b.startMs);
  const merged: Array<{ startMs: number; endMs: number }> = [];
  for (const iv of sorted) {
    const last = merged[merged.length - 1];
    if (last && iv.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, iv.endMs);
    } else {
      merged.push({ startMs: iv.startMs, endMs: iv.endMs });
    }
  }
  return merged;
}

function overlapMs(
  merged: ReadonlyArray<{ startMs: number; endMs: number }>,
  startMs: number,
  endMs: number,
): number {
  let total = 0;
  for (const iv of merged) {
    if (iv.endMs <= startMs) continue;
    if (iv.startMs >= endMs) break;
    total += Math.min(iv.endMs, endMs) - Math.max(iv.startMs, startMs);
  }
  return total;
}

/**
 * Merges explicit FIT timer stops, GPX multi-`<trkseg>` gaps, implicit stop gaps (>= 15 s, < 0.4 m/s),
 * sustained stationary clusters (>= 10 s, < 0.4 m/s) and pre-run stationary GPS warm-up drift into one
 * half-open interval set, flags `isPaused` non-destructively (no point is removed), and guarantees
 * `0 <= movingSec <= elapsedSec`.
 */
export function applyUnifiedPauseSlicing(
  trackpoints: readonly TrackPoint[],
  options: PauseSliceOptions = {},
): PauseSliceResult {
  const n = trackpoints.length;
  const out: TrackPoint[] = trackpoints.map((tp) => ({ ...tp }));
  const stationaryMask: boolean[] = new Array<boolean>(n).fill(false);
  const empty: PauseSliceResult = {
    trackpoints: out,
    pauseIntervals: [],
    elapsedSec: 0,
    movingSec: 0,
    pausedSec: 0,
    trimmedPreRunPoints: 0,
    implicitPauseCount: 0,
    implicitPauseSec: 0,
    stationaryMask,
  };
  if (n < 2) return empty;

  const minSegGap = options.minSegmentGapSec ?? 5;
  const implicitGapSec = options.implicitGapSec ?? 15;
  const implicitGapMaxSpeed = options.implicitGapMaxSpeedMps ?? 0.4;
  const dwellMinSec = options.dwellMinSec ?? 10;
  const dwellMaxSpeed = options.dwellMaxSpeedMps ?? 0.4;
  const preRunMaxSpeed = options.preRunMaxSpeedMps ?? 0.5;
  const preRunMinSec = options.preRunMinSec ?? 5;
  const disableImplicit = options.disableImplicitDetection === true;

  const t = (i: number): number => out[i]!.timestampMs;
  const dtSec = (i: number): number => (t(i) - t(i - 1)) / 1000;
  const ddM = (i: number): number => Math.max(0, out[i]!.cumDistanceM - out[i - 1]!.cumDistanceM);
  const disp = (i: number, j: number): number => {
    const a = out[i]!;
    const b = out[j]!;
    if (hasGeo(a) && hasGeo(b)) return haversineMeters(a.lat!, a.lon!, b.lat!, b.lon!);
    return Math.abs(b.cumDistanceM - a.cumDistanceM);
  };

  const intervals: PauseInterval[] = [];

  // 1. Explicit timer stops
  for (const iv of options.explicitPauseIntervals ?? []) {
    if (iv.endMs > iv.startMs) intervals.push({ startMs: iv.startMs, endMs: iv.endMs, kind: 'explicit' });
  }

  // 2. Multi-<trkseg> gaps
  for (const idx of options.segmentStartIndices ?? []) {
    if (idx <= 0 || idx >= n) continue;
    if (dtSec(idx) >= minSegGap) {
      intervals.push({ startMs: t(idx - 1), endMs: t(idx), kind: 'segment_gap' });
    }
  }

  const explicitMerged = mergeIntervals(intervals);

  // 3. Implicit stop gaps inside a single lap / segment
  let implicitPauseCount = 0;
  let implicitPauseSec = 0;
  const fullSkip: boolean[] = new Array<boolean>(n).fill(false);
  for (let i = 1; i < n && !disableImplicit; i++) {
    const dt = dtSec(i);
    if (dt >= implicitGapSec && ddM(i) / dt < implicitGapMaxSpeed) {
      const already = overlapMs(explicitMerged, t(i - 1), t(i));
      intervals.push({ startMs: t(i - 1), endMs: t(i), kind: 'implicit_gap' });
      fullSkip[i] = true;
      if (already < 0.5 * dt * 1000) {
        implicitPauseCount++;
        implicitPauseSec += dt;
      }
    }
  }

  // 4. Pre-run stationary warm-up drift (leading cluster before sustained running)
  let trimmedPreRunPoints = 0;
  if (!disableImplicit) {
    let j = 0;
    while (j + 1 < n) {
      const dur = (t(j + 1) - t(0)) / 1000;
      const limit = Math.min(10, Math.max(3.5, preRunMaxSpeed * dur));
      if (disp(0, j + 1) > limit) break;
      j++;
    }
    const dur = (t(j) - t(0)) / 1000;
    if (j >= 1 && dur >= preRunMinSec && j < n - 1) {
      const remainingProgress = out[n - 1]!.cumDistanceM - out[j]!.cumDistanceM;
      const remainingSec = (t(n - 1) - t(j)) / 1000;
      if (remainingProgress >= 30 && remainingProgress / Math.max(1, remainingSec) >= 0.8) {
        for (let i = 0; i <= j; i++) {
          out[i]!.isPaused = true;
          if (i > 0) {
            stationaryMask[i] = true;
            fullSkip[i] = true;
          }
        }
        trimmedPreRunPoints = j + 1;
        intervals.push({ startMs: t(0), endMs: t(j), kind: 'pre_run' });
      }
    }
  }

  // 5. Sustained stationary GPS clusters mid-run (>= 10 s, < 0.4 m/s)
  if (!disableImplicit) {
    const startAt = trimmedPreRunPoints > 0 ? trimmedPreRunPoints - 1 : 0;
    let i = startAt;
    while (i < n - 1) {
      let j = i;
      while (j + 1 < n) {
        const dur = (t(j + 1) - t(i)) / 1000;
        if (dur > 600) break;
        const limit = Math.min(10, Math.max(3.5, dwellMaxSpeed * dur));
        if (disp(i, j + 1) > limit) break;
        j++;
      }
      // Trim a restart ramp-up off the end of the cluster (steps faster than 2 m/s are running again)
      while (j > i + 1 && dtSec(j) > 0 && disp(j - 1, j) / dtSec(j) >= 2) j--;
      const dur = (t(j) - t(i)) / 1000;
      if (j > i && dur >= dwellMinSec) {
        for (let k = i + 1; k <= j; k++) {
          stationaryMask[k] = true;
          fullSkip[k] = true;
        }
        const existing = mergeIntervals(intervals);
        const already = overlapMs(existing, t(i), t(j));
        intervals.push({ startMs: t(i), endMs: t(j), kind: 'implicit_dwell' });
        if (already < 0.5 * dur * 1000) {
          implicitPauseCount++;
          implicitPauseSec += dur;
        }
        i = j;
      } else {
        i++;
      }
    }
  }

  const merged = mergeIntervals(intervals);
  const firstMs = t(0);
  const lastMs = t(n - 1);
  const elapsedMs = lastMs - firstMs;
  const elapsedSec = Math.max(0, Math.round(elapsedMs / 1000));
  const pausedMs = overlapMs(merged, firstMs, lastMs);

  // Moving time with half-open overlap subtraction
  let movingFloat = 0;
  let hasProgress = false;
  let streak = 0;
  for (let i = 1; i < n; i++) {
    const dt = dtSec(i);
    if (dt <= 0) continue;
    const dd = ddM(i);
    if (dd > 0) hasProgress = true;
    const ovSec = overlapMs(merged, t(i - 1), t(i)) / 1000;
    const origPaused = trackpoints[i]!.isPaused === true;
    if (origPaused || fullSkip[i]) {
      streak += dt;
      continue;
    }
    const eff = Math.max(0, dt - ovSec);
    if (ovSec >= 0.5 * dt) out[i]!.isPaused = true;
    if (eff <= 0) continue;
    if (dd / dt < 0.5) {
      streak += eff;
      if (streak < 3) movingFloat += eff;
    } else {
      streak = 0;
      movingFloat += eff;
    }
  }
  const movingSec = hasProgress
    ? Math.max(0, Math.min(elapsedSec, Math.round(movingFloat)))
    : Math.max(0, Math.min(elapsedSec, Math.round(Math.max(0, elapsedMs - pausedMs) / 1000)));

  // Flag points whose interval is a dwell (fullSkip) so downstream consumers skip them too
  for (let i = 1; i < n; i++) {
    if (fullSkip[i]) out[i]!.isPaused = true;
  }

  return {
    trackpoints: out,
    pauseIntervals: intervals,
    elapsedSec,
    movingSec,
    pausedSec: Math.round(pausedMs / 1000),
    trimmedPreRunPoints,
    implicitPauseCount,
    implicitPauseSec: Math.round(implicitPauseSec),
    stationaryMask,
  };
}

// ---------------------------------------------------------------------------
// Trackpoint reconstruction (spike cap -> pause slicing -> stationary distance removal)
// ---------------------------------------------------------------------------

export interface ReconstructOptions extends PauseSliceOptions {
  /** Run the global RTS trajectory smoother when the geo track is dense enough (default true) */
  rts?: boolean;
  /**
   * True when per-point `cumDistanceM` was itself derived from GPS geometry (GPX, or TCX/FIT without
   * per-point watch distances). Then the RTS curve distance replaces it. When false (watch-provided
   * per-point distances) the watch values are kept and RTS only feeds the audit (default true).
   */
  distanceFromGeometry?: boolean;
  /**
   * When the RTS curve distance replaces the per-point GPS-geometry distance:
   * - 'auto' (default): only for Smart Recording (P90 dt >= 2.5 s) tracks, where chord clipping under-measures curves;
   *   dense 1 Hz tracks keep the spike-capped Haversine distance and RTS is recorded in the audit only.
   * - 'always': every dense geometry-based track.  - 'never': audit only.
   */
  rtsDistancePolicy?: 'auto' | 'always' | 'never';
  elevationSource?: 'gps' | 'barometric';
}

export interface ReconstructionResult {
  trackpoints: TrackPoint[];
  pause: PauseSliceResult;
  rawTrackMeters: number;
  /** RTS-reconstructed curve distance when RTS ran, else the spike-capped / stationary-cleaned track distance */
  reconstructedMeters: number;
  cappedSegmentCount: number;
  stationaryMetersRemoved: number;
  /** RTS ran successfully (its distance is in `reconstructedMeters`) */
  rtsApplied: boolean;
  /** RTS curve distance replaced the per-point `cumDistanceM` carried by `trackpoints` */
  rtsReplaced: boolean;
  /** Distance carried by the returned trackpoints (last - first `cumDistanceM`) */
  trackMeters: number;
  /** RTS `qualityScore` (0..1) when RTS ran */
  rtsQuality?: number;
}

function medianGeoDtSec(tps: readonly TrackPoint[]): number | undefined {
  const dts: number[] = [];
  let prev: TrackPoint | undefined;
  for (const tp of tps) {
    if (!hasGeo(tp)) continue;
    if (prev) {
      const dt = (tp.timestampMs - prev.timestampMs) / 1000;
      if (dt > 0) dts.push(dt);
    }
    prev = tp;
  }
  return medianOf(dts);
}

/**
 * Full pre-reconciliation cleanup: caps multipath spike segments, applies the unified pause engine,
 * then (for dense geo tracks) runs the global RTS trajectory smoother which removes GPS zig-zag and the
 * ~3 % Smart-Recording chord-clipping under-measurement. When RTS does not apply, jitter distance
 * accumulated while stationary (pre-run drift / dwell clusters) is removed instead.
 * Timestamps, HR and cadence are never altered and no trackpoint is dropped.
 */
export function reconstructTrackpoints(
  trackpoints: readonly TrackPoint[],
  options: ReconstructOptions = {},
): ReconstructionResult {
  const rawTrackMeters =
    trackpoints.length > 0
      ? Math.max(0, trackpoints[trackpoints.length - 1]!.cumDistanceM - trackpoints[0]!.cumDistanceM)
      : 0;

  const spike = suppressMultipathSpikes(trackpoints);
  const pause = applyUnifiedPauseSlicing(spike.trackpoints, options);

  let stationaryRemoved = 0;
  let tps = pause.trackpoints;
  if (pause.stationaryMask.some(Boolean)) {
    const rebuilt: TrackPoint[] = [];
    let cum = tps[0]!.cumDistanceM;
    for (let i = 0; i < tps.length; i++) {
      if (i > 0) {
        const dd = Math.max(0, tps[i]!.cumDistanceM - tps[i - 1]!.cumDistanceM);
        if (pause.stationaryMask[i]) {
          stationaryRemoved += dd;
        } else {
          cum += dd;
        }
      }
      rebuilt.push({ ...tps[i]!, cumDistanceM: Math.round(cum * 100) / 100 });
    }
    tps = rebuilt;
  }

  const cleanedMeters =
    tps.length > 0 ? Math.max(0, tps[tps.length - 1]!.cumDistanceM - tps[0]!.cumDistanceM) : 0;
  let reconstructedMeters = cleanedMeters;
  let rtsApplied = false;
  let rtsReplaced = false;
  let rtsQuality: number | undefined;

  const geoCount = tps.reduce((acc, tp) => acc + (hasGeo(tp) ? 1 : 0), 0);
  const dtMedian = medianGeoDtSec(tps);
  const rtsEligible =
    options.rts !== false &&
    options.disableImplicitDetection !== true &&
    geoCount >= 4 &&
    dtMedian !== undefined &&
    dtMedian <= 12;
  if (rtsEligible) {
    try {
      // Feed RTS the pause-flagged (not distance-zeroed) points: it credits no movement across pauses
      const rts = reconstructTrajectoryRts(pause.trackpoints, {
        elevationSource: options.elevationSource ?? 'gps',
      });
      const meters = rts.reconstructedDistanceMeters;
      // Smoothing can only shorten a noisy track: reject an RTS result that exceeds the capped track by > 25 %
      const plausible =
        Number.isFinite(meters) &&
        meters > 0 &&
        (cleanedMeters <= 0 || meters <= cleanedMeters * 1.25 + 5) &&
        rts.trackpoints.length === tps.length;
      if (plausible) {
        rtsApplied = true;
        rtsQuality = rts.qualityScore;
        reconstructedMeters = meters;
        const policy = options.rtsDistancePolicy ?? 'auto';
        const replace =
          options.distanceFromGeometry !== false &&
          (policy === 'always' || (policy === 'auto' && detectSamplingMode(tps) === 'smart_recording'));
        if (replace) {
          rtsReplaced = true;
          const base = rts.trackpoints[0]?.cumDistanceM ?? 0;
          tps = rts.trackpoints.map((tp) => ({
            ...tp,
            cumDistanceM: Math.round(Math.max(0, tp.cumDistanceM - base) * 100) / 100,
          }));
          reconstructedMeters = tps[tps.length - 1]!.cumDistanceM;
        }
      }
    } catch {
      // Numerical failure: keep the spike-capped / stationary-cleaned distances
    }
  }

  return {
    trackpoints: tps,
    pause,
    rawTrackMeters,
    reconstructedMeters,
    cappedSegmentCount: spike.cappedSegmentCount,
    stationaryMetersRemoved: stationaryRemoved,
    rtsApplied,
    rtsReplaced,
    trackMeters: tps.length > 0 ? Math.max(0, tps[tps.length - 1]!.cumDistanceM - tps[0]!.cumDistanceM) : 0,
    rtsQuality,
  };
}

/**
 * True when the GPS track is far too sparse / short to judge stops against the watch summary distance
 * (e.g. 2 trackpoints for a 6 km run), so implicit stop detection must be skipped.
 */
export function isTrackSparseVsSummary(
  trackpoints: ReadonlyArray<Pick<TrackPoint, 'cumDistanceM'>>,
  summaryDistanceMeters: number | undefined,
): boolean {
  if (summaryDistanceMeters === undefined || !(summaryDistanceMeters > 0) || trackpoints.length === 0) return false;
  const track = trackpoints[trackpoints.length - 1]!.cumDistanceM - trackpoints[0]!.cumDistanceM;
  return track < 0.5 * summaryDistanceMeters;
}

// ---------------------------------------------------------------------------
// 3-tier authoritative distance reconciliation
// ---------------------------------------------------------------------------

export interface DistanceAuditInput {
  /** Tier 1: watch session / lap total (meters) when present */
  sourceTotalMeters?: number;
  rawTrackMeters?: number;
  reconstructedMeters?: number;
  /** Distance actually carried by the trackpoints (defaults to reconstructed ?? raw) */
  trackMeters?: number;
  /** True when the trackpoints carry the RTS-smoothed curve distance */
  reconstructedByRts?: boolean;
  /** RTS quality score (0..1) used as Tier-2 confidence */
  reconstructionConfidence?: number;
  /** Cleaned trackpoints used for loop detection (Tier 3) */
  trackpoints?: readonly TrackPoint[];
  trimmedPreRunPoints?: number;
  implicitPauseCount?: number;
  implicitPauseSec?: number;
  /** Apply a detected loop calibration as the selected distance (default false: audit only) */
  autoApplyLoopCalibration?: boolean;
  loopOptions?: LoopCalibrationOptions;
  skipLoopDetection?: boolean;
  notes?: string[];
}

const LOOP_APPLY_MIN_CONFIDENCE = 0.6;

export function buildDistanceAudit(input: DistanceAuditInput): ActivityDistanceAudit {
  const notes = (input.notes ?? []).slice();
  const round2 = (v: number): number => Math.round(v * 100) / 100;
  const source =
    input.sourceTotalMeters !== undefined &&
    Number.isFinite(input.sourceTotalMeters) &&
    input.sourceTotalMeters > 0
      ? input.sourceTotalMeters
      : undefined;
  const raw = input.rawTrackMeters !== undefined && input.rawTrackMeters > 0 ? input.rawTrackMeters : undefined;
  const recon =
    input.reconstructedMeters !== undefined && input.reconstructedMeters > 0
      ? input.reconstructedMeters
      : undefined;
  const track =
    input.trackMeters !== undefined && input.trackMeters > 0 ? input.trackMeters : (recon ?? raw);

  let selectedSource: ActivityDistanceAudit['selectedSource'];
  let selected: number;
  let confidence: number;

  const sourceSane =
    source !== undefined &&
    (track === undefined || track < 500 || (source / track >= 0.5 && source / track <= 2.0));
  if (source !== undefined && !sourceSane) {
    notes.push('Watch summary distance rejected: inconsistent with the GPS track by more than 2x');
  }

  if (source !== undefined && sourceSane) {
    selectedSource = 'watch_authoritative';
    selected = source;
    confidence = track !== undefined && Math.abs(source - track) / source > 0.15 ? 0.85 : 0.95;
    if (raw !== undefined && Math.abs(source - raw) / source > 0.05) {
      notes.push(
        `Watch distance ${Math.round(source)} m kept over raw GPS track ${Math.round(raw)} m (GPS zig-zag / multipath)`,
      );
    }
  } else if (track !== undefined) {
    const cleaned = raw !== undefined && Math.abs(raw - track) / Math.max(1, raw) > 0.005;
    selectedSource = cleaned || input.reconstructedByRts === true ? 'rts_reconstructed' : 'raw_track';
    selected = track;
    confidence =
      input.reconstructedByRts === true && input.reconstructionConfidence !== undefined
        ? Math.min(0.9, Math.max(0.5, input.reconstructionConfidence))
        : cleaned
          ? 0.7
          : 0.65;
  } else {
    selectedSource = 'raw_track';
    selected = 0;
    confidence = 0.3;
  }

  const audit: ActivityDistanceAudit = {
    selectedSource,
    selectedDistanceMeters: round2(selected),
    confidence,
  };
  if (source !== undefined) audit.sourceTotalMeters = round2(source);
  if (raw !== undefined) audit.rawTrackMeters = round2(raw);
  if (recon !== undefined) audit.reconstructedMeters = round2(recon);
  if (input.trimmedPreRunPoints) audit.trimmedPreRunPoints = input.trimmedPreRunPoints;
  if (input.implicitPauseCount) audit.implicitPauseCount = input.implicitPauseCount;
  if (input.implicitPauseSec) audit.implicitPauseSec = input.implicitPauseSec;

  // Tier 3: repeated-loop calibration candidate (attached non-destructively)
  if (!input.skipLoopDetection && input.trackpoints && input.trackpoints.length >= 40) {
    const loop = detectAndCalibrateRepeatedLoops(input.trackpoints, input.loopOptions);
    if (loop) {
      const { fullLapCount: _f, startPartialLoops: _s, endPartialLoops: _e, offLoopMeters: _o, lapLengthsMeters: _l, ...candidate } = loop;
      audit.loopCandidate = candidate;
      audit.loopCalibratedMeters = candidate.calibratedTotalMeters;
      if (input.autoApplyLoopCalibration === true) {
        if (selectedSource === 'watch_authoritative') {
          notes.push('Loop calibration not applied: watch-authoritative distance takes precedence');
        } else if (candidate.confidence >= LOOP_APPLY_MIN_CONFIDENCE && candidate.calibratedTotalMeters > 0) {
          audit.selectedSource = 'loop_calibrated';
          audit.selectedDistanceMeters = candidate.calibratedTotalMeters;
          audit.confidence = candidate.confidence;
          notes.push(`Loop calibration applied: ${candidate.reason}`);
        } else {
          notes.push('Loop calibration candidate confidence too low to apply');
        }
      } else {
        notes.push('Loop calibration candidate attached (not applied)');
      }
    }
  }

  if (
    recon !== undefined &&
    track !== undefined &&
    input.reconstructedByRts !== true &&
    Math.abs(recon - track) / Math.max(1, track) > 0.005
  ) {
    notes.push(`RTS-reconstructed distance ${Math.round(recon)} m recorded; per-point track distance ${Math.round(track)} m kept`);
  }

  if (notes.length > 0) audit.notes = notes;
  return audit;
}
