import type { ComponentRef, RefObject } from 'react';
import { Platform, findNodeHandle, type View } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import * as Sharing from 'expo-sharing';

export type PosterCaptureViewNode = ComponentRef<typeof View>;

export interface PosterPngCaptureResult {
  uri: string;
  width: number;
  height: number;
  byteSize: number;
}

export interface SaveGalleryResult {
  saved: boolean;
  uri?: string;
  displayName: string;
  relativePath?: string;
  message?: string;
}

export interface CapturePosterOptions {
  filename: string;
  targetWidth?: number;
  /** Optional opaque hex fill (e.g. `#1B2212`). Omit for transparent alpha PNG stickers. */
  backgroundColorHex?: string;
}

interface OpenRunnerPosterExportNativeModule {
  captureViewToPngAsync(
    viewTag: number,
    filename: string,
    targetWidth: number,
    backgroundColorHex: string | null,
  ): Promise<PosterPngCaptureResult>;
  savePngToGalleryAsync(
    fileUri: string,
    displayName: string,
  ): Promise<SaveGalleryResult>;
}

const nativePosterExport: OpenRunnerPosterExportNativeModule | null =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<OpenRunnerPosterExportNativeModule>('OpenRunnerPosterExport')
    : null;

/**
 * Returns true when native high-resolution PNG view capture + gallery save
 * is available (Android builds with `openrunner-poster-export` linked).
 */
export function isNativePosterPngExportSupported(): boolean {
  return Platform.OS === 'android' && nativePosterExport != null;
}

function waitNextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 16);
    }
  });
}

/**
 * Captures a React Native View (marked with `collapsable={false}`) to a crisp
 * high-resolution PNG file in the app cache directory on Android.
 * Safely returns `null` on Web/iOS or when the native module is unavailable.
 */
export async function capturePosterViewToPng(
  viewRef: RefObject<PosterCaptureViewNode | null>,
  options: CapturePosterOptions,
): Promise<PosterPngCaptureResult | null> {
  if (!nativePosterExport) {
    return null;
  }

  // Wait one frame so any pending layout/SVG commit is painted before capture
  await waitNextAnimationFrame();

  const node = viewRef.current;
  if (!node) {
    throw new Error('Poster preview view is not mounted.');
  }

  const viewTag = findNodeHandle(node);
  if (viewTag == null || viewTag <= 0) {
    throw new Error('Unable to resolve native handle for poster view.');
  }

  const targetWidth = Math.round(options.targetWidth ?? 1080);
  const bgHex =
    options.backgroundColorHex && options.backgroundColorHex.trim().length > 0
      ? options.backgroundColorHex.trim()
      : null;

  return nativePosterExport.captureViewToPngAsync(
    viewTag,
    options.filename,
    targetWidth,
    bgHex,
  );
}

/**
 * Opens the native system share sheet with a real `image/png` file URI
 * so Instagram Stories/Feed, WeChat, and other social apps accept it cleanly.
 */
export async function sharePngUri(uri: string, dialogTitle?: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    return false;
  }
  const available = await Sharing.isAvailableAsync();
  if (!available) {
    return false;
  }
  await Sharing.shareAsync(uri, {
    mimeType: 'image/png',
    UTI: 'public.png',
    dialogTitle: dialogTitle ?? 'Share Poster',
  });
  return true;
}

/**
 * Saves a captured local PNG URI directly into `Pictures/openRunner` via Android MediaStore
 * (zero storage permissions needed on Android 10+).
 */
export async function savePngUriToGallery(
  uri: string,
  displayName: string,
): Promise<SaveGalleryResult> {
  if (!nativePosterExport) {
    return {
      saved: false,
      displayName,
      message: 'Gallery export is only available on native Android builds.',
    };
  }
  return nativePosterExport.savePngToGalleryAsync(uri, displayName);
}
