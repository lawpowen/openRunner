import { PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export interface NativeLocationFix {
  timestampMs: number;
  lat: number;
  lon: number;
  elevationM: number;
  accuracyM: number;
  speedMps: number | null;
  speedAccuracyMps: number | null;
  headingDeg: number | null;
}

export interface NativeTelemetrySnapshot {
  active: boolean;
  satellitesInView: number;
  satellitesUsed: number;
  avgCn0DbHz: number;
  hasDualBandL5: boolean;
  signalBars: 0 | 1 | 2 | 3 | 4;
  nativeLat: number | null;
  nativeLon: number | null;
  nativeAltitudeM: number | null;
  nativeSpeedMps: number | null;
  nativeSpeedAccuracyMps: number | null;
  nativeAccuracyM: number | null;
  nativeVerticalAccuracyM: number | null;
  nativeBearingDeg: number | null;
  nativeFixAgeMs: number | null;
  nativeFixWallMs: number | null;
  cadenceSpm: number;
  isStepping: boolean;
  msSinceLastStep: number | null;
  sessionSteps: number;
  cadenceSource: 'hardware_step_detector' | 'accelerometer_imu' | 'none';
  imuAvailable: boolean;
}

interface NativeTelemetryModule {
  hasActivityRecognitionPermissionAsync?(): Promise<boolean>;
  startTelemetrySensorsAsync?(enableGnss: boolean, enableImu: boolean): Promise<boolean>;
  stopTelemetrySensorsAsync?(): Promise<boolean>;
  getTelemetrySnapshotAsync?(): Promise<Record<string, unknown>>;
  addListener?(
    eventName: 'onNativeLocation',
    listener: (payload: Record<string, unknown>) => void,
  ): EventSubscription;
}

const nativeModule =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<NativeTelemetryModule>('OpenRunnerRunService')
    : null;

const EMPTY_SNAPSHOT: NativeTelemetrySnapshot = {
  active: false,
  satellitesInView: 0,
  satellitesUsed: 0,
  avgCn0DbHz: 0,
  hasDualBandL5: false,
  signalBars: 0,
  nativeLat: null,
  nativeLon: null,
  nativeAltitudeM: null,
  nativeSpeedMps: null,
  nativeSpeedAccuracyMps: null,
  nativeAccuracyM: null,
  nativeVerticalAccuracyM: null,
  nativeBearingDeg: null,
  nativeFixAgeMs: null,
  nativeFixWallMs: null,
  cadenceSpm: 0,
  isStepping: false,
  msSinceLastStep: null,
  sessionSteps: 0,
  cadenceSource: 'none',
  imuAvailable: false,
};

export function isNativeTelemetrySupported(): boolean {
  return Platform.OS === 'android' && typeof nativeModule?.startTelemetrySensorsAsync === 'function';
}

export async function requestActivityRecognitionPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  if (typeof Platform.Version === 'number' && Platform.Version < 29) {
    return true;
  }
  try {
    if (nativeModule?.hasActivityRecognitionPermissionAsync) {
      const already = await nativeModule.hasActivityRecognitionPermissionAsync();
      if (already) return true;
    }
    const result = await PermissionsAndroid.request(
      'android.permission.ACTIVITY_RECOGNITION' as Parameters<typeof PermissionsAndroid.request>[0],
    );
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export async function startNativeTelemetrySensors(options: {
  enableGnss: boolean;
  enableImu: boolean;
  requestStepPermission?: boolean;
}): Promise<boolean> {
  if (!isNativeTelemetrySupported() || !nativeModule?.startTelemetrySensorsAsync) {
    return false;
  }
  if (options.enableImu && options.requestStepPermission) {
    // Non-blocking fallback: even if user denies ACTIVITY_RECOGNITION, native accelerometer IMU fallback activates cleanly
    await requestActivityRecognitionPermission().catch(() => false);
  }
  try {
    return await nativeModule.startTelemetrySensorsAsync(options.enableGnss, options.enableImu);
  } catch {
    return false;
  }
}

export async function stopNativeTelemetrySensors(): Promise<void> {
  if (!nativeModule?.stopTelemetrySensorsAsync) return;
  try {
    await nativeModule.stopTelemetrySensorsAsync();
  } catch {
    // Ignore teardown errors
  }
}

export function subscribeNativeLocationFixes(
  listener: (fix: NativeLocationFix) => void,
): () => void {
  if (Platform.OS !== 'android' || typeof nativeModule?.addListener !== 'function') {
    return () => {};
  }
  const numOrNull = (val: unknown): number | null =>
    typeof val === 'number' && Number.isFinite(val) ? val : null;
  const sub = nativeModule.addListener('onNativeLocation', (raw) => {
    const lat = numOrNull(raw.lat);
    const lon = numOrNull(raw.lon);
    if (lat === null || lon === null) return;
    listener({
      timestampMs: numOrNull(raw.timestampMs) ?? Date.now(),
      lat,
      lon,
      elevationM: numOrNull(raw.elevationM) ?? 0,
      accuracyM: numOrNull(raw.accuracyM) ?? 12,
      speedMps: numOrNull(raw.speedMps),
      speedAccuracyMps: numOrNull(raw.speedAccuracyMps),
      headingDeg: numOrNull(raw.headingDeg),
    });
  });
  return () => {
    try {
      sub.remove();
    } catch {
      // Ignore cleanup errors
    }
  };
}

export async function getNativeTelemetrySnapshot(): Promise<NativeTelemetrySnapshot> {
  if (!nativeModule?.getTelemetrySnapshotAsync) {
    return EMPTY_SNAPSHOT;
  }
  try {
    const raw = await nativeModule.getTelemetrySnapshotAsync();
    if (!raw || Object.keys(raw).length === 0) {
      return EMPTY_SNAPSHOT;
    }
    const numOrNull = (val: unknown): number | null =>
      typeof val === 'number' && Number.isFinite(val) ? val : null;
    const numOrZero = (val: unknown): number =>
      typeof val === 'number' && Number.isFinite(val) ? val : 0;
    const rawBars = Math.max(0, Math.min(4, Math.round(numOrZero(raw.signalBars))));
    const rawSource = raw.cadenceSource;
    const cadenceSource: NativeTelemetrySnapshot['cadenceSource'] =
      rawSource === 'hardware_step_detector' || rawSource === 'accelerometer_imu'
        ? rawSource
        : 'none';

    return {
      active: Boolean(raw.active),
      satellitesInView: Math.round(numOrZero(raw.satellitesInView)),
      satellitesUsed: Math.round(numOrZero(raw.satellitesUsed)),
      avgCn0DbHz: numOrZero(raw.avgCn0DbHz),
      hasDualBandL5: Boolean(raw.hasDualBandL5),
      signalBars: rawBars as 0 | 1 | 2 | 3 | 4,
      nativeLat: numOrNull(raw.nativeLat),
      nativeLon: numOrNull(raw.nativeLon),
      nativeAltitudeM: numOrNull(raw.nativeAltitudeM),
      nativeSpeedMps: numOrNull(raw.nativeSpeedMps),
      nativeSpeedAccuracyMps: numOrNull(raw.nativeSpeedAccuracyMps),
      nativeAccuracyM: numOrNull(raw.nativeAccuracyM),
      nativeVerticalAccuracyM: numOrNull(raw.nativeVerticalAccuracyM),
      nativeBearingDeg: numOrNull(raw.nativeBearingDeg),
      nativeFixAgeMs: numOrNull(raw.nativeFixAgeMs),
      nativeFixWallMs: numOrNull(raw.nativeFixWallMs),
      cadenceSpm: numOrZero(raw.cadenceSpm),
      isStepping: Boolean(raw.isStepping),
      msSinceLastStep: numOrNull(raw.msSinceLastStep),
      sessionSteps: Math.round(numOrZero(raw.sessionSteps)),
      cadenceSource,
      imuAvailable: Boolean(raw.imuAvailable),
    };
  } catch {
    return EMPTY_SNAPSHOT;
  }
}
