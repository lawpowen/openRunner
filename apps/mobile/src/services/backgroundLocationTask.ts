import { Platform } from 'react-native';
import * as TaskManager from 'expo-task-manager';
import type * as Location from 'expo-location';

export const BACKGROUND_GPS_TASK_NAME = 'openrunner.background.gps';

export interface RawBackgroundGpsFix {
  timestampMs: number;
  lat: number;
  lon: number;
  elevationM?: number | null;
  accuracyM: number;
  speedMps: number | null;
  headingDeg: number | null;
}

type BackgroundGpsListener = (fixes: RawBackgroundGpsFix[]) => void;

const MAX_BUFFERED_FIXES = 5000;
let activeListener: BackgroundGpsListener | null = null;
let bufferedFixes: RawBackgroundGpsFix[] = [];

export function subscribeBackgroundGpsFixes(listener: BackgroundGpsListener): () => void {
  activeListener = listener;
  if (bufferedFixes.length > 0) {
    const drained = bufferedFixes;
    bufferedFixes = [];
    try {
      listener(drained);
    } catch {
      // Ignore subscriber errors during replay
    }
  }
  return () => {
    if (activeListener === listener) {
      activeListener = null;
    }
  };
}

export function clearBackgroundGpsBuffer(): void {
  bufferedFixes = [];
}

if (Platform.OS !== 'web') {
  try {
    if (!TaskManager.isTaskDefined(BACKGROUND_GPS_TASK_NAME)) {
      TaskManager.defineTask(BACKGROUND_GPS_TASK_NAME, async ({ data, error }) => {
        if (error || !data) {
          return;
        }
        const payload = data as { locations?: Location.LocationObject[] };
        const locations = payload.locations;
        if (!Array.isArray(locations) || locations.length === 0) {
          return;
        }

        const fixes: RawBackgroundGpsFix[] = [];
        for (const loc of locations) {
          if (!loc?.coords) continue;
          fixes.push({
            timestampMs: loc.timestamp || Date.now(),
            lat: loc.coords.latitude,
            lon: loc.coords.longitude,
            elevationM: loc.coords.altitude ?? null,
            accuracyM: loc.coords.accuracy ?? 8,
            speedMps: loc.coords.speed ?? null,
            headingDeg: loc.coords.heading ?? null,
          });
        }
        if (fixes.length === 0) return;

        if (activeListener) {
          try {
            activeListener(fixes);
          } catch {
            // Buffer if listener failed mid-transition
            bufferedFixes = [...bufferedFixes, ...fixes].slice(-MAX_BUFFERED_FIXES);
          }
        } else {
          bufferedFixes = [...bufferedFixes, ...fixes].slice(-MAX_BUFFERED_FIXES);
        }
      });
    }
  } catch {
    // Ignore task registration errors on unsupported runtimes
  }
}
