import { computeActivityAverageGap } from '../pace/gap';
import { computeElevationGainLoss, haversineMeters } from '../running/paceSmoother';
import type { ActivityRecord, ActivitySource, LapSplit, TrackPoint } from '../types';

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
  const name = activity.title?.trim() || `openRunner Run ${activity.startedAt.slice(0, 10)}`;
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
 */
export function buildKmSplitsFromTrackpoints(
  trackpoints: TrackPoint[],
  splitDistanceMeters = 1000,
): LapSplit[] {
  if (trackpoints.length < 2 || splitDistanceMeters <= 0) {
    return [];
  }

  const laps: LapSplit[] = [];
  let lapStartIndex = 0;
  let nextBoundaryM = splitDistanceMeters;

  const finalizeSlice = (startIdx: number, endIdx: number, label: string): LapSplit | null => {
    const startTp = trackpoints[startIdx];
    const endTp = trackpoints[endIdx];
    if (!startTp || !endTp) {
      return null;
    }

    const dist = Math.max(0, endTp.cumDistanceM - startTp.cumDistanceM);
    const elapsed = Math.max(0, (endTp.timestampMs - startTp.timestampMs) / 1000);
    if (dist <= 1 && elapsed <= 0) {
      return null;
    }

    let moving = 0;
    let hrSum = 0;
    let hrCount = 0;
    let maxHr = 0;
    let cadSum = 0;
    let cadCount = 0;

    for (let i = startIdx; i <= endIdx; i++) {
      const tp = trackpoints[i]!;
      if (i > startIdx) {
        const prev = trackpoints[i - 1]!;
        const dt = Math.max(0, (tp.timestampMs - prev.timestampMs) / 1000);
        const dd = Math.max(0, tp.cumDistanceM - prev.cumDistanceM);
        if (!tp.isPaused && (dt <= 0 || dd / dt >= 0.5 || dt < 3)) {
          moving += dt;
        }
      }
      if (tp.hrBpm !== undefined && tp.hrBpm > 0) {
        hrSum += tp.hrBpm;
        hrCount++;
        if (tp.hrBpm > maxHr) {
          maxHr = tp.hrBpm;
        }
      }
      if (tp.cadenceSpm !== undefined && tp.cadenceSpm > 0) {
        cadSum += tp.cadenceSpm;
        cadCount++;
      }
    }

    const movingSec = Math.round(moving);
    const elapsedSec = Math.round(elapsed);
    const paceTime = movingSec > 0 ? movingSec : elapsedSec;
    const rawLapGap = computeActivityAverageGap(trackpoints.slice(startIdx, endIdx + 1));

    return {
      lapIndex: laps.length,
      label,
      distanceMeters: Math.round(dist * 100) / 100,
      elapsedSec,
      movingSec,
      avgPaceSecPerKm: dist > 0 ? Math.round((paceTime / dist) * 1000) : 0,
      avgGapSecPerKm: rawLapGap !== null ? Math.round(rawLapGap) : undefined,
      avgHr: hrCount > 0 ? Math.round(hrSum / hrCount) : undefined,
      maxHr: hrCount > 0 ? Math.round(maxHr) : undefined,
      avgCadenceSpm: cadCount > 0 ? Math.round(cadSum / cadCount) : undefined,
    };
  };

  for (let i = 1; i < trackpoints.length; i++) {
    const tp = trackpoints[i]!;
    if (tp.cumDistanceM >= nextBoundaryM) {
      const lap = finalizeSlice(lapStartIndex, i, `KM ${laps.length + 1}`);
      if (lap) {
        laps.push(lap);
      }
      lapStartIndex = i;
      while (nextBoundaryM <= tp.cumDistanceM) {
        nextBoundaryM += splitDistanceMeters;
      }
    }
  }

  if (lapStartIndex < trackpoints.length - 1) {
    const finalLap = finalizeSlice(lapStartIndex, trackpoints.length - 1, `KM ${laps.length + 1}`);
    if (finalLap && finalLap.distanceMeters >= 5) {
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
    Math.abs(rawMax - targetDistanceMeters) / targetDistanceMeters <= 0.005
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

/**
 * Pure TypeScript GPX 1.1 parser with zero DOM / Node dependencies.
 * Works identically across React Native (Hermes), Web, and Node.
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
    cadenceSpm?: number;
  }> = [];

  let fallbackTimeMs = Date.now();
  const metadataTimeText = extractFirstTagText(gpxXml, 'time');
  if (metadataTimeText) {
    const parsedMeta = Date.parse(metadataTimeText);
    if (Number.isFinite(parsedMeta)) {
      fallbackTimeMs = parsedMeta;
    }
  }

  let match: RegExpExecArray | null;
  while ((match = trkptRegex.exec(gpxXml)) !== null) {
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

    const hrText = extractFirstTagText(body, 'hr|heartrate');
    const hrNum = hrText !== undefined ? Number(hrText) : undefined;
    const hrBpm =
      hrNum !== undefined && Number.isFinite(hrNum) && hrNum > 0 ? Math.round(hrNum) : undefined;

    const cadText = extractFirstTagText(body, 'cad|cadence');
    const cadNum = cadText !== undefined ? Number(cadText) : undefined;
    const cadenceSpm =
      cadNum !== undefined && Number.isFinite(cadNum) && cadNum > 0
        ? normalizeCadenceToSpm(cadNum, normalizeHalfCadence)
        : undefined;

    rawPoints.push({ lat, lon, elevationM, timestampMs, hrBpm, cadenceSpm });
  }

  if (rawPoints.length === 0) {
    throw new Error('GPX contains no valid trackpoints');
  }

  // Ensure chronological order
  rawPoints.sort((a, b) => a.timestampMs - b.timestampMs);

  let cumDistanceM = 0;
  const trackpoints: TrackPoint[] = rawPoints.map((pt, idx) => {
    if (idx > 0) {
      const prev = rawPoints[idx - 1]!;
      cumDistanceM += haversineMeters(prev.lat, prev.lon, pt.lat, pt.lon);
    }

    let smoothedPaceSecPerKm: number | undefined;
    if (idx > 0) {
      const prev = rawPoints[idx - 1]!;
      const dt = (pt.timestampMs - prev.timestampMs) / 1000;
      const dd = haversineMeters(prev.lat, prev.lon, pt.lat, pt.lon);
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
      smoothedPaceSecPerKm,
      hrBpm: pt.hrBpm,
      cadenceSpm: pt.cadenceSpm,
    };
  });

  const stats = computeTrackpointMetrics(trackpoints, elevationDeadbandM);
  const startedAt = new Date(trackpoints[0]!.timestampMs).toISOString();
  const endedAt = new Date(trackpoints[trackpoints.length - 1]!.timestampMs).toISOString();

  // Read optional track-level calibrated extensions (e.g. <totalDistance>, <cumulativeClimb>, <cumulativeDecrease>)
  const gpxHeaderOnly = gpxXml.replace(/<trkseg\b[\s\S]*?<\/trkseg>/gi, '');
  const extDistRaw = extractFirstTagText(gpxHeaderOnly, 'totalDistance');
  const extDistVal = extDistRaw !== undefined ? Number(extDistRaw) : Number.NaN;
  const distanceMeters =
    Number.isFinite(extDistVal) && extDistVal > 0
      ? Math.round(extDistVal * 100) / 100
      : stats.distanceMeters;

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

  const reconciledTrackpoints = reconcileTrackpointsToDistance(trackpoints, distanceMeters);
  const laps = buildKmSplitsFromTrackpoints(reconciledTrackpoints);

  const paceBaseSec = stats.movingSec > 0 ? stats.movingSec : stats.elapsedSec;
  const avgPaceSecPerKm =
    distanceMeters > 0 && paceBaseSec > 0
      ? Math.round((paceBaseSec / distanceMeters) * 1000)
      : stats.avgPaceSecPerKm;
  const rawAvgGap = computeActivityAverageGap(reconciledTrackpoints);
  const avgGapSecPerKm = rawAvgGap !== null ? Math.round(rawAvgGap) : undefined;

  return {
    id: options.id ?? `gpx_${reconciledTrackpoints[0]!.timestampMs}`,
    source: options.source ?? 'gpx_import',
    externalId: options.externalId,
    title,
    notes,
    startedAt,
    endedAt,
    elapsedSec: stats.elapsedSec,
    movingSec: stats.movingSec,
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
  };
}
