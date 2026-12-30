import { Platform } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { File as ExpoFile, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import {
  decideTextExportDelivery,
  isAndroidTransactionTooLargeError,
  sanitizeAndroidShareMimeType,
  type ActivitySource,
  type HrMergeSource,
  type Locale,
  type UnitSystem,
} from '@openrunner/core';

export const FEET_PER_METER = 3.28084;

/**
 * Parse a race/effort time string (`mm:ss`, `m:ss`, `hh:mm:ss`, or `h:mm:ss`) into total seconds.
 * Returns null if the input is invalid or non-positive.
 */
export function parseRaceTimeString(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const parts = trimmed.split(':').map((p) => p.trim());
  if (parts.length !== 2 && parts.length !== 3) {
    return null;
  }

  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) {
    return null;
  }

  if (parts.length === 2) {
    const mins = nums[0];
    const secs = nums[1];
    if (mins === undefined || secs === undefined || secs >= 60) return null;
    const total = Math.round(mins * 60 + secs);
    return total > 0 ? total : null;
  }

  const hours = nums[0];
  const mins = nums[1];
  const secs = nums[2];
  if (
    hours === undefined ||
    mins === undefined ||
    secs === undefined ||
    mins >= 60 ||
    secs >= 60
  ) {
    return null;
  }
  const total = Math.round(hours * 3600 + mins * 60 + secs);
  return total > 0 ? total : null;
}

/**
 * Format elevation in meters or feet depending on unitSystem.
 */
export function formatElevation(meters: number, unit: UnitSystem = 'metric'): string {
  if (!Number.isFinite(meters)) {
    return unit === 'imperial' ? '0 ft' : '0 m';
  }
  if (unit === 'imperial') {
    return `${Math.round(meters * FEET_PER_METER)} ft`;
  }
  return `${Math.round(meters)} m`;
}

/**
 * Format an ISO date/timestamp concisely for cards and rows.
 */
export function formatShortDate(isoOrDate: string, locale: Locale = 'en'): string {
  const datePart = isoOrDate.slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
  if (!match) return datePart;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (locale === 'zh-CN') {
    return `${month}月${day}日`;
  }

  const monthNames = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const mLabel = monthNames[month - 1] ?? String(month);
  const currentYear = new Date().getFullYear();
  return year === currentYear ? `${mLabel} ${day}` : `${mLabel} ${day}, ${year}`;
}

export function formatIsoDateLocal(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIsoDate(isoDate: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  const year = match ? Number(match[1]) : 2026;
  const month = match ? Number(match[2]) - 1 : 0;
  const day = match ? Number(match[3]) : 1;
  const dt = new Date(year, month, day, 12, 0, 0);
  dt.setDate(dt.getDate() + deltaDays);
  return formatIsoDateLocal(dt);
}

export function formatActivitySourceLabel(source: ActivitySource, locale: Locale = 'en'): string {
  const zh = locale === 'zh-CN';
  switch (source) {
    case 'phone_gps':
      return zh ? '手机 GPS' : 'Phone GPS';
    case 'treadmill':
      return zh ? '跑步机' : 'Treadmill';
    case 'manual':
      return zh ? '手动补录' : 'Manual';
    case 'gpx_import':
      return 'GPX';
    case 'fit_import':
      return 'FIT';
    case 'tcx_import':
      return 'TCX';
    case 'strava_archive':
      return 'Strava';
    case 'healthkit':
      return 'HealthKit';
    case 'health_connect':
      return 'Health Connect';
    default:
      return source;
  }
}

export function formatHrSourceLabel(source: HrMergeSource, locale: Locale = 'en'): string {
  const zh = locale === 'zh-CN';
  switch (source) {
    case 'ble_hr':
      return zh ? '蓝牙心率传感器' : 'BLE HR Sensor';
    case 'fit_merge':
      return zh ? '.fit 心率已融合' : '.fit HR Merged';
    case 'tcx_merge':
      return zh ? '.tcx 心率已融合' : '.tcx HR Merged';
    case 'gpx_merge':
      return zh ? '.gpx 心率已融合' : '.gpx HR Merged';
    case 'health_connect_merge':
      return zh ? 'Health Connect 心率' : 'Health Connect HR';
    case 'healthkit_merge':
      return zh ? 'HealthKit 心率' : 'HealthKit HR';
    default:
      return source;
  }
}

/**
 * Decode a base64 string into a Uint8Array (pure JS fallback safe across Web & RN).
 */
export function decodeBase64ToBytes(base64Input: string): Uint8Array {
  const clean = base64Input.includes(',') ? (base64Input.split(',')[1] ?? '') : base64Input;
  const sanitized = clean.replace(/[^A-Za-z0-9+/=]/g, '');

  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(sanitized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Uint8Array(256);
  for (let i = 0; i < chars.length; i++) {
    lookup[chars.charCodeAt(i)] = i;
  }

  let pad = 0;
  if (sanitized.endsWith('==')) pad = 2;
  else if (sanitized.endsWith('=')) pad = 1;

  const outLen = Math.max(0, Math.floor((sanitized.length * 3) / 4) - pad);
  const out = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < sanitized.length; i += 4) {
    const c0 = lookup[sanitized.charCodeAt(i)] ?? 0;
    const c1 = lookup[sanitized.charCodeAt(i + 1)] ?? 0;
    const c2 = lookup[sanitized.charCodeAt(i + 2)] ?? 0;
    const c3 = lookup[sanitized.charCodeAt(i + 3)] ?? 0;

    if (p < outLen) out[p++] = (c0 << 2) | (c1 >> 4);
    if (p < outLen) out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (p < outLen) out[p++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

export interface ExportFileResult {
  method: 'download' | 'share' | 'clipboard';
  filename: string;
}

/**
 * Export or share a text/XML/SVG/JSON file cleanly across Web, iOS, and Android.
 * Falls back to clipboard copy when native sharing is unavailable.
 */
export async function exportOrShareTextFile(params: {
  filename: string;
  content: string;
  mimeType: string;
  dialogTitle?: string;
}): Promise<ExportFileResult> {
  const { filename, content, mimeType, dialogTitle } = params;

  if (Platform.OS === 'web' && typeof document !== 'undefined' && typeof Blob !== 'undefined') {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { method: 'download', filename };
  }

  const decision = decideTextExportDelivery({
    platform: Platform.OS,
    text: content,
    copyOnly: false,
  });

  try {
    const cacheFile = new ExpoFile(Paths.cache, filename);
    cacheFile.create({ overwrite: true, intermediates: true });
    await cacheFile.write(content);
    const canShare = await Sharing.isAvailableAsync();
    if (canShare) {
      await Sharing.shareAsync(cacheFile.uri, {
        mimeType: sanitizeAndroidShareMimeType(mimeType),
        dialogTitle: dialogTitle ?? filename,
      });
      return { method: 'share', filename };
    }
    if (Platform.OS === 'android' && decision.exceededClipboardLimit) {
      return { method: 'share', filename };
    }
  } catch {
    if (Platform.OS === 'android' && decision.exceededClipboardLimit) {
      return { method: 'share', filename };
    }
    // Fall through to guarded clipboard fallback
  }

  try {
    await Clipboard.setStringAsync(content);
    return { method: 'clipboard', filename };
  } catch (err) {
    if (isAndroidTransactionTooLargeError(err)) {
      return { method: 'share', filename };
    }
    return { method: 'clipboard', filename };
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    Platform.OS === 'android' &&
    decideTextExportDelivery({ platform: Platform.OS, text, copyOnly: true })
      .exceededClipboardLimit
  ) {
    return false;
  }
  try {
    return await Clipboard.setStringAsync(text);
  } catch {
    return false;
  }
}

export function sanitizeFilenameSegment(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 42) || 'run'
  );
}
