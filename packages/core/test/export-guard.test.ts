import { describe, expect, it } from 'vitest';
import {
  ANDROID_CLIPBOARD_SAFE_BYTE_LIMIT,
  decideTextExportDelivery,
  estimateUtf8ByteSize,
  isAndroidTransactionTooLargeError,
  sanitizeAndroidShareMimeType,
} from '../src/formats/exportGuard';

describe('exportGuard — Android TransactionTooLargeException regression', () => {
  it('routes a 4,039,780-byte backup JSON copy on Android to file_share instead of clipboard', () => {
    const oversizedPayload = 'x'.repeat(4_039_780);
    const decision = decideTextExportDelivery({
      platform: 'android',
      text: oversizedPayload,
      copyOnly: true,
    });

    expect(decision.byteSize).toBe(4_039_780);
    expect(decision.exceededClipboardLimit).toBe(true);
    expect(decision.strategy).toBe('file_share');
  });

  it('allows small copy payloads (12 KB) to use clipboard on Android', () => {
    const smallPayload = 'a'.repeat(12 * 1024);
    const decision = decideTextExportDelivery({
      platform: 'android',
      text: smallPayload,
      copyOnly: true,
    });

    expect(decision.exceededClipboardLimit).toBe(false);
    expect(decision.strategy).toBe('clipboard');
  });

  it('keeps web_download for large web exports and clipboard for explicit web copyOnly', () => {
    const largePayload = 'z'.repeat(4 * 1024 * 1024);
    expect(
      decideTextExportDelivery({ platform: 'web', text: largePayload, copyOnly: false }),
    ).toEqual({
      strategy: 'web_download',
      byteSize: 4 * 1024 * 1024,
      exceededClipboardLimit: false,
    });

    expect(
      decideTextExportDelivery({ platform: 'web', text: largePayload, copyOnly: true }),
    ).toEqual({
      strategy: 'clipboard',
      byteSize: 4 * 1024 * 1024,
      exceededClipboardLimit: false,
    });
  });

  it('counts multi-byte CJK UTF-8 bytes accurately and trips the Android clipboard guard', () => {
    // 100,000 Chinese chars = 300,000 UTF-8 bytes (> 240 KB safe limit)
    const cjkPayload = '跑'.repeat(100_000);
    expect(estimateUtf8ByteSize(cjkPayload)).toBe(300_000);
    expect(300_000).toBeGreaterThan(ANDROID_CLIPBOARD_SAFE_BYTE_LIMIT);

    const decision = decideTextExportDelivery({
      platform: 'android',
      text: cjkPayload,
      copyOnly: true,
    });
    expect(decision.strategy).toBe('file_share');
    expect(decision.exceededClipboardLimit).toBe(true);
  });

  it('counts 4-byte emoji surrogate pairs accurately in UTF-8', () => {
    expect(estimateUtf8ByteSize('🏃‍♂️'.slice(0, 2))).toBe(4);
  });

  it('detects the exact reported ExpoClipboard TransactionTooLargeException error', () => {
    const reported = new Error(
      "Call to function 'ExpoClipboard.setStringAsync' has been rejected.\n→ Caused by: java.lang.RuntimeException: android.os.TransactionTooLargeException: data parcel size 4039780 bytes",
    );
    expect(isAndroidTransactionTooLargeError(reported)).toBe(true);
    expect(isAndroidTransactionTooLargeError('data parcel size 2048000 bytes')).toBe(true);
    expect(isAndroidTransactionTooLargeError(new Error('Network timeout'))).toBe(false);
  });

  it('strips charset parameters from MIME types for Android Sharing intents', () => {
    expect(sanitizeAndroidShareMimeType('application/json;charset=utf-8')).toBe('application/json');
    expect(sanitizeAndroidShareMimeType('application/gpx+xml; charset=UTF-8')).toBe('application/gpx+xml');
    expect(sanitizeAndroidShareMimeType('text/markdown')).toBe('text/markdown');
    expect(sanitizeAndroidShareMimeType('')).toBe('application/octet-stream');
  });
});
