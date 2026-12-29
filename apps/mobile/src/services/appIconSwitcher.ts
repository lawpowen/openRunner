import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';

export type AppIconId = 'r6' | 'r5' | 't4' | 't4d';

export const DEFAULT_APP_ICON_ID: AppIconId = 'r6';

export interface AppIconOption {
  id: AppIconId;
  code: string;
  nameZh: string;
  nameEn: string;
  shortZh: string;
  shortEn: string;
  isDefault?: boolean;
}

export const APP_ICON_OPTIONS: readonly AppIconOption[] = [
  {
    id: 'r6',
    code: 'R6',
    nameZh: '浅底双色摆臂 R',
    nameEn: 'Alabaster Runner R',
    shortZh: '浅底 R',
    shortEn: 'Light R',
    isDefault: true,
  },
  {
    id: 'r5',
    code: 'R5',
    nameZh: '朱红冲刺 R',
    nameEn: 'Vermilion Sprint R',
    shortZh: '朱红 R',
    shortEn: 'Sprint R',
  },
  {
    id: 't4',
    code: 'T4',
    nameZh: '浅底跑道弯道',
    nameEn: 'Light Track Lanes',
    shortZh: '浅底跑道',
    shortEn: 'Track',
  },
  {
    id: 't4d',
    code: 'T4D',
    nameZh: '暗夜跑道弯道',
    nameEn: 'Dark Track Lanes',
    shortZh: '暗夜跑道',
    shortEn: 'Dark Track',
  },
] as const;

const WEB_STORAGE_KEY = 'openrunner_app_icon_v1';
const NATIVE_SECURE_KEY = 'openrunner.app_icon.v1';

interface OpenRunnerIconSwitcherNativeModule {
  getCurrentIconAsync(): Promise<string>;
  setIconAsync(iconId: string): Promise<string>;
}

const nativeIconSwitcher =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<OpenRunnerIconSwitcherNativeModule>('OpenRunnerIconSwitcher')
    : null;

export function isValidAppIconId(value: unknown): value is AppIconId {
  return value === 'r6' || value === 'r5' || value === 't4' || value === 't4d';
}

export function isNativeDynamicIconSupported(): boolean {
  return Platform.OS === 'android' && nativeIconSwitcher != null;
}

function buildSvgMarkupForFavicon(iconId: AppIconId): string {
  switch (iconId) {
    case 'r5':
      return `<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FF632D"/><stop offset="100%" stop-color="#D92312"/></linearGradient></defs><rect width="1024" height="1024" rx="224" fill="url(#g)"/><circle cx="530" cy="242" r="52" fill="#FFFFFF"/><path d="M492 368 C588 364, 672 394, 668 456 C666 492, 636 508, 578 510" fill="none" stroke="#FFFFFF" stroke-width="64" stroke-linecap="round"/><path d="M446 558 C554 590, 646 650, 722 758" fill="none" stroke="#FFFFFF" stroke-width="68" stroke-linecap="round"/><path d="M266 462 C336 394, 412 364, 492 368" fill="none" stroke="#FFFFFF" stroke-width="64" stroke-linecap="round"/><path d="M492 368 C466 478, 422 614, 302 758" fill="none" stroke="#FFFFFF" stroke-width="68" stroke-linecap="round"/></svg>`;
    case 't4':
      return `<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg"><rect width="1024" height="1024" rx="224" fill="#F7F5F0"/><path d="M254 744 C254 484, 412 316, 734 316" fill="none" stroke="#141820" stroke-width="68" stroke-linecap="round"/><path d="M398 744 C398 558, 502 454, 734 454" fill="none" stroke="#FF4D24" stroke-width="68" stroke-linecap="round"/><path d="M540 744 C540 634, 606 592, 734 592" fill="none" stroke="#141820" stroke-width="46" stroke-linecap="round" opacity="0.18"/></svg>`;
    case 't4d':
      return `<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg"><rect width="1024" height="1024" rx="224" fill="#11141B"/><path d="M254 744 C254 484, 412 316, 734 316" fill="none" stroke="#F8FAFC" stroke-width="68" stroke-linecap="round"/><path d="M398 744 C398 558, 502 454, 734 454" fill="none" stroke="#FF4D24" stroke-width="68" stroke-linecap="round"/><path d="M540 744 C540 634, 606 592, 734 592" fill="none" stroke="#F8FAFC" stroke-width="46" stroke-linecap="round" opacity="0.22"/></svg>`;
    case 'r6':
    default:
      return `<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg"><rect width="1024" height="1024" rx="224" fill="#F7F5F0"/><path d="M492 368 C588 364, 672 394, 668 456 C666 492, 636 508, 578 510" fill="none" stroke="#FF4D24" stroke-width="64" stroke-linecap="round"/><path d="M446 558 C554 590, 646 650, 722 758" fill="none" stroke="#FF4D24" stroke-width="68" stroke-linecap="round"/><circle cx="530" cy="242" r="52" fill="#141820"/><path d="M266 462 C336 394, 412 364, 492 368" fill="none" stroke="#141820" stroke-width="64" stroke-linecap="round"/><path d="M492 368 C466 478, 422 614, 302 758" fill="none" stroke="#141820" stroke-width="68" stroke-linecap="round"/></svg>`;
  }
}

interface MinimalLinkElement {
  rel: string;
  type: string;
  href: string;
}

interface MinimalDocumentLike {
  head?: { appendChild(el: MinimalLinkElement): void };
  querySelector?(selector: string): MinimalLinkElement | null;
  createElement?(tag: string): MinimalLinkElement;
}

function applyWebFavicon(iconId: AppIconId): void {
  if (Platform.OS !== 'web') return;
  const doc = (globalThis as unknown as { document?: MinimalDocumentLike }).document;
  if (!doc || !doc.querySelector || !doc.createElement || !doc.head) return;

  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    buildSvgMarkupForFavicon(iconId),
  )}`;

  try {
    let link = doc.querySelector('link[rel="icon"]');
    if (!link) {
      link = doc.createElement('link');
      link.rel = 'icon';
      doc.head.appendChild(link);
    }
    link.type = 'image/svg+xml';
    link.href = dataUri;
  } catch {
    // Ignore browser DOM access issues
  }
}

async function readStoredIconId(): Promise<AppIconId> {
  if (Platform.OS === 'web') {
    try {
      const storage = (globalThis as unknown as { localStorage?: { getItem(k: string): string | null } }).localStorage;
      const saved = storage?.getItem(WEB_STORAGE_KEY);
      if (isValidAppIconId(saved)) return saved;
    } catch {
      // Ignore storage errors
    }
    return DEFAULT_APP_ICON_ID;
  }
  try {
    const saved = await SecureStore.getItemAsync(NATIVE_SECURE_KEY);
    if (isValidAppIconId(saved)) return saved;
  } catch {
    // Ignore secure store errors
  }
  return DEFAULT_APP_ICON_ID;
}

async function writeStoredIconId(iconId: AppIconId): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      const storage = (globalThis as unknown as { localStorage?: { setItem(k: string, v: string): void } }).localStorage;
      storage?.setItem(WEB_STORAGE_KEY, iconId);
    } catch {
      // Ignore storage errors
    }
    return;
  }
  try {
    await SecureStore.setItemAsync(NATIVE_SECURE_KEY, iconId);
  } catch {
    // Ignore secure store errors
  }
}

export function restoreSavedWebAppIcon(): void {
  if (Platform.OS !== 'web') return;
  try {
    const storage = (globalThis as unknown as { localStorage?: { getItem(k: string): string | null } }).localStorage;
    const saved = storage?.getItem(WEB_STORAGE_KEY);
    if (isValidAppIconId(saved)) {
      applyWebFavicon(saved);
    }
  } catch {
    // Ignore storage errors
  }
}

export async function getCurrentAppIcon(): Promise<AppIconId> {
  if (Platform.OS === 'android' && nativeIconSwitcher) {
    try {
      const current = await nativeIconSwitcher.getCurrentIconAsync();
      if (isValidAppIconId(current)) {
        return current;
      }
    } catch {
      // Fall through to persisted preference
    }
  }
  const stored = await readStoredIconId();
  if (Platform.OS === 'web') {
    applyWebFavicon(stored);
  }
  return stored;
}

export interface SetAppIconResult {
  ok: boolean;
  iconId: AppIconId;
  appliedNative: boolean;
  error?: string;
}

export async function setAppIcon(iconId: AppIconId): Promise<SetAppIconResult> {
  if (Platform.OS === 'android' && nativeIconSwitcher) {
    try {
      await nativeIconSwitcher.setIconAsync(iconId);
      await writeStoredIconId(iconId);
      return { ok: true, iconId, appliedNative: true };
    } catch (err) {
      return {
        ok: false,
        iconId,
        appliedNative: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  await writeStoredIconId(iconId);
  if (Platform.OS === 'web') {
    applyWebFavicon(iconId);
  }
  return { ok: true, iconId, appliedNative: false };
}
