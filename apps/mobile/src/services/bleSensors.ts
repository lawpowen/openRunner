import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  requireOptionalNativeModule,
  type EventSubscription,
} from 'expo-modules-core';
import type { Locale } from '@openrunner/core';

export type BleConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export type BleSensorSource = 'ble_hr' | 'ble_rsc' | 'ble_combo' | 'none';

export type BleAvailabilityReasonCode =
  | 'web_unsupported'
  | 'ios_unsupported'
  | 'native_module_unavailable'
  | 'ble_unsupported'
  | 'bluetooth_off'
  | 'permissions_required'
  | 'context_unavailable'
  | null;

export interface BleSensorsAvailability {
  isSupported: boolean;
  bluetoothEnabled: boolean;
  permissionsGranted: boolean;
  reasonCode: BleAvailabilityReasonCode;
  reason: string | null;
}

export interface BlePermissionsResult {
  granted: boolean;
  missing: string[];
  bluetoothEnabled: boolean;
}

export interface BleDiscoveredDevice {
  id: string;
  name: string;
  rssi: number;
  hasHeartRateService: boolean;
  hasRscService: boolean;
  serviceUuids: string[];
  lastSeenMs: number;
}

export interface BleSensorSnapshot {
  hrBpm: number | null;
  cadenceSpm: number | null;
  speedMps: number | null;
  batteryLevel: number | null;
  sensorContactDetected: boolean | null;
  timestampMs: number | null;
  lastHrTimestampMs: number | null;
  lastRscTimestampMs: number | null;
  deviceId: string | null;
  deviceName: string | null;
  source: BleSensorSource;
}

export interface BleConnectionState {
  status: BleConnectionStatus;
  deviceId: string | null;
  deviceName: string | null;
  isScanning: boolean;
  hasHeartRateService: boolean;
  hasRscService: boolean;
  notificationsEnabled: boolean;
  batteryLevel: number | null;
  reconnectAttempt: number;
  connectedAtMs: number | null;
  lastError: string | null;
}

export interface SavedBleSensor {
  id: string;
  name: string;
  hasHeartRateService?: boolean;
  hasRscService?: boolean;
  savedAtIso: string;
}

interface NativeBleSupportRaw {
  supported?: boolean;
  bluetoothEnabled?: boolean;
  permissionsGranted?: boolean;
  reason?: string | null;
}

interface NativeBlePermissionsRaw {
  granted?: boolean;
  missing?: string[];
  bluetoothEnabled?: boolean;
}

interface OpenRunnerBleSensorsNativeModule {
  isSupportedAsync(): Promise<NativeBleSupportRaw>;
  requestPermissionsAsync(): Promise<NativeBlePermissionsRaw>;
  startScanAsync(timeoutMs?: number): Promise<boolean>;
  stopScanAsync(): Promise<boolean>;
  connectAsync(deviceId: string): Promise<boolean>;
  disconnectAsync(): Promise<boolean>;
  getConnectionStateAsync(): Promise<Record<string, unknown>>;
  getLatestSensorSnapshotAsync(): Promise<Record<string, unknown>>;
  addListener?(
    eventName: 'onBleDeviceFound' | 'onBleSensorData' | 'onBleConnectionState',
    listener: (payload: Record<string, unknown>) => void,
  ): EventSubscription;
}

function loadNativeBleModule(): OpenRunnerBleSensorsNativeModule | null {
  if (Platform.OS !== 'android') {
    return null;
  }
  try {
    return requireOptionalNativeModule<OpenRunnerBleSensorsNativeModule>('OpenRunnerBleSensors');
  } catch {
    return null;
  }
}

const nativeBleModule = loadNativeBleModule();

const SECURE_SAVED_SENSOR_KEY = 'openrunner.ble.preferred_sensor_v1';
const WEB_SAVED_SENSOR_KEY = 'openrunner_ble_preferred_sensor_v1';

let memorySavedSensor: SavedBleSensor | null | undefined;

export const EMPTY_BLE_SENSOR_SNAPSHOT: BleSensorSnapshot = {
  hrBpm: null,
  cadenceSpm: null,
  speedMps: null,
  batteryLevel: null,
  sensorContactDetected: null,
  timestampMs: null,
  lastHrTimestampMs: null,
  lastRscTimestampMs: null,
  deviceId: null,
  deviceName: null,
  source: 'none',
};

export const DISCONNECTED_BLE_STATE: BleConnectionState = {
  status: 'disconnected',
  deviceId: null,
  deviceName: null,
  isScanning: false,
  hasHeartRateService: false,
  hasRscService: false,
  notificationsEnabled: false,
  batteryLevel: null,
  reconnectAttempt: 0,
  connectedAtMs: null,
  lastError: null,
};

function formatLocalizedReason(
  code: BleAvailabilityReasonCode,
  locale: Locale = 'zh-CN',
): string | null {
  if (!code) return null;
  const isZh = locale === 'zh-CN';
  switch (code) {
    case 'web_unsupported':
      return isZh
        ? '浏览器端暂不支持蓝牙心率/步频传感器直连，请在 Android 客户端中使用。'
        : 'Direct BLE heart rate / cadence sensors are not available on Web. Use the Android app.';
    case 'ios_unsupported':
      return isZh
        ? '蓝牙心率/步频传感器直连当前仅支持 Android 客户端。'
        : 'Direct BLE heart rate / cadence sensors are currently supported on Android only.';
    case 'native_module_unavailable':
      return isZh
        ? '当前安装包未启用原生蓝牙传感器模块，请更新到最新 Android 正式包。'
        : 'The native BLE sensor module is unavailable in this build. Please update the Android app.';
    case 'ble_unsupported':
      return isZh
        ? '当前设备不支持低功耗蓝牙 (BLE)。'
        : 'This device does not support Bluetooth Low Energy (BLE).';
    case 'bluetooth_off':
      return isZh
        ? '蓝牙尚未开启，请先在系统设置中打开蓝牙。'
        : 'Bluetooth is turned off. Enable Bluetooth in system settings to scan for sensors.';
    case 'permissions_required':
      return isZh
        ? '需要蓝牙扫描与连接权限才能搜索心率带或手表心率广播。'
        : 'Bluetooth scan and connect permissions are required to discover HR straps or watch HR broadcast.';
    case 'context_unavailable':
      return isZh
        ? '蓝牙服务暂时不可用，请稍后重试。'
        : 'Bluetooth service is temporarily unavailable. Please try again.';
    default:
      return null;
  }
}

function asFiniteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function normalizeDiscoveredDevice(raw: Record<string, unknown> | null | undefined): BleDiscoveredDevice | null {
  if (!raw) return null;
  const id = asStringOrNull(raw.id);
  if (!id) return null;
  const name = asStringOrNull(raw.name) ?? `BLE Sensor (${id.slice(-5)})`;
  const rssi = asFiniteNumberOrNull(raw.rssi) ?? -100;
  const serviceUuids = Array.isArray(raw.serviceUuids)
    ? raw.serviceUuids.filter((item): item is string => typeof item === 'string')
    : [];
  const lastSeenMs = asFiniteNumberOrNull(raw.lastSeenMs) ?? Date.now();
  return {
    id,
    name,
    rssi: Math.round(rssi),
    hasHeartRateService: Boolean(raw.hasHeartRateService),
    hasRscService: Boolean(raw.hasRscService),
    serviceUuids,
    lastSeenMs,
  };
}

function normalizeSensorSnapshot(raw: Record<string, unknown> | null | undefined): BleSensorSnapshot {
  if (!raw) return { ...EMPTY_BLE_SENSOR_SNAPSHOT };
  const rawSource = raw.source;
  const source: BleSensorSource =
    rawSource === 'ble_hr' || rawSource === 'ble_rsc' || rawSource === 'ble_combo'
      ? rawSource
      : 'none';
  return {
    hrBpm: asFiniteNumberOrNull(raw.hrBpm),
    cadenceSpm: asFiniteNumberOrNull(raw.cadenceSpm),
    speedMps: asFiniteNumberOrNull(raw.speedMps),
    batteryLevel: asFiniteNumberOrNull(raw.batteryLevel),
    sensorContactDetected:
      typeof raw.sensorContactDetected === 'boolean' ? raw.sensorContactDetected : null,
    timestampMs: asFiniteNumberOrNull(raw.timestampMs),
    lastHrTimestampMs: asFiniteNumberOrNull(raw.lastHrTimestampMs),
    lastRscTimestampMs: asFiniteNumberOrNull(raw.lastRscTimestampMs),
    deviceId: asStringOrNull(raw.deviceId),
    deviceName: asStringOrNull(raw.deviceName),
    source,
  };
}

function normalizeConnectionState(raw: Record<string, unknown> | null | undefined): BleConnectionState {
  if (!raw) return { ...DISCONNECTED_BLE_STATE };
  const rawStatus = raw.status;
  const status: BleConnectionStatus =
    rawStatus === 'connecting' || rawStatus === 'connected' || rawStatus === 'reconnecting'
      ? rawStatus
      : 'disconnected';
  return {
    status,
    deviceId: asStringOrNull(raw.deviceId),
    deviceName: asStringOrNull(raw.deviceName),
    isScanning: Boolean(raw.isScanning),
    hasHeartRateService: Boolean(raw.hasHeartRateService),
    hasRscService: Boolean(raw.hasRscService),
    notificationsEnabled: Boolean(raw.notificationsEnabled),
    batteryLevel: asFiniteNumberOrNull(raw.batteryLevel),
    reconnectAttempt: Math.max(0, Math.round(asFiniteNumberOrNull(raw.reconnectAttempt) ?? 0)),
    connectedAtMs: asFiniteNumberOrNull(raw.connectedAtMs),
    lastError: asStringOrNull(raw.lastError),
  };
}

export function isBleSensorsNativeSupported(): boolean {
  return Platform.OS === 'android' && nativeBleModule !== null;
}

export async function isBleSensorsAvailable(
  locale: Locale = 'zh-CN',
): Promise<BleSensorsAvailability> {
  if (Platform.OS === 'web') {
    return {
      isSupported: false,
      bluetoothEnabled: false,
      permissionsGranted: false,
      reasonCode: 'web_unsupported',
      reason: formatLocalizedReason('web_unsupported', locale),
    };
  }
  if (Platform.OS !== 'android') {
    return {
      isSupported: false,
      bluetoothEnabled: false,
      permissionsGranted: false,
      reasonCode: 'ios_unsupported',
      reason: formatLocalizedReason('ios_unsupported', locale),
    };
  }
  if (!nativeBleModule) {
    return {
      isSupported: false,
      bluetoothEnabled: false,
      permissionsGranted: false,
      reasonCode: 'native_module_unavailable',
      reason: formatLocalizedReason('native_module_unavailable', locale),
    };
  }

  try {
    const raw = await nativeBleModule.isSupportedAsync();
    const isSupported = Boolean(raw?.supported);
    const bluetoothEnabled = Boolean(raw?.bluetoothEnabled);
    const permissionsGranted = Boolean(raw?.permissionsGranted);
    const rawReason = raw?.reason;
    const reasonCode: BleAvailabilityReasonCode =
      rawReason === 'ble_unsupported' ||
      rawReason === 'bluetooth_off' ||
      rawReason === 'permissions_required' ||
      rawReason === 'context_unavailable'
        ? rawReason
        : isSupported
          ? null
          : 'ble_unsupported';

    return {
      isSupported,
      bluetoothEnabled,
      permissionsGranted,
      reasonCode,
      reason: formatLocalizedReason(reasonCode, locale),
    };
  } catch {
    return {
      isSupported: false,
      bluetoothEnabled: false,
      permissionsGranted: false,
      reasonCode: 'context_unavailable',
      reason: formatLocalizedReason('context_unavailable', locale),
    };
  }
}

export async function requestBlePermissions(): Promise<BlePermissionsResult> {
  if (Platform.OS !== 'android' || !nativeBleModule) {
    return {
      granted: false,
      missing: [],
      bluetoothEnabled: false,
    };
  }
  try {
    const raw = await nativeBleModule.requestPermissionsAsync();
    return {
      granted: Boolean(raw?.granted),
      missing: Array.isArray(raw?.missing)
        ? raw.missing.filter((item): item is string => typeof item === 'string')
        : [],
      bluetoothEnabled: Boolean(raw?.bluetoothEnabled),
    };
  } catch {
    return {
      granted: false,
      missing: [],
      bluetoothEnabled: false,
    };
  }
}

export async function startBleScan(timeoutMs = 12_000): Promise<boolean> {
  if (Platform.OS !== 'android' || !nativeBleModule) {
    return false;
  }
  const safeTimeoutMs = Math.max(3_000, Math.min(60_000, Math.round(timeoutMs)));
  try {
    return Boolean(await nativeBleModule.startScanAsync(safeTimeoutMs));
  } catch {
    return false;
  }
}

export async function stopBleScan(): Promise<boolean> {
  if (Platform.OS !== 'android' || !nativeBleModule) {
    return false;
  }
  try {
    return Boolean(await nativeBleModule.stopScanAsync());
  } catch {
    return false;
  }
}

export async function connectBleSensor(deviceId: string): Promise<boolean> {
  const trimmed = deviceId.trim();
  if (Platform.OS !== 'android' || !nativeBleModule || !trimmed) {
    return false;
  }
  try {
    return Boolean(await nativeBleModule.connectAsync(trimmed));
  } catch {
    return false;
  }
}

export async function disconnectBleSensor(): Promise<boolean> {
  if (Platform.OS !== 'android' || !nativeBleModule) {
    return false;
  }
  try {
    return Boolean(await nativeBleModule.disconnectAsync());
  } catch {
    return false;
  }
}

export async function getBleConnectionState(): Promise<BleConnectionState> {
  if (Platform.OS !== 'android' || !nativeBleModule) {
    return { ...DISCONNECTED_BLE_STATE };
  }
  try {
    const raw = await nativeBleModule.getConnectionStateAsync();
    return normalizeConnectionState(raw);
  } catch {
    return { ...DISCONNECTED_BLE_STATE };
  }
}

export async function getLatestBleSnapshot(): Promise<BleSensorSnapshot> {
  if (Platform.OS !== 'android' || !nativeBleModule) {
    return { ...EMPTY_BLE_SENSOR_SNAPSHOT };
  }
  try {
    const raw = await nativeBleModule.getLatestSensorSnapshotAsync();
    return normalizeSensorSnapshot(raw);
  } catch {
    return { ...EMPTY_BLE_SENSOR_SNAPSHOT };
  }
}

export function subscribeBleDevices(
  cb: (device: BleDiscoveredDevice) => void,
): () => void {
  if (Platform.OS !== 'android' || !nativeBleModule?.addListener) {
    return () => {};
  }
  try {
    const subscription = nativeBleModule.addListener('onBleDeviceFound', (payload) => {
      const normalized = normalizeDiscoveredDevice(payload);
      if (normalized) {
        try {
          cb(normalized);
        } catch {
          // Ignore subscriber errors
        }
      }
    });
    return () => {
      try {
        subscription.remove();
      } catch {
        // Ignore cleanup errors
      }
    };
  } catch {
    return () => {};
  }
}

export function subscribeBleSensorData(
  cb: (snapshot: BleSensorSnapshot) => void,
): () => void {
  if (Platform.OS !== 'android' || !nativeBleModule?.addListener) {
    return () => {};
  }
  try {
    const subscription = nativeBleModule.addListener('onBleSensorData', (payload) => {
      const normalized = normalizeSensorSnapshot(payload);
      try {
        cb(normalized);
      } catch {
        // Ignore subscriber errors
      }
    });
    return () => {
      try {
        subscription.remove();
      } catch {
        // Ignore cleanup errors
      }
    };
  } catch {
    return () => {};
  }
}

export function subscribeBleConnectionState(
  cb: (state: BleConnectionState) => void,
): () => void {
  if (Platform.OS !== 'android' || !nativeBleModule?.addListener) {
    return () => {};
  }
  try {
    const subscription = nativeBleModule.addListener('onBleConnectionState', (payload) => {
      const normalized = normalizeConnectionState(payload);
      try {
        cb(normalized);
      } catch {
        // Ignore subscriber errors
      }
    });
    return () => {
      try {
        subscription.remove();
      } catch {
        // Ignore cleanup errors
      }
    };
  } catch {
    return () => {};
  }
}

export async function loadSavedBleSensor(): Promise<SavedBleSensor | null> {
  if (memorySavedSensor !== undefined) {
    return memorySavedSensor ? { ...memorySavedSensor } : null;
  }

  let raw: string | null = null;
  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        raw = globalThis.localStorage.getItem(WEB_SAVED_SENSOR_KEY);
      } catch {
        raw = null;
      }
    }
  } else {
    try {
      raw = await SecureStore.getItemAsync(SECURE_SAVED_SENSOR_KEY);
    } catch {
      raw = null;
    }
  }

  if (!raw) {
    memorySavedSensor = null;
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<SavedBleSensor>;
    const id = typeof parsed.id === 'string' ? parsed.id.trim() : '';
    if (!id) {
      memorySavedSensor = null;
      return null;
    }
    const sensor: SavedBleSensor = {
      id,
      name:
        typeof parsed.name === 'string' && parsed.name.trim().length > 0
          ? parsed.name.trim()
          : `BLE Sensor (${id.slice(-5)})`,
      ...(typeof parsed.hasHeartRateService === 'boolean'
        ? { hasHeartRateService: parsed.hasHeartRateService }
        : {}),
      ...(typeof parsed.hasRscService === 'boolean'
        ? { hasRscService: parsed.hasRscService }
        : {}),
      savedAtIso:
        typeof parsed.savedAtIso === 'string' && parsed.savedAtIso.length > 0
          ? parsed.savedAtIso
          : new Date().toISOString(),
    };
    memorySavedSensor = sensor;
    return { ...sensor };
  } catch {
    memorySavedSensor = null;
    return null;
  }
}

export async function saveSavedBleSensor(sensor: {
  id: string;
  name: string;
  hasHeartRateService?: boolean;
  hasRscService?: boolean;
}): Promise<SavedBleSensor> {
  const trimmedId = sensor.id.trim();
  const normalized: SavedBleSensor = {
    id: trimmedId,
    name: sensor.name.trim() || `BLE Sensor (${trimmedId.slice(-5)})`,
    ...(typeof sensor.hasHeartRateService === 'boolean'
      ? { hasHeartRateService: sensor.hasHeartRateService }
      : {}),
    ...(typeof sensor.hasRscService === 'boolean'
      ? { hasRscService: sensor.hasRscService }
      : {}),
    savedAtIso: new Date().toISOString(),
  };

  memorySavedSensor = normalized;
  const serialized = JSON.stringify(normalized);

  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        globalThis.localStorage.setItem(WEB_SAVED_SENSOR_KEY, serialized);
      } catch {
        // Fallback to in-memory cache
      }
    }
  } else {
    try {
      await SecureStore.setItemAsync(SECURE_SAVED_SENSOR_KEY, serialized, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      });
    } catch {
      // Fallback to in-memory cache
    }
  }

  return { ...normalized };
}

export async function clearSavedBleSensor(): Promise<void> {
  memorySavedSensor = null;

  if (Platform.OS === 'web') {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        globalThis.localStorage.removeItem(WEB_SAVED_SENSOR_KEY);
      } catch {
        // Ignore
      }
    }
    return;
  }

  try {
    await SecureStore.deleteItemAsync(SECURE_SAVED_SENSOR_KEY);
  } catch {
    // Ignore
  }
}
