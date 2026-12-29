/**
 * Pure-digit time & pace auto-formatting helpers so runners NEVER need to type colons `:`.
 *
 * Duration examples (right-aligned MM:SS or H:MM:SS):
 *   "530"   -> "5:30"    (5m 30s)
 *   "4530"  -> "45:30"   (45m 30s)
 *   "12210" -> "1:22:10" (1h 22m 10s)
 *   "31500" -> "3:15:00" (3h 15m 00s)
 *
 * Pace examples (right-aligned M:SS or MM:SS):
 *   "530"  -> "5:30"
 *   "620"  -> "6:20"
 *   "1005" -> "10:05"
 */

export function formatDigitsAsDuration(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 6);
  if (digits.length <= 2) {
    return digits;
  }
  if (digits.length <= 4) {
    const mins = digits.slice(0, digits.length - 2);
    const secs = digits.slice(-2);
    return `${mins}:${secs}`;
  }
  const hours = digits.slice(0, digits.length - 4);
  const mins = digits.slice(-4, -2);
  const secs = digits.slice(-2);
  return `${hours}:${mins}:${secs}`;
}

export interface ParsedDurationInput {
  seconds: number | null;
  error?: 'incomplete' | 'seconds_overflow' | 'minutes_overflow';
}

export function parseDurationInput(formatted: string): ParsedDurationInput {
  const digits = formatted.replace(/\D/g, '').slice(0, 6);
  if (digits.length === 0) {
    return { seconds: null };
  }
  if (digits.length <= 2) {
    return { seconds: null, error: 'incomplete' };
  }
  if (digits.length <= 4) {
    const mins = Number(digits.slice(0, digits.length - 2));
    const secs = Number(digits.slice(-2));
    if (secs >= 60) {
      return { seconds: null, error: 'seconds_overflow' };
    }
    const total = mins * 60 + secs;
    return total > 0 ? { seconds: total } : { seconds: null, error: 'incomplete' };
  }
  const hours = Number(digits.slice(0, digits.length - 4));
  const mins = Number(digits.slice(-4, -2));
  const secs = Number(digits.slice(-2));
  if (secs >= 60) {
    return { seconds: null, error: 'seconds_overflow' };
  }
  if (mins >= 60) {
    return { seconds: null, error: 'minutes_overflow' };
  }
  const total = hours * 3600 + mins * 60 + secs;
  return total > 0 ? { seconds: total } : { seconds: null, error: 'incomplete' };
}

export function formatSecondsToDurationInput(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return '';
  const rounded = Math.round(totalSec);
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatDigitsAsPace(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  if (digits.length <= 2) {
    return digits;
  }
  const mins = digits.slice(0, digits.length - 2);
  const secs = digits.slice(-2);
  return `${mins}:${secs}`;
}

export function parsePaceInput(formatted: string): ParsedDurationInput {
  const digits = formatted.replace(/\D/g, '').slice(0, 4);
  if (digits.length === 0) {
    return { seconds: null };
  }
  if (digits.length <= 2) {
    return { seconds: null, error: 'incomplete' };
  }
  const mins = Number(digits.slice(0, digits.length - 2));
  const secs = Number(digits.slice(-2));
  if (secs >= 60) {
    return { seconds: null, error: 'seconds_overflow' };
  }
  const total = mins * 60 + secs;
  if (total < 120 || total > 1800) {
    return { seconds: null, error: 'incomplete' };
  }
  return { seconds: total };
}

export function formatSecToPaceInput(secPerUnit: number): string {
  if (!Number.isFinite(secPerUnit) || secPerUnit <= 0) return '';
  const rounded = Math.round(secPerUnit);
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
