import type {
  BestEffortCandidate,
  DistanceCategory,
  PersonalRecord,
  TrackPoint,
} from '../types';
import { calculateVdotFromRace } from '../pace/vdot';

export const STANDARD_DISTANCES: Readonly<Record<DistanceCategory, number>> = {
  '5K': 5000,
  '10K': 10000,
  HM: 21097.5,
  FM: 42195,
};

const ORDERED_CATEGORIES: readonly DistanceCategory[] = ['5K', '10K', 'HM', 'FM'];

export interface BestEffortOptions {
  /** Reject GPS points with horizontal accuracy worse than this threshold (default 25m). */
  maxAccuracyMeters?: number;
  /** Reject instantaneous segment speed above this threshold as GPS spikes (default 11 m/s). */
  maxSegmentSpeedMps?: number;
  /** Reject full-distance efforts faster than this pace as non-running/vehicle data (default 140 sec/km). */
  minValidEffortPaceSecPerKm?: number;
}

export interface PrEvaluationResult {
  newPrs: BestEffortCandidate[];
  shouldPromptAnchorUpdate: boolean;
  suggestedVdot: number | null;
}

interface CleanPoint {
  seq: number;
  timestampMs: number;
  dist: number;
  /** True when this point is an auto/manual pause sample. */
  paused: boolean;
  /**
   * True when the segment ending at this point must NOT be linearly interpolated (it touches a
   * pause, or credits distance recovered after a reverted GPS spike). Window boundaries landing
   * inside such a segment snap conservatively to the slower (wider) endpoint timestamp.
   */
  noInterpFromPrev: boolean;
}

const DEFAULT_MAX_ACCURACY_M = 25;
const DEFAULT_MAX_SEGMENT_SPEED_MPS = 11.0;
const DEFAULT_MIN_EFFORT_PACE_SEC_PER_KM = 140; // ~2:20/km (~11:40 5K), safely faster than world records

/**
 * Sanitize GPS trackpoints into monotonic elapsed timestamps and spike-guarded cumulative distance.
 * Crucially, paused trackpoints (`isPaused: true`) are NEVER stripped from the timeline so elapsed
 * time strictly reflects wall-clock `timestampMs[right] - timestampMs[left]`.
 */
function sanitizeTrackpoints(
  trackpoints: readonly TrackPoint[],
  maxAccuracyM: number,
  maxSegmentSpeedMps: number,
): CleanPoint[] {
  const clean: CleanPoint[] = [];
  let prevRawDist = 0;
  let lastValidRawDist = 0;
  let lastValidTimestampMs = 0;
  let lastSegmentWasSpike = false;
  let cleanDist = 0;

  for (const pt of trackpoints) {
    if (!Number.isFinite(pt.timestampMs) || !Number.isFinite(pt.cumDistanceM)) {
      continue;
    }
    if (pt.accuracyM !== undefined && Number.isFinite(pt.accuracyM) && pt.accuracyM > maxAccuracyM) {
      continue;
    }

    if (clean.length === 0) {
      const startRaw = Math.max(0, pt.cumDistanceM);
      prevRawDist = startRaw;
      lastValidRawDist = startRaw;
      lastValidTimestampMs = pt.timestampMs;
      cleanDist = 0;
      clean.push({
        seq: pt.seq,
        timestampMs: pt.timestampMs,
        dist: 0,
        paused: pt.isPaused === true,
        noInterpFromPrev: false,
      });
      continue;
    }

    const prevClean = clean[clean.length - 1]!;
    const dtSec = (pt.timestampMs - prevClean.timestampMs) / 1000;
    if (dtSec <= 0) {
      continue;
    }

    const rawDd = pt.cumDistanceM - prevRawDist;
    if (rawDd < 0) {
      // If the previous sample was an isolated upward spike that now reverted back to
      // the true trajectory, recover relative to the last valid pre-spike sample.
      if (lastSegmentWasSpike && pt.cumDistanceM >= lastValidRawDist) {
        const dtFromValid = (pt.timestampMs - lastValidTimestampMs) / 1000;
        const ddFromValid = pt.cumDistanceM - lastValidRawDist;
        if (dtFromValid > 0 && ddFromValid / dtFromValid <= maxSegmentSpeedMps) {
          cleanDist += ddFromValid;
          prevRawDist = pt.cumDistanceM;
          lastValidRawDist = pt.cumDistanceM;
          lastValidTimestampMs = pt.timestampMs;
          lastSegmentWasSpike = false;
          clean.push({
            seq: pt.seq,
            timestampMs: pt.timestampMs,
            dist: cleanDist,
            paused: pt.isPaused === true,
            noInterpFromPrev: true,
          });
        }
      }
      continue;
    }

    prevRawDist = pt.cumDistanceM;
    const speedMps = rawDd / dtSec;

    // GPS spike guard: do not credit physically impossible teleport jumps to clean cumulative distance,
    // while keeping elapsed wall-clock timestamps intact.
    if (speedMps <= maxSegmentSpeedMps) {
      cleanDist += rawDd;
      lastValidRawDist = pt.cumDistanceM;
      lastValidTimestampMs = pt.timestampMs;
      lastSegmentWasSpike = false;
    } else {
      lastSegmentWasSpike = true;
    }

    const paused = pt.isPaused === true;
    clean.push({
      seq: pt.seq,
      timestampMs: pt.timestampMs,
      dist: cleanDist,
      paused,
      noInterpFromPrev: paused || prevClean.paused,
    });
  }

  return clean;
}

interface BestWindow {
  elapsedMs: number;
  startSeq: number;
  endSeq: number;
  startTimestampMs: number;
  endTimestampMs: number;
}

/**
 * Find the globally fastest contiguous sub-interval of exact distance `targetDistanceM`
 * using two linear O(N) sliding-window passes (left-anchored + right-anchored) with exact
 * linear interpolation on boundary segments.
 */
function findFastestWindowForDistance(
  pts: readonly CleanPoint[],
  targetDistanceM: number,
): BestWindow | null {
  const n = pts.length;
  if (n < 2) {
    return null;
  }

  const first = pts[0]!;
  const last = pts[n - 1]!;
  if (last.dist - first.dist < targetDistanceM) {
    return null;
  }

  let best: BestWindow | null = null;

  const consider = (
    elapsedMs: number,
    startSeq: number,
    endSeq: number,
    startTs: number,
    endTs: number,
  ): void => {
    if (elapsedMs <= 0 || !Number.isFinite(elapsedMs)) {
      return;
    }
    if (best === null || elapsedMs < best.elapsedMs) {
      best = {
        elapsedMs,
        startSeq,
        endSeq,
        startTimestampMs: Math.round(startTs),
        endTimestampMs: Math.round(endTs),
      };
    }
  };

  // Pass 1: Anchor start at pts[left], interpolate exact end boundary on [right-1, right].
  let right = 0;
  for (let left = 0; left < n; left++) {
    const leftPt = pts[left]!;
    const targetEndDist = leftPt.dist + targetDistanceM;

    while (right < n && pts[right]!.dist < targetEndDist) {
      right++;
    }
    if (right >= n) {
      break;
    }

    const rightPt = pts[right]!;
    if (right === left) {
      continue;
    }

    const prevRightPt = pts[right - 1]!;
    const segDist = rightPt.dist - prevRightPt.dist;
    const frac = rightPt.noInterpFromPrev
      ? 1
      : segDist > 0
        ? (targetEndDist - prevRightPt.dist) / segDist
        : 0;
    const endTs = prevRightPt.timestampMs + frac * (rightPt.timestampMs - prevRightPt.timestampMs);
    const elapsedMs = endTs - leftPt.timestampMs;

    consider(elapsedMs, leftPt.seq, rightPt.seq, leftPt.timestampMs, endTs);
  }

  // Pass 2: Anchor end at pts[right], interpolate exact start boundary on [left, left+1].
  let left = 0;
  for (let r = 0; r < n; r++) {
    const rightPt = pts[r]!;
    if (rightPt.dist - first.dist < targetDistanceM) {
      continue;
    }

    const targetStartDist = rightPt.dist - targetDistanceM;
    while (left + 1 < r && pts[left + 1]!.dist <= targetStartDist) {
      left++;
    }

    const leftPt = pts[left]!;
    const nextLeftPt = pts[left + 1];
    if (!nextLeftPt) {
      continue;
    }

    const segDist = nextLeftPt.dist - leftPt.dist;
    const frac = nextLeftPt.noInterpFromPrev
      ? 0
      : segDist > 0
        ? (targetStartDist - leftPt.dist) / segDist
        : 0;
    const startTs = leftPt.timestampMs + frac * (nextLeftPt.timestampMs - leftPt.timestampMs);
    const elapsedMs = rightPt.timestampMs - startTs;

    consider(elapsedMs, leftPt.seq, rightPt.seq, startTs, rightPt.timestampMs);
  }

  return best;
}

/**
 * Strava-grade Best Efforts detector across standard race distances (`5K`, `10K`, `HM`, `FM`).
 * Uses strict elapsed wall-clock time (`timestampMs[right] - timestampMs[left]`) so auto-pause
 * or manual stops never manufacture artificial PRs.
 */
export function detectBestEfforts(
  trackpoints: readonly TrackPoint[],
  options: BestEffortOptions = {},
): BestEffortCandidate[] {
  const maxAccuracyM = options.maxAccuracyMeters ?? DEFAULT_MAX_ACCURACY_M;
  const maxSegmentSpeedMps = options.maxSegmentSpeedMps ?? DEFAULT_MAX_SEGMENT_SPEED_MPS;
  const minValidPace = options.minValidEffortPaceSecPerKm ?? DEFAULT_MIN_EFFORT_PACE_SEC_PER_KM;

  const clean = sanitizeTrackpoints(trackpoints, maxAccuracyM, maxSegmentSpeedMps);
  if (clean.length < 2) {
    return [];
  }

  const candidates: BestEffortCandidate[] = [];

  for (const category of ORDERED_CATEGORIES) {
    const distanceMeters = STANDARD_DISTANCES[category];
    const window = findFastestWindowForDistance(clean, distanceMeters);
    if (!window) {
      continue;
    }

    const durationSec = Math.round(window.elapsedMs) / 1000;
    const avgPaceSecPerKm = durationSec / (distanceMeters / 1000);
    if (avgPaceSecPerKm < minValidPace) {
      continue;
    }

    const estimatedVdot = calculateVdotFromRace(distanceMeters, durationSec);

    candidates.push({
      distanceCategory: category,
      distanceMeters,
      durationSec,
      avgPaceSecPerKm,
      estimatedVdot,
      startSeq: window.startSeq,
      endSeq: window.endSeq,
      startTimestampMs: window.startTimestampMs,
      endTimestampMs: window.endTimestampMs,
    });
  }

  return candidates;
}

/**
 * Compare candidate Best Efforts against existing All-Time PRs and the athlete's
 * current Fitness Anchor VDOT.
 */
export function evaluateNewPrs(
  candidates: readonly BestEffortCandidate[],
  existingAllTimePrs: Partial<Record<DistanceCategory, PersonalRecord>>,
  currentFitnessVdot: number,
): PrEvaluationResult {
  // Deduplicate candidates per distance category, keeping the fastest effort.
  const fastestByCategory = new Map<DistanceCategory, BestEffortCandidate>();
  for (const candidate of candidates) {
    const prev = fastestByCategory.get(candidate.distanceCategory);
    if (!prev || candidate.durationSec < prev.durationSec) {
      fastestByCategory.set(candidate.distanceCategory, candidate);
    }
  }

  const newPrs: BestEffortCandidate[] = [];
  let maxNewPrVdot = -Infinity;

  for (const category of ORDERED_CATEGORIES) {
    const candidate = fastestByCategory.get(category);
    if (!candidate) {
      continue;
    }
    const existing = existingAllTimePrs[category];
    if (!existing || candidate.durationSec < existing.durationSec) {
      newPrs.push(candidate);
      if (candidate.estimatedVdot > maxNewPrVdot) {
        maxNewPrVdot = candidate.estimatedVdot;
      }
    }
  }

  const roundedSuggested =
    newPrs.length > 0 && Number.isFinite(maxNewPrVdot)
      ? Math.round(maxNewPrVdot * 10) / 10
      : null;

  const shouldPromptAnchorUpdate =
    roundedSuggested !== null && roundedSuggested > currentFitnessVdot;

  return {
    newPrs,
    shouldPromptAnchorUpdate,
    suggestedVdot: shouldPromptAnchorUpdate ? roundedSuggested : null,
  };
}
