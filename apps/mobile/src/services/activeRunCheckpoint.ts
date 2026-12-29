import { Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';
import type { LapSplit, TrackPoint } from '@openrunner/core';
import type { RunExecutionMode } from '../components/run/StepProgressPanel';

const CHECKPOINT_STORAGE_KEY = 'openrunner_active_run_checkpoint_v1';
const CHECKPOINT_FILENAME = 'openrunner_active_run_checkpoint_v1.json';

export interface ActiveRunCheckpoint {
  version: 1;
  startedAtIso: string;
  lastSavedAtMs: number;
  runMode: RunExecutionMode;
  workoutId?: string;
  workoutTitle: string;
  shoeId?: string;
  distanceMeters: number;
  movingSec: number;
  elapsedSec: number;
  avgPaceSecPerKm: number;
  avgGapSecPerKm?: number;
  elevationGainMeters: number;
  elevationLossMeters: number;
  laps: LapSplit[];
  trackpoints: TrackPoint[];
}

function getNativeCheckpointFile(): File | null {
  if (Platform.OS === 'web') return null;
  try {
    return new File(Paths.document, CHECKPOINT_FILENAME);
  } catch {
    return null;
  }
}

export async function saveActiveRunCheckpoint(
  checkpoint: ActiveRunCheckpoint,
): Promise<void> {
  // Keep file size bounded while preserving high-resolution GPS fidelity (~1pt/sec for 2.5h = 9000 pts)
  const boundedTrackpoints =
    checkpoint.trackpoints.length > 10000
      ? checkpoint.trackpoints.filter((_, idx) => idx % 2 === 0 || idx === checkpoint.trackpoints.length - 1)
      : checkpoint.trackpoints;

  const serialized = JSON.stringify({
    ...checkpoint,
    trackpoints: boundedTrackpoints,
  });

  if (Platform.OS === 'web') {
    try {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
        globalThis.localStorage.setItem(CHECKPOINT_STORAGE_KEY, serialized);
      }
    } catch {
      // Ignore quota errors
    }
    return;
  }

  const file = getNativeCheckpointFile();
  if (!file) return;
  try {
    file.write(serialized);
  } catch {
    // Ignore transient disk write errors
  }
}

export async function loadActiveRunCheckpoint(): Promise<ActiveRunCheckpoint | null> {
  let raw: string | null = null;
  if (Platform.OS === 'web') {
    try {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
        raw = globalThis.localStorage.getItem(CHECKPOINT_STORAGE_KEY);
      }
    } catch {
      raw = null;
    }
  } else {
    const file = getNativeCheckpointFile();
    if (file && file.exists) {
      try {
        raw = await file.text();
      } catch {
        raw = null;
      }
    }
  }

  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ActiveRunCheckpoint>;
    if (parsed.version !== 1 || !parsed.startedAtIso) return null;
    const dist = Number(parsed.distanceMeters ?? 0);
    const moving = Number(parsed.movingSec ?? 0);
    // Ignore negligible accidental launches (< 50m AND < 20s)
    if (dist < 50 && moving < 20) return null;
    return parsed as ActiveRunCheckpoint;
  } catch {
    return null;
  }
}

export async function clearActiveRunCheckpoint(): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
        globalThis.localStorage.removeItem(CHECKPOINT_STORAGE_KEY);
      }
    } catch {
      // Ignore
    }
    return;
  }

  const file = getNativeCheckpointFile();
  if (file && file.exists) {
    try {
      file.delete();
    } catch {
      // Ignore
    }
  }
}
