import type { PaceRangeSecPerKm, UnitSystem } from '../types';

export const METERS_PER_KM = 1000;
export const KM_PER_MILE = 1.609344;
export const METERS_PER_MILE = 1609.344;

/** Convert kilometers to miles. */
export function kmToMiles(km: number): number {
  return km / KM_PER_MILE;
}

/** Convert miles to kilometers. */
export function milesToKm(miles: number): number {
  return miles * KM_PER_MILE;
}

/** Convert meters to kilometers. */
export function metersToKm(meters: number): number {
  return meters / METERS_PER_KM;
}

/** Convert meters to miles. */
export function metersToMiles(meters: number): number {
  return meters / METERS_PER_MILE;
}

/** Convert kilometers to meters. */
export function kmToMeters(km: number): number {
  return km * METERS_PER_KM;
}

/** Convert miles to meters. */
export function milesToMeters(miles: number): number {
  return miles * METERS_PER_MILE;
}

/** Convert pace from seconds per kilometer to seconds per mile. */
export function secPerKmToSecPerMile(secPerKm: number): number {
  return secPerKm * KM_PER_MILE;
}

/** Convert pace from seconds per mile to seconds per kilometer. */
export function secPerMileToSecPerKm(secPerMile: number): number {
  return secPerMile / KM_PER_MILE;
}

/** Convert pace (sec/km) to speed (m/s). Returns 0 for invalid or non-positive pace. */
export function paceToSpeedMps(secPerKm: number): number {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0) {
    return 0;
  }
  return METERS_PER_KM / secPerKm;
}

/** Convert speed (m/s) to pace (sec/km). Returns Infinity for non-positive speed. */
export function speedMpsToPace(speedMps: number): number {
  if (!Number.isFinite(speedMps) || speedMps <= 0) {
    return Infinity;
  }
  return METERS_PER_KM / speedMps;
}

/** Returns the display suffix for pace in the given unit system. */
export function paceUnitLabel(unit: UnitSystem = 'metric'): '/km' | '/mi' {
  return unit === 'imperial' ? '/mi' : '/km';
}

/** Returns the display suffix for distance in the given unit system. */
export function distanceUnitLabel(unit: UnitSystem = 'metric'): 'km' | 'mi' {
  return unit === 'imperial' ? 'mi' : 'km';
}

function formatMinutesSeconds(totalSeconds: number): string {
  const rounded = Math.round(totalSeconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Format a pace given in seconds per kilometer into `M:SS /km` or `M:SS /mi`
 * (or `M:SS` when `includeUnit` is false).
 */
export function formatPace(
  secPerKm: number,
  unit: UnitSystem = 'metric',
  includeUnit = true,
): string {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0) {
    return includeUnit ? `--:-- ${paceUnitLabel(unit)}` : '--:--';
  }
  const valueSec = unit === 'imperial' ? secPerKmToSecPerMile(secPerKm) : secPerKm;
  const formatted = formatMinutesSeconds(valueSec);
  return includeUnit ? `${formatted} ${paceUnitLabel(unit)}` : formatted;
}

/**
 * Format a pace range `[fastestSecPerKm, slowestSecPerKm]` into e.g. `4:00-4:10 /km` or `6:26-6:42 /mi`.
 */
export function formatPaceRange(
  range: PaceRangeSecPerKm,
  unit: UnitSystem = 'metric',
  includeUnit = true,
): string {
  const [rawA, rawB] = range;
  if (!Number.isFinite(rawA) || !Number.isFinite(rawB) || rawA <= 0 || rawB <= 0) {
    return includeUnit ? `--:-- ${paceUnitLabel(unit)}` : '--:--';
  }
  const fastSecPerKm = Math.min(rawA, rawB);
  const slowSecPerKm = Math.max(rawA, rawB);
  const fastStr = formatPace(fastSecPerKm, unit, false);
  const slowStr = formatPace(slowSecPerKm, unit, false);
  const core = fastStr === slowStr ? fastStr : `${fastStr}-${slowStr}`;
  return includeUnit ? `${core} ${paceUnitLabel(unit)}` : core;
}

/**
 * Format a duration in seconds into `M:SS` (< 1 hour) or `H:MM:SS` (>= 1 hour).
 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const mins = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hours > 0) {
    return `${hours}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Format a distance in meters into `km` or `mi` with the specified decimal precision.
 */
export function formatDistance(
  meters: number,
  unit: UnitSystem = 'metric',
  decimals = 2,
): string {
  if (!Number.isFinite(meters) || meters < 0) {
    return `-- ${distanceUnitLabel(unit)}`;
  }
  const converted = unit === 'imperial' ? metersToMiles(meters) : metersToKm(meters);
  return `${converted.toFixed(decimals)} ${distanceUnitLabel(unit)}`;
}

/**
 * Parse a human pace string into seconds per kilometer.
 *
 * Supported formats:
 * - `"4:30"`, `"04:30"`, `"4:30.5"` (uses `defaultUnit`, defaulting to `'metric'`)
 * - `"4:30/km"`, `"4:30 /km"`, `"4:30 min/km"` (metric)
 * - `"7:15/mi"`, `"7:15 /mi"`, `"7:15 min/mi"`, `"7:15/mile"` (imperial -> converted to sec/km)
 * - `"4'30\""`, `"4'30"` (prime notation)
 *
 * Returns `null` if the string cannot be parsed into a valid positive pace.
 */
export function parsePaceString(
  str: string,
  defaultUnit: UnitSystem = 'metric',
): number | null {
  if (typeof str !== 'string') {
    return null;
  }
  const trimmed = str.trim().toLowerCase();
  if (trimmed.length === 0) {
    return null;
  }

  let unit: UnitSystem = defaultUnit;
  let numericPart = trimmed;

  const imperialSuffix = /\s*(?:min\s*\/\s*mi(?:le)?s?|\/\s*mi(?:le)?s?|mi(?:le)?s?)$/;
  const metricSuffix = /\s*(?:min\s*\/\s*km|\/\s*km|km)$/;

  if (imperialSuffix.test(numericPart)) {
    unit = 'imperial';
    numericPart = numericPart.replace(imperialSuffix, '').trim();
  } else if (metricSuffix.test(numericPart)) {
    unit = 'metric';
    numericPart = numericPart.replace(metricSuffix, '').trim();
  }

  // Match M:SS, M:SS.d, M'SS", or M'SS
  const match = numericPart.match(/^(\d{1,2})\s*[:'’′]\s*(\d{1,2}(?:\.\d+)?)\s*["”″]?$/);
  if (!match) {
    return null;
  }

  const minsStr = match[1];
  const secsStr = match[2];
  if (minsStr === undefined || secsStr === undefined) {
    return null;
  }

  const mins = Number(minsStr);
  const secs = Number(secsStr);

  if (!Number.isFinite(mins) || !Number.isFinite(secs) || secs < 0 || secs >= 60) {
    return null;
  }

  const totalSec = mins * 60 + secs;
  if (totalSec <= 0) {
    return null;
  }

  return unit === 'imperial' ? secPerMileToSecPerKm(totalSec) : totalSec;
}
