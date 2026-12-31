/**
 * Local calendar-day bucketing helpers.
 *
 * `startedAt.slice(0, 10)` returns the UTC calendar day of an ISO timestamp,
 * which mis-buckets early-morning runs east of UTC (e.g. a 07:30 run in UTC+8
 * is stored as `2026-12-30T23:30:00.000Z` and would land on Dec 30 instead of
 * Dec 31). Always bucket training days through `toLocalIsoDate`.
 */

const PLAIN_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** ISO-like date-time with no `Z` / `±hh:mm` designator (e.g. `2026-12-31T00:30:00`). */
const OFFSETLESS_DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;
const MS_PER_MINUTE = 60_000;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Returns the `YYYY-MM-DD` calendar day of `input`.
 *
 * - Plain `YYYY-MM-DD` strings are returned verbatim (already a calendar day).
 * - Offsetless date-times (`2026-12-31T00:30:00`) are read as UTC instants, never host-local.
 * - When `tzOffsetMinutes` is provided (minutes east of UTC, e.g. `+480` for
 *   UTC+8), the day is computed as UTC(ms + offset) — deterministic regardless
 *   of the host time zone.
 * - Otherwise the host's local calendar day is used (`getFullYear/Month/Date`),
 *   matching how the mobile app computes "today".
 * - Unparseable strings fall back to their first 10 characters when those form
 *   a date, else `''`.
 */
export function toLocalIsoDate(
  input: string | number | Date,
  tzOffsetMinutes?: number,
): string {
  let ms: number;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (PLAIN_DATE_RE.test(trimmed)) return trimmed;
    // Offsetless date-times are interpreted as UTC (like ECMAScript date-only
    // strings) so day keys never depend on the host time zone.
    const offsetless = OFFSETLESS_DATE_TIME_RE.exec(trimmed);
    ms = offsetless ? Date.parse(`${offsetless[1]}T${offsetless[2]}Z`) : Date.parse(trimmed);
    if (!Number.isFinite(ms)) {
      const head = trimmed.slice(0, 10);
      return PLAIN_DATE_RE.test(head) ? head : '';
    }
  } else if (input instanceof Date) {
    ms = input.getTime();
  } else {
    ms = input;
  }
  if (!Number.isFinite(ms)) return '';

  if (tzOffsetMinutes !== undefined && Number.isFinite(tzOffsetMinutes)) {
    const shifted = new Date(ms + tzOffsetMinutes * MS_PER_MINUTE);
    return `${pad4(shifted.getUTCFullYear())}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
  }

  const d = new Date(ms);
  return `${pad4(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Time zone used by the training engines (fitness curve, shoe ledger, recaps,
 * athlete digest) to bucket activity timestamps into calendar days.
 *
 * - `'utc'` (library default): deterministic UTC day keys, identical on every
 *   host — keeps pure-core consumers, the sync server and the test-suite
 *   independent of the machine time zone.
 * - `'local'`: the device's local calendar day (what a runner expects: a 07:30
 *   run in UTC+8 counts on that local day). The mobile/web app opts in once at
 *   startup via `setDayBucketTimeZone('local')`.
 * - `number`: fixed minutes east of UTC (e.g. `480` for UTC+8).
 */
export type DayBucketTimeZone = 'utc' | 'local' | number;

let dayBucketTimeZone: DayBucketTimeZone = 'utc';

export function setDayBucketTimeZone(tz: DayBucketTimeZone): void {
  if (tz === 'utc' || tz === 'local' || (typeof tz === 'number' && Number.isFinite(tz))) {
    dayBucketTimeZone = tz;
  }
}

export function getDayBucketTimeZone(): DayBucketTimeZone {
  return dayBucketTimeZone;
}

/**
 * Calendar-day key for an activity/PR timestamp, honoring an explicit
 * `tzOffsetMinutes` first, then the configured `DayBucketTimeZone`.
 */
export function toActivityDayKey(
  input: string | number | Date,
  tzOffsetMinutes?: number,
): string {
  if (tzOffsetMinutes !== undefined && Number.isFinite(tzOffsetMinutes)) {
    return toLocalIsoDate(input, tzOffsetMinutes);
  }
  const tz = dayBucketTimeZone;
  if (tz === 'local') return toLocalIsoDate(input);
  return toLocalIsoDate(input, tz === 'utc' ? 0 : tz);
}
