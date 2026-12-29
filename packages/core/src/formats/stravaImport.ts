import { gunzipSync, strFromU8, unzipSync } from 'fflate';
import type { ActivityRecord } from '../types';
import { parseGpxActivity } from './gpx';
import { parseFitActivity, parseTcxActivity } from './tcxFit';

export interface StravaExtractedGear {
  name: string;
  activityCount: number;
  totalDistanceMeters: number;
}

export interface StravaImportResult {
  activities: ActivityRecord[];
  /** Deduplicated running shoe / gear names discovered in activities.csv */
  gearNames: string[];
  /** Per-shoe mileage summary aggregated from imported running activities */
  gearSummary: StravaExtractedGear[];
  /** Maps imported ActivityRecord.id -> shoe/gear name from Strava */
  activityGearMap: Record<string, string>;
  /** Number of non-running rows (Ride, Swim, Walk, etc.) filtered out */
  skippedNonRunCount: number;
  warnings: string[];
}

export interface ParseStravaArchiveOptions {
  /** Override default CRC validation for FIT files inside the archive (default: false) */
  ignoreFitCrc?: boolean;
}

const RUNNING_ACTIVITY_TYPES = new Set([
  'run',
  'trail run',
  'virtual run',
  'treadmill',
  'running',
  '跑步',
  '越野跑',
  '虚拟跑步',
]);

function isRunningActivityType(rawType: string): boolean {
  const normalized = rawType.trim().toLowerCase();
  if (RUNNING_ACTIVITY_TYPES.has(normalized)) {
    return true;
  }
  return /\brun\b/.test(normalized) && !/ski|row|kayak|paddle/.test(normalized);
}

/**
 * Pure TypeScript RFC 4180 CSV parser supporting quoted commas, escaped quotes (""),
 * multiline fields, CRLF/LF line endings, and UTF-8 BOM.
 */
export function parseCsvRows(csvText: string): string[][] {
  const text = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i++;
      }
      row.push(field);
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

function normalizeZipPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.?\//, '').trim().toLowerCase();
}

function parseOptionalNumber(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const cleaned = raw.replace(/,/g, '').trim();
  if (cleaned.length === 0) {
    return undefined;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : undefined;
}

function parseStravaDate(raw: string | undefined): string {
  if (!raw || raw.trim().length === 0) {
    return new Date(0).toISOString();
  }
  const trimmed = raw.trim();
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }

  // Handle Strava's "May 12, 2025, 6:30:00 AM" format across runtimes that reject extra comma
  const commaNormalized = trimmed.replace(/^([A-Za-z]+\s+\d{1,2},\s+\d{4}),\s*/, '$1 ');
  const parsed2 = Date.parse(commaNormalized);
  if (Number.isFinite(parsed2)) {
    return new Date(parsed2).toISOString();
  }

  return new Date(0).toISOString();
}

function parseCsvDistanceMeters(
  firstDistanceRaw: string | undefined,
  allDistanceRaws: string[],
): number {
  // Strava CSV often includes a first Distance column (km) and a second Distance column (meters)
  if (allDistanceRaws.length >= 2) {
    const second = parseOptionalNumber(allDistanceRaws[1]);
    if (second !== undefined && second > 0) {
      return Math.round(second * 100) / 100;
    }
  }
  const first = parseOptionalNumber(firstDistanceRaw);
  if (first === undefined || first <= 0) {
    return 0;
  }
  // Heuristic: values under 250 are kilometers (e.g. 10.05 -> 10050m); larger values are already meters
  return first < 250 ? Math.round(first * 1000 * 100) / 100 : Math.round(first * 100) / 100;
}

function parseTrackFileBytes(
  filename: string,
  rawBytes: Uint8Array,
  meta: {
    id: string;
    externalId?: string;
    ignoreFitCrc: boolean;
  },
): ActivityRecord | null {
  const lower = filename.toLowerCase();
  let bytes = rawBytes;
  let innerName = lower;

  if (lower.endsWith('.gz')) {
    bytes = gunzipSync(rawBytes);
    innerName = lower.slice(0, -3);
  }

  if (innerName.endsWith('.gpx')) {
    const xml = strFromU8(bytes);
    return parseGpxActivity(xml, {
      id: meta.id,
      source: 'strava_archive',
      externalId: meta.externalId,
    });
  }

  if (innerName.endsWith('.tcx')) {
    const xml = strFromU8(bytes);
    return parseTcxActivity(xml, {
      id: meta.id,
      source: 'strava_archive',
      externalId: meta.externalId,
    });
  }

  if (innerName.endsWith('.fit')) {
    return parseFitActivity(bytes, {
      id: meta.id,
      source: 'strava_archive',
      externalId: meta.externalId,
      ignoreCrc: meta.ignoreFitCrc,
    });
  }

  return null;
}

/**
 * Parses an official Strava Bulk Export ZIP archive directly on-device using `fflate`.
 * Reads `activities.csv`, filters to running activities, decompresses and parses associated
 * `.gpx`, `.gpx.gz`, `.tcx`, `.tcx.gz`, `.fit`, `.fit.gz` track files, and extracts running shoe/gear history.
 */
export function parseStravaArchiveZip(
  zipBytes: Uint8Array,
  options: ParseStravaArchiveOptions = {},
): StravaImportResult {
  const ignoreFitCrc = options.ignoreFitCrc ?? false;
  const entries = unzipSync(zipBytes);

  const normalizedMap = new Map<string, Uint8Array>();
  let csvKey: string | undefined;
  let archivePrefix = '';

  for (const [rawKey, data] of Object.entries(entries)) {
    const norm = normalizeZipPath(rawKey);
    if (norm.endsWith('/')) {
      continue;
    }
    normalizedMap.set(norm, data);

    if (norm === 'activities.csv' || norm.endsWith('/activities.csv')) {
      // Prefer shallowest activities.csv
      if (!csvKey || norm.length < csvKey.length) {
        csvKey = norm;
        const slashIdx = norm.lastIndexOf('/');
        archivePrefix = slashIdx >= 0 ? norm.slice(0, slashIdx + 1) : '';
      }
    }
  }

  const activities: ActivityRecord[] = [];
  const activityGearMap: Record<string, string> = {};
  const gearTotals = new Map<string, { activityCount: number; totalDistanceMeters: number }>();
  const warnings: string[] = [];
  let skippedNonRunCount = 0;

  if (!csvKey) {
    // Fallback: import any standalone track files inside the ZIP directly
    warnings.push('activities.csv not found in archive; importing standalone track files directly');
    let idx = 0;
    for (const [normPath, fileBytes] of normalizedMap.entries()) {
      if (!/\.(gpx|tcx|fit)(\.gz)?$/i.test(normPath)) {
        continue;
      }
      try {
        const parsed = parseTrackFileBytes(normPath, fileBytes, {
          id: `strava_file_${++idx}`,
          ignoreFitCrc,
        });
        if (parsed) {
          activities.push(parsed);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`Failed to parse ${normPath}: ${msg}`);
      }
    }

    activities.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    return {
      activities,
      gearNames: [],
      gearSummary: [],
      activityGearMap,
      skippedNonRunCount: 0,
      warnings,
    };
  }

  const csvBytes = normalizedMap.get(csvKey)!;
  const rows = parseCsvRows(strFromU8(csvBytes));
  if (rows.length < 2) {
    return {
      activities: [],
      gearNames: [],
      gearSummary: [],
      activityGearMap,
      skippedNonRunCount: 0,
      warnings: ['activities.csv contains no activity rows'],
    };
  }

  const headers = rows[0]!.map((h) => h.trim().toLowerCase());
  const headerIndices = new Map<string, number[]>();
  headers.forEach((h, idx) => {
    const existing = headerIndices.get(h);
    if (existing) {
      existing.push(idx);
    } else {
      headerIndices.set(h, [idx]);
    }
  });

  const getCol = (row: string[], ...candidateNames: string[]): string | undefined => {
    for (const name of candidateNames) {
      const indices = headerIndices.get(name.toLowerCase());
      if (indices && indices.length > 0) {
        const val = row[indices[0]!]?.trim();
        if (val !== undefined && val.length > 0) {
          return val;
        }
      }
    }
    return undefined;
  };

  const getAllCols = (row: string[], name: string): string[] => {
    const indices = headerIndices.get(name.toLowerCase()) ?? [];
    return indices.map((i) => row[i]?.trim() ?? '');
  };

  const resolveArchiveFile = (rawFilename: string): { path: string; bytes: Uint8Array } | undefined => {
    const norm = normalizeZipPath(rawFilename);
    const candidates = [
      archivePrefix ? `${archivePrefix}${norm}` : norm,
      norm,
      `${archivePrefix}activities/${norm}`,
      `activities/${norm}`,
    ];
    for (const candidate of candidates) {
      const bytes = normalizedMap.get(candidate);
      if (bytes) {
        return { path: candidate, bytes };
      }
    }
    return undefined;
  };

  for (let rowIdx = 1; rowIdx < rows.length; rowIdx++) {
    const row = rows[rowIdx]!;
    const activityType = getCol(row, 'activity type', 'type') ?? '';
    if (!isRunningActivityType(activityType)) {
      skippedNonRunCount++;
      continue;
    }

    const stravaId = getCol(row, 'activity id', 'id') ?? `row_${rowIdx}`;
    const activityId = `strava_${stravaId}`;
    const externalId = `strava:${stravaId}`;
    const title = getCol(row, 'activity name', 'name') ?? 'Strava Run';
    const notes = getCol(row, 'activity description', 'description');
    const gearName = getCol(row, 'activity gear', 'gear');
    const filename = getCol(row, 'filename');
    const csvDateIso = parseStravaDate(getCol(row, 'activity date', 'date'));
    const csvElapsedSec = parseOptionalNumber(getCol(row, 'elapsed time'));
    const csvMovingSec = parseOptionalNumber(getCol(row, 'moving time'));
    const csvDistanceM = parseCsvDistanceMeters(
      getCol(row, 'distance'),
      getAllCols(row, 'distance'),
    );
    const csvElevGain = parseOptionalNumber(getCol(row, 'elevation gain'));
    const csvElevLoss = parseOptionalNumber(getCol(row, 'elevation loss'));
    const csvAvgHr = parseOptionalNumber(getCol(row, 'average heart rate'));
    const csvMaxHr = parseOptionalNumber(getCol(row, 'max heart rate'));
    const csvCadence = parseOptionalNumber(getCol(row, 'average cadence'));
    const csvRpe = parseOptionalNumber(getCol(row, 'perceived exertion'));

    let activity: ActivityRecord | null = null;

    if (filename) {
      const found = resolveArchiveFile(filename);
      if (found) {
        try {
          const parsed = parseTrackFileBytes(found.path, found.bytes, {
            id: activityId,
            externalId,
            ignoreFitCrc,
          });
          if (parsed) {
            activity = {
              ...parsed,
              id: activityId,
              source: 'strava_archive',
              externalId,
              title: title || parsed.title,
              notes: notes ?? parsed.notes,
              rpe: csvRpe !== undefined ? Math.round(csvRpe) : parsed.rpe,
              avgHr: parsed.avgHr ?? (csvAvgHr !== undefined ? Math.round(csvAvgHr) : undefined),
              maxHr: parsed.maxHr ?? (csvMaxHr !== undefined ? Math.round(csvMaxHr) : undefined),
            };
          } else {
            warnings.push(`Unsupported track format for Strava activity ${stravaId}: ${filename}`);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          warnings.push(`Failed to parse ${filename} for Strava activity ${stravaId}: ${msg}`);
        }
      } else {
        warnings.push(`Missing track file "${filename}" referenced by Strava activity ${stravaId}`);
      }
    }

    // Fallback to CSV metadata summary if no track file was attached or parseable
    if (!activity) {
      const elapsedSec = Math.round(csvElapsedSec ?? csvMovingSec ?? 0);
      const movingSec = Math.round(csvMovingSec ?? elapsedSec);
      const startMs = Date.parse(csvDateIso);
      const endIso = Number.isFinite(startMs)
        ? new Date(startMs + elapsedSec * 1000).toISOString()
        : csvDateIso;
      const paceTime = movingSec > 0 ? movingSec : elapsedSec;
      const avgPaceSecPerKm =
        csvDistanceM > 0 ? Math.round((paceTime / csvDistanceM) * 1000) : 0;

      activity = {
        id: activityId,
        source: 'strava_archive',
        externalId,
        title,
        notes,
        startedAt: csvDateIso,
        endedAt: endIso,
        elapsedSec,
        movingSec,
        distanceMeters: csvDistanceM,
        avgPaceSecPerKm,
        elevationGainMeters: csvElevGain ?? 0,
        elevationLossMeters: csvElevLoss ?? 0,
        avgHr: csvAvgHr !== undefined ? Math.round(csvAvgHr) : undefined,
        maxHr: csvMaxHr !== undefined ? Math.round(csvMaxHr) : undefined,
        avgCadenceSpm:
          csvCadence !== undefined && csvCadence > 0
            ? Math.round(csvCadence <= 115 ? csvCadence * 2 : csvCadence)
            : undefined,
        rpe: csvRpe !== undefined ? Math.round(csvRpe) : undefined,
        laps: [],
      };
    }

    activities.push(activity);

    if (gearName && gearName.length > 0) {
      activityGearMap[activity.id] = gearName;
      const prev = gearTotals.get(gearName) ?? { activityCount: 0, totalDistanceMeters: 0 };
      prev.activityCount += 1;
      prev.totalDistanceMeters =
        Math.round((prev.totalDistanceMeters + activity.distanceMeters) * 100) / 100;
      gearTotals.set(gearName, prev);
    }
  }

  activities.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));

  const gearSummary: StravaExtractedGear[] = Array.from(gearTotals.entries())
    .map(([name, info]) => ({
      name,
      activityCount: info.activityCount,
      totalDistanceMeters: info.totalDistanceMeters,
    }))
    .sort((a, b) => b.totalDistanceMeters - a.totalDistanceMeters);

  return {
    activities,
    gearNames: gearSummary.map((g) => g.name),
    gearSummary,
    activityGearMap,
    skippedNonRunCount,
    warnings,
  };
}
