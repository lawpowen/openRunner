import { computeActivityAverageGap } from '../pace/gap';
import { haversineMeters } from '../running/paceSmoother';
import type { ActivityRecord, ActivitySource, LapSplit, TrackPoint } from '../types';
import {
  buildKmSplitsFromTrackpoints,
  computeTrackpointMetrics,
  normalizeCadenceToSpm,
  reconcileTrackpointsToDistance,
  unescapeXml,
} from './gpx';

/** FIT epoch: 1989-12-31T00:00:00Z in Unix milliseconds */
export const FIT_EPOCH_MS = Date.UTC(1989, 11, 31, 0, 0, 0);

const SEMICIRCLES_TO_DEGREES = 180 / 2147483648;

const FIT_CRC_TABLE: readonly number[] = [
  0x0000, 0xcc01, 0xd801, 0x1400,
  0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401,
  0x5000, 0x9c01, 0x8801, 0x4400,
];

/**
 * Computes standard Garmin FIT CRC-16 over `bytes[start..end)`.
 */
export function computeFitCrc(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const byte = bytes[i]!;
    let tmp = FIT_CRC_TABLE[crc & 0x0f]!;
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ FIT_CRC_TABLE[byte & 0x0f]!;

    tmp = FIT_CRC_TABLE[crc & 0x0f]!;
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ FIT_CRC_TABLE[(byte >> 4) & 0x0f]!;
  }
  return crc & 0xffff;
}

export interface ParseTcxOptions {
  id?: string;
  source?: ActivitySource;
  externalId?: string;
  title?: string;
  normalizeHalfCadence?: boolean;
  elevationDeadbandM?: number;
}

export interface ParseFitOptions {
  id?: string;
  source?: ActivitySource;
  externalId?: string;
  title?: string;
  normalizeHalfCadence?: boolean;
  elevationDeadbandM?: number;
  /** Skip strict CRC-16 verification if set to true (default: false) */
  ignoreCrc?: boolean;
}

function extractTag(xml: string, tagName: string): string | undefined {
  const re = new RegExp(
    `<(?:[\\w-]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tagName}>`,
    'i',
  );
  const match = re.exec(xml);
  if (!match || match[1] === undefined) {
    return undefined;
  }
  const text = unescapeXml(match[1]);
  return text.length > 0 ? text : undefined;
}

function extractNumberTag(xml: string, tagName: string): number | undefined {
  const raw = extractTag(xml, tagName);
  if (raw === undefined) {
    return undefined;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function extractAttr(attrs: string, attrName: string): string | undefined {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = re.exec(attrs);
  const val = match?.[1] ?? match?.[2];
  return val && val.trim().length > 0 ? unescapeXml(val.trim()) : undefined;
}

/**
 * Extracts heart-rate BPM from either standard nested TCX (`<HeartRateBpm><Value>140</Value></HeartRateBpm>`)
 * or flat numeric exports (`<HeartRateBpm>140</HeartRateBpm>`).
 */
function extractHrTag(xml: string, tagName: string): number | undefined {
  const block = extractTag(xml, tagName);
  if (block === undefined) {
    return undefined;
  }
  const nested = extractNumberTag(block, 'Value');
  const direct = nested ?? Number(block.trim());
  return Number.isFinite(direct) && direct > 0 ? Math.round(direct) : undefined;
}

function deriveCadenceFromSteps(steps: number | undefined, durationSec: number | undefined): number | undefined {
  if (steps === undefined || durationSec === undefined || steps <= 0 || durationSec <= 0) {
    return undefined;
  }
  const spm = Math.round(steps / (durationSec / 60));
  return spm >= 60 && spm <= 260 ? spm : undefined;
}

/**
 * Pure TypeScript TCX (Training Center XML) parser with zero DOM / Node dependencies.
 * Supports full GPS/sensor Trackpoints as well as indoor/treadmill summary-only `<Lap>` exports
 * (including flat `<HeartRateBpm>` and `<Steps>` tags).
 */
export function parseTcxActivity(tcxXml: string, options: ParseTcxOptions = {}): ActivityRecord {
  const normalizeHalfCadence = options.normalizeHalfCadence ?? true;
  const elevationDeadbandM = options.elevationDeadbandM ?? 2;

  const activityIdText = extractTag(tcxXml, 'Id');
  const activityStartMs = activityIdText ? Date.parse(activityIdText) : Number.NaN;
  const notes = extractTag(tcxXml, 'Notes');
  const title =
    notes ||
    options.title?.trim() ||
    (activityIdText ? `TCX Run ${activityIdText.slice(0, 10)}` : 'Imported TCX Run');

  const lapRegex = /<Lap\b([^>]*)>([\s\S]*?)<\/Lap>/gi;
  const lapBlocks: Array<{ attrs: string; body: string }> = [];
  let lapMatch: RegExpExecArray | null;
  while ((lapMatch = lapRegex.exec(tcxXml)) !== null) {
    lapBlocks.push({ attrs: lapMatch[1] ?? '', body: lapMatch[2] ?? '' });
  }

  const rawPoints: Array<{
    timestampMs: number;
    lat?: number;
    lon?: number;
    elevationM?: number;
    distanceM?: number;
    hrBpm?: number;
    cadenceSpm?: number;
    lapIndex: number;
  }> = [];

  const parsedLapMeta: Array<{
    startTimeMs?: number;
    totalTimeSeconds?: number;
    distanceMeters?: number;
    avgHr?: number;
    maxHr?: number;
    avgCadenceSpm?: number;
    steps?: number;
    climbMeters?: number;
    decreaseMeters?: number;
  }> = [];

  const parseTrackpointsFromBlock = (blockXml: string, lapIndex: number): void => {
    const tpRegex = /<Trackpoint\b[^>]*>([\s\S]*?)<\/Trackpoint>/gi;
    let tpMatch: RegExpExecArray | null;
    while ((tpMatch = tpRegex.exec(blockXml)) !== null) {
      const body = tpMatch[1] ?? '';
      const timeText = extractTag(body, 'Time');
      if (!timeText) {
        continue;
      }
      const timestampMs = Date.parse(timeText);
      if (!Number.isFinite(timestampMs)) {
        continue;
      }

      const posBlock = extractTag(body, 'Position');
      const lat = posBlock ? extractNumberTag(posBlock, 'LatitudeDegrees') : undefined;
      const lon = posBlock ? extractNumberTag(posBlock, 'LongitudeDegrees') : undefined;
      const elevationM = extractNumberTag(body, 'AltitudeMeters');
      const distanceM = extractNumberTag(body, 'DistanceMeters');

      const hrBpm = extractHrTag(body, 'HeartRateBpm');

      const cadRaw =
        extractNumberTag(body, 'RunCadence') ?? extractNumberTag(body, 'Cadence');
      const cadenceSpm =
        cadRaw !== undefined && cadRaw > 0
          ? normalizeCadenceToSpm(cadRaw, normalizeHalfCadence)
          : undefined;

      rawPoints.push({
        timestampMs,
        lat,
        lon,
        elevationM,
        distanceM,
        hrBpm,
        cadenceSpm,
        lapIndex,
      });
    }
  };

  if (lapBlocks.length > 0) {
    lapBlocks.forEach((lapBlock, idx) => {
      // Strip <Track> elements to read lap-level summary tags cleanly
      const headerOnly = lapBlock.body.replace(/<Track\b[\s\S]*?<\/Track>/gi, '');
      const lapStartText = extractAttr(lapBlock.attrs, 'StartTime');
      const lapStartMs = lapStartText ? Date.parse(lapStartText) : Number.NaN;
      const totalTimeSeconds = extractNumberTag(headerOnly, 'TotalTimeSeconds');
      const distanceMeters = extractNumberTag(headerOnly, 'DistanceMeters');
      const avgHr =
        extractHrTag(headerOnly, 'AverageHeartRateBpm') ??
        extractHrTag(headerOnly, 'HeartRateBpm');
      const maxHr = extractHrTag(headerOnly, 'MaximumHeartRateBpm');
      const cadRaw =
        extractNumberTag(headerOnly, 'RunCadence') ?? extractNumberTag(headerOnly, 'Cadence');
      const steps = extractNumberTag(headerOnly, 'Steps');
      const climbMeters = extractNumberTag(headerOnly, 'CumulativeClimb');
      const decreaseMeters = extractNumberTag(headerOnly, 'CumulativeDecrease');
      const avgCadenceSpm =
        cadRaw !== undefined && cadRaw > 0
          ? normalizeCadenceToSpm(cadRaw, normalizeHalfCadence)
          : deriveCadenceFromSteps(steps, totalTimeSeconds);

      parsedLapMeta.push({
        startTimeMs: Number.isFinite(lapStartMs) ? lapStartMs : undefined,
        totalTimeSeconds,
        distanceMeters,
        avgHr,
        maxHr,
        avgCadenceSpm,
        steps,
        climbMeters,
        decreaseMeters,
      });
      parseTrackpointsFromBlock(lapBlock.body, idx);
    });
  } else {
    parseTrackpointsFromBlock(tcxXml, 0);
  }

  // Compute lap-level aggregate summary for indoor/treadmill fallback
  const lapTotalTimeSec = parsedLapMeta.reduce((acc, m) => acc + (m.totalTimeSeconds ?? 0), 0);
  const lapTotalDistM = parsedLapMeta.reduce((acc, m) => acc + (m.distanceMeters ?? 0), 0);
  const lapTotalSteps = parsedLapMeta.reduce((acc, m) => acc + (m.steps ?? 0), 0);
  const hasLapClimb = parsedLapMeta.some((m) => m.climbMeters !== undefined);
  const lapTotalClimbM = hasLapClimb
    ? Math.round(parsedLapMeta.reduce((acc, m) => acc + (m.climbMeters ?? 0), 0) * 10) / 10
    : undefined;
  const hasLapDecrease = parsedLapMeta.some((m) => m.decreaseMeters !== undefined);
  const lapTotalDecreaseM = hasLapDecrease
    ? Math.round(parsedLapMeta.reduce((acc, m) => acc + (m.decreaseMeters ?? 0), 0) * 10) / 10
    : undefined;

  let lapHrWeightedSum = 0;
  let lapHrWeight = 0;
  let lapMaxHr: number | undefined;
  let lapCadWeightedSum = 0;
  let lapCadWeight = 0;

  for (const m of parsedLapMeta) {
    const weight = m.totalTimeSeconds && m.totalTimeSeconds > 0 ? m.totalTimeSeconds : 1;
    if (m.avgHr !== undefined && m.avgHr > 0) {
      lapHrWeightedSum += m.avgHr * weight;
      lapHrWeight += weight;
    }
    if (m.maxHr !== undefined && (lapMaxHr === undefined || m.maxHr > lapMaxHr)) {
      lapMaxHr = m.maxHr;
    }
    if (m.avgCadenceSpm !== undefined && m.avgCadenceSpm > 0) {
      lapCadWeightedSum += m.avgCadenceSpm * weight;
      lapCadWeight += weight;
    }
  }

  const summaryAvgHr = lapHrWeight > 0 ? Math.round(lapHrWeightedSum / lapHrWeight) : undefined;
  const summaryAvgCadence =
    lapCadWeight > 0
      ? Math.round(lapCadWeightedSum / lapCadWeight)
      : deriveCadenceFromSteps(lapTotalSteps, lapTotalTimeSec);

  // Path A: Summary-only TCX (e.g. indoor / treadmill watch export with <Lap> metrics but no <Trackpoint>s)
  if (rawPoints.length === 0) {
    const hasLapMetrics =
      parsedLapMeta.length > 0 && (lapTotalTimeSec > 0 || lapTotalDistM > 0);
    if (!hasLapMetrics) {
      throw new Error('TCX contains no valid trackpoints or lap summary data');
    }

    const startMs =
      parsedLapMeta.find((m) => m.startTimeMs !== undefined)?.startTimeMs ??
      (Number.isFinite(activityStartMs) ? activityStartMs : Date.now());
    const elapsedSec = Math.max(0, Math.round(lapTotalTimeSec));
    const movingSec = elapsedSec;
    const distanceMeters = Math.round(lapTotalDistM * 100) / 100;
    const avgPaceSecPerKm =
      distanceMeters > 0 && elapsedSec > 0 ? Math.round((elapsedSec / distanceMeters) * 1000) : 0;

    const laps: LapSplit[] = parsedLapMeta.map((meta, idx) => {
      const dist = Math.round((meta.distanceMeters ?? 0) * 100) / 100;
      const sec = Math.max(0, Math.round(meta.totalTimeSeconds ?? 0));
      return {
        lapIndex: idx,
        label: parsedLapMeta.length === 1 ? 'Total' : `Lap ${idx + 1}`,
        stepIndex: idx,
        distanceMeters: dist,
        elapsedSec: sec,
        movingSec: sec,
        avgPaceSecPerKm: dist > 0 && sec > 0 ? Math.round((sec / dist) * 1000) : 0,
        avgHr: meta.avgHr,
        maxHr: meta.maxHr,
        avgCadenceSpm: meta.avgCadenceSpm,
      };
    });

    const startedAt = new Date(startMs).toISOString();
    const endedAt = new Date(startMs + elapsedSec * 1000).toISOString();

    return {
      id: options.id ?? `tcx_${startMs}`,
      source: options.source ?? 'tcx_import',
      externalId: options.externalId,
      title,
      notes,
      startedAt,
      endedAt,
      elapsedSec,
      movingSec,
      distanceMeters,
      avgPaceSecPerKm,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
      avgHr: summaryAvgHr,
      maxHr: lapMaxHr,
      avgCadenceSpm: summaryAvgCadence,
      laps,
      trackpoints: [],
    };
  }

  rawPoints.sort((a, b) => a.timestampMs - b.timestampMs);

  let cumDistanceM = 0;
  let lastLat: number | undefined;
  let lastLon: number | undefined;

  const trackpoints: TrackPoint[] = rawPoints.map((pt, idx) => {
    if (pt.distanceM !== undefined && pt.distanceM >= cumDistanceM) {
      cumDistanceM = pt.distanceM;
    } else if (
      pt.lat !== undefined &&
      pt.lon !== undefined &&
      lastLat !== undefined &&
      lastLon !== undefined
    ) {
      cumDistanceM += haversineMeters(lastLat, lastLon, pt.lat, pt.lon);
    }

    if (pt.lat !== undefined && pt.lon !== undefined) {
      lastLat = pt.lat;
      lastLon = pt.lon;
    }

    return {
      seq: idx,
      timestampMs: pt.timestampMs,
      lat: pt.lat,
      lon: pt.lon,
      elevationM: pt.elevationM,
      cumDistanceM: Math.round(cumDistanceM * 100) / 100,
      hrBpm: pt.hrBpm,
      cadenceSpm: pt.cadenceSpm,
      stepIndex: lapBlocks.length > 1 ? pt.lapIndex : undefined,
    };
  });

  const stats = computeTrackpointMetrics(trackpoints, elevationDeadbandM);

  // Prefer watch-calibrated <Lap><DistanceMeters> and <TotalTimeSeconds> when present (matches FIT session),
  // falling back to trackpoint Haversine metrics when absent.
  const distanceMeters =
    lapTotalDistM > 0
      ? Math.round(lapTotalDistM * 100) / 100
      : stats.distanceMeters;
  const elapsedSec =
    stats.elapsedSec > 0 ? stats.elapsedSec : Math.round(lapTotalTimeSec);
  const movingSec =
    lapTotalTimeSec > 0 ? Math.round(lapTotalTimeSec) : stats.movingSec > 0 ? stats.movingSec : elapsedSec;
  const avgPaceSecPerKm =
    distanceMeters > 0 && movingSec > 0
      ? Math.round((movingSec / distanceMeters) * 1000)
      : stats.avgPaceSecPerKm;

  const reconciledTrackpoints = reconcileTrackpointsToDistance(trackpoints, distanceMeters);

  // Use TCX <Lap> metadata when multiple laps are present; otherwise compute 1km splits
  let laps: LapSplit[];
  if (parsedLapMeta.length > 1) {
    laps = parsedLapMeta.map((meta, idx) => {
      const lapPts = reconciledTrackpoints.filter((tp) => tp.stepIndex === idx);
      const lapStats = computeTrackpointMetrics(lapPts, elevationDeadbandM);
      const dist = meta.distanceMeters ?? lapStats.distanceMeters;
      const elapsed =
        meta.totalTimeSeconds !== undefined ? Math.round(meta.totalTimeSeconds) : lapStats.elapsedSec;
      const moving = lapStats.movingSec > 0 ? lapStats.movingSec : elapsed;
      return {
        lapIndex: idx,
        label: `Lap ${idx + 1}`,
        stepIndex: idx,
        distanceMeters: Math.round(dist * 100) / 100,
        elapsedSec: elapsed,
        movingSec: moving,
        avgPaceSecPerKm: dist > 0 ? Math.round((moving / dist) * 1000) : 0,
        avgHr: meta.avgHr !== undefined ? Math.round(meta.avgHr) : lapStats.avgHr,
        maxHr: meta.maxHr !== undefined ? Math.round(meta.maxHr) : lapStats.maxHr,
        avgCadenceSpm: lapStats.avgCadenceSpm ?? meta.avgCadenceSpm,
      };
    });
  } else {
    laps = buildKmSplitsFromTrackpoints(reconciledTrackpoints);
  }

  const startedAt = new Date(reconciledTrackpoints[0]!.timestampMs).toISOString();
  const endedAt = new Date(reconciledTrackpoints[reconciledTrackpoints.length - 1]!.timestampMs).toISOString();
  const rawAvgGap = computeActivityAverageGap(reconciledTrackpoints);
  const avgGapSecPerKm = rawAvgGap !== null ? Math.round(rawAvgGap) : undefined;
  const resolvedAvgHr = stats.avgHr ?? summaryAvgHr;

  return {
    id: options.id ?? `tcx_${reconciledTrackpoints[0]!.timestampMs}`,
    source: options.source ?? 'tcx_import',
    hrSource: resolvedAvgHr !== undefined && resolvedAvgHr > 0 ? 'tcx_merge' : undefined,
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
    elevationGainMeters: lapTotalClimbM ?? stats.elevationGainMeters,
    elevationLossMeters: lapTotalDecreaseM ?? stats.elevationLossMeters,
    avgHr: resolvedAvgHr,
    maxHr: stats.maxHr ?? lapMaxHr,
    avgCadenceSpm: stats.avgCadenceSpm ?? summaryAvgCadence,
    laps,
    trackpoints: reconciledTrackpoints,
  };
}

// ---------------------------------------------------------------------------
// Lightweight pure-TS binary Garmin / Xiaomi .FIT v1/v2 parser
// ---------------------------------------------------------------------------

interface FitFieldDef {
  fieldDefNum: number;
  size: number;
  baseType: number;
}

interface FitLocalDefinition {
  globalMesgNum: number;
  littleEndian: boolean;
  fields: FitFieldDef[];
  devDataBytes: number;
}

interface DecodedFitRecord {
  timestampSec?: number;
  latDeg?: number;
  lonDeg?: number;
  altitudeM?: number;
  enhancedAltitudeM?: number;
  distanceM?: number;
  heartRate?: number;
  cadence?: number;
  fractionalCadence?: number;
  speedMps?: number;
}

interface DecodedFitSession {
  startTimeSec?: number;
  timestampSec?: number;
  totalElapsedSec?: number;
  totalTimerSec?: number;
  totalDistanceM?: number;
  avgHr?: number;
  maxHr?: number;
  avgCadence?: number;
  totalAscentM?: number;
  totalDescentM?: number;
}

interface DecodedFitLap {
  totalElapsedSec?: number;
  totalTimerSec?: number;
  totalDistanceM?: number;
  avgHr?: number;
  maxHr?: number;
  avgCadence?: number;
}

function readFitFieldValue(
  view: DataView,
  offset: number,
  size: number,
  baseType: number,
  littleEndian: boolean,
): number | undefined {
  const typeId = baseType & 0x1f;
  if (offset + size > view.byteLength) {
    return undefined;
  }

  switch (typeId) {
    case 0: // enum
    case 2: // uint8
      if (size < 1) return undefined;
      {
        const v = view.getUint8(offset);
        return v === 0xff ? undefined : v;
      }
    case 1: // sint8
      if (size < 1) return undefined;
      {
        const v = view.getInt8(offset);
        return v === 0x7f ? undefined : v;
      }
    case 3: // sint16
      if (size < 2) return undefined;
      {
        const v = view.getInt16(offset, littleEndian);
        return v === 0x7fff ? undefined : v;
      }
    case 4: // uint16
      if (size < 2) return undefined;
      {
        const v = view.getUint16(offset, littleEndian);
        return v === 0xffff ? undefined : v;
      }
    case 5: // sint32
      if (size < 4) return undefined;
      {
        const v = view.getInt32(offset, littleEndian);
        return v === 0x7fffffff ? undefined : v;
      }
    case 6: // uint32
      if (size < 4) return undefined;
      {
        const v = view.getUint32(offset, littleEndian);
        return v === 0xffffffff ? undefined : v;
      }
    case 8: // float32
      if (size < 4) return undefined;
      {
        const raw = view.getUint32(offset, littleEndian);
        if (raw === 0xffffffff) return undefined;
        const v = view.getFloat32(offset, littleEndian);
        return Number.isFinite(v) ? v : undefined;
      }
    case 9: // float64
      if (size < 8) return undefined;
      {
        const v = view.getFloat64(offset, littleEndian);
        return Number.isFinite(v) ? v : undefined;
      }
    case 10: // uint8z
      if (size < 1) return undefined;
      {
        const v = view.getUint8(offset);
        return v === 0x00 ? undefined : v;
      }
    case 11: // uint16z
      if (size < 2) return undefined;
      {
        const v = view.getUint16(offset, littleEndian);
        return v === 0x0000 ? undefined : v;
      }
    case 12: // uint32z
      if (size < 4) return undefined;
      {
        const v = view.getUint32(offset, littleEndian);
        return v === 0x00000000 ? undefined : v;
      }
    default:
      return undefined;
  }
}

/**
 * Pure TypeScript binary Garmin / Xiaomi `.FIT` (v1 & v2) activity parser.
 * Decodes `record` (mesg 20), `lap` (mesg 19), and `session` (mesg 18) messages,
 * supporting both standard and compressed-timestamp headers, little/big endian
 * architectures, FIT v2 developer data skipping, and CRC-16 validation.
 */
export function parseFitActivity(
  buffer: Uint8Array,
  options: ParseFitOptions = {},
): ActivityRecord {
  const normalizeHalfCadence = options.normalizeHalfCadence ?? true;
  const elevationDeadbandM = options.elevationDeadbandM ?? 2;
  const ignoreCrc = options.ignoreCrc ?? false;

  if (buffer.byteLength < 14) {
    throw new Error('Invalid FIT file: buffer shorter than minimum 14-byte header + CRC');
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const headerSize = view.getUint8(0);
  if (headerSize < 12 || headerSize > buffer.byteLength) {
    throw new Error(`Invalid FIT header size: ${headerSize}`);
  }

  // Verify ".FIT" ASCII signature at bytes 8..11
  if (
    buffer[8] !== 0x2e ||
    buffer[9] !== 0x46 ||
    buffer[10] !== 0x49 ||
    buffer[11] !== 0x54
  ) {
    throw new Error('Invalid FIT file: missing ".FIT" magic signature');
  }

  const dataSize = view.getUint32(4, true);
  const dataEnd = headerSize + dataSize;
  if (dataEnd > buffer.byteLength) {
    throw new Error(
      `Invalid FIT file: declared data size (${dataSize}) exceeds buffer length (${buffer.byteLength})`,
    );
  }

  // Header CRC-16 verification (when 14-byte header has non-zero CRC)
  if (!ignoreCrc && headerSize >= 14) {
    const headerCrc = view.getUint16(12, true);
    if (headerCrc !== 0) {
      const expectedHeaderCrc = computeFitCrc(buffer, 0, 12);
      if (headerCrc !== expectedHeaderCrc) {
        throw new Error(
          `FIT header CRC mismatch: expected 0x${expectedHeaderCrc.toString(16)}, got 0x${headerCrc.toString(16)}`,
        );
      }
    }
  }

  // Trailing file CRC-16 verification
  if (!ignoreCrc && dataEnd + 2 <= buffer.byteLength) {
    const fileCrc = view.getUint16(dataEnd, true);
    const fullCrc = computeFitCrc(buffer, 0, dataEnd);
    const dataOnlyCrc = computeFitCrc(buffer, headerSize, dataEnd);
    if (fileCrc !== fullCrc && fileCrc !== dataOnlyCrc) {
      throw new Error(
        `FIT file CRC mismatch: expected 0x${fullCrc.toString(16)}, got 0x${fileCrc.toString(16)}`,
      );
    }
  }

  const localDefinitions = new Map<number, FitLocalDefinition>();
  const records: DecodedFitRecord[] = [];
  const sessions: DecodedFitSession[] = [];
  const fitLaps: DecodedFitLap[] = [];

  let offset = headerSize;
  let lastTimestampSec = 0;

  while (offset < dataEnd) {
    const recordHeader = buffer[offset++]!;
    const isCompressedTimestamp = (recordHeader & 0x80) !== 0;

    let isDefinition = false;
    let hasDevData = false;
    let localMesgType = 0;
    let compressedTimestampSec: number | undefined;

    if (isCompressedTimestamp) {
      localMesgType = (recordHeader >> 5) & 0x03;
      const timeOffset = recordHeader & 0x1f;
      const base = lastTimestampSec & ~0x1f;
      if (timeOffset >= (lastTimestampSec & 0x1f)) {
        compressedTimestampSec = base + timeOffset;
      } else {
        compressedTimestampSec = base + timeOffset + 0x20;
      }
      lastTimestampSec = compressedTimestampSec;
    } else {
      isDefinition = (recordHeader & 0x40) !== 0;
      hasDevData = (recordHeader & 0x20) !== 0;
      localMesgType = recordHeader & 0x0f;
    }

    if (isDefinition) {
      if (offset + 5 > dataEnd) {
        break;
      }
      offset += 1; // reserved byte
      const architecture = buffer[offset++]!;
      const littleEndian = architecture === 0;
      const globalMesgNum = view.getUint16(offset, littleEndian);
      offset += 2;
      const numFields = buffer[offset++]!;

      if (offset + numFields * 3 > dataEnd) {
        break;
      }

      const fields: FitFieldDef[] = [];
      for (let i = 0; i < numFields; i++) {
        const fieldDefNum = buffer[offset++]!;
        const size = buffer[offset++]!;
        const baseType = buffer[offset++]!;
        fields.push({ fieldDefNum, size, baseType });
      }

      let devDataBytes = 0;
      if (hasDevData && offset < dataEnd) {
        const numDevFields = buffer[offset++]!;
        for (let i = 0; i < numDevFields && offset + 3 <= dataEnd; i++) {
          offset += 1; // field number
          const devSize = buffer[offset++]!;
          offset += 1; // dev data index
          devDataBytes += devSize;
        }
      }

      localDefinitions.set(localMesgType, {
        globalMesgNum,
        littleEndian,
        fields,
        devDataBytes,
      });
      continue;
    }

    // Data message
    const def = localDefinitions.get(localMesgType);
    if (!def) {
      throw new Error(`FIT stream referenced undefined local message type ${localMesgType}`);
    }

    const totalRecordBytes =
      def.fields.reduce((acc, f) => acc + f.size, 0) + def.devDataBytes;
    if (offset + totalRecordBytes > dataEnd) {
      break;
    }

    if (def.globalMesgNum === 20) {
      // record message
      const rec: DecodedFitRecord = {
        timestampSec: compressedTimestampSec,
      };
      for (const field of def.fields) {
        const val = readFitFieldValue(view, offset, field.size, field.baseType, def.littleEndian);
        offset += field.size;
        if (val === undefined) {
          continue;
        }
        switch (field.fieldDefNum) {
          case 253:
            rec.timestampSec = val;
            lastTimestampSec = val;
            break;
          case 0:
            rec.latDeg = val * SEMICIRCLES_TO_DEGREES;
            break;
          case 1:
            rec.lonDeg = val * SEMICIRCLES_TO_DEGREES;
            break;
          case 2:
            rec.altitudeM = val / 5 - 500;
            break;
          case 3:
            rec.heartRate = val;
            break;
          case 4:
            rec.cadence = val;
            break;
          case 5:
            rec.distanceM = val / 100;
            break;
          case 6:
            rec.speedMps = val / 1000;
            break;
          case 53:
            rec.fractionalCadence = val / 128;
            break;
          case 73:
            rec.speedMps = val / 1000;
            break;
          case 78:
            rec.enhancedAltitudeM = val / 5 - 500;
            break;
          default:
            break;
        }
      }
      offset += def.devDataBytes;
      records.push(rec);
    } else if (def.globalMesgNum === 18) {
      // session message
      const sess: DecodedFitSession = {};
      for (const field of def.fields) {
        const val = readFitFieldValue(view, offset, field.size, field.baseType, def.littleEndian);
        offset += field.size;
        if (val === undefined) {
          continue;
        }
        switch (field.fieldDefNum) {
          case 253:
            sess.timestampSec = val;
            lastTimestampSec = val;
            break;
          case 2:
            sess.startTimeSec = val;
            break;
          case 7:
            sess.totalElapsedSec = val / 1000;
            break;
          case 8:
            sess.totalTimerSec = val / 1000;
            break;
          case 9:
            sess.totalDistanceM = val / 100;
            break;
          case 16:
            sess.avgHr = val;
            break;
          case 17:
            sess.maxHr = val;
            break;
          case 18:
            sess.avgCadence = val;
            break;
          case 22:
            sess.totalAscentM = val;
            break;
          case 23:
            sess.totalDescentM = val;
            break;
          default:
            break;
        }
      }
      offset += def.devDataBytes;
      sessions.push(sess);
    } else if (def.globalMesgNum === 19) {
      // lap message
      const lap: DecodedFitLap = {};
      for (const field of def.fields) {
        const val = readFitFieldValue(view, offset, field.size, field.baseType, def.littleEndian);
        offset += field.size;
        if (val === undefined) {
          continue;
        }
        switch (field.fieldDefNum) {
          case 253:
            lastTimestampSec = val;
            break;
          case 7:
            lap.totalElapsedSec = val / 1000;
            break;
          case 8:
            lap.totalTimerSec = val / 1000;
            break;
          case 9:
            lap.totalDistanceM = val / 100;
            break;
          case 15:
            lap.avgHr = val;
            break;
          case 16:
            lap.maxHr = val;
            break;
          case 17:
            lap.avgCadence = val;
            break;
          default:
            break;
        }
      }
      offset += def.devDataBytes;
      fitLaps.push(lap);
    } else {
      // Other message types (file_id, event, device_info, etc.): check field 253 for timestamp sync
      for (const field of def.fields) {
        if (field.fieldDefNum === 253) {
          const val = readFitFieldValue(view, offset, field.size, field.baseType, def.littleEndian);
          if (val !== undefined) {
            lastTimestampSec = val;
          }
        }
        offset += field.size;
      }
      offset += def.devDataBytes;
    }
  }

  if (records.length === 0 && sessions.length === 0) {
    throw new Error('FIT file contains no record or session messages');
  }

  const session = sessions[0];
  let cumDistanceM = 0;
  let prevLat: number | undefined;
  let prevLon: number | undefined;

  const trackpoints: TrackPoint[] = records
    .filter((r) => r.timestampSec !== undefined)
    .map((r, idx) => {
      if (r.distanceM !== undefined && r.distanceM >= cumDistanceM) {
        cumDistanceM = r.distanceM;
      } else if (
        r.latDeg !== undefined &&
        r.lonDeg !== undefined &&
        prevLat !== undefined &&
        prevLon !== undefined
      ) {
        cumDistanceM += haversineMeters(prevLat, prevLon, r.latDeg, r.lonDeg);
      }

      if (r.latDeg !== undefined && r.lonDeg !== undefined) {
        prevLat = r.latDeg;
        prevLon = r.lonDeg;
      }

      const elevationM = r.enhancedAltitudeM ?? r.altitudeM;
      const rawCad =
        r.cadence !== undefined ? r.cadence + (r.fractionalCadence ?? 0) : undefined;
      const cadenceSpm =
        rawCad !== undefined && rawCad > 0
          ? normalizeCadenceToSpm(rawCad, normalizeHalfCadence)
          : undefined;
      const smoothedPaceSecPerKm =
        r.speedMps !== undefined && r.speedMps > 0.35 ? Math.round(1000 / r.speedMps) : undefined;

      return {
        seq: idx,
        timestampMs: FIT_EPOCH_MS + r.timestampSec! * 1000,
        lat: r.latDeg,
        lon: r.lonDeg,
        elevationM: elevationM !== undefined ? Math.round(elevationM * 10) / 10 : undefined,
        cumDistanceM: Math.round(cumDistanceM * 100) / 100,
        smoothedPaceSecPerKm,
        hrBpm: r.heartRate !== undefined && r.heartRate > 0 ? Math.round(r.heartRate) : undefined,
        cadenceSpm,
      };
    });

  const stats = computeTrackpointMetrics(trackpoints, elevationDeadbandM);

  const startMs =
    trackpoints[0]?.timestampMs ??
    (session?.startTimeSec !== undefined ? FIT_EPOCH_MS + session.startTimeSec * 1000 : Date.now());
  const elapsedSec =
    session?.totalElapsedSec !== undefined
      ? Math.round(session.totalElapsedSec)
      : stats.elapsedSec;
  const movingSec =
    session?.totalTimerSec !== undefined ? Math.round(session.totalTimerSec) : stats.movingSec;
  const endMs =
    trackpoints[trackpoints.length - 1]?.timestampMs ??
    (session?.timestampSec !== undefined
      ? FIT_EPOCH_MS + session.timestampSec * 1000
      : startMs + elapsedSec * 1000);

  const distanceMeters =
    session?.totalDistanceM !== undefined && session.totalDistanceM > 0
      ? Math.round(session.totalDistanceM * 100) / 100
      : stats.distanceMeters;
  const paceBaseSec = movingSec > 0 ? movingSec : elapsedSec;
  const avgPaceSecPerKm =
    distanceMeters > 0 ? Math.round((paceBaseSec / distanceMeters) * 1000) : 0;

  const avgHr = session?.avgHr ?? stats.avgHr;
  const maxHr = session?.maxHr ?? stats.maxHr;
  const avgCadenceSpm =
    session?.avgCadence !== undefined && session.avgCadence > 0
      ? normalizeCadenceToSpm(session.avgCadence, normalizeHalfCadence)
      : stats.avgCadenceSpm;

  const elevationGainMeters = session?.totalAscentM ?? stats.elevationGainMeters;
  const elevationLossMeters = session?.totalDescentM ?? stats.elevationLossMeters;
  const reconciledTrackpoints = reconcileTrackpointsToDistance(trackpoints, distanceMeters);

  const laps: LapSplit[] =
    fitLaps.length > 0
      ? fitLaps.map((fl, idx) => {
          const dist = Math.round((fl.totalDistanceM ?? 0) * 100) / 100;
          const lapElapsed = Math.round(fl.totalElapsedSec ?? 0);
          const lapMoving = Math.round(fl.totalTimerSec ?? lapElapsed);
          const lapPaceBase = lapMoving > 0 ? lapMoving : lapElapsed;
          return {
            lapIndex: idx,
            label: `Lap ${idx + 1}`,
            distanceMeters: dist,
            elapsedSec: lapElapsed,
            movingSec: lapMoving,
            avgPaceSecPerKm: dist > 0 ? Math.round((lapPaceBase / dist) * 1000) : 0,
            avgHr: fl.avgHr,
            maxHr: fl.maxHr,
            avgCadenceSpm:
              fl.avgCadence !== undefined && fl.avgCadence > 0
                ? normalizeCadenceToSpm(fl.avgCadence, normalizeHalfCadence)
                : undefined,
          };
        })
      : buildKmSplitsFromTrackpoints(reconciledTrackpoints);

  const startedAt = new Date(startMs).toISOString();
  const endedAt = new Date(endMs).toISOString();
  const rawFitGap = computeActivityAverageGap(reconciledTrackpoints);
  const avgGapSecPerKm = rawFitGap !== null ? Math.round(rawFitGap) : undefined;

  return {
    id: options.id ?? `fit_${startMs}`,
    source: options.source ?? 'fit_import',
    hrSource: avgHr !== undefined && avgHr > 0 ? 'fit_merge' : undefined,
    externalId: options.externalId,
    title: options.title ?? `Imported FIT Run ${startedAt.slice(0, 10)}`,
    startedAt,
    endedAt,
    elapsedSec,
    movingSec,
    distanceMeters,
    avgPaceSecPerKm,
    avgGapSecPerKm,
    elevationGainMeters,
    elevationLossMeters,
    avgHr,
    maxHr,
    avgCadenceSpm,
    laps,
    trackpoints: reconciledTrackpoints,
  };
}
