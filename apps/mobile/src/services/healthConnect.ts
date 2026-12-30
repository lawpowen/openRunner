import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

export type HealthConnectAvailabilityStatus =
  | 'available'
  | 'provider_update_required'
  | 'unavailable';

export interface HealthConnectAvailability {
  available: boolean;
  status: HealthConnectAvailabilityStatus;
  sdkStatus: number;
}

export interface HealthConnectPermissionsState {
  allGranted: boolean;
  granted: string[];
  missing: string[];
}

export interface HealthConnectHrSample {
  timestampMs: number;
  hrBpm: number;
}

export interface HealthConnectCadenceSample {
  timestampMs: number;
  cadenceSpm: number;
}

export interface HealthConnectHrCadenceResult {
  hrSamples: HealthConnectHrSample[];
  cadenceSamples: HealthConnectCadenceSample[];
  sourcePackages: string[];
}

export interface HealthConnectRoutePoint {
  timestampMs: number;
  lat: number;
  lon: number;
  elevationM?: number;
}

export interface HealthConnectRunningSession {
  id: string;
  startIso: string;
  endIso: string;
  title: string;
  exerciseType: number;
  sourcePackage: string;
  distanceMeters: number;
  movingSec: number;
  elapsedSec: number;
  avgHr?: number;
  maxHr?: number;
  avgCadenceSpm?: number;
  hrSamples: HealthConnectHrSample[];
  cadenceSamples: HealthConnectCadenceSample[];
  routePoints: HealthConnectRoutePoint[];
}

interface OpenRunnerHealthConnectNativeModule {
  getAvailabilityAsync(): Promise<HealthConnectAvailability>;
  getGrantedPermissionsAsync(): Promise<HealthConnectPermissionsState>;
  requestPermissionsAsync(): Promise<HealthConnectPermissionsState>;
  openHealthConnectSettingsAsync(): Promise<boolean>;
  readHeartRateAndCadenceAsync(
    startIso: string,
    endIso: string,
  ): Promise<HealthConnectHrCadenceResult>;
  readRunningSessionsAsync(days: number): Promise<HealthConnectRunningSession[]>;
}

const nativeHealthConnect =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<OpenRunnerHealthConnectNativeModule>('OpenRunnerHealthConnect')
    : null;

const UNAVAILABLE_AVAILABILITY: HealthConnectAvailability = {
  available: false,
  status: 'unavailable',
  sdkStatus: 1,
};

const EMPTY_PERMISSIONS: HealthConnectPermissionsState = {
  allGranted: false,
  granted: [],
  missing: [],
};

const EMPTY_HR_CADENCE: HealthConnectHrCadenceResult = {
  hrSamples: [],
  cadenceSamples: [],
  sourcePackages: [],
};

const KNOWN_SOURCE_LABELS: Record<string, string> = {
  'com.mi.health': 'Mi Fitness',
  'com.xiaomi.wearable': 'Mi Fitness',
  'com.xiaomi.hm.health': 'Zepp Life',
  'com.huami.watch.hmwatchmanager': 'Zepp',
  'com.sec.android.app.shealth': 'Samsung Health',
  'com.garmin.android.apps.connectmobile': 'Garmin Connect',
  'com.google.android.apps.fitness': 'Google Fit',
  'com.fitbit.FitbitMobile': 'Fitbit',
  'com.coros.coros': 'COROS',
  'com.huawei.health': 'Huawei Health',
  'com.strava': 'Strava',
  'com.nike.plusgps': 'Nike Run Club',
  'com.polar.polarflow': 'Polar Flow',
  'com.suunto.suuntoapp': 'Suunto',
};

export function isHealthConnectNativeSupported(): boolean {
  return Platform.OS === 'android' && nativeHealthConnect !== null;
}

export function formatHealthConnectSourceLabel(packageName: string): string {
  const trimmed = packageName.trim();
  if (!trimmed) return 'Health Connect';
  const known = KNOWN_SOURCE_LABELS[trimmed];
  if (known) return known;
  if (trimmed.includes('xiaomi') || trimmed.includes('mi.health')) return 'Mi Fitness';
  const parts = trimmed.split('.').filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

export async function getHealthConnectAvailability(): Promise<HealthConnectAvailability> {
  if (Platform.OS !== 'android' || !nativeHealthConnect) {
    return UNAVAILABLE_AVAILABILITY;
  }
  try {
    const result = await nativeHealthConnect.getAvailabilityAsync();
    if (!result || typeof result.available !== 'boolean') {
      return UNAVAILABLE_AVAILABILITY;
    }
    return {
      available: result.available,
      status:
        result.status === 'available' || result.status === 'provider_update_required'
          ? result.status
          : 'unavailable',
      sdkStatus: typeof result.sdkStatus === 'number' ? result.sdkStatus : 1,
    };
  } catch {
    return UNAVAILABLE_AVAILABILITY;
  }
}

export async function getHealthConnectGrantedPermissions(): Promise<HealthConnectPermissionsState> {
  if (Platform.OS !== 'android' || !nativeHealthConnect) {
    return EMPTY_PERMISSIONS;
  }
  try {
    const result = await nativeHealthConnect.getGrantedPermissionsAsync();
    return {
      allGranted: Boolean(result?.allGranted),
      granted: Array.isArray(result?.granted) ? result.granted : [],
      missing: Array.isArray(result?.missing) ? result.missing : [],
    };
  } catch {
    return EMPTY_PERMISSIONS;
  }
}

export async function requestHealthConnectPermissions(): Promise<HealthConnectPermissionsState> {
  if (Platform.OS !== 'android' || !nativeHealthConnect) {
    return EMPTY_PERMISSIONS;
  }
  try {
    const result = await nativeHealthConnect.requestPermissionsAsync();
    return {
      allGranted: Boolean(result?.allGranted),
      granted: Array.isArray(result?.granted) ? result.granted : [],
      missing: Array.isArray(result?.missing) ? result.missing : [],
    };
  } catch {
    return EMPTY_PERMISSIONS;
  }
}

export async function openHealthConnectSettings(): Promise<boolean> {
  if (Platform.OS !== 'android' || !nativeHealthConnect) {
    return false;
  }
  try {
    return Boolean(await nativeHealthConnect.openHealthConnectSettingsAsync());
  } catch {
    return false;
  }
}

export async function readHealthConnectHeartRateAndCadence(
  startIso: string,
  endIso: string,
): Promise<HealthConnectHrCadenceResult> {
  if (Platform.OS !== 'android' || !nativeHealthConnect) {
    return EMPTY_HR_CADENCE;
  }
  if (!startIso || !endIso) {
    return EMPTY_HR_CADENCE;
  }
  try {
    const result = await nativeHealthConnect.readHeartRateAndCadenceAsync(startIso, endIso);
    return {
      hrSamples: Array.isArray(result?.hrSamples) ? result.hrSamples : [],
      cadenceSamples: Array.isArray(result?.cadenceSamples) ? result.cadenceSamples : [],
      sourcePackages: Array.isArray(result?.sourcePackages) ? result.sourcePackages : [],
    };
  } catch {
    return EMPTY_HR_CADENCE;
  }
}

export async function readHealthConnectRunningSessions(
  days = 30,
): Promise<HealthConnectRunningSession[]> {
  if (Platform.OS !== 'android' || !nativeHealthConnect) {
    return [];
  }
  const safeDays = Math.max(1, Math.min(365, Math.round(days)));
  try {
    const sessions = await nativeHealthConnect.readRunningSessionsAsync(safeDays);
    return Array.isArray(sessions) ? sessions : [];
  } catch {
    return [];
  }
}
