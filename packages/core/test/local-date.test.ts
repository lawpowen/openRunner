import { afterEach, describe, expect, it } from 'vitest';
import {
  computeFitnessCurve,
  computeShoeMileageStats,
  getDayBucketTimeZone,
  setDayBucketTimeZone,
  toActivityDayKey,
  toLocalIsoDate,
  type ActivityRecord,
  type ShoeRecord,
} from '../src';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

describe('utils/localDate — local calendar-day bucketing (UTC+8 morning-run bug)', () => {
  afterEach(() => {
    setDayBucketTimeZone('utc');
  });

  it('returns plain YYYY-MM-DD strings verbatim', () => {
    expect(toLocalIsoDate('2026-12-31')).toBe('2026-12-31');
    expect(toLocalIsoDate('2026-12-31', 480)).toBe('2026-12-31');
    expect(toLocalIsoDate('2026-12-31', -600)).toBe('2026-12-31');
  });

  it('shifts ISO timestamps by an explicit tzOffsetMinutes', () => {
    // 07:30 local in UTC+8 is stored as 23:30Z the previous UTC day
    expect(toLocalIsoDate('2026-12-30T23:30:00.000Z', 480)).toBe('2026-12-31');
    expect(toLocalIsoDate('2026-12-30T23:30:00.000Z', 0)).toBe('2026-12-30');
    expect(toLocalIsoDate('2026-12-31T03:00:00.000Z', -300)).toBe('2026-12-30');
    expect(toLocalIsoDate(Date.parse('2026-12-30T23:30:00.000Z'), 480)).toBe('2026-12-31');
    expect(toLocalIsoDate(new Date('2026-12-30T23:30:00.000Z'), 480)).toBe('2026-12-31');
  });

  it('uses the host local calendar day when tzOffsetMinutes is omitted', () => {
    const d = new Date('2026-12-30T23:30:00.000Z');
    const expected = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    expect(toLocalIsoDate('2026-12-30T23:30:00.000Z')).toBe(expected);
    expect(toLocalIsoDate(d)).toBe(expected);
  });

  it('degrades gracefully on unparseable input', () => {
    expect(toLocalIsoDate('not-a-date')).toBe('');
    expect(toLocalIsoDate(Number.NaN)).toBe('');
  });

  it('treats offsetless date-times as UTC instants so day keys are host-TZ independent (Astra P1)', () => {
    // Identical results whatever process.env.TZ is (suite is run under UTC, UTC+8 and UTC-8)
    expect(toActivityDayKey('2026-12-31T00:30:00')).toBe('2026-12-31');
    expect(toActivityDayKey('2026-12-31T23:30:00.250')).toBe('2026-12-31');
    expect(toActivityDayKey('2026-12-31 00:30')).toBe('2026-12-31');
    expect(toLocalIsoDate('2026-12-30T23:30:00', 480)).toBe('2026-12-31');
    expect(toLocalIsoDate('2026-12-31T03:00:00', -300)).toBe('2026-12-30');
    expect(toLocalIsoDate('2026-12-31T00:30:00', 0)).toBe('2026-12-31');
    // Explicit offsets in the string are honored
    expect(toActivityDayKey('2026-12-31T07:30:00+08:00')).toBe('2026-12-30');
    expect(toLocalIsoDate('2026-12-31T07:30:00+08:00', 480)).toBe('2026-12-31');
    // Local mode converts the same UTC instant with the host zone
    setDayBucketTimeZone('local');
    expect(toActivityDayKey('2026-12-31T00:30:00')).toBe(toLocalIsoDate(Date.UTC(2026, 11, 31, 0, 30)));
  });

  it('toActivityDayKey defaults to deterministic UTC and honors the configured zone', () => {
    expect(getDayBucketTimeZone()).toBe('utc');
    expect(toActivityDayKey('2026-12-30T23:30:00.000Z')).toBe('2026-12-30');
    expect(toActivityDayKey('2026-12-30T23:30:00.000Z', 480)).toBe('2026-12-31');

    setDayBucketTimeZone(480);
    expect(toActivityDayKey('2026-12-30T23:30:00.000Z')).toBe('2026-12-31');

    setDayBucketTimeZone('local');
    expect(toActivityDayKey('2026-12-30T23:30:00.000Z')).toBe(toLocalIsoDate('2026-12-30T23:30:00.000Z'));

    setDayBucketTimeZone(Number.NaN as unknown as number);
    expect(getDayBucketTimeZone()).toBe('local');
  });

  it('computeFitnessCurve buckets a UTC+8 morning run onto its local day', () => {
    const acts = [{ startedAt: '2026-12-30T23:30:00.000Z', computedRtss: 50, distanceMeters: 8000 }];
    const utc = computeFitnessCurve(acts, '2026-12-30', '2026-12-31');
    expect(utc.map((p) => p.dailyLoad)).toEqual([50, 0]);

    const explicit = computeFitnessCurve(acts, '2026-12-30', '2026-12-31', { tzOffsetMinutes: 480 });
    expect(explicit.map((p) => p.dailyLoad)).toEqual([0, 50]);

    setDayBucketTimeZone(480);
    const ambient = computeFitnessCurve(acts, '2026-12-30', '2026-12-31');
    expect(ambient.map((p) => p.dailyLoad)).toEqual([0, 50]);
  });

  it('shoe baseline cutoff uses the local day of a UTC+8 morning run', () => {
    const shoe: ShoeRecord = {
      id: 'shoe-1',
      name: 'Daily Trainer',
      initialDistanceMeters: 100000,
      loggedDistanceMeters: 0,
      maxDistanceMeters: 800000,
      defaultForTypes: [],
      isRetired: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      mileageBaselineDate: '2026-12-30',
      mileageLocked: true,
    };
    const act = {
      id: 'a1',
      source: 'gps_live',
      shoeId: 'shoe-1',
      startedAt: '2026-12-30T23:30:00.000Z', // 2026-12-31 07:30 in UTC+8
      endedAt: '2026-12-31T00:10:00.000Z',
      elapsedSec: 2400,
      movingSec: 2400,
      distanceMeters: 8000,
      avgPaceSecPerKm: 300,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
      laps: [],
    } as unknown as ActivityRecord;

    expect(computeShoeMileageStats(shoe, [act]).postBaselineMeters).toBe(0);
    setDayBucketTimeZone(480);
    expect(computeShoeMileageStats(shoe, [act]).postBaselineMeters).toBe(8000);
  });
});
