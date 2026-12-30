/**
 * Pure platform-safe text export guards.
 *
 * Android's Binder IPC layer rejects large Clipboard parcels with
 * `android.os.TransactionTooLargeException` (~1 MB shared transaction buffer,
 * and UTF-16 String encoding doubles ASCII sizes). Route large payloads on
 * Android straight to cache-file sharing instead of calling Clipboard APIs.
 */

export const ANDROID_CLIPBOARD_SAFE_BYTE_LIMIT = 240 * 1024; // 240 KB UTF-8

export type TextExportStrategy = 'clipboard' | 'file_share' | 'web_download';

export interface DecideTextExportDeliveryParams {
  platform: 'android' | 'ios' | 'web' | string;
  text: string;
  copyOnly: boolean;
  maxAndroidClipboardBytes?: number;
}

export interface TextExportDeliveryDecision {
  strategy: TextExportStrategy;
  byteSize: number;
  exceededClipboardLimit: boolean;
}

/**
 * Estimates UTF-8 byte length without relying on Node's `Buffer` or Web-only globals,
 * so it behaves identically across Node, Hermes, and Browser runtimes.
 */
export function estimateUtf8ByteSize(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Surrogate pair (4 UTF-8 bytes)
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Detects Android Binder IPC clipboard overflow exceptions such as:
 * `Call to function 'ExpoClipboard.setStringAsync' has been rejected.
 *  Caused by: java.lang.RuntimeException: android.os.TransactionTooLargeException: data parcel size 4039780 bytes`
 */
export function isAndroidTransactionTooLargeError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === 'string'
        ? error
        : String(error ?? '');
  return /TransactionTooLargeException|data parcel size/i.test(message);
}

/**
 * Strips MIME parameters (such as `;charset=utf-8`) so Android `Intent.setType`
 * and `expo-sharing` receive a clean base MIME type.
 */
export function sanitizeAndroidShareMimeType(mimeType: string): string {
  const base = mimeType.split(';')[0]?.trim();
  return base || 'application/octet-stream';
}

/**
 * Picks the safest export delivery strategy for a text payload across platforms.
 * Never allows oversized Android clipboard writes.
 */
export function decideTextExportDelivery(
  params: DecideTextExportDeliveryParams,
): TextExportDeliveryDecision {
  const limit = params.maxAndroidClipboardBytes ?? ANDROID_CLIPBOARD_SAFE_BYTE_LIMIT;
  const byteSize = estimateUtf8ByteSize(params.text);

  if (params.platform === 'android' && byteSize > limit) {
    return {
      strategy: 'file_share',
      byteSize,
      exceededClipboardLimit: true,
    };
  }

  if (params.copyOnly) {
    return {
      strategy: 'clipboard',
      byteSize,
      exceededClipboardLimit: false,
    };
  }

  if (params.platform === 'web') {
    return {
      strategy: 'web_download',
      byteSize,
      exceededClipboardLimit: false,
    };
  }

  return {
    strategy: 'file_share',
    byteSize,
    exceededClipboardLimit: false,
  };
}
