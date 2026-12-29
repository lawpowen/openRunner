import { PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { checkGpsPermissions } from './gpsTracker';

interface NativeRunServiceModule {
  startServiceAsync(title: string, body: string): Promise<boolean>;
  updateNotificationAsync(title: string, body: string): Promise<boolean>;
  stopServiceAsync(): Promise<boolean>;
  setKeepScreenOnAsync(keepOn: boolean): Promise<boolean>;
  isIgnoringBatteryOptimizationsAsync(): Promise<boolean>;
  hasNotificationPermissionAsync(): Promise<boolean>;
  openBatteryOptimizationSettingsAsync(): Promise<boolean>;
  openAppSettingsAsync(): Promise<boolean>;
}

const nativeRunService =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<NativeRunServiceModule>('OpenRunnerRunService')
    : null;

interface WebWakeLockSentinel {
  release: () => Promise<void>;
}

let webWakeLock: WebWakeLockSentinel | null = null;
let lastNotificationUpdateMs = 0;

export interface BackgroundRunReadiness {
  isAndroid: boolean;
  isNativeSupported: boolean;
  foregroundLocation: boolean;
  backgroundLocation: boolean;
  notificationsGranted: boolean;
  batteryOptimizationIgnored: boolean;
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  if (typeof Platform.Version === 'number' && Platform.Version < 33) {
    return true;
  }
  try {
    const already = nativeRunService
      ? await nativeRunService.hasNotificationPermissionAsync()
      : false;
    if (already) return true;

    const result = await PermissionsAndroid.request(
      'android.permission.POST_NOTIFICATIONS' as Parameters<typeof PermissionsAndroid.request>[0],
    );
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export async function getBackgroundRunReadiness(): Promise<BackgroundRunReadiness> {
  const perms = await checkGpsPermissions();
  if (Platform.OS !== 'android') {
    return {
      isAndroid: false,
      isNativeSupported: false,
      foregroundLocation: perms.foreground,
      backgroundLocation: perms.background,
      notificationsGranted: true,
      batteryOptimizationIgnored: true,
    };
  }

  let notificationsGranted = true;
  let batteryOptimizationIgnored = false;
  if (nativeRunService) {
    try {
      notificationsGranted = await nativeRunService.hasNotificationPermissionAsync();
    } catch {
      notificationsGranted = true;
    }
    try {
      batteryOptimizationIgnored = await nativeRunService.isIgnoringBatteryOptimizationsAsync();
    } catch {
      batteryOptimizationIgnored = false;
    }
  }

  return {
    isAndroid: true,
    isNativeSupported: nativeRunService !== null,
    foregroundLocation: perms.foreground,
    backgroundLocation: perms.background,
    notificationsGranted,
    batteryOptimizationIgnored,
  };
}

export async function setRunKeepScreenOn(keepOn: boolean): Promise<void> {
  if (Platform.OS === 'android' && nativeRunService) {
    try {
      await nativeRunService.setKeepScreenOnAsync(keepOn);
    } catch {
      // Ignore window flag errors
    }
    return;
  }

  if (Platform.OS === 'web' && typeof navigator !== 'undefined') {
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<WebWakeLockSentinel> };
    };
    if (keepOn) {
      if (!webWakeLock && nav.wakeLock) {
        try {
          webWakeLock = await nav.wakeLock.request('screen');
        } catch {
          // Ignore browser WakeLock permission restrictions
        }
      }
    } else if (webWakeLock) {
      try {
        await webWakeLock.release();
      } catch {
        // Ignore
      }
      webWakeLock = null;
    }
  }
}

export async function startRunKeepAlive(options: {
  title: string;
  body: string;
  keepScreenOn: boolean;
}): Promise<boolean> {
  await setRunKeepScreenOn(options.keepScreenOn);
  lastNotificationUpdateMs = Date.now();

  if (Platform.OS === 'android' && nativeRunService) {
    await requestNotificationPermission();
    try {
      return await nativeRunService.startServiceAsync(options.title, options.body);
    } catch {
      return false;
    }
  }
  return false;
}

export async function updateRunKeepAliveNotification(
  title: string,
  body: string,
  force = false,
): Promise<void> {
  if (Platform.OS !== 'android' || !nativeRunService) return;
  const now = Date.now();
  if (!force && now - lastNotificationUpdateMs < 2800) {
    return;
  }
  lastNotificationUpdateMs = now;
  try {
    await nativeRunService.updateNotificationAsync(title, body);
  } catch {
    // Ignore transient notification update failures
  }
}

export async function stopRunKeepAlive(): Promise<void> {
  await setRunKeepScreenOn(false);
  if (Platform.OS === 'android' && nativeRunService) {
    try {
      await nativeRunService.stopServiceAsync();
    } catch {
      // Ignore stop failures
    }
  }
}

export async function openBatteryOptimizationSettings(): Promise<boolean> {
  if (Platform.OS !== 'android' || !nativeRunService) return false;
  try {
    return await nativeRunService.openBatteryOptimizationSettingsAsync();
  } catch {
    return false;
  }
}

export async function openAppSystemSettings(): Promise<boolean> {
  if (Platform.OS !== 'android' || !nativeRunService) return false;
  try {
    return await nativeRunService.openAppSettingsAsync();
  } catch {
    return false;
  }
}
