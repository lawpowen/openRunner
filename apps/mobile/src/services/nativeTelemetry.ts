import { PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export type NativeCarryModeHint = 'pelvis_pocket' | 'arm_or_hand' | 'unknown';
export type NativeCarryModePreference = 'auto' | 'rear_pocket' | 'armband' | 'handheld';

/** Optional native IMU / GNSS fusion extensions (absent on older APK binaries). */
export interface NativeFusionExtensions {
  /** Android elapsedRealtime-based monotonic timestamp (ms). */
  monotonicMs?: number | null;
  /** CCW ENU heading change (rad) since the previous fix/frame/window; positive = left turn. */
  deltaHeadingRad?: number | null;
  yawRateRadPerSec?: number | null;
  gyroConfidence?: number | null;
  verticalOscillationRmsG?: number | null;
  /** Broadband 0.8-12 Hz vertical dynamic impact RMS in g (1.5 s window). */
  verticalImpactRmsG?: number | null;
  carryModeHint?: NativeCarryModeHint;
  /** True while phone handling transient (tilt/reposition) or initial settling gate is active. */
  isHandlingTransient?: boolean;
  top4AvgCn0DbHz?: number | null;
  l5UsedCount?: number | null;
  baroRelativeAltM?: number | null;
}

export interface NativeLocationFix extends NativeFusionExtensions {
  timestampMs: number;
  lat: number;
  lon: number;
  elevationM?: number | null;
  accuracyM: number;
  speedMps: number | null;
  speedAccuracyMps: number | null;
  headingDeg: number | null;
}

/** Immutable sequenced 1 Hz native fusion frame (emitted even when GNSS is silent). */
export interface NativeFusionFrame {
  sessionId: string;
  sequenceNumber: number;
  monotonicMs: number;
  wallTimeMs: number;
  hasFreshGnss: boolean;
  gnssAgeMs: number | null;
  lat: number | null;
  lon: number | null;
  elevationM: number | null;
  accuracyM: number | null;
  speedMps: number | null;
  speedAccuracyMps: number | null;
  headingDeg: number | null;
  deltaHeadingRad: number;
  yawRateRadPerSec: number;
  gyroConfidence: number;
  cadenceSpm: number;
  isStepping: boolean;
  sessionSteps: number;
  verticalOscillationRmsG: number;
  verticalImpactRmsG?: number;
  carryModeHint: NativeCarryModeHint;
  isHandlingTransient?: boolean;
  top4AvgCn0DbHz: number | null;
  l5UsedCount: number;
  satellitesUsed: number;
  hasDualBandL5: boolean;
  baroRelativeAltM: number | null;
  droppedFrameCount: number;
}

export interface NativeTelemetrySnapshot extends NativeFusionExtensions {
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
  latestFusionSequence?: number | null;
}

interface NativeTelemetryModule {
  hasActivityRecognitionPermissionAsync?(): Promise<boolean>;
  startTelemetrySensorsAsync?(
    enableGnss: boolean,
    enableImu: boolean,
    carryMode?: string | null,
  ): Promise<boolean>;
  setCarryModePreferenceAsync?(carryMode: string): Promise<boolean>;
  stopTelemetrySensorsAsync?(): Promise<boolean>;
  getTelemetrySnapshotAsync?(): Promise<Record<string, unknown>>;
  readBufferedFramesAfterAsync?(lastSeq: number): Promise<unknown>;
  drainBufferedLocationsAsync?(): Promise<unknown>;
  addListener?(
    eventName: 'onNativeLocation' | 'onNativeFusionFrame',
    listener: (payload: Record<string, unknown>) => void,
  ): EventSubscription;
}

const numOrNullValue = (val: unknown): number | null =>
  typeof val === 'number' && Number.isFinite(val) ? val : null;

const numOrZeroValue = (val: unknown): number =>
  typeof val === 'number' && Number.isFinite(val) ? val : 0;

function parseCarryMode(val: unknown): NativeCarryModeHint {
  return val === 'pelvis_pocket' || val === 'arm_or_hand' ? val : 'unknown';
}

/** Parses optional fusion extensions; keys absent in the raw payload stay undefined (older APKs). */
function parseFusionExtensions(raw: Record<string, unknown>): NativeFusionExtensions {
  const ext: NativeFusionExtensions = {};
  if ('monotonicMs' in raw) ext.monotonicMs = numOrNullValue(raw.monotonicMs);
  if ('deltaHeadingRad' in raw) ext.deltaHeadingRad = numOrNullValue(raw.deltaHeadingRad);
  if ('yawRateRadPerSec' in raw) ext.yawRateRadPerSec = numOrNullValue(raw.yawRateRadPerSec);
  if ('gyroConfidence' in raw) ext.gyroConfidence = numOrNullValue(raw.gyroConfidence);
  if ('verticalOscillationRmsG' in raw) {
    ext.verticalOscillationRmsG = numOrNullValue(raw.verticalOscillationRmsG);
  }
  if ('verticalImpactRmsG' in raw) {
    ext.verticalImpactRmsG = numOrNullValue(raw.verticalImpactRmsG);
  }
  if ('carryModeHint' in raw) ext.carryModeHint = parseCarryMode(raw.carryModeHint);
  if ('isHandlingTransient' in raw) ext.isHandlingTransient = Boolean(raw.isHandlingTransient);
  if ('top4AvgCn0DbHz' in raw) ext.top4AvgCn0DbHz = numOrNullValue(raw.top4AvgCn0DbHz);
  if ('l5UsedCount' in raw) ext.l5UsedCount = numOrNullValue(raw.l5UsedCount);
  if ('baroRelativeAltM' in raw) ext.baroRelativeAltM = numOrNullValue(raw.baroRelativeAltM);
  return ext;
}

function parseFusionFrame(raw: unknown): NativeFusionFrame | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const seq = numOrNullValue(r.sequenceNumber);
  const mono = numOrNullValue(r.monotonicMs);
  if (seq === null || mono === null) return null;
  return {
    sessionId: typeof r.sessionId === 'string' ? r.sessionId : '',
    sequenceNumber: Math.round(seq),
    monotonicMs: mono,
    wallTimeMs: numOrNullValue(r.wallTimeMs) ?? Date.now(),
    hasFreshGnss: Boolean(r.hasFreshGnss),
    gnssAgeMs: numOrNullValue(r.gnssAgeMs),
    lat: numOrNullValue(r.lat),
    lon: numOrNullValue(r.lon),
    elevationM: numOrNullValue(r.elevationM),
    accuracyM: numOrNullValue(r.accuracyM),
    speedMps: numOrNullValue(r.speedMps),
    speedAccuracyMps: numOrNullValue(r.speedAccuracyMps),
    headingDeg: numOrNullValue(r.headingDeg),
    deltaHeadingRad: numOrZeroValue(r.deltaHeadingRad),
    yawRateRadPerSec: numOrZeroValue(r.yawRateRadPerSec),
    gyroConfidence: Math.max(0, Math.min(1, numOrZeroValue(r.gyroConfidence))),
    cadenceSpm: numOrZeroValue(r.cadenceSpm),
    isStepping: Boolean(r.isStepping),
    sessionSteps: Math.round(numOrZeroValue(r.sessionSteps)),
    verticalOscillationRmsG: numOrZeroValue(r.verticalOscillationRmsG),
    verticalImpactRmsG: numOrNullValue(r.verticalImpactRmsG) ?? numOrZeroValue(r.verticalOscillationRmsG),
    carryModeHint: parseCarryMode(r.carryModeHint),
    isHandlingTransient: Boolean(r.isHandlingTransient),
    top4AvgCn0DbHz: numOrNullValue(r.top4AvgCn0DbHz),
    l5UsedCount: Math.round(numOrZeroValue(r.l5UsedCount)),
    satellitesUsed: Math.round(numOrZeroValue(r.satellitesUsed)),
    hasDualBandL5: Boolean(r.hasDualBandL5),
    baroRelativeAltM: numOrNullValue(r.baroRelativeAltM),
    droppedFrameCount: Math.round(numOrZeroValue(r.droppedFrameCount)),
  };
}

function parseFusionFrameList(raw: unknown): NativeFusionFrame[] {
  if (!Array.isArray(raw)) return [];
  const out: NativeFusionFrame[] = [];
  for (const item of raw) {
    const frame = parseFusionFrame(item);
    if (frame) out.push(frame);
  }
  return out;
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
  carryMode?: NativeCarryModePreference;
}): Promise<boolean> {
  if (!isNativeTelemetrySupported() || !nativeModule?.startTelemetrySensorsAsync) {
    return false;
  }
  if (options.enableImu && options.requestStepPermission) {
    // Non-blocking fallback: even if user denies ACTIVITY_RECOGNITION, native accelerometer IMU fallback activates cleanly
    await requestActivityRecognitionPermission().catch(() => false);
  }
  try {
    return await nativeModule.startTelemetrySensorsAsync(
      options.enableGnss,
      options.enableImu,
      options.carryMode ?? 'auto',
    );
  } catch {
    return false;
  }
}

export async function setNativeCarryModePreference(
  carryMode: NativeCarryModePreference,
): Promise<void> {
  if (!nativeModule?.setCarryModePreferenceAsync) return;
  try {
    await nativeModule.setCarryModePreferenceAsync(carryMode);
  } catch {
    // Ignore on older APK binaries without live setter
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
      elevationM: numOrNull(raw.elevationM),
      accuracyM: numOrNull(raw.accuracyM) ?? 12,
      speedMps: numOrNull(raw.speedMps),
      speedAccuracyMps: numOrNull(raw.speedAccuracyMps),
      headingDeg: numOrNull(raw.headingDeg),
      ...parseFusionExtensions(raw),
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
      ...('latestFusionSequence' in raw
        ? { latestFusionSequence: numOrNull(raw.latestFusionSequence) }
        : {}),
      ...parseFusionExtensions(raw),
    };
  } catch {
    return EMPTY_SNAPSHOT;
  }
}

/** Subscribes to the native 1 Hz fusion frames. No-op on Web/iOS or older APKs. */
export function subscribeNativeFusionFrames(
  listener: (frame: NativeFusionFrame) => void,
): () => void {
  if (Platform.OS !== 'android' || typeof nativeModule?.addListener !== 'function') {
    return () => {};
  }
  let sub: EventSubscription | null = null;
  try {
    sub = nativeModule.addListener('onNativeFusionFrame', (raw) => {
      const frame = parseFusionFrame(raw);
      if (frame) listener(frame);
    });
  } catch {
    return () => {};
  }
  return () => {
    try {
      sub?.remove();
    } catch {
      // Ignore cleanup errors
    }
  };
}

/** Non-destructive read of buffered native frames with sequenceNumber > lastSeq (oldest first). */
export async function readBufferedNativeFramesAfter(lastSeq: number): Promise<NativeFusionFrame[]> {
  if (Platform.OS !== 'android' || typeof nativeModule?.readBufferedFramesAfterAsync !== 'function') {
    return [];
  }
  try {
    const cursor = Number.isFinite(lastSeq) ? lastSeq : -1;
    return parseFusionFrameList(await nativeModule.readBufferedFramesAfterAsync(cursor));
  } catch {
    return [];
  }
}

/** Compatibility alias: frames not yet returned by a previous drain (native ring is never cleared). */
export async function drainBufferedNativeLocations(): Promise<NativeFusionFrame[]> {
  if (Platform.OS !== 'android' || typeof nativeModule?.drainBufferedLocationsAsync !== 'function') {
    return [];
  }
  try {
    return parseFusionFrameList(await nativeModule.drainBufferedLocationsAsync());
  } catch {
    return [];
  }
}
