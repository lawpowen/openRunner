import {
  computeActivityAverageGap,
  despikeElevationStepJumps,
  smoothElevationByDistance,
} from '../pace/gap';
import { computeElevationGainLoss, haversineMeters } from '../running/paceSmoother';
import { alignTrackOvalTrajectory } from '../running/trackOvalAligner';
import type { ActivityRecord, ActivitySource, LapSplit, TrackPoint } from '../types';
import { toActivityDayKey } from '../utils/localDate';
import {
  buildDistanceAudit,
  detectSamplingMode,
  isTrackSparseVsSummary,
  normalizeStreamCadence,
  reconstructTrackpoints,
  resolveDeviceMeta,
} from './watchAdapter';

export interface ParseGpxOptions {
  /** Activity ID to assign; defaults to deterministic timestamp-based ID */
  id?: string;
  /** Override ActivitySource (default: 'gpx_import') */
  source?: ActivitySource;
  /** External dedup ID */
  externalId?: string;
  /** Convert half-cadence values (<= 115 strides/min) into full steps/min (default: true) */
  normalizeHalfCadence?: boolean;
  /** Elevation deadband in meters (default: 2) */
  elevationDeadbandM?: number;
  /** Apply a detected repeated-loop calibration as the selected distance (default: false, audit only) */
  autoApplyLoopCalibration?: boolean;
  /** Optional source file name used as a watch-brand hint */
  fileName?: string;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function unescapeXml(value: string): string {
  const unwrapped = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return unwrapped
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .trim();
}

export function normalizeCadenceToSpm(rawCadence: number, normalizeHalfCadence = true): number {
  const rounded = Math.round(rawCadence);
  if (rounded <= 0) {
    return 0;
  }
  if (normalizeHalfCadence && rounded <= 115) {
    return rounded * 2;
  }
  return rounded;
}

/**
 * Serializes an ActivityRecord into standard GPX 1.1 XML with Garmin TrackPointExtension
 * (`gpxtpx:hr` and `gpxtpx:cad`) for full interoperability with Strava, Garmin, and open tools.
 */
export function serializeActivityToGpx(activity: ActivityRecord): string {
  const name = activity.title?.trim() || `openRunner Run ${toActivityDayKey(activity.startedAt)}`;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="openRunner" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">',
    '  <metadata>',
    `    <name>${escapeXml(name)}</name>`,
    `    <time>${escapeXml(activity.startedAt)}</time>`,
  ];

  if (activity.notes) {
    lines.push(`    <desc>${escapeXml(activity.notes)}</desc>`);
  }
  lines.push('  </metadata>');
  lines.push('  <trk>');
  lines.push(`    <name>${escapeXml(name)}</name>`);
  lines.push('    <type>running</type>');
  lines.push('    <trkseg>');

  const trackpoints = activity.trackpoints ?? [];
  for (const tp of trackpoints) {
    if (
      tp.lat === undefined ||
      tp.lon === undefined ||
      !Number.isFinite(tp.lat) ||
      !Number.isFinite(tp.lon)
    ) {
      continue;
    }

    lines.push(`      <trkpt lat="${tp.lat.toFixed(7)}" lon="${tp.lon.toFixed(7)}">`);
    if (tp.elevationM !== undefined && Number.isFinite(tp.elevationM)) {
      lines.push(`        <ele>${tp.elevationM.toFixed(1)}</ele>`);
    }
    lines.push(`        <time>${new Date(tp.timestampMs).toISOString()}</time>`);

    const hasHr = tp.hrBpm !== undefined && Number.isFinite(tp.hrBpm) && tp.hrBpm > 0;
    const hasCad = tp.cadenceSpm !== undefined && Number.isFinite(tp.cadenceSpm) && tp.cadenceSpm > 0;
    if (hasHr || hasCad) {
      lines.push('        <extensions>');
      lines.push('          <gpxtpx:TrackPointExtension>');
      if (hasHr && tp.hrBpm !== undefined) {
        lines.push(`            <gpxtpx:hr>${Math.round(tp.hrBpm)}</gpxtpx:hr>`);
      }
      if (hasCad && tp.cadenceSpm !== undefined) {
        lines.push(`            <gpxtpx:cad>${Math.round(tp.cadenceSpm)}</gpxtpx:cad>`);
      }
      lines.push('          </gpxtpx:TrackPointExtension>');
      lines.push('        </extensions>');
    }
    lines.push('      </trkpt>');
  }

  lines.push('    </trkseg>');
  lines.push('  </trk>');
  lines.push('</gpx>');

  return lines.join('\n');
}

export interface ComputedTrackStats {
  distanceMeters: number;
  elapsedSec: number;
  movingSec: number;
  avgPaceSecPerKm: number;
  elevationGainMeters: number;
  elevationLossMeters: number;
  avgHr?: number;
  maxHr?: number;
  avgCadenceSpm?: number;
}

/**
 * Shared utility computing aggregate distance, moving/elapsed time, elevation gain/loss,
 * and HR/cadence averages from a finalized TrackPoint[] array.
 */
export function computeTrackpointMetrics(
  trackpoints: TrackPoint[],
  elevationDeadbandM = 2,
): ComputedTrackStats {
  if (trackpoints.length === 0) {
    return {
      distanceMeters: 0,
      elapsedSec: 0,
      movingSec: 0,
      avgPaceSecPerKm: 0,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
    };
  }

  const first = trackpoints[0]!;
  const last = trackpoints[trackpoints.length - 1]!;
  const distanceMeters = Math.round(last.cumDistanceM * 100) / 100;
  const elapsedSec = Math.max(0, Math.round((last.timestampMs - first.timestampMs) / 1000));

  let movingSecFloat = 0;
  let hasDistanceProgress = false;
  let lowSpeedStreakSec = 0;

  for (let i = 1; i < trackpoints.length; i++) {
    const prev = trackpoints[i - 1]!;
    const curr = trackpoints[i]!;
    const dt = Math.max(0, (curr.timestampMs - prev.timestampMs) / 1000);
    if (dt <= 0) {
      continue;
    }

    const dDist = Math.max(0, curr.cumDistanceM - prev.cumDistanceM);
    if (dDist > 0) {
      hasDistanceProgress = true;
    }

    const speed = dDist / dt;
    if (curr.isPaused) {
      lowSpeedStreakSec += dt;
      continue;
    }

    if (speed < 0.5) {
      lowSpeedStreakSec += dt;
      if (lowSpeedStreakSec < 3) {
        movingSecFloat += dt;
      }
    } else {
      lowSpeedStreakSec = 0;
      movingSecFloat += dt;
    }
  }

  const movingSec = hasDistanceProgress
    ? Math.max(0, Math.round(movingSecFloat))
    : elapsedSec;

  const paceBaseSec = movingSec > 0 ? movingSec : elapsedSec;
  const avgPaceSecPerKm =
    distanceMeters > 0 ? Math.round((paceBaseSec / distanceMeters) * 1000) : 0;

  const { gainMeters, lossMeters } = computeElevationGainLoss(
    trackpoints.map((tp) => tp.elevationM),
    elevationDeadbandM,
  );

  let hrSum = 0;
  let hrCount = 0;
  let maxHr = 0;
  let cadSum = 0;
  let cadCount = 0;

  for (const tp of trackpoints) {
    if (tp.hrBpm !== undefined && Number.isFinite(tp.hrBpm) && tp.hrBpm > 0) {
      hrSum += tp.hrBpm;
      hrCount++;
      if (tp.hrBpm > maxHr) {
        maxHr = tp.hrBpm;
      }
    }
    if (tp.cadenceSpm !== undefined && Number.isFinite(tp.cadenceSpm) && tp.cadenceSpm > 0) {
      cadSum += tp.cadenceSpm;
      cadCount++;
    }
  }

  return {
    distanceMeters,
    elapsedSec,
    movingSec,
    avgPaceSecPerKm,
    elevationGainMeters: gainMeters,
    elevationLossMeters: lossMeters,
    avgHr: hrCount > 0 ? Math.round(hrSum / hrCount) : undefined,
    maxHr: hrCount > 0 ? Math.round(maxHr) : undefined,
    avgCadenceSpm: cadCount > 0 ? Math.round(cadSum / cadCount) : undefined,
  };
}

/**
 * Generates standard 1 km splits (plus final partial km) from a TrackPoint sequence.
 * Split boundaries are located by sub-second linear interpolation inside the crossing interval
 * (looping when a sparse Smart Recording interval spans several boundaries), so every full split is
 * exactly `splitDistanceMeters` long and `0 <= movingSec <= elapsedSec` always holds.
 */
export function buildKmSplitsFromTrackpoints(
  trackpoints: TrackPoint[],
  splitDistanceMeters = 1000,
  unitLabel = 'KM',
): LapSplit[] {
  if (trackpoints.length < 2 || splitDistanceMeters <= 0) {
    return [];
  }

  interface SplitAccumulator {
    distM: number;
    elapsedMs: number;
    movingSec: number;
    hrSum: number;
    hrCount: number;
    maxHr: number;
    cadSum: number;
    cadCount: number;
    pts: TrackPoint[];
  }

  const newAcc = (pts: TrackPoint[]): SplitAccumulator => ({
    distM: 0,
    elapsedMs: 0,
    movingSec: 0,
    hrSum: 0,
    hrCount: 0,
    maxHr: 0,
    cadSum: 0,
    cadCount: 0,
    pts,
  });

  const addSample = (acc: SplitAccumulator, tp: TrackPoint): void => {
    if (tp.hrBpm !== undefined && tp.hrBpm > 0) {
      acc.hrSum += tp.hrBpm;
      acc.hrCount++;
      if (tp.hrBpm > acc.maxHr) {
        acc.maxHr = tp.hrBpm;
      }
    }
    if (tp.cadenceSpm !== undefined && tp.cadenceSpm > 0) {
      acc.cadSum += tp.cadenceSpm;
      acc.cadCount++;
    }
  };

  const laps: LapSplit[] = [];

  const finalizeAcc = (acc: SplitAccumulator): LapSplit | null => {
    const elapsed = acc.elapsedMs / 1000;
    if (acc.distM <= 1 && elapsed <= 0) {
      return null;
    }
    const elapsedSec = Math.max(0, Math.round(elapsed));
    const movingSec = Math.max(0, Math.min(elapsedSec, Math.round(acc.movingSec)));
    const paceTime = movingSec > 0 ? movingSec : elapsedSec;
    const rawLapGap = computeActivityAverageGap(acc.pts);
    return {
      lapIndex: laps.length,
      label: `${unitLabel} ${laps.length + 1}`,
      distanceMeters: Math.round(acc.distM * 100) / 100,
      elapsedSec,
      movingSec,
      avgPaceSecPerKm: acc.distM > 0 ? Math.round((paceTime / acc.distM) * 1000) : 0,
      avgGapSecPerKm: rawLapGap !== null ? Math.round(rawLapGap) : undefined,
      avgHr: acc.hrCount > 0 ? Math.round(acc.hrSum / acc.hrCount) : undefined,
      maxHr: acc.hrCount > 0 ? Math.round(acc.maxHr) : undefined,
      avgCadenceSpm: acc.cadCount > 0 ? Math.round(acc.cadSum / acc.cadCount) : undefined,
    };
  };

  const first = trackpoints[0]!;
  let acc = newAcc([first]);
  addSample(acc, first);
  let nextBoundaryM = first.cumDistanceM + splitDistanceMeters;

  for (let i = 1; i < trackpoints.length; i++) {
    const prev = trackpoints[i - 1]!;
    const curr = trackpoints[i]!;
    const dtMs = Math.max(0, curr.timestampMs - prev.timestampMs);
    const dt = dtMs / 1000;
    const dd = Math.max(0, curr.cumDistanceM - prev.cumDistanceM);
    const movingOk = !curr.isPaused && (dt <= 0 || dd / dt >= 0.5 || dt < 3);

    let consumed = 0;
    let crossed = false;
    while (dd > 0 && curr.cumDistanceM >= nextBoundaryM - 1e-9) {
      const frac = Math.min(1, Math.max(consumed, (nextBoundaryM - prev.cumDistanceM) / dd));
      const portion = frac - consumed;
      acc.distM += portion * dd;
      acc.elapsedMs += portion * dtMs;
      if (movingOk) {
        acc.movingSec += portion * dt;
      }
      if (acc.pts[acc.pts.length - 1] !== curr) {
        acc.pts.push(curr);
      }
      if (acc.hrCount === 0 && acc.cadCount === 0) {
        addSample(acc, curr);
      }
      const lap = finalizeAcc(acc);
      if (lap) {
        laps.push(lap);
      }
      acc = newAcc([prev, curr]);
      crossed = true;
      consumed = frac;
      nextBoundaryM += splitDistanceMeters;
    }

    const remaining = 1 - consumed;
    acc.distM += remaining * dd;
    acc.elapsedMs += remaining * dtMs;
    if (movingOk) {
      acc.movingSec += remaining * dt;
    }
    if (!crossed) {
      acc.pts.push(curr);
    }
    addSample(acc, curr);
  }

  const minTrailingDistM =
    laps.length === 0 ? 5 : Math.max(50, Math.round(splitDistanceMeters * 0.05));
  if (acc.distM >= minTrailingDistM) {
    const finalLap = finalizeAcc(acc);
    if (finalLap && finalLap.distanceMeters >= minTrailingDistM) {
      laps.push(finalLap);
    }
  }

  return laps;
}

function extractFirstTagText(xml: string, tagPattern: string): string | undefined {
  const re = new RegExp(`<(?:[\\w-]+:)?(?:${tagPattern})(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w-]+:)?(?:${tagPattern})>`, 'i');
  const match = re.exec(xml);
  if (!match || match[1] === undefined) {
    return undefined;
  }
  const text = unescapeXml(match[1]);
  return text.length > 0 ? text : undefined;
}

function extractAttrNumber(attrs: string, attrName: string): number | undefined {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*["']([^"']+)["']`, 'i');
  const match = re.exec(attrs);
  if (!match || match[1] === undefined) {
    return undefined;
  }
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : undefined;
}

/**
 * Proportionally reconciles `trackpoints[].cumDistanceM` (and per-point pace/GAP)
 * to an authoritative calibrated `targetDistanceMeters` (e.g. watch `<Lap><DistanceMeters>`
 * or user calibration) when unsmoothed 1Hz Haversine drift exceeds 0.5%.
 * Strictly preserves GPS coordinates, elevation, timestamps, HR, cadence, and monotonicity.
 */
export function reconcileTrackpointsToDistance(
  trackpoints: readonly TrackPoint[],
  targetDistanceMeters: number,
  toleranceFraction = 0.005,
): TrackPoint[] {
  if (
    trackpoints.length < 2 ||
    !Number.isFinite(targetDistanceMeters) ||
    targetDistanceMeters <= 0
  ) {
    return [...trackpoints];
  }

  const rawMax = trackpoints[trackpoints.length - 1]!.cumDistanceM;
  if (
    !Number.isFinite(rawMax) ||
    rawMax <= 0 ||
    Math.abs(rawMax - targetDistanceMeters) / targetDistanceMeters <= toleranceFraction
  ) {
    return [...trackpoints];
  }

  const scale = targetDistanceMeters / rawMax;
  const roundedTarget = Math.round(targetDistanceMeters * 100) / 100;
  let prevCum = 0;

  return trackpoints.map((tp, idx) => {
    const isLast = idx === trackpoints.length - 1;
    const rawScaled = isLast
      ? roundedTarget
      : Math.round(tp.cumDistanceM * scale * 100) / 100;
    const cumDistanceM = isLast
      ? Math.max(prevCum, roundedTarget)
      : Math.min(roundedTarget, Math.max(prevCum, rawScaled));
    prevCum = cumDistanceM;

    const smoothedPaceSecPerKm =
      tp.smoothedPaceSecPerKm !== undefined &&
      Number.isFinite(tp.smoothedPaceSecPerKm) &&
      tp.smoothedPaceSecPerKm > 0
        ? Math.round(tp.smoothedPaceSecPerKm / scale)
        : tp.smoothedPaceSecPerKm;

    const gapSecPerKm =
      tp.gapSecPerKm !== undefined &&
      Number.isFinite(tp.gapSecPerKm) &&
      tp.gapSecPerKm > 0
        ? Math.round(tp.gapSecPerKm / scale)
        : tp.gapSecPerKm;

    return {
      ...tp,
      cumDistanceM,
      ...(smoothedPaceSecPerKm !== undefined ? { smoothedPaceSecPerKm } : {}),
      ...(gapSecPerKm !== undefined ? { gapSecPerKm } : {}),
    };
  });
}

function interpolateTrackpointCumDist(
  trackpoints: readonly TrackPoint[],
  targetMs: number,
): number {
  if (trackpoints.length === 0) return 0;
  if (targetMs <= trackpoints[0]!.timestampMs) return trackpoints[0]!.cumDistanceM;
  const last = trackpoints[trackpoints.length - 1]!;
  if (targetMs >= last.timestampMs) return last.cumDistanceM;
  let lo = 0;
  let hi = trackpoints.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (trackpoints[mid]!.timestampMs <= targetMs) lo = mid;
    else hi = mid;
  }
  const a = trackpoints[lo]!;
  const b = trackpoints[hi]!;
  const span = b.timestampMs - a.timestampMs;
  if (span <= 0) return b.cumDistanceM;
  const frac = Math.min(1, Math.max(0, (targetMs - a.timestampMs) / span));
  return a.cumDistanceM + frac * (b.cumDistanceM - a.cumDistanceM);
}

function sliceTrackpointsForLap(
  trackpoints: readonly TrackPoint[],
  startMs: number,
  endMs: number,
  template: LapSplit,
): LapSplit {
  const startDist = interpolateTrackpointCumDist(trackpoints, startMs);
  const endDist = interpolateTrackpointCumDist(trackpoints, endMs);
  const distanceMeters = Math.max(0, Math.round((endDist - startDist) * 100) / 100);
  const elapsedSec = Math.max(0, Math.round((endMs - startMs) / 1000));

  let movingRaw = 0;
  let hrSum = 0;
  let hrCount = 0;
  let maxHr = 0;
  let cadSum = 0;
  let cadCount = 0;
  const slicePts: TrackPoint[] = [];

  for (let i = 0; i < trackpoints.length; i++) {
    const tp = trackpoints[i]!;
    if (tp.timestampMs >= startMs && tp.timestampMs <= endMs) {
      slicePts.push(tp);
      if (tp.hrBpm !== undefined && tp.hrBpm > 0) {
        hrSum += tp.hrBpm;
        hrCount++;
        if (tp.hrBpm > maxHr) maxHr = tp.hrBpm;
      }
      if (tp.cadenceSpm !== undefined && tp.cadenceSpm > 0) {
        cadSum += tp.cadenceSpm;
        cadCount++;
      }
    }
    if (i === 0) continue;
    const prev = trackpoints[i - 1]!;
    const segStart = Math.max(startMs, prev.timestampMs);
    const segEnd = Math.min(endMs, tp.timestampMs);
    if (segEnd <= segStart) continue;
    const segDt = (segEnd - segStart) / 1000;
    const fullDt = (tp.timestampMs - prev.timestampMs) / 1000;
    const dd = Math.max(0, tp.cumDistanceM - prev.cumDistanceM);
    const movingOk = !tp.isPaused && (fullDt <= 0 || dd / fullDt >= 0.5 || fullDt < 3);
    if (movingOk) {
      movingRaw += segDt;
    }
  }

  const movingSec = Math.max(0, Math.min(elapsedSec, Math.round(movingRaw)));
  const paceTime = movingSec > 0 ? movingSec : elapsedSec;
  const avgPaceSecPerKm =
    distanceMeters > 0 && paceTime > 0 ? Math.round((paceTime / distanceMeters) * 1000) : 0;
  const rawGap = slicePts.length >= 2 ? computeActivityAverageGap(slicePts) : null;
  const avgGapSecPerKm = rawGap !== null ? Math.round(rawGap) : undefined;

  return {
    lapIndex: template.lapIndex,
    label: template.label,
    ...(template.stepIndex !== undefined ? { stepIndex: template.stepIndex } : {}),
    startedAtMs: Math.round(startMs),
    endedAtMs: Math.round(endMs),
    distanceMeters,
    elapsedSec,
    movingSec,
    avgPaceSecPerKm,
    avgGapSecPerKm,
    avgHr: hrCount > 0 ? Math.round(hrSum / hrCount) : template.avgHr,
    maxHr: hrCount > 0 ? Math.round(maxHr) : template.maxHr,
    avgCadenceSpm: cadCount > 0 ? Math.round(cadSum / cadCount) : template.avgCadenceSpm,
  };
}

/**
 * Reconciles saved `laps` against authoritative activity distance, moving time, and trackpoints.
 * Fixes stale pre-RTS workout splits, missing per-lap HR, and manual/treadmill calibration drift.
 */
export function reconcileLapsWithActivity(
  laps: readonly LapSplit[],
  trackpoints: readonly TrackPoint[] | undefined,
  targetDistanceMeters: number,
  targetMovingSec?: number,
  forceRecompute = false,
): LapSplit[] {
  if (laps.length === 0) return [];

  const lapDistSum = laps.reduce((s, l) => s + Math.max(0, l.distanceMeters), 0);
  const lapElSum = laps.reduce((s, l) => s + Math.max(0, l.elapsedSec || l.movingSec), 0);
  const lapMovSum = laps.reduce((s, l) => s + Math.max(0, l.movingSec || l.elapsedSec), 0);
  const distDrift =
    targetDistanceMeters > 0 ? Math.abs(lapDistSum - targetDistanceMeters) / targetDistanceMeters : 0;
  const paceDrift = laps.some((l) => {
    const t = l.movingSec || l.elapsedSec;
    return l.distanceMeters > 0 && t > 0 && Math.abs(l.avgPaceSecPerKm - Math.round((t / l.distanceMeters) * 1000)) > 2;
  });

  if (trackpoints && trackpoints.length >= 2 && targetDistanceMeters > 0) {
    const rec = reconcileTrackpointsToDistance(trackpoints, targetDistanceMeters);
    const hasTrackHr = rec.some((tp) => tp.hrBpm !== undefined && tp.hrBpm > 0);
    const missingHr = hasTrackHr && laps.some((l) => !l.avgHr || l.avgHr <= 0);
    const needsTimeScale =
      targetMovingSec !== undefined && targetMovingSec > 0 && lapMovSum > 0 && Math.abs(lapMovSum - targetMovingSec) > 2;

    if (!forceRecompute && distDrift <= 0.01 && !missingHr && !paceDrift && !needsTimeScale) {
      return [...laps];
    }

    // Case A: explicit timestamps on every lap
    const allHaveTimestamps = laps.every(
      (l) =>
        l.startedAtMs !== undefined &&
        l.endedAtMs !== undefined &&
        Number.isFinite(l.startedAtMs) &&
        Number.isFinite(l.endedAtMs) &&
        l.endedAtMs > l.startedAtMs,
    );
    if (allHaveTimestamps) {
      return laps.map((lap) => sliceTrackpointsForLap(rec, lap.startedAtMs!, lap.endedAtMs!, lap));
    }

    // Case B: legacy laps without timestamps partitioned proportionally over [t0, tEnd]
    const t0 = rec[0]!.timestampMs;
    const tEnd = rec[rec.length - 1]!.timestampMs;
    const tpSpanSec = (tEnd - t0) / 1000;
    if (tpSpanSec > 0 && (lapElSum > 0 || lapMovSum > 0)) {
      const useMov =
        lapMovSum > 0 && Math.abs(lapMovSum - tpSpanSec) <= Math.abs(lapElSum - tpSpanSec);
      const weights = laps.map((l) =>
        Math.max(0, useMov ? l.movingSec || l.elapsedSec : l.elapsedSec || l.movingSec),
      );
      const weightSum = weights.reduce((a, b) => a + b, 0);
      if (weightSum > 0) {
        let curMs = t0;
        const sliced = laps.map((lap, idx) => {
          const endMs =
            idx === laps.length - 1
              ? tEnd
              : curMs + (weights[idx]! / weightSum) * (tEnd - t0);
          const out = sliceTrackpointsForLap(rec, curMs, Math.max(curMs, endMs), lap);
          curMs = Math.max(curMs, endMs);
          return out;
        });
        const slicedDistSum = sliced.reduce((s, l) => s + l.distanceMeters, 0);
        if (Math.abs(slicedDistSum - targetDistanceMeters) / targetDistanceMeters <= 0.02) {
          return sliced;
        }
      }
    }
  }

  // Case C: no trackpoints (manual/treadmill) or fallback proportional scaling
  const shouldScaleDist =
    lapDistSum > 0 && targetDistanceMeters > 0 && Math.abs(lapDistSum - targetDistanceMeters) / targetDistanceMeters > 0.005;
  const shouldScaleTime =
    targetMovingSec !== undefined && targetMovingSec > 0 && lapMovSum > 0 && Math.abs(lapMovSum - targetMovingSec) > 2;

  if (!shouldScaleDist && !shouldScaleTime && !paceDrift) {
    return [...laps];
  }

  const distScale = shouldScaleDist ? targetDistanceMeters / lapDistSum : 1;
  const timeScale = shouldScaleTime ? targetMovingSec! / lapMovSum : 1;
  const roundedTargetDist = Math.round(targetDistanceMeters * 100) / 100;
  let accDist = 0;

  return laps.map((lap, idx) => {
    const isLast = idx === laps.length - 1;
    const distanceMeters = shouldScaleDist
      ? isLast
        ? Math.max(0, Math.round((roundedTargetDist - accDist) * 100) / 100)
        : Math.round(lap.distanceMeters * distScale * 100) / 100
      : lap.distanceMeters;
    accDist += distanceMeters;

    const movingSec = shouldScaleTime
      ? Math.max(0, Math.round((lap.movingSec || lap.elapsedSec) * timeScale))
      : lap.movingSec;
    const elapsedSec = shouldScaleTime
      ? Math.max(movingSec, Math.round((lap.elapsedSec || lap.movingSec) * timeScale))
      : Math.max(movingSec, lap.elapsedSec);
    const paceTime = movingSec > 0 ? movingSec : elapsedSec;
    const avgPaceSecPerKm =
      distanceMeters > 0 && paceTime > 0
        ? Math.round((paceTime / distanceMeters) * 1000)
        : lap.avgPaceSecPerKm;

    return {
      ...lap,
      distanceMeters,
      movingSec,
      elapsedSec,
      avgPaceSecPerKm,
    };
  });
}

export interface ElevationSanitizationResult {
  changed: boolean;
  reason?: 'track_oval_flat' | 'datum_step_jumps' | 'gps_noise_gain';
  stepJumps: number;
  isTrackOval: boolean;
  activity: ActivityRecord;
}

/**
 * Automatically and idempotently heals corrupted GPS elevation on recorded activities:
 * - `track_oval_flat`: detected repeated 400m oval track flattened to median elevation (`0 m` gain/loss)
 * - `datum_step_jumps`: >= 3 physically impossible vertical jumps (dual-provider datum toggling)
 * - `gps_noise_gain`: non-barometric phone GPS whose saved climb grossly exceeds smoothed gain
 *
 * Strictly preserves genuine hilly road runs and watch barometric profiles.
 */
export function sanitizeActivityElevation(activity: ActivityRecord): ElevationSanitizationResult {
  const rawPts = activity.trackpoints;
  if (!rawPts || rawPts.length < 4) {
    return { changed: false, stepJumps: 0, isTrackOval: false, activity };
  }

  const basePts =
    activity.distanceMeters > 0
      ? reconcileTrackpointsToDistance(rawPts, activity.distanceMeters)
      : rawPts;
  const despiked = despikeElevationStepJumps(basePts);
  if (!Number.isFinite(despiked.medianEle)) {
    return { changed: false, stepJumps: 0, isTrackOval: false, activity };
  }

  const rawSpread = despiked.maxEle - despiked.minEle;
  const isTrackOval =
    activity.elevationGainMeters > 5 || activity.elevationLossMeters > 5 || rawSpread > 4
      ? alignTrackOvalTrajectory(basePts).applied
      : false;

  // Fast exit when neither flat-oval flattening nor jump despiking nor noisy gain applies
  if (!isTrackOval && despiked.stepJumps < 3) {
    const maybeNoisyPhoneGps =
      activity.source === 'phone_gps' &&
      activity.deviceMeta?.elevationSource !== 'barometric' &&
      activity.elevationGainMeters >= 25;
    if (!maybeNoisyPhoneGps) {
      return { changed: false, stepJumps: despiked.stepJumps, isTrackOval: false, activity };
    }
  }

  let reason: ElevationSanitizationResult['reason'];
  let smoothedEles: Array<number | undefined> = [];
  let smGain = activity.elevationGainMeters;
  let smLoss = activity.elevationLossMeters;

  if (
    isTrackOval &&
    (activity.elevationGainMeters > 5 || activity.elevationLossMeters > 5 || rawSpread > 4)
  ) {
    reason = 'track_oval_flat';
  } else {
    const despikedPts = basePts.map((tp, i) =>
      despiked.elevations[i] !== undefined ? { ...tp, elevationM: despiked.elevations[i] } : tp,
    );
    smoothedEles = smoothElevationByDistance(despikedPts, { elevationSource: 'gps' });
    const gl = computeElevationGainLoss(smoothedEles, 4);
    smGain = gl.gainMeters;
    smLoss = gl.lossMeters;
    if (despiked.stepJumps >= 3) {
      reason = 'datum_step_jumps';
    } else if (
      activity.source === 'phone_gps' &&
      activity.deviceMeta?.elevationSource !== 'barometric' &&
      activity.elevationGainMeters >= 25 &&
      activity.elevationGainMeters > Math.max(15, smGain * 2.5)
    ) {
      reason = 'gps_noise_gain';
    }
  }

  if (!reason) {
    return { changed: false, stepJumps: despiked.stepJumps, isTrackOval, activity };
  }

  const flatEle = Math.round(despiked.medianEle * 10) / 10;
  let elevationModified = false;
  const cleanedTrackpoints: TrackPoint[] = basePts.map((tp, i) => {
    const origEle = tp.elevationM;
    if (origEle === undefined || !Number.isFinite(origEle)) {
      return tp;
    }
    const nextEle =
      reason === 'track_oval_flat'
        ? flatEle
        : smoothedEles[i] !== undefined && Number.isFinite(smoothedEles[i])
          ? Math.round(smoothedEles[i]! * 10) / 10
          : origEle;
    if (Math.abs(nextEle - origEle) > 0.05) {
      elevationModified = true;
    }
    return nextEle === origEle ? tp : { ...tp, elevationM: nextEle };
  });

  const nextGain = reason === 'track_oval_flat' ? 0 : smGain;
  const nextLoss = reason === 'track_oval_flat' ? 0 : smLoss;
  const avgGapRaw = computeActivityAverageGap(cleanedTrackpoints);
  const nextAvgGap =
    avgGapRaw !== null && avgGapRaw > 0 ? Math.round(avgGapRaw) : activity.avgGapSecPerKm;

  const changed =
    elevationModified ||
    nextGain !== activity.elevationGainMeters ||
    nextLoss !== activity.elevationLossMeters ||
    nextAvgGap !== activity.avgGapSecPerKm;

  if (!changed) {
    return { changed: false, stepJumps: despiked.stepJumps, isTrackOval, activity };
  }

  const nextLaps = reconcileLapsWithActivity(
    activity.laps,
    cleanedTrackpoints,
    activity.distanceMeters,
    activity.movingSec || activity.elapsedSec,
    true,
  );

  return {
    changed: true,
    reason,
    stepJumps: despiked.stepJumps,
    isTrackOval,
    activity: {
      ...activity,
      elevationGainMeters: nextGain,
      elevationLossMeters: nextLoss,
      avgGapSecPerKm: nextAvgGap,
      laps: nextLaps,
      trackpoints: cleanedTrackpoints,
    },
  };
}

function extractGpxHeaderAttr(xml: string, attrName: string): string | undefined {
  const root = /<gpx\b([^>]*)>/i.exec(xml);
  if (!root || root[1] === undefined) {
    return undefined;
  }
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(root[1]);
  const val = m?.[1] ?? m?.[2];
  return val && val.trim().length > 0 ? unescapeXml(val.trim()) : undefined;
}

/** Brand-specific XML namespace URIs (the generic Garmin / topografix / w3 schemas are shared by every writer) */
function collectBrandNamespaceHints(xml: string): string[] {
  const rootMatch = /<(?:gpx|TrainingCenterDatabase)\b([^>]*)>/i.exec(xml);
  const attrs = rootMatch?.[1] ?? '';
  const hints: string[] = [];
  const re = /xmlns(?::[\w-]+)?\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrs)) !== null) {
    const uri = m[1] ?? m[2] ?? '';
    if (uri && !/garmin\.com|topografix\.com|w3\.org/i.test(uri)) {
      hints.push(uri);
    }
  }
  return hints;
}

/**
 * Pure TypeScript GPX 1.1 parser with zero DOM / Node dependencies.
 * Works identically across React Native (Hermes), Web, and Node.
 *
 * Normalizes Apple / Huawei / Garmin / Xiaomi-Zepp / Suunto / Polar / COROS / Stryd exports:
 * multi-`<trkseg>` gaps become half-open pauses, implicit stops and warm-up drift are flagged
 * non-destructively, cadence is normalized once per stream, and distance is arbitrated in 3 tiers.
 */
export function parseGpxActivity(gpxXml: string, options: ParseGpxOptions = {}): ActivityRecord {
  const normalizeHalfCadence = options.normalizeHalfCadence ?? true;
  const elevationDeadbandM = options.elevationDeadbandM ?? 2;

  // Prefer <trk><name> over <metadata><name>
  const trkBlockMatch = /<trk\b[^>]*>([\s\S]*?)<\/trk>/i.exec(gpxXml);
  const trkInner = trkBlockMatch?.[1] ?? gpxXml;
  // Strip <trkseg> before checking track-level <name> so waypoint/other names aren't picked up
  const trkHeaderOnly = trkInner.replace(/<trkseg\b[\s\S]*?<\/trkseg>/gi, '');
  const title =
    extractFirstTagText(trkHeaderOnly, 'name') ??
    extractFirstTagText(gpxXml, 'name') ??
    'Imported GPX Run';
  const notes =
    extractFirstTagText(trkHeaderOnly, 'desc') ?? extractFirstTagText(gpxXml, 'desc');

  const trkptRegex = /<trkpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/trkpt>)/gi;

  const rawPoints: Array<{
    lat: number;
    lon: number;
    elevationM?: number;
    timestampMs: number;
    hrBpm?: number;
    rawCadence?: number;
    segment: number;
  }> = [];

  let fallbackTimeMs = Date.now();
  const metadataTimeText = extractFirstTagText(gpxXml, 'time');
  if (metadataTimeText) {
    const parsedMeta = Date.parse(metadataTimeText);
    if (Number.isFinite(parsedMeta)) {
      fallbackTimeMs = parsedMeta;
    }
  }

  // Parse every <trkseg> separately so inter-segment gaps survive into the pause engine
  const segBlocks: string[] = [];
  const segRegex = /<trkseg\b[^>]*>([\s\S]*?)<\/trkseg>/gi;
  let segMatch: RegExpExecArray | null;
  while ((segMatch = segRegex.exec(gpxXml)) !== null) {
    segBlocks.push(segMatch[1] ?? '');
  }
  if (segBlocks.length === 0) {
    segBlocks.push(gpxXml);
  }

  segBlocks.forEach((segXml, segment) => {
    trkptRegex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = trkptRegex.exec(segXml)) !== null) {
      const attrs = match[1] ?? '';
      const body = match[2] ?? '';

      const lat = extractAttrNumber(attrs, 'lat');
      const lon = extractAttrNumber(attrs, 'lon');
      if (lat === undefined || lon === undefined) {
        continue;
      }

      const eleText = extractFirstTagText(body, 'ele');
      const eleNum = eleText !== undefined ? Number(eleText) : undefined;
      const elevationM = eleNum !== undefined && Number.isFinite(eleNum) ? eleNum : undefined;

      const timeText = extractFirstTagText(body, 'time');
      let timestampMs: number;
      if (timeText !== undefined) {
        const parsed = Date.parse(timeText);
        timestampMs = Number.isFinite(parsed)
          ? parsed
          : fallbackTimeMs + rawPoints.length * 1000;
      } else {
        timestampMs = fallbackTimeMs + rawPoints.length * 1000;
      }

      const hrText = extractFirstTagText(body, 'hr|heartrate|heart_rate|heartratebpm');
      const hrNum = hrText !== undefined ? Number(hrText) : undefined;
      const hrBpm =
        hrNum !== undefined && Number.isFinite(hrNum) && hrNum > 0 ? Math.round(hrNum) : undefined;

      const cadText = extractFirstTagText(body, 'cad|cadence|runcadence');
      const cadNum = cadText !== undefined ? Number(cadText) : undefined;
      const rawCadence = cadNum !== undefined && Number.isFinite(cadNum) && cadNum > 0 ? cadNum : undefined;

      rawPoints.push({ lat, lon, elevationM, timestampMs, hrBpm, rawCadence, segment });
    }
  });

  if (rawPoints.length === 0) {
    throw new Error('GPX contains no valid trackpoints');
  }

  // Ensure chronological order (stable, so segment order is preserved for equal timestamps)
  rawPoints.sort((a, b) => a.timestampMs - b.timestampMs);

  const segmentStartIndices: number[] = [];
  for (let i = 1; i < rawPoints.length; i++) {
    if (rawPoints[i]!.segment !== rawPoints[i - 1]!.segment) {
      segmentStartIndices.push(i);
    }
  }

  let cumDistanceM = 0;
  const initialTrackpoints: TrackPoint[] = rawPoints.map((pt, idx) => {
    let smoothedPaceSecPerKm: number | undefined;
    if (idx > 0) {
      const prev = rawPoints[idx - 1]!;
      const dd = haversineMeters(prev.lat, prev.lon, pt.lat, pt.lon);
      cumDistanceM += dd;
      const dt = (pt.timestampMs - prev.timestampMs) / 1000;
      if (dt > 0 && dd / dt > 0.5 && dd / dt <= 11) {
        smoothedPaceSecPerKm = Math.round((dt / dd) * 1000);
      }
    }

    return {
      seq: idx,
      timestampMs: pt.timestampMs,
      lat: pt.lat,
      lon: pt.lon,
      elevationM: pt.elevationM,
      cumDistanceM: Math.round(cumDistanceM * 100) / 100,
      isPaused: false,
      smoothedPaceSecPerKm,
      hrBpm: pt.hrBpm,
    };
  });

  // Optional track-level calibrated extensions (e.g. <totalDistance>) from the header outside <trkseg>
  const gpxHeaderOnly = gpxXml.replace(/<trkseg\b[\s\S]*?<\/trkseg>/gi, '');
  const extDistRaw = extractFirstTagText(gpxHeaderOnly, 'totalDistance');
  const extDistVal = extDistRaw !== undefined ? Number(extDistRaw) : Number.NaN;
  const sourceTotalMeters =
    Number.isFinite(extDistVal) && extDistVal > 0 ? Math.round(extDistVal * 100) / 100 : undefined;

  // Spike cap -> unified pause slicing -> stationary jitter removal (non-destructive to points)
  const prelimMeta = resolveDeviceMeta({
    sourceFormat: 'gpx',
    creator: extractGpxHeaderAttr(gpxXml, 'creator'),
    textHints: [extractFirstTagText(gpxXml, 'src'), title, options.fileName, ...collectBrandNamespaceHints(gpxXml)],
    hasElevation: true,
  });
  const recon = reconstructTrackpoints(initialTrackpoints, {
    segmentStartIndices,
    disableImplicitDetection: isTrackSparseVsSummary(initialTrackpoints, sourceTotalMeters),
    distanceFromGeometry: true,
    elevationSource: prelimMeta.elevationSource === 'barometric' ? 'barometric' : 'gps',
  });

  // Brand + stream-level cadence normalization (decided once for the whole stream)
  const creator = extractGpxHeaderAttr(gpxXml, 'creator');
  const srcText = extractFirstTagText(gpxXml, 'src');
  const brandHints = [
    srcText,
    title,
    options.fileName,
    ...collectBrandNamespaceHints(gpxXml),
  ];
  const brand = resolveDeviceMeta({
    sourceFormat: 'gpx',
    creator,
    textHints: brandHints,
  }).brand;

  const speedSamples = recon.trackpoints.map((tp, i) => {
    if (i === 0) return undefined;
    const prev = recon.trackpoints[i - 1]!;
    const dt = (tp.timestampMs - prev.timestampMs) / 1000;
    return dt > 0 && dt <= 10 ? (tp.cumDistanceM - prev.cumDistanceM) / dt : undefined;
  });
  const cadence = normalizeStreamCadence({
    samples: rawPoints.map((pt, i) => ({ rawCadence: pt.rawCadence, speedMps: speedSamples[i] })),
    sourceFormat: 'gpx',
    brand,
    normalizeHalfCadence,
  });

  const trackpoints: TrackPoint[] = recon.trackpoints.map((tp, i) => ({
    ...tp,
    cadenceSpm: cadence.cadenceSpm[i],
  }));

  const stats = computeTrackpointMetrics(trackpoints, elevationDeadbandM);
  const startedAt = new Date(trackpoints[0]!.timestampMs).toISOString();
  const endedAt = new Date(trackpoints[trackpoints.length - 1]!.timestampMs).toISOString();

  // Read optional track-level calibrated extensions (e.g. <totalDistance>, <cumulativeClimb>, <cumulativeDecrease>)

  const extClimbRaw = extractFirstTagText(gpxHeaderOnly, 'cumulativeClimb');
  const extClimbVal = extClimbRaw !== undefined ? Number(extClimbRaw) : Number.NaN;
  const elevationGainMeters =
    Number.isFinite(extClimbVal) && extClimbVal >= 0
      ? Math.round(extClimbVal * 10) / 10
      : stats.elevationGainMeters;

  const extDecreaseRaw = extractFirstTagText(gpxHeaderOnly, 'cumulativeDecrease');
  const extDecreaseVal = extDecreaseRaw !== undefined ? Number(extDecreaseRaw) : Number.NaN;
  const elevationLossMeters =
    Number.isFinite(extDecreaseVal) && extDecreaseVal >= 0
      ? Math.round(extDecreaseVal * 10) / 10
      : stats.elevationLossMeters;

  const distanceAudit = buildDistanceAudit({
    sourceTotalMeters,
    rawTrackMeters: recon.rawTrackMeters,
    reconstructedMeters: recon.reconstructedMeters,
    trackMeters: stats.distanceMeters,
    reconstructedByRts: recon.rtsReplaced,
    reconstructionConfidence: recon.rtsQuality,
    trackpoints,
    trimmedPreRunPoints: recon.pause.trimmedPreRunPoints,
    implicitPauseCount: recon.pause.implicitPauseCount,
    implicitPauseSec: recon.pause.implicitPauseSec,
    autoApplyLoopCalibration: options.autoApplyLoopCalibration,
    notes:
      recon.cappedSegmentCount > 0
        ? [`Suppressed ${recon.cappedSegmentCount} multipath spike segment(s) before scaling`]
        : undefined,
  });
  const distanceMeters =
    distanceAudit.selectedDistanceMeters > 0 ? distanceAudit.selectedDistanceMeters : stats.distanceMeters;

  const elapsedSec = recon.pause.elapsedSec;
  const movingSec = Math.max(0, Math.min(elapsedSec, recon.pause.movingSec));

  const reconciledTrackpoints = reconcileTrackpointsToDistance(trackpoints, distanceMeters, recon.rtsReplaced ? 0 : 0.005);
  const laps = buildKmSplitsFromTrackpoints(reconciledTrackpoints);

  const paceBaseSec = movingSec > 0 ? movingSec : elapsedSec;
  const avgPaceSecPerKm =
    distanceMeters > 0 && paceBaseSec > 0
      ? Math.round((paceBaseSec / distanceMeters) * 1000)
      : stats.avgPaceSecPerKm;
  const rawAvgGap = computeActivityAverageGap(reconciledTrackpoints);
  const avgGapSecPerKm = rawAvgGap !== null ? Math.round(rawAvgGap) : undefined;

  const deviceMeta = resolveDeviceMeta({
    sourceFormat: 'gpx',
    creator,
    textHints: brandHints,
    samplingMode: detectSamplingMode(trackpoints),
    hasElevation: trackpoints.some((tp) => tp.elevationM !== undefined),
    cadenceUnitInferred: cadence.inferred,
  });

  return {
    id: options.id ?? `gpx_${reconciledTrackpoints[0]!.timestampMs}`,
    source: options.source ?? 'gpx_import',
    externalId: options.externalId,
    title,
    notes,
    startedAt,
    endedAt,
    elapsedSec,
    movingSec,
    distanceMeters,
    avgPaceSecPerKm,
    avgGapSecPerKm,
    elevationGainMeters,
    elevationLossMeters,
    avgHr: stats.avgHr,
    maxHr: stats.maxHr,
    avgCadenceSpm: stats.avgCadenceSpm,
    laps,
    trackpoints: reconciledTrackpoints,
    deviceMeta,
    distanceAudit,
  };
}
