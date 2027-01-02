import { Platform } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import {
  BACKGROUND_GPS_TASK_NAME,
  clearBackgroundGpsBuffer,
  subscribeBackgroundGpsFixes,
} from './backgroundLocationTask';

export type GpsMode = 'live' | 'simulated_outdoor' | 'simulated_track';

export interface GpsPermissionState {
  foreground: boolean;
  background: boolean;
  servicesEnabled: boolean;
  canAskAgain: boolean;
}

export interface GpsSample {
  timestampMs: number;
  /** Unified JS wall-clock receipt timestamp (Date.now()) for cross-source arbitration. */
  receiptWallMs?: number;
  lat: number;
  lon: number;
  elevationM?: number;
  accuracyM: number;
  speedMps: number | null;
  headingDeg: number | null;
  simulated: boolean;
}

export interface GpsTrackerOptions {
  mode?: GpsMode;
  timeIntervalMs?: number;
  distanceIntervalM?: number;
  /** Target pace for simulated mode in seconds per kilometer (default 300 = 5:00/km) */
  simulatedPaceSecPerKm?: number;
  /** Slight realistic horizontal jitter in meters (default 0.8) */
  simulatedJitterMeters?: number;
  /** Speed multiplier for demo/testing (default 1.0) */
  simulatedSpeedMultiplier?: number;
  startCoords?: {
    lat: number;
    lon: number;
    elevationM?: number;
  };
  onSample: (sample: GpsSample) => void;
  onError?: (error: Error) => void;
}

const EARTH_RADIUS_M = 6371000;

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_M * c;
}

export async function checkGpsPermissions(): Promise<GpsPermissionState> {
  if (Platform.OS === 'web') {
    const hasGeo = typeof navigator !== 'undefined' && 'geolocation' in navigator;
    return {
      foreground: hasGeo,
      background: false,
      servicesEnabled: hasGeo,
      canAskAgain: hasGeo,
    };
  }

  try {
    const servicesEnabled = await Location.hasServicesEnabledAsync();
    const fg = await Location.getForegroundPermissionsAsync();
    let bgGranted = false;
    try {
      const bg = await Location.getBackgroundPermissionsAsync();
      bgGranted = bg.granted;
    } catch {
      bgGranted = false;
    }
    return {
      foreground: fg.granted,
      background: bgGranted,
      servicesEnabled,
      canAskAgain: fg.canAskAgain,
    };
  } catch {
    return {
      foreground: false,
      background: false,
      servicesEnabled: false,
      canAskAgain: false,
    };
  }
}

export async function requestGpsPermissions(
  includeBackground = false,
): Promise<GpsPermissionState> {
  if (Platform.OS === 'web') {
    return checkGpsPermissions();
  }

  const servicesEnabled = await Location.hasServicesEnabledAsync().catch(() => true);
  const fg = await Location.requestForegroundPermissionsAsync();
  let bgGranted = false;

  if (fg.granted && includeBackground) {
    try {
      const bg = await Location.requestBackgroundPermissionsAsync();
      bgGranted = bg.granted;
    } catch {
      bgGranted = false;
    }
  }

  return {
    foreground: fg.granted,
    background: bgGranted,
    servicesEnabled,
    canAskAgain: fg.canAskAgain,
  };
}

export async function getCurrentGpsSample(): Promise<GpsSample | null> {
  try {
    const perms = await checkGpsPermissions();
    if (!perms.foreground) {
      return null;
    }
    const pos = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
    });
    return {
      timestampMs: pos.timestamp,
      lat: pos.coords.latitude,
      lon: pos.coords.longitude,
      elevationM: pos.coords.altitude ?? undefined,
      accuracyM: pos.coords.accuracy ?? 10,
      speedMps: pos.coords.speed ?? null,
      headingDeg: pos.coords.heading ?? null,
      simulated: false,
    };
  } catch {
    return null;
  }
}

/**
 * Computes (eastMeters, northMeters, elevationMeters, headingDeg) at cumulative distance
 * along either a 400m athletics track oval or a scenic rolling 5km waterfront loop.
 */
function sampleSimulatedGeometry(
  mode: 'simulated_outdoor' | 'simulated_track',
  cumDistanceM: number,
  baseElevationM: number,
): { eastM: number; northM: number; elevationM: number; headingDeg: number } {
  if (mode === 'simulated_track') {
    // Standard 400m IAAF oval: two 84.39m straights + two semicircles of radius 36.5m (~114.67m each)
    const straightLen = 84.39;
    const radius = 36.5;
    const curveLen = Math.PI * radius; // ~114.668m
    const lapLen = 2 * straightLen + 2 * curveLen; // ~398.1m (inner lane)
    const d = ((cumDistanceM % lapLen) + lapLen) % lapLen;

    let eastM = 0;
    let northM = 0;
    let headingRad = 0;

    if (d < straightLen) {
      eastM = -straightLen / 2 + d;
      northM = -radius;
      headingRad = Math.PI / 2; // East
    } else if (d < straightLen + curveLen) {
      const arc = (d - straightLen) / radius;
      const theta = -Math.PI / 2 + arc;
      eastM = straightLen / 2 + radius * Math.cos(theta);
      northM = radius * Math.sin(theta);
      headingRad = Math.PI / 2 - arc;
    } else if (d < 2 * straightLen + curveLen) {
      const s = d - (straightLen + curveLen);
      eastM = straightLen / 2 - s;
      northM = radius;
      headingRad = (3 * Math.PI) / 2; // West
    } else {
      const arc = (d - (2 * straightLen + curveLen)) / radius;
      const theta = Math.PI / 2 + arc;
      eastM = -straightLen / 2 + radius * Math.cos(theta);
      northM = radius * Math.sin(theta);
      headingRad = (3 * Math.PI) / 2 - arc;
    }

    const headingDeg = ((headingRad * 180) / Math.PI + 360) % 360;
    return {
      eastM,
      northM,
      elevationM: Number(baseElevationM.toFixed(1)),
      headingDeg: Number(headingDeg.toFixed(1)),
    };
  }

  // Simulated scenic 5km waterfront loop with realistic rolling hills (-4% to +5% grade)
  const loopPerimeterM = 5000;
  const phase = ((cumDistanceM % loopPerimeterM) / loopPerimeterM) * Math.PI * 2;
  const rx = 1020;
  const ry = 540;
  const eastM = rx * Math.cos(phase) + 95 * Math.sin(phase * 2);
  const northM = ry * Math.sin(phase) + 60 * Math.cos(phase * 3);

  // Tangent derivative for heading
  const dEast = -rx * Math.sin(phase) + 190 * Math.cos(phase * 2);
  const dNorth = ry * Math.cos(phase) - 180 * Math.sin(phase * 3);
  const headingDeg = ((Math.atan2(dEast, dNorth) * 180) / Math.PI + 360) % 360;

  // Rolling elevation profile (e.g. waterfront bluff climb)
  const hillMeters =
    18 * Math.sin(phase * 1.5) + 9 * Math.sin(phase * 4) + 5 * Math.cos(phase * 7) + 20;

  return {
    eastM,
    northM,
    elevationM: Number(Math.max(2, baseElevationM + hillMeters).toFixed(1)),
    headingDeg: Number(headingDeg.toFixed(1)),
  };
}

export class GpsTracker {
  private mode: GpsMode = 'simulated_outdoor';
  private running = false;
  private paused = false;
  private backgroundGpsActive = false;
  private liveSub: Location.LocationSubscription | null = null;
  private bgUnsubscribe: (() => void) | null = null;
  private simTimer: ReturnType<typeof setInterval> | null = null;

  private simPaceSecPerKm = 300;
  private simSpeedMultiplier = 1;
  private simStopped = false;
  private simJitterM = 0.8;
  private simCumDistanceM = 0;
  private simLastTickMs = 0;
  private simOriginLat = 37.8048;
  private simOriginLon = -122.4545;
  private simBaseEleM = 12;

  isRunning(): boolean {
    return this.running;
  }

  isPaused(): boolean {
    return this.paused;
  }

  isBackgroundGpsActive(): boolean {
    return this.backgroundGpsActive;
  }

  getMode(): GpsMode {
    return this.mode;
  }

  getSimulatedPace(): number {
    return this.simPaceSecPerKm;
  }

  setSimulatedPace(secPerKm: number): void {
    this.simPaceSecPerKm = Math.max(150, Math.min(660, Math.round(secPerKm)));
  }

  setSimulatedSpeedMultiplier(multiplier: number): void {
    this.simSpeedMultiplier = Math.max(0.25, Math.min(20, multiplier));
  }

  setSimulatedStopped(stopped: boolean): void {
    this.simStopped = stopped;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.simLastTickMs = Date.now();
  }

  async start(
    options: GpsTrackerOptions,
  ): Promise<{
    activeMode: GpsMode;
    permissionState?: GpsPermissionState;
    backgroundGpsActive?: boolean;
  }> {
    await this.stop();

    const requestedMode: GpsMode = options.mode ?? 'live';
    const timeIntervalMs = options.timeIntervalMs ?? 1000;
    const distanceIntervalM = options.distanceIntervalM ?? 0;

    this.mode = requestedMode;
    this.paused = false;
    this.running = true;
    this.backgroundGpsActive = false;

    if (requestedMode !== 'live') {
      this.startSimulator(requestedMode, options, timeIntervalMs);
      return { activeMode: requestedMode, backgroundGpsActive: false };
    }

    const permissionState = await requestGpsPermissions(true);
    if (!permissionState.foreground) {
      this.running = false;
      const err = new Error('Location permission denied. Enable GPS or switch to Simulated GPS mode.');
      options.onError?.(err);
      throw err;
    }

    // Native Android/iOS: prefer true background location updates with Android Foreground Service
    // so GPS keeps recording accurately when the runner locks the screen or switches apps.
    const canTryBackgroundTask =
      Platform.OS !== 'web' &&
      TaskManager.isTaskDefined(BACKGROUND_GPS_TASK_NAME) &&
      (Platform.OS === 'android' || permissionState.background);

    if (canTryBackgroundTask) {
      try {
        clearBackgroundGpsBuffer();
        const alreadyStarted = await Location.hasStartedLocationUpdatesAsync(
          BACKGROUND_GPS_TASK_NAME,
        ).catch(() => false);
        if (alreadyStarted) {
          await Location.stopLocationUpdatesAsync(BACKGROUND_GPS_TASK_NAME).catch(() => {});
        }

        this.bgUnsubscribe = subscribeBackgroundGpsFixes((fixes) => {
          if (!this.running || this.paused) return;
          const receiptWallMs = Date.now();
          for (const fix of fixes) {
            options.onSample({
              timestampMs: fix.timestampMs,
              receiptWallMs,
              lat: fix.lat,
              lon: fix.lon,
              elevationM: fix.elevationM ?? undefined,
              accuracyM: fix.accuracyM,
              speedMps: fix.speedMps,
              headingDeg: fix.headingDeg,
              simulated: false,
            });
          }
        });

        await Location.startLocationUpdatesAsync(BACKGROUND_GPS_TASK_NAME, {
          accuracy: Location.Accuracy.BestForNavigation,
          timeInterval: timeIntervalMs,
          distanceInterval: distanceIntervalM,
          deferredUpdatesInterval: 0,
          deferredUpdatesDistance: 0,
          showsBackgroundLocationIndicator: true,
          pausesUpdatesAutomatically: false,
          activityType: Location.ActivityType.Fitness,
          foregroundService: {
            notificationTitle: 'openRunner 户外 GPS 记录中',
            notificationBody: '锁屏后台定位与配速语音带跑持续运行中',
            notificationColor: '#38BDF8',
            killServiceOnDestroy: false,
          },
        });

        this.backgroundGpsActive = true;

        // Also attach a foreground watchPositionAsync on Android so devices like Xiaomi HyperOS/MIUI
        // that batch background task delivery (~5s) still deliver crisp 1 Hz fixes while the screen is on.
        if (Platform.OS === 'android') {
          try {
            this.liveSub = await Location.watchPositionAsync(
              {
                accuracy: Location.Accuracy.BestForNavigation,
                timeInterval: timeIntervalMs,
                distanceInterval: 0,
              },
              (loc) => {
                if (!this.running || this.paused) return;
                const receiptWallMs = Date.now();
                options.onSample({
                  timestampMs: loc.timestamp || receiptWallMs,
                  receiptWallMs,
                  lat: loc.coords.latitude,
                  lon: loc.coords.longitude,
                  elevationM: loc.coords.altitude ?? undefined,
                  accuracyM: loc.coords.accuracy ?? 8,
                  speedMps: loc.coords.speed ?? null,
                  headingDeg: loc.coords.heading ?? null,
                  simulated: false,
                });
              },
              () => {
                // Background task remains active even if foreground watch emits a transient warning
              },
            );
          } catch {
            // Keep background-only GPS running cleanly
          }
        }

        return { activeMode: 'live', permissionState, backgroundGpsActive: true };
      } catch {
        // Gracefully fall back to foreground watchPositionAsync below if OS rejects background task
        if (this.bgUnsubscribe) {
          this.bgUnsubscribe();
          this.bgUnsubscribe = null;
        }
      }
    }

    try {
      this.liveSub = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.BestForNavigation,
          timeInterval: timeIntervalMs,
          distanceInterval: distanceIntervalM,
        },
        (loc) => {
          if (!this.running || this.paused) return;
          const receiptWallMs = Date.now();
          options.onSample({
            timestampMs: loc.timestamp || receiptWallMs,
            receiptWallMs,
            lat: loc.coords.latitude,
            lon: loc.coords.longitude,
            elevationM: loc.coords.altitude ?? undefined,
            accuracyM: loc.coords.accuracy ?? 8,
            speedMps: loc.coords.speed ?? null,
            headingDeg: loc.coords.heading ?? null,
            simulated: false,
          });
        },
        (message) => {
          options.onError?.(new Error(message));
        },
      );
      return { activeMode: 'live', permissionState, backgroundGpsActive: false };
    } catch (error) {
      this.running = false;
      const err = error instanceof Error ? error : new Error(String(error));
      options.onError?.(err);
      throw err;
    }
  }

  private startSimulator(
    simMode: 'simulated_outdoor' | 'simulated_track',
    options: GpsTrackerOptions,
    timeIntervalMs: number,
  ): void {
    this.simPaceSecPerKm = options.simulatedPaceSecPerKm ?? 300;
    this.simSpeedMultiplier = options.simulatedSpeedMultiplier ?? 1;
    this.simJitterM = options.simulatedJitterMeters ?? 0.8;
    this.simStopped = false;
    this.simCumDistanceM = 0;
    this.simLastTickMs = Date.now();
    this.simOriginLat = options.startCoords?.lat ?? 37.8048;
    this.simOriginLon = options.startCoords?.lon ?? -122.4545;
    this.simBaseEleM = options.startCoords?.elevationM ?? 12;

    const metersPerDegLat = 111320;
    const metersPerDegLon = 111320 * Math.cos((this.simOriginLat * Math.PI) / 180);

    const emitPoint = () => {
      if (!this.running || this.paused) return;
      const nowMs = Date.now();
      const dtSec = Math.max(0.1, (nowMs - this.simLastTickMs) / 1000);
      this.simLastTickMs = nowMs;

      const baseSpeedMps = this.simStopped ? 0 : 1000 / this.simPaceSecPerKm;
      const effectiveSpeedMps = baseSpeedMps * this.simSpeedMultiplier;
      this.simCumDistanceM += effectiveSpeedMps * dtSec;

      const geom = sampleSimulatedGeometry(simMode, this.simCumDistanceM, this.simBaseEleM);
      const jitterEast = this.simStopped ? 0 : (Math.random() - 0.5) * 2 * this.simJitterM;
      const jitterNorth = this.simStopped ? 0 : (Math.random() - 0.5) * 2 * this.simJitterM;

      options.onSample({
        timestampMs: nowMs,
        lat: Number((this.simOriginLat + (geom.northM + jitterNorth) / metersPerDegLat).toFixed(6)),
        lon: Number((this.simOriginLon + (geom.eastM + jitterEast) / metersPerDegLon).toFixed(6)),
        elevationM: geom.elevationM,
        accuracyM: 4.2,
        speedMps: Number(baseSpeedMps.toFixed(2)),
        headingDeg: geom.headingDeg,
        simulated: true,
      });
    };

    // Emit initial fix immediately, then every tick
    emitPoint();
    this.simTimer = setInterval(emitPoint, timeIntervalMs);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.paused = false;
    this.backgroundGpsActive = false;

    if (this.bgUnsubscribe) {
      try {
        this.bgUnsubscribe();
      } catch {
        // Ignore
      }
      this.bgUnsubscribe = null;
    }

    if (Platform.OS !== 'web') {
      try {
        const started = await Location.hasStartedLocationUpdatesAsync(
          BACKGROUND_GPS_TASK_NAME,
        ).catch(() => false);
        if (started) {
          await Location.stopLocationUpdatesAsync(BACKGROUND_GPS_TASK_NAME);
        }
      } catch {
        // Ignore stop errors
      }
      clearBackgroundGpsBuffer();
    }

    if (this.liveSub) {
      try {
        this.liveSub.remove();
      } catch {
        // Ignore cleanup errors
      }
      this.liveSub = null;
    }

    if (this.simTimer) {
      clearInterval(this.simTimer);
      this.simTimer = null;
    }
  }
}

export function createGpsTracker(): GpsTracker {
  return new GpsTracker();
}
