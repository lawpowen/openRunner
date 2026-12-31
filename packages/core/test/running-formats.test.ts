import { gzipSync, strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  OPENRUNNER_BACKUP_FORMAT,
  OPENRUNNER_BACKUP_SCHEMA_VERSION,
  createOpenRunnerBackup,
  parseOpenRunnerBackup,
} from '../src/formats/backup';
import {
  consolidateCompanionActivities,
  findMatchingExistingActivity,
  isDuplicateActivity,
  mergeIntoExistingActivity,
} from '../src/formats/batchImport';
import { parseGpxActivity, serializeActivityToGpx } from '../src/formats/gpx';
import {
  matchActivityToPlannedWorkout,
  mergeWatchSensorsIntoActivity,
  type WatchSensorSample,
} from '../src/formats/sensorMerge';
import { parseStravaArchiveZip } from '../src/formats/stravaImport';
import {
  FIT_EPOCH_MS,
  computeFitCrc,
  parseFitActivity,
  parseTcxActivity,
} from '../src/formats/tcxFit';
import {
  PaceAlertPolicy,
  buildCoachCueFromRunnerEvent,
} from '../src/running/alertPolicy';
import {
  GpsPaceSmoother,
  computeElevationGainLoss,
  haversineMeters,
} from '../src/running/paceSmoother';
import {
  WorkoutRunnerEngine,
  type RunnerEvent,
} from '../src/running/workoutRunner';
import type {
  ActivityRecord,
  ExpandedStep,
  PlannedWorkout,
  TrackPoint,
} from '../src/types';

// 1 degree latitude ~ 111,194.9266 meters on sphere of radius 6,371,000 m
const METERS_PER_DEG_LAT = (Math.PI / 180) * 6371000;

function latOffsetForMeters(meters: number): number {
  return meters / METERS_PER_DEG_LAT;
}

/**
 * Helper to construct a spec-compliant binary FIT v2 file containing
 * record (mesg 20), lap (mesg 19), and session (mesg 18) messages, including
 * both standard headers, a compressed-timestamp header, and FIT v2 developer data fields.
 */
function buildSyntheticFitFile(options: {
  startUnixMs: number;
  points: Array<{
    offsetSec: number;
    latDeg: number;
    lonDeg: number;
    elevationM: number;
    distanceM: number;
    hrBpm: number;
    halfCadence: number;
    compressedHeader?: boolean;
  }>;
  corruptFileCrc?: boolean;
}): Uint8Array {
  const chunks: number[] = [];

  const pushU8 = (v: number) => chunks.push(v & 0xff);
  const pushU16LE = (v: number) => {
    chunks.push(v & 0xff, (v >> 8) & 0xff);
  };
  const pushU32LE = (v: number) => {
    chunks.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
  };
  const pushS32LE = (v: number) => {
    const u = v >>> 0;
    pushU32LE(u);
  };

  const degToSemicircles = (deg: number) => Math.round((deg * 2147483648) / 180);
  const startFitSec = Math.round((options.startUnixMs - FIT_EPOCH_MS) / 1000);

  // 1) Definition for local mesg 0 -> global mesg 20 (record) WITH 1 FIT v2 developer field (2 bytes)
  // Header: 0x40 (def) | 0x20 (dev data flag) | 0x00 (local 0) = 0x60
  pushU8(0x60);
  pushU8(0); // reserved
  pushU8(0); // architecture = little-endian
  pushU16LE(20); // global mesg num: record
  pushU8(7); // 7 standard fields
  // field 253: timestamp (uint32, size 4, baseType 0x86)
  pushU8(253); pushU8(4); pushU8(0x86);
  // field 0: position_lat (sint32, size 4, baseType 0x85)
  pushU8(0); pushU8(4); pushU8(0x85);
  // field 1: position_long (sint32, size 4, baseType 0x85)
  pushU8(1); pushU8(4); pushU8(0x85);
  // field 78: enhanced_altitude (uint32, size 4, baseType 0x86)
  pushU8(78); pushU8(4); pushU8(0x86);
  // field 5: distance (uint32, size 4, baseType 0x86)
  pushU8(5); pushU8(4); pushU8(0x86);
  // field 3: heart_rate (uint8, size 1, baseType 0x02)
  pushU8(3); pushU8(1); pushU8(0x02);
  // field 4: cadence (uint8, size 1, baseType 0x02)
  pushU8(4); pushU8(1); pushU8(0x02);
  // FIT v2 developer data section: 1 field of 2 bytes (should be skipped cleanly)
  pushU8(1); // num dev fields
  pushU8(0); pushU8(2); pushU8(0); // fieldNum=0, size=2, devDataIdx=0

  // 2) Definition for local mesg 1 -> global mesg 20 (record) WITHOUT field 253 (for compressed timestamp test!)
  pushU8(0x41); // definition, local 1
  pushU8(0); // reserved
  pushU8(0); // little-endian
  pushU16LE(20); // record
  pushU8(6); // 6 fields (timestamp comes from compressed header)
  pushU8(0); pushU8(4); pushU8(0x85);
  pushU8(1); pushU8(4); pushU8(0x85);
  pushU8(78); pushU8(4); pushU8(0x86);
  pushU8(5); pushU8(4); pushU8(0x86);
  pushU8(3); pushU8(1); pushU8(0x02);
  pushU8(4); pushU8(1); pushU8(0x02);

  // Emit record data messages
  for (const pt of options.points) {
    const fitTs = startFitSec + pt.offsetSec;
    if (pt.compressedHeader) {
      // Compressed timestamp header: bit7=1, bits6..5=localMesgType(1), bits4..0=fitTs & 0x1F
      const header = 0x80 | (1 << 5) | (fitTs & 0x1f);
      pushU8(header);
      pushS32LE(degToSemicircles(pt.latDeg));
      pushS32LE(degToSemicircles(pt.lonDeg));
      pushU32LE(Math.round((pt.elevationM + 500) * 5));
      pushU32LE(Math.round(pt.distanceM * 100));
      pushU8(pt.hrBpm);
      pushU8(pt.halfCadence);
    } else {
      pushU8(0x00); // data message for local 0
      pushU32LE(fitTs);
      pushS32LE(degToSemicircles(pt.latDeg));
      pushS32LE(degToSemicircles(pt.lonDeg));
      pushU32LE(Math.round((pt.elevationM + 500) * 5));
      pushU32LE(Math.round(pt.distanceM * 100));
      pushU8(pt.hrBpm);
      pushU8(pt.halfCadence);
      // 2 bytes of developer data payload
      pushU8(0xab);
      pushU8(0xcd);
    }
  }

  // 3) Definition + Data for local mesg 2 -> global mesg 18 (session)
  const lastPt = options.points[options.points.length - 1]!;
  const avgHr = Math.round(
    options.points.reduce((s, p) => s + p.hrBpm, 0) / options.points.length,
  );
  const maxHr = Math.max(...options.points.map((p) => p.hrBpm));
  const avgHalfCad = Math.round(
    options.points.reduce((s, p) => s + p.halfCadence, 0) / options.points.length,
  );

  pushU8(0x42); // definition, local 2
  pushU8(0);
  pushU8(0);
  pushU16LE(18); // session
  pushU8(8);
  pushU8(2); pushU8(4); pushU8(0x86); // start_time
  pushU8(253); pushU8(4); pushU8(0x86); // timestamp
  pushU8(7); pushU8(4); pushU8(0x86); // total_elapsed_time (*1000)
  pushU8(8); pushU8(4); pushU8(0x86); // total_timer_time (*1000)
  pushU8(9); pushU8(4); pushU8(0x86); // total_distance (*100)
  pushU8(16); pushU8(1); pushU8(0x02); // avg_heart_rate
  pushU8(17); pushU8(1); pushU8(0x02); // max_heart_rate
  pushU8(18); pushU8(1); pushU8(0x02); // avg_running_cadence

  pushU8(0x02); // data message for local 2
  pushU32LE(startFitSec);
  pushU32LE(startFitSec + lastPt.offsetSec);
  pushU32LE(lastPt.offsetSec * 1000);
  pushU32LE(lastPt.offsetSec * 1000);
  pushU32LE(Math.round(lastPt.distanceM * 100));
  pushU8(avgHr);
  pushU8(maxHr);
  pushU8(avgHalfCad);

  const dataBytes = new Uint8Array(chunks);

  // Assemble 14-byte header + data + 2-byte CRC
  const totalBytes = new Uint8Array(14 + dataBytes.length + 2);
  const view = new DataView(totalBytes.buffer);
  view.setUint8(0, 14); // header size
  view.setUint8(1, 0x20); // protocol version 2.0
  view.setUint16(2, 2140, true); // profile version
  view.setUint32(4, dataBytes.length, true); // data size
  totalBytes[8] = 0x2e; // '.'
  totalBytes[9] = 0x46; // 'F'
  totalBytes[10] = 0x49; // 'I'
  totalBytes[11] = 0x54; // 'T'
  const headerCrc = computeFitCrc(totalBytes, 0, 12);
  view.setUint16(12, headerCrc, true);

  totalBytes.set(dataBytes, 14);
  const fileCrc = computeFitCrc(totalBytes, 0, 14 + dataBytes.length);
  view.setUint16(
    14 + dataBytes.length,
    options.corruptFileCrc ? fileCrc ^ 0xffff : fileCrc,
    true,
  );

  return totalBytes;
}

// ============================================================================
// 1. Live GPS Pace Smoother, Spike Rejection & Auto-Pause
// ============================================================================

describe('GpsPaceSmoother & haversineMeters', () => {
  it('computes accurate great-circle distances via haversineMeters', () => {
    expect(haversineMeters(37.7749, -122.4194, 37.7749, -122.4194)).toBe(0);
    // 1 degree north along a meridian is ~111,195 m
    const oneDegNorth = haversineMeters(0, 0, 1, 0);
    expect(oneDegNorth).toBeGreaterThan(111100);
    expect(oneDegNorth).toBeLessThan(111300);

    // 100m step north
    const step100 = haversineMeters(37.77, -122.42, 37.77 + latOffsetForMeters(100), -122.42);
    expect(step100).toBeCloseTo(100, 1);
  });

  it('rejects poor-accuracy fixes (> 25m) and speed spikes (> 11 m/s) without corrupting distance', () => {
    const smoother = new GpsPaceSmoother();
    const t0 = Date.UTC(2025, 4, 10, 7, 0, 0);
    const baseLat = 37.7749;
    const baseLon = -122.4194;

    // Initial valid fix
    const r0 = smoother.addSample({
      timestampMs: t0,
      lat: baseLat,
      lon: baseLon,
      accuracyM: 5,
    });
    expect(r0.accepted).toBe(true);

    // Poor accuracy (> 25m) should be rejected
    const badAcc = smoother.addSample({
      timestampMs: t0 + 1000,
      lat: baseLat + latOffsetForMeters(4),
      lon: baseLon,
      accuracyM: 32,
    });
    expect(badAcc.accepted).toBe(false);
    expect(badAcc.rejectReason).toBe('poor_accuracy');
    expect(badAcc.cumDistanceM).toBe(0);

    // Valid point 2s after start moving 8m -> 4.0 m/s (4:10/km)
    const r1 = smoother.addSample({
      timestampMs: t0 + 2000,
      lat: baseLat + latOffsetForMeters(8),
      lon: baseLon,
      accuracyM: 6,
    });
    expect(r1.accepted).toBe(true);
    expect(r1.cumDistanceM).toBeCloseTo(8, 1);

    // GPS teleport spike: 200m in 1s -> 200 m/s > 11 m/s
    const spike = smoother.addSample({
      timestampMs: t0 + 3000,
      lat: baseLat + latOffsetForMeters(208),
      lon: baseLon,
      accuracyM: 8,
    });
    expect(spike.accepted).toBe(false);
    expect(spike.rejectReason).toBe('speed_spike');
    expect(spike.cumDistanceM).toBeCloseTo(8, 1);

    // Next valid point 2s after r1 (total 16m from origin) -> 8m / 2s = 4.0 m/s
    const r2 = smoother.addSample({
      timestampMs: t0 + 4000,
      lat: baseLat + latOffsetForMeters(16),
      lon: baseLon,
      accuracyM: 5,
    });
    expect(r2.accepted).toBe(true);
    expect(r2.cumDistanceM).toBeCloseTo(16, 1);
    expect(r2.smoothedPaceSecPerKm).toBe(250); // 1000 / 4.0 = 250 s/km (4:10/km)
    expect(smoother.getState().rejectedCount).toBe(2);
  });

  it('tracks Auto-Pause elapsedSec vs movingSec accurately and honors autoPauseEnabled=false', () => {
    const t0 = Date.UTC(2025, 4, 10, 7, 0, 0);
    const baseLat = 37.7749;
    const baseLon = -122.4194;
    const smoother = new GpsPaceSmoother({
      autoPauseEnabled: true,
      autoPauseSpeedThresholdMps: 0.7,
      autoPauseSustainedSec: 3,
    });

    let currentDistM = 0;
    // Run steadily at 3.333 m/s (5:00/km) for 10 seconds (t=0..10s)
    for (let s = 0; s <= 10; s++) {
      if (s > 0) currentDistM += 3.3333;
      const res = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(currentDistM),
        lon: baseLon,
        accuracyM: 4,
      });
      expect(res.isPaused).toBe(false);
    }
    expect(smoother.getState().elapsedSec).toBe(10);
    expect(smoother.getState().movingSec).toBe(10);
    expect(smoother.getState().smoothedPaceSecPerKm).toBeGreaterThanOrEqual(298);
    expect(smoother.getState().smoothedPaceSecPerKm).toBeLessThanOrEqual(302);

    // Stop at traffic light for 10 seconds (t=11..20s, 0.1 m/s GPS drift)
    for (let s = 11; s <= 20; s++) {
      currentDistM += 0.1;
      const res = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(currentDistM),
        lon: baseLon,
        accuracyM: 4,
      });
      if (s < 13) {
        // First 2s below threshold: not paused yet
        expect(res.isPaused).toBe(false);
      } else {
        // Sustained >= 3s below 0.7 m/s: auto-paused!
        expect(res.isPaused).toBe(true);
      }
    }

    const pausedState = smoother.getState();
    expect(pausedState.elapsedSec).toBe(20);
    // Moving time stayed at 12s (10s running + 2s pre-trigger grace), NOT 20s!
    expect(pausedState.movingSec).toBe(12);
    expect(pausedState.elapsedSec - pausedState.movingSec).toBe(8);

    // Resume running at 3.333 m/s for 5 seconds (t=21..25s)
    for (let s = 21; s <= 25; s++) {
      currentDistM += 3.3333;
      const res = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(currentDistM),
        lon: baseLon,
        accuracyM: 4,
      });
      expect(res.isPaused).toBe(false);
    }

    const resumedState = smoother.getState();
    expect(resumedState.elapsedSec).toBe(25);
    expect(resumedState.movingSec).toBe(17);
    // Pace recovers cleanly on resume without dragging from standstill
    expect(resumedState.smoothedPaceSecPerKm).toBeGreaterThanOrEqual(295);
    expect(resumedState.smoothedPaceSecPerKm).toBeLessThanOrEqual(305);

    // Verify autoPauseEnabled = false never pauses (race/time-trial mode)
    const raceSmoother = new GpsPaceSmoother({ autoPauseEnabled: false });
    for (let s = 0; s <= 8; s++) {
      const res = raceSmoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat,
        lon: baseLon,
        accuracyM: 4,
      });
      expect(res.isPaused).toBe(false);
    }
    expect(raceSmoother.getState().elapsedSec).toBe(8);
    expect(raceSmoother.getState().movingSec).toBe(8);
  });

  it('tracks elevation gain/loss with 2m hysteresis deadband and computes smoothed grade (%)', () => {
    // Sub-2m jitter produces 0 gain / 0 loss
    const jitter = computeElevationGainLoss([100, 101.2, 99.3, 101.5, 99.8, 100.5], 2);
    expect(jitter.gainMeters).toBe(0);
    expect(jitter.lossMeters).toBe(0);

    // Live 5% uphill climb over 100m (5m gain) followed by 5m descent
    const smoother = new GpsPaceSmoother({ elevationDeadbandM: 2, gradeWindowMeters: 30 });
    const t0 = Date.UTC(2025, 4, 10, 7, 0, 0);
    const baseLat = 37.77;
    const baseLon = -122.42;

    let dist = 0;
    let ele = 100;
    // 25 seconds * 4 m/s = 100m at +5% grade (+0.2m per second -> +5m total)
    for (let s = 0; s <= 25; s++) {
      if (s > 0) {
        dist += 4;
        ele += 0.2;
      }
      smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        elevationM: ele,
        accuracyM: 4,
      });
    }

    const summitState = smoother.getState();
    expect(summitState.gradePercent).toBeCloseTo(5.0, 0);
    expect(summitState.elevationGainM).toBeGreaterThanOrEqual(4);
    expect(summitState.elevationLossM).toBe(0);
  });

  it('suppresses real-world multipath jumps (1:55/km spikes) and sub-350ms Android micro-bursts', () => {
    const smoother = new GpsPaceSmoother({ maxAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 29, 7, 0, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    let dist = 0;
    let fastestPaceSecPerKm = 9999;

    // Simulate 30s steady 6:00/km (2.778 m/s) with ugly real-phone multipath bounces & micro-bursts
    for (let s = 0; s <= 30; s++) {
      let stepDist = 0;
      if (s > 0) {
        if (s === 8 || s === 18) {
          // 8.7m jump in 1s -> raw 8.7 m/s (1:55/km) multipath spike!
          stepDist = 8.7;
        } else if (s === 12) {
          // Moderate 6.2m multipath glitch in 1s -> raw 6.2 m/s (2:41/km) below maxSpeedMps!
          stepDist = 6.2;
        } else if (s === 13) {
          // Followed by pullback 0.8m
          stepDist = 0.8;
        } else {
          stepDist = 2.778;
        }
        dist += stepDist;
      }

      const res = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: 8,
      });

      // Inject an Android FusedLocation 150ms micro-burst with 1.3m jump (8.67 m/s = 1:55/km)
      if (s === 15) {
        const burst = smoother.addSample({
          timestampMs: t0 + s * 1000 + 150,
          lat: baseLat + latOffsetForMeters(dist + 1.3),
          lon: baseLon,
          accuracyM: 7,
        });
        expect(burst.accepted).toBe(false);
        expect(burst.rejectReason).toBe('non_monotonic_time');
      }

      if (res.accepted && res.movingSec >= 4 && res.smoothedPaceSecPerKm !== undefined) {
        fastestPaceSecPerKm = Math.min(fastestPaceSecPerKm, res.smoothedPaceSecPerKm);
      }
    }

    // Even with 1:55/km and 2:41/km position jumps + 150ms bursts, live pace NEVER flashes absurdly fast
    expect(fastestPaceSecPerKm).toBeGreaterThanOrEqual(330); // never faster than 5:30/km during a 6:00/km run!
    const endPace = smoother.getState().smoothedPaceSecPerKm!;
    expect(endPace).toBeGreaterThanOrEqual(345);
    expect(endPace).toBeLessThanOrEqual(375);
  });

  it('fuses GNSS hardware Doppler speed to defeat multipath lat/lon bounce and protect distance', () => {
    const smoother = new GpsPaceSmoother({ maxAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 29, 7, 0, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    let dist = 0;
    for (let s = 0; s <= 15; s++) {
      if (s > 0) {
        // At s=7, GPS coordinates bounce 9.0m in 1s (1:51/km raw), while GNSS Doppler reports steady 2.8 m/s (5:57/km)
        dist += s === 7 ? 9.0 : 2.8;
      }
      const res = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: 6,
        speedMps: 2.8,
      });
      expect(res.accepted).toBe(true);
      if (s === 7) {
        // Distance delta should be clamped near ~2.8-3.8m, NOT 9.0m!
        expect(res.deltaDistanceM).toBeLessThan(4.2);
      }
    }

    const snap = smoother.getState();
    // 15s * 2.8m = 42m true distance (not 48.2m inflated)
    expect(snap.cumDistanceM).toBeLessThan(44.5);
    expect(snap.smoothedPaceSecPerKm).toBeGreaterThanOrEqual(350);
    expect(snap.smoothedPaceSecPerKm).toBeLessThanOrEqual(365);
  });

  it('tracks genuine pace acceleration from 6:00/km to 4:30/km smoothly within ~12s and handles manual pause resume', () => {
    const smoother = new GpsPaceSmoother({ maxAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 29, 7, 0, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    let dist = 0;
    // 15s at 6:00/km (2.778 m/s)
    for (let s = 0; s <= 15; s++) {
      if (s > 0) dist += 2.778;
      smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: 5,
        speedMps: 2.778,
      });
    }
    expect(smoother.getState().smoothedPaceSecPerKm).toBeGreaterThanOrEqual(355);
    expect(smoother.getState().smoothedPaceSecPerKm).toBeLessThanOrEqual(365);

    // Accelerate to 4:30/km (3.704 m/s) for 15s
    for (let s = 16; s <= 30; s++) {
      dist += 3.704;
      smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: 5,
        speedMps: 3.704,
      });
    }
    // Pace should cleanly settle right around 4:30/km (270 s/km)
    const fastPace = smoother.getState().smoothedPaceSecPerKm!;
    expect(fastPace).toBeGreaterThanOrEqual(265);
    expect(fastPace).toBeLessThanOrEqual(285);

    // Manual pause: user walks 40m while paused for 10s, then resumes
    const distBeforePause = smoother.getState().cumDistanceM;
    smoother.notifyManualResume();
    dist += 40;
    const reanchor = smoother.addSample({
      timestampMs: t0 + 40000,
      lat: baseLat + latOffsetForMeters(dist),
      lon: baseLon,
      accuracyM: 5,
      speedMps: 2.8,
    });
    expect(reanchor.accepted).toBe(true);
    expect(reanchor.deltaDistanceM).toBe(0);
    expect(smoother.getState().cumDistanceM).toBeCloseTo(distBeforePause, 1);
  });

  it('2D ENU Kalman suppresses lateral GPS zig-zag distance inflation on straight runs', () => {
    const smoother = new GpsPaceSmoother({ maxAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 29, 7, 0, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;
    const lonOffsetForMeters = (m: number) =>
      m / (111320 * Math.cos((baseLat * Math.PI) / 180));

    // Runner runs straight north at 3.0 m/s for 40s (120m true distance) while GPS alternates +/- 3.0m laterally
    let rawZigZagSum = 0;
    let prevLat = baseLat;
    let prevLon = baseLon;
    for (let s = 0; s <= 40; s++) {
      const northM = s * 3.0;
      const lateralJitterM = s === 0 ? 0 : s % 2 === 0 ? 3.0 : -3.0;
      const lat = baseLat + latOffsetForMeters(northM);
      const lon = baseLon + lonOffsetForMeters(lateralJitterM);
      if (s > 0) {
        rawZigZagSum += haversineMeters(prevLat, prevLon, lat, lon);
      }
      prevLat = lat;
      prevLon = lon;
      smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat,
        lon,
        accuracyM: 9,
        speedMps: 3.0,
        speedAccuracyMps: 0.3,
      });
    }

    // Raw GPS Haversine zig-zag inflates 120m to >250m (+115%), whereas 2D ENU Kalman stays tight near 120m!
    expect(rawZigZagSum).toBeGreaterThan(240);
    const snap = smoother.getState();
    expect(snap.cumDistanceM).toBeGreaterThan(112);
    expect(snap.cumDistanceM).toBeLessThan(142);
    expect(snap.smoothedPaceSecPerKm).toBeGreaterThanOrEqual(322);
    expect(snap.smoothedPaceSecPerKm).toBeLessThanOrEqual(345);
  });

  it('self-calibrates IMU stride length, catches GPS/Doppler lies, and bridges tunnels seamlessly', () => {
    const smoother = new GpsPaceSmoother({ maxAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 29, 7, 0, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    let dist = 0;
    // Phase 1: 12s clean outdoor running at 6:00/km (2.778 m/s) & 170 spm -> learns stride ~0.98m
    for (let s = 0; s <= 12; s++) {
      if (s > 0) dist += 2.778;
      smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: 5,
        speedMps: 2.778,
        speedAccuracyMps: 0.25,
        cadenceSpm: 170,
        isStepping: true,
      });
    }
    const calSnap = smoother.getState();
    expect(calSnap.calibratedStrideLengthM).toBeDefined();
    expect(calSnap.calibratedStrideLengthM!).toBeGreaterThan(0.92);
    expect(calSnap.calibratedStrideLengthM!).toBeLessThan(1.04);

    // Phase 2: Urban canyon glitch — BOTH GPS pos & Doppler falsely claim 5.9 m/s (2:49/km) for 3s while IMU stays 170 spm!
    let fastestDuringGlitch = 9999;
    for (let s = 13; s <= 15; s++) {
      dist += 5.9;
      const res = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: 14,
        speedMps: 5.9,
        speedAccuracyMps: 2.1,
        cadenceSpm: 170,
        isStepping: true,
      });
      if (res.smoothedPaceSecPerKm) {
        fastestDuringGlitch = Math.min(fastestDuringGlitch, res.smoothedPaceSecPerKm);
      }
    }
    // IMU Lie Detector prevents pace from plunging toward 2:49/km!
    expect(fastestDuringGlitch).toBeGreaterThanOrEqual(335);

    // Phase 3: Enter a 10-second tunnel (zero GPS fixes, IMU dead-reckoning bridges smoothly!)
    const distBeforeTunnel = smoother.getState().cumDistanceM;
    for (let s = 16; s <= 25; s++) {
      const imuTick = smoother.addImuDeadReckoningTick(t0 + s * 1000, 170, true);
      expect(imuTick).not.toBeNull();
      expect(imuTick!.paceConfidence).toBe('imu_bridge');
      expect(imuTick!.velocitySource).toBe('imu_cadence');
    }
    const afterTunnel = smoother.getState();
    expect(afterTunnel.cumDistanceM - distBeforeTunnel).toBeGreaterThan(24);
    expect(afterTunnel.cumDistanceM - distBeforeTunnel).toBeLessThan(31);
    expect(afterTunnel.smoothedPaceSecPerKm).toBeGreaterThanOrEqual(345);
    expect(afterTunnel.smoothedPaceSecPerKm).toBeLessThanOrEqual(375);

    // Exit tunnel: fresh GPS fix re-anchors cleanly without teleporting
    dist += 28;
    const exitFix = smoother.addSample({
      timestampMs: t0 + 26000,
      lat: baseLat + latOffsetForMeters(dist),
      lon: baseLon,
      accuracyM: 6,
      speedMps: 2.778,
      cadenceSpm: 170,
      isStepping: true,
    });
    expect(exitFix.accepted).toBe(true);
    expect(exitFix.smoothedPaceSecPerKm).toBeGreaterThanOrEqual(345);
    expect(exitFix.smoothedPaceSecPerKm).toBeLessThanOrEqual(375);
  });

  it('enforces hardware IMU stationary lock against urban GPS drift and 5s display quantization hysteresis', () => {
    const smoother = new GpsPaceSmoother({
      smoothingProfile: 'steady',
      paceDisplayRoundingSec: 5,
      autoPauseEnabled: true,
      autoPauseSustainedSec: 3,
    });
    const t0 = Date.UTC(2026, 11, 29, 7, 0, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    let dist = 0;
    const displayedPaces: number[] = [];
    // Run 12s around 6:00/km with slight +/- 1.5% realistic noise -> 5s quantization should hold rock-solid 360s (6:00)
    for (let s = 0; s <= 12; s++) {
      const spd = s % 2 === 0 ? 2.79 : 2.76; // 5:58 vs 6:02
      if (s > 0) dist += spd;
      const res = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: 5,
        speedMps: spd,
        cadenceSpm: 170,
        isStepping: true,
      });
      if (res.displayPaceSecPerKm !== undefined && s >= 3) {
        displayedPaces.push(res.displayPaceSecPerKm);
      }
    }
    expect(displayedPaces.length).toBeGreaterThan(5);
    // Every single displayed value locked calmly at 360 (6:00) with zero 5:55 <-> 6:05 flicker!
    expect(displayedPaces.every((p) => p === 360)).toBe(true);

    // Now runner stops at red light (isStepping: false) while GPS drifts 3.5m every second!
    const distAtStop = smoother.getState().cumDistanceM;
    for (let s = 13; s <= 18; s++) {
      dist += 3.5;
      const res = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: 10,
        speedMps: 2.5,
        cadenceSpm: 0,
        isStepping: false,
      });
      expect(res.deltaDistanceM).toBe(0);
    }
    expect(smoother.getState().isPaused).toBe(true);
    expect(smoother.getState().cumDistanceM).toBeCloseTo(distAtStop, 1);
  });

  it('v0.1.32: tracks moderate urban accuracy (22-38m) every second without freezing or 300m jumps', () => {
    const smoother = new GpsPaceSmoother({ maxAccuracyM: 45, softAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 31, 8, 0, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    let maxDeltaM = 0;
    let prevDistM = 0;
    // 100s at 3.0 m/s (300m total) while horizontal accuracy stays in 22-38m urban canyon band
    for (let s = 0; s <= 100; s++) {
      const dist = s * 3.0;
      const acc = 22 + ((s * 7) % 17); // 22..38m
      const res = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: acc,
        speedMps: 3.0,
        speedAccuracyMps: 0.5,
      });
      expect(res.accepted).toBe(true);
      if (s >= 1) {
        expect(res.deltaDistanceM).toBeGreaterThan(0);
        maxDeltaM = Math.max(maxDeltaM, res.deltaDistanceM);
        expect(res.cumDistanceM).toBeGreaterThanOrEqual(prevDistM);
        prevDistM = res.cumDistanceM;
      }
    }

    expect(maxDeltaM).toBeLessThan(6);
    const finalDist = smoother.getState().cumDistanceM;
    expect(finalDist).toBeGreaterThan(285);
    expect(finalDist).toBeLessThan(315);
  });

  it('v0.1.32: bridges 5s HyperOS GPS batching at 1 Hz and reconciles cleanly without double-counting', () => {
    const smoother = new GpsPaceSmoother({ maxAccuracyM: 45, softAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 31, 8, 5, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    // 10s clean 1 Hz warmup at 3.0 m/s (30m)
    for (let s = 0; s <= 10; s++) {
      smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(s * 3.0),
        lon: baseLon,
        accuracyM: 6,
        speedMps: 3.0,
        speedAccuracyMps: 0.3,
      });
    }

    let lastDist = smoother.getState().cumDistanceM;
    // Next 4s: zero GPS fixes delivered (HyperOS batching) -> 1 Hz bridge ticks advance distance smoothly
    for (let s = 11; s <= 14; s++) {
      const bridge = smoother.advanceLiveBridgeTick({ timestampMs: t0 + s * 1000 });
      expect(bridge).not.toBeNull();
      expect(bridge!.deltaDistanceM).toBeGreaterThan(2.5);
      expect(bridge!.cumDistanceM).toBeGreaterThan(lastDist);
      lastDist = bridge!.cumDistanceM;
    }

    // At s=15, batched GPS fix arrives at exact 45m mark
    const batchFix = smoother.addSample({
      timestampMs: t0 + 15000,
      lat: baseLat + latOffsetForMeters(45),
      lon: baseLon,
      accuracyM: 6,
      speedMps: 3.0,
      speedAccuracyMps: 0.3,
    });
    expect(batchFix.accepted).toBe(true);
    const state = smoother.getState();
    expect(state.movingSec).toBeCloseTo(15, 1);
    expect(state.cumDistanceM).toBeGreaterThan(42);
    expect(state.cumDistanceM).toBeLessThan(48);
  });

  it('v0.1.32: reconciles slight coasting overshoot debt monotonically without freezing next ticks', () => {
    const smoother = new GpsPaceSmoother({ maxAccuracyM: 45, softAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 31, 8, 10, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    // 6s at 4.0 m/s -> 24m
    for (let s = 0; s <= 6; s++) {
      smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(s * 4.0),
        lon: baseLon,
        accuracyM: 6,
        speedMps: 4.0,
      });
    }

    // Bridge coasts 3s at ~4.0 m/s -> ~36m
    for (let s = 7; s <= 9; s++) {
      const b = smoother.advanceLiveBridgeTick({ timestampMs: t0 + s * 1000 });
      expect(b).not.toBeNull();
    }
    const distAfterCoast = smoother.getState().cumDistanceM;

    // Runner slowed to 30m real GPS position (6m overshoot debt)
    const slowFix = smoother.addSample({
      timestampMs: t0 + 10000,
      lat: baseLat + latOffsetForMeters(30),
      lon: baseLon,
      accuracyM: 6,
      speedMps: 2.8,
    });
    expect(slowFix.accepted).toBe(true);
    expect(slowFix.cumDistanceM).toBeGreaterThanOrEqual(distAfterCoast);

    // Subsequent fixes continue climbing smoothly while absorbing overshoot debt (max 50% absorbed per tick)
    let prevD = slowFix.cumDistanceM;
    for (let s = 11; s <= 15; s++) {
      const next = smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(30 + (s - 10) * 2.8),
        lon: baseLon,
        accuracyM: 6,
        speedMps: 2.8,
      });
      expect(next.accepted).toBe(true);
      expect(next.deltaDistanceM).toBeGreaterThan(0);
      expect(next.cumDistanceM).toBeGreaterThan(prevD);
      prevD = next.cumDistanceM;
    }
  });

  it('v0.1.32: accepts real GPS fix arriving 150ms after a bridge tick (no false non_monotonic_time)', () => {
    const smoother = new GpsPaceSmoother({ maxAccuracyM: 45, softAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 31, 8, 15, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    for (let s = 0; s <= 5; s++) {
      smoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(s * 3.0),
        lon: baseLon,
        accuracyM: 6,
        speedMps: 3.0,
      });
    }

    const bridge = smoother.advanceLiveBridgeTick({ timestampMs: t0 + 6000 });
    expect(bridge).not.toBeNull();

    // Real GPS fix arrives 150ms after the bridge tick (1.15s after last REAL GPS fix at 5000ms)
    const afterBridge = smoother.addSample({
      timestampMs: t0 + 6150,
      lat: baseLat + latOffsetForMeters(18.45),
      lon: baseLon,
      accuracyM: 6,
      speedMps: 3.0,
    });
    expect(afterBridge.accepted).toBe(true);
    expect(afterBridge.rejectReason).toBeUndefined();
    expect(smoother.getState().movingSec).toBeCloseTo(6.15, 2);
  });

  it('v0.1.32: tracks coherent 5.2 km car GPS test (~12 m/s / 43 km/h) without losing distance while still blocking isolated running spikes', () => {
    const carSmoother = new GpsPaceSmoother({ maxAccuracyM: 45, softAccuracyM: 20 });
    const t0 = Date.UTC(2026, 11, 31, 8, 25, 0);
    const baseLat = 31.2304;
    const baseLon = 121.4737;

    // Smooth acceleration from 0 -> 12 m/s, steady drive to exact 5,200 m
    let dist = 0;
    let speed = 0;
    let sec = 0;
    while (dist < 5200 && sec < 600) {
      if (sec > 0) {
        if (speed < 12) {
          speed = Math.min(12, speed + 1.5);
        }
        const remaining = 5200 - dist;
        const step = Math.min(speed, remaining);
        dist += step;
        speed = step;
      }
      const res = carSmoother.addSample({
        timestampMs: t0 + sec * 1000,
        lat: baseLat + latOffsetForMeters(dist),
        lon: baseLon,
        accuracyM: 8,
        speedMps: sec === 0 ? 0 : speed,
        speedAccuracyMps: 0.4,
      });
      expect(res.accepted).toBe(true);
      sec++;
    }

    const carState = carSmoother.getState();
    expect(carState.rejectedCount).toBe(0);
    expect(carState.cumDistanceM).toBeGreaterThanOrEqual(5000);
    expect(carState.cumDistanceM).toBeLessThanOrEqual(5400);
    expect(carState.isPaused).toBe(false);

    // Ensure isolated 8.7 m/s multipath jump without coherent Doppler is STILL rejected/clamped during running
    const runSmoother = new GpsPaceSmoother({ maxAccuracyM: 45, softAccuracyM: 20 });
    let runDist = 0;
    for (let s = 0; s <= 15; s++) {
      if (s > 0) runDist += 2.8;
      runSmoother.addSample({
        timestampMs: t0 + s * 1000,
        lat: baseLat + latOffsetForMeters(runDist),
        lon: baseLon,
        accuracyM: 8,
      });
    }
    const spikeRes = runSmoother.addSample({
      timestampMs: t0 + 16000,
      lat: baseLat + latOffsetForMeters(runDist + 8.7),
      lon: baseLon,
      accuracyM: 8,
    });
    expect(spikeRes.accepted).toBe(false);
    expect(spikeRes.rejectReason).toBe('speed_spike');
  });
});

// ============================================================================
// 2. Structured Workout Runner State Machine (GPS & Treadmill)
// ============================================================================

describe('WorkoutRunnerEngine', () => {
  const sampleSteps: ExpandedStep[] = [
    {
      index: 0,
      role: 'warmup',
      label: 'Warmup',
      duration: { kind: 'distance', meters: 400 },
      resolvedPaceRangeSecPerKm: [320, 340],
      paceSource: 'zone',
      estimatedDistanceMeters: 400,
      estimatedDurationSec: 132,
    },
    {
      index: 1,
      role: 'work',
      label: 'Interval 1/2',
      repeatContext: { iteration: 1, totalRepeats: 2 },
      duration: { kind: 'distance', meters: 1000 },
      resolvedPaceRangeSecPerKm: [235, 245],
      paceSource: 'zone',
      estimatedDistanceMeters: 1000,
      estimatedDurationSec: 240,
    },
    {
      index: 2,
      role: 'recovery',
      label: 'Jog Recovery',
      duration: { kind: 'time', seconds: 10 },
      paceSource: 'none',
      estimatedDistanceMeters: 25,
      estimatedDurationSec: 10,
    },
    {
      index: 3,
      role: 'cooldown',
      label: 'Cooldown',
      duration: { kind: 'lap_button' },
      paceSource: 'none',
      estimatedDistanceMeters: 500,
      estimatedDurationSec: 160,
    },
  ];

  it('executes structured intervals with 3-2-1 countdown beeps, km splits, manual lap, and lap splits', () => {
    const engine = new WorkoutRunnerEngine({ mode: 'gps', steps: sampleSteps });
    const t0 = Date.UTC(2025, 4, 10, 8, 0, 0);

    const allEvents: RunnerEvent[] = [];
    allEvents.push(...engine.start(t0));
    expect(allEvents[0]?.type).toBe('step_started');

    let nowMs = t0;

    // Step 0: Warmup 400m at 4 m/s (100 seconds)
    for (let s = 1; s <= 100; s++) {
      nowMs += 1000;
      allEvents.push(
        ...engine.tick({
          timestampMs: nowMs,
          deltaDistanceM: 4,
          currentPaceSecPerKm: 250,
          hrBpm: 145,
          cadenceSpm: 172,
        }),
      );
    }

    // Check distance-step 3-2-1 countdown fired for step 0
    const step0Countdowns = allEvents
      .filter((e) => e.type === 'countdown_beep' && e.stepIndex === 0)
      .map((e) => (e.type === 'countdown_beep' ? e.secondsRemaining : 0));
    expect(step0Countdowns).toEqual([3, 2, 1]);

    // Now should be on Step 1 (Interval 1/2, 1000m)
    expect(engine.getSnapshot().currentStepIndex).toBe(1);

    // Step 1: 1000m at 4 m/s (250 seconds -> total distance reaches 1400m, crossing 1000m km_split!)
    for (let s = 1; s <= 250; s++) {
      nowMs += 1000;
      allEvents.push(
        ...engine.tick({
          timestampMs: nowMs,
          deltaDistanceM: 4,
          currentPaceSecPerKm: 250,
          hrBpm: 174,
          cadenceSpm: 184,
        }),
      );
    }

    const kmSplits = allEvents.filter((e) => e.type === 'km_split');
    expect(kmSplits.length).toBe(1);
    expect(kmSplits[0]?.type === 'km_split' && kmSplits[0].splitNumber).toBe(1);

    // Now on Step 2 (10s Recovery timer)
    expect(engine.getSnapshot().currentStepIndex).toBe(2);

    // Pause manually for 5s — moving/step time should freeze while elapsed advances
    engine.pause(nowMs);
    nowMs += 5000;
    engine.resume(nowMs);

    // Complete 10s recovery timer
    for (let s = 1; s <= 10; s++) {
      nowMs += 1000;
      allEvents.push(
        ...engine.tick({
          timestampMs: nowMs,
          deltaDistanceM: 2,
          hrBpm: 150,
        }),
      );
    }

    const step2Countdowns = allEvents
      .filter((e) => e.type === 'countdown_beep' && e.stepIndex === 2)
      .map((e) => (e.type === 'countdown_beep' ? e.secondsRemaining : 0));
    expect(step2Countdowns).toEqual([3, 2, 1]);

    // Now on Step 3 (Cooldown lap_button)
    expect(engine.getSnapshot().currentStepIndex).toBe(3);

    for (let s = 1; s <= 20; s++) {
      nowMs += 1000;
      allEvents.push(
        ...engine.tick({
          timestampMs: nowMs,
          deltaDistanceM: 3,
          hrBpm: 138,
        }),
      );
    }

    // Complete final lap_button step via pressLap()
    const lapEvents = engine.pressLap(nowMs);
    allEvents.push(...lapEvents);

    const finalSnap = engine.getSnapshot();
    expect(finalSnap.status).toBe('completed');
    expect(finalSnap.laps).toHaveLength(4);
    expect(finalSnap.laps[0]?.distanceMeters).toBe(400);
    expect(finalSnap.laps[0]?.avgHr).toBe(145);
    expect(finalSnap.laps[1]?.distanceMeters).toBe(1000);
    expect(finalSnap.laps[1]?.avgHr).toBe(174);
    expect(finalSnap.laps[2]?.movingSec).toBe(10);
    expect(finalSnap.laps[2]?.elapsedSec).toBe(15); // includes 5s manual pause
    expect(finalSnap.totalElapsedSec).toBe(385);
    expect(finalSnap.totalMovingSec).toBe(380);

    const completedEvent = allEvents.find((e) => e.type === 'workout_completed');
    expect(completedEvent).toBeDefined();
  });

  it('runs indoor treadmill timer mode without GPS and supports post-run distance override', () => {
    const treadmillSteps: ExpandedStep[] = [
      {
        index: 0,
        role: 'warmup',
        label: 'Treadmill Warmup',
        duration: { kind: 'time', seconds: 8 },
        paceSource: 'none',
        estimatedDistanceMeters: 25,
        estimatedDurationSec: 8,
      },
      {
        index: 1,
        role: 'work',
        label: 'Tempo Block',
        duration: { kind: 'time', seconds: 6 },
        resolvedPaceRangeSecPerKm: [255, 265],
        paceSource: 'zone',
        estimatedDistanceMeters: 23,
        estimatedDurationSec: 6,
      },
    ];

    const engine = new WorkoutRunnerEngine({ mode: 'treadmill', steps: treadmillSteps });
    const t0 = Date.UTC(2025, 4, 11, 18, 0, 0);
    engine.start(t0);

    const events: RunnerEvent[] = [];
    // Even if isAutoPaused=true is passed (no GPS indoors), treadmill mode ignores it!
    for (let s = 1; s <= 12; s++) {
      events.push(
        ...engine.tick({
          timestampMs: t0 + s * 1000,
          isAutoPaused: true,
          hrBpm: 160,
        }),
      );
    }

    // Should have auto-advanced from step 0 (8s) into step 1 (4s elapsed so far)
    expect(engine.getSnapshot().currentStepIndex).toBe(1);
    const beepsStep0 = events
      .filter((e) => e.type === 'countdown_beep' && e.stepIndex === 0)
      .map((e) => (e.type === 'countdown_beep' ? e.secondsRemaining : 0));
    expect(beepsStep0).toEqual([3, 2, 1]);

    // Finish early with manual treadmill console distance (e.g. 5200m)
    const finishEvents = engine.finish(t0 + 12000, { overrideDistanceMeters: 5200 });
    const done = finishEvents.find((e) => e.type === 'workout_completed');
    expect(done?.type).toBe('workout_completed');
    if (done?.type === 'workout_completed') {
      expect(done.totalDistanceMeters).toBe(5200);
      expect(done.totalMovingSec).toBe(12);
    }
  });

  it('supports free-run mode (empty steps) with cumDistanceM ticks and manual laps', () => {
    const engine = new WorkoutRunnerEngine({ mode: 'gps', steps: [] });
    const t0 = Date.UTC(2025, 4, 11, 7, 0, 0);
    const startEvents = engine.start(t0);
    expect(startEvents[0]?.type === 'step_started' && startEvents[0].isFreeRun).toBe(true);

    engine.tick({ timestampMs: t0 + 60000, cumDistanceM: 250, hrBpm: 148 });
    const lap1Events = engine.pressLap(t0 + 60000);
    expect(lap1Events.some((e) => e.type === 'step_completed' && e.reason === 'manual_lap')).toBe(
      true,
    );

    engine.tick({ timestampMs: t0 + 120000, cumDistanceM: 500, hrBpm: 155 });
    const finishEvents = engine.finish(t0 + 120000);
    const done = finishEvents.find((e) => e.type === 'workout_completed');
    expect(done?.type).toBe('workout_completed');
    expect(engine.getLaps()).toHaveLength(2);
    expect(engine.getLaps()[0]?.distanceMeters).toBe(250);
    expect(engine.getLaps()[1]?.distanceMeters).toBe(250);
  });
});

// ============================================================================
// 3. Anti-Spam Voice Alert Policy (Grace Window, Hysteresis, Cooldown, GAP)
// ============================================================================

describe('PaceAlertPolicy', () => {
  it('enforces 15s grace window, 12s continuous out-of-zone dwell, 45s cooldown, and resets on step change', () => {
    const policy = new PaceAlertPolicy({
      graceWindowSec: 15,
      outOfZoneDurationSec: 12,
      cooldownSec: 45,
      toleranceSecPerKm: 5,
    });

    const t0 = Date.UTC(2025, 4, 10, 8, 0, 0);
    const target: [number, number] = [250, 260]; // 4:10-4:20/km -> allowed [245, 265]

    // 1. Seconds 0..14: running way too fast (220 s/km), inside 15s grace window -> NO alert
    for (let s = 0; s < 15; s++) {
      const cue = policy.evaluate({
        timestampMs: t0 + s * 1000,
        stepIndex: 0,
        stepLabel: 'Tempo',
        stepElapsedSec: s,
        targetPaceRangeSecPerKm: target,
        currentPaceSecPerKm: 220,
      });
      expect(cue).toBeNull();
    }

    // 2. Seconds 15..25: still too fast (10s elapsed since grace ended at s=15) -> NO alert yet
    for (let s = 15; s <= 25; s++) {
      const cue = policy.evaluate({
        timestampMs: t0 + s * 1000,
        stepIndex: 0,
        stepLabel: 'Tempo',
        stepElapsedSec: s,
        targetPaceRangeSecPerKm: target,
        currentPaceSecPerKm: 220,
      });
      expect(cue).toBeNull();
    }

    // 3. Second 26 (11s continuous): still null; Second 27 (12s continuous): FIRES 'too_fast'!
    expect(
      policy.evaluate({
        timestampMs: t0 + 26 * 1000,
        stepIndex: 0,
        stepLabel: 'Tempo',
        stepElapsedSec: 26,
        targetPaceRangeSecPerKm: target,
        currentPaceSecPerKm: 220,
      }),
    ).toBeNull();

    const firstAlert = policy.evaluate({
      timestampMs: t0 + 27 * 1000,
      stepIndex: 0,
      stepLabel: 'Tempo',
      stepElapsedSec: 27,
      targetPaceRangeSecPerKm: target,
      currentPaceSecPerKm: 220,
    });
    expect(firstAlert).not.toBeNull();
    expect(firstAlert?.type).toBe('too_fast');
    expect(firstAlert?.text.en).toContain('Ease off');
    expect(firstAlert?.text['zh-CN']).toContain('配速偏快');

    // 4. Cooldown enforcement: staying too fast from s=28..71 (< 45s since s=27) -> suppressed!
    for (let s = 28; s <= 71; s++) {
      const suppressed = policy.evaluate({
        timestampMs: t0 + s * 1000,
        stepIndex: 0,
        stepLabel: 'Tempo',
        stepElapsedSec: s,
        targetPaceRangeSecPerKm: target,
        currentPaceSecPerKm: 220,
      });
      expect(suppressed).toBeNull();
    }

    // 5. At s=72 (45s after firstAlert at s=27), cooldown expires -> FIRES second alert!
    const secondAlert = policy.evaluate({
      timestampMs: t0 + 72 * 1000,
      stepIndex: 0,
      stepLabel: 'Tempo',
      stepElapsedSec: 72,
      targetPaceRangeSecPerKm: target,
      currentPaceSecPerKm: 220,
    });
    expect(secondAlert?.type).toBe('too_fast');

    // 6. Step change to stepIndex=1 resets cooldown cleanly!
    // Even though only 15+12=27s (<45s cooldown from step 0) pass, step 1 fires after grace+dwell.
    let step1Alert = null;
    for (let s = 0; s <= 27; s++) {
      step1Alert = policy.evaluate({
        timestampMs: t0 + (73 + s) * 1000,
        stepIndex: 1,
        stepLabel: 'Interval 2',
        stepElapsedSec: s,
        targetPaceRangeSecPerKm: target,
        currentPaceSecPerKm: 290, // too slow!
      });
    }
    expect(step1Alert?.type).toBe('too_slow');
    expect(step1Alert?.text['zh-CN']).toContain('配速偏慢');
  });

  it('uses Grade Adjusted Pace (GAP) on hills when enabled to prevent false too_slow alerts', () => {
    const policy = new PaceAlertPolicy({
      graceWindowSec: 5,
      outOfZoneDurationSec: 5,
      cooldownSec: 30,
      toleranceSecPerKm: 5,
      useGapWhenAvailable: true,
    });

    const t0 = Date.UTC(2025, 4, 10, 8, 0, 0);
    // Uphill: raw pace 310 s/km is slower than [250, 260], but GAP 255 s/km is right on target!
    for (let s = 0; s <= 25; s++) {
      const cue = policy.evaluate({
        timestampMs: t0 + s * 1000,
        stepIndex: 0,
        stepElapsedSec: s,
        targetPaceRangeSecPerKm: [250, 260],
        currentPaceSecPerKm: 310,
        currentGapSecPerKm: 255,
      });
      expect(cue).toBeNull();
    }

    // Bilingual cue builder for RunnerEvent
    const cue = buildCoachCueFromRunnerEvent({
      type: 'km_split',
      timestampMs: t0,
      splitNumber: 3,
      splitDistanceMeters: 1000,
      totalDistanceMeters: 3000,
      splitElapsedSec: 270,
      splitMovingSec: 270,
      splitPaceSecPerKm: 270,
    });
    expect(cue.text.en).toContain('Kilometer 3');
    expect(cue.text['zh-CN']).toContain('第3公里');
  });
});

// ============================================================================
// 4. GPX 1.1 Serializer & Pure-TS Parser Round-Trip
// ============================================================================

describe('GPX 1.1 serialize & parse round-trip', () => {
  it('round-trips coordinates, elevation, timestamps, HR, and cadence cleanly', () => {
    const t0 = Date.UTC(2025, 4, 12, 6, 30, 0);
    const baseLat = 37.7749;
    const baseLon = -122.4194;
    const trackpoints: TrackPoint[] = [];
    let cumDist = 0;

    // 150 seconds at 4 m/s = 600m with steady climb +6m and HR 150..165
    for (let i = 0; i <= 150; i += 5) {
      const lat = baseLat + latOffsetForMeters(i * 4);
      if (i > 0) {
        const prev = trackpoints[trackpoints.length - 1]!;
        cumDist += haversineMeters(prev.lat!, prev.lon!, lat, baseLon);
      }
      trackpoints.push({
        seq: trackpoints.length,
        timestampMs: t0 + i * 1000,
        lat,
        lon: baseLon,
        elevationM: 20 + i * 0.04,
        cumDistanceM: Math.round(cumDist * 100) / 100,
        hrBpm: 150 + Math.floor(i / 10),
        cadenceSpm: 176,
      });
    }

    const original: ActivityRecord = {
      id: 'act_gpx_1',
      source: 'phone_gps',
      title: 'Tempo & Threshold <AM>',
      notes: 'Felt strong on hills',
      startedAt: new Date(t0).toISOString(),
      endedAt: new Date(t0 + 150000).toISOString(),
      elapsedSec: 150,
      movingSec: 150,
      distanceMeters: 600,
      avgPaceSecPerKm: 250,
      elevationGainMeters: 6,
      elevationLossMeters: 0,
      avgHr: 157,
      maxHr: 165,
      avgCadenceSpm: 176,
      laps: [],
      trackpoints,
    };

    const gpxXml = serializeActivityToGpx(original);
    expect(gpxXml).toContain('xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"');
    expect(gpxXml).toContain('<gpxtpx:hr>150</gpxtpx:hr>');
    expect(gpxXml).toContain('<gpxtpx:cad>176</gpxtpx:cad>');
    expect(gpxXml).toContain('Tempo &amp; Threshold &lt;AM&gt;');

    const parsed = parseGpxActivity(gpxXml);
    expect(parsed.title).toBe('Tempo & Threshold <AM>');
    expect(parsed.notes).toBe('Felt strong on hills');
    expect(parsed.trackpoints).toHaveLength(trackpoints.length);
    expect(parsed.distanceMeters).toBeCloseTo(600, 0);
    expect(parsed.elapsedSec).toBe(150);
    expect(parsed.avgPaceSecPerKm).toBe(250);
    expect(parsed.elevationGainMeters).toBeGreaterThanOrEqual(4);
    expect(parsed.avgHr).toBe(157);
    expect(parsed.maxHr).toBe(165);
    expect(parsed.avgCadenceSpm).toBe(176);
  });

  it('normalizes Garmin half-cadence GPX extensions (<= 115) into full SPM', () => {
    const gpx = `<?xml version="1.0"?>
      <gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
        <trk><name>Garmin Test</name><trkseg>
          <trkpt lat="37.7700" lon="-122.4200"><ele>10</ele><time>2025-05-12T06:00:00Z</time>
            <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>160</gpxtpx:hr><gpxtpx:cad>89</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions>
          </trkpt>
          <trkpt lat="37.7710" lon="-122.4200"><ele>13</ele><time>2025-05-12T06:00:30Z</time>
            <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>164</gpxtpx:hr><gpxtpx:cad>91</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions>
          </trkpt>
        </trkseg></trk>
      </gpx>`;

    const parsed = parseGpxActivity(gpx);
    expect(parsed.avgCadenceSpm).toBe(180); // (89*2 + 91*2)/2
    expect(parsed.avgHr).toBe(162);
    expect(parsed.elevationGainMeters).toBe(3);
  });
});

// ============================================================================
// 5. TCX & Binary FIT Parser
// ============================================================================

describe('parseTcxActivity & parseFitActivity', () => {
  it('parses TCX activities with Position, Altitude, HeartRateBpm, RunCadence, and multiple Laps', () => {
    const tcxXml = `<?xml version="1.0" encoding="UTF-8"?>
    <TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
      <Activities>
        <Activity Sport="Running">
          <Id>2025-05-13T07:00:00Z</Id>
          <Notes>Morning Track Session</Notes>
          <Lap StartTime="2025-05-13T07:00:00Z">
            <TotalTimeSeconds>100</TotalTimeSeconds>
            <DistanceMeters>400</DistanceMeters>
            <AverageHeartRateBpm><Value>162</Value></AverageHeartRateBpm>
            <MaximumHeartRateBpm><Value>170</Value></MaximumHeartRateBpm>
            <Track>
              <Trackpoint>
                <Time>2025-05-13T07:00:00Z</Time>
                <Position><LatitudeDegrees>37.7700</LatitudeDegrees><LongitudeDegrees>-122.4200</LongitudeDegrees></Position>
                <AltitudeMeters>50.0</AltitudeMeters>
                <DistanceMeters>0.0</DistanceMeters>
                <HeartRateBpm><Value>155</Value></HeartRateBpm>
                <Extensions><ns3:TPX><ns3:RunCadence>88</ns3:RunCadence></ns3:TPX></Extensions>
              </Trackpoint>
              <Trackpoint>
                <Time>2025-05-13T07:01:40Z</Time>
                <Position><LatitudeDegrees>37.7736</LatitudeDegrees><LongitudeDegrees>-122.4200</LongitudeDegrees></Position>
                <AltitudeMeters>54.0</AltitudeMeters>
                <DistanceMeters>400.0</DistanceMeters>
                <HeartRateBpm><Value>170</Value></HeartRateBpm>
                <Extensions><ns3:TPX><ns3:RunCadence>92</ns3:RunCadence></ns3:TPX></Extensions>
              </Trackpoint>
            </Track>
          </Lap>
          <Lap StartTime="2025-05-13T07:01:40Z">
            <TotalTimeSeconds>100</TotalTimeSeconds>
            <DistanceMeters>400</DistanceMeters>
            <AverageHeartRateBpm><Value>174</Value></AverageHeartRateBpm>
            <MaximumHeartRateBpm><Value>180</Value></MaximumHeartRateBpm>
            <Track>
              <Trackpoint>
                <Time>2025-05-13T07:03:20Z</Time>
                <Position><LatitudeDegrees>37.7772</LatitudeDegrees><LongitudeDegrees>-122.4200</LongitudeDegrees></Position>
                <AltitudeMeters>51.0</AltitudeMeters>
                <DistanceMeters>800.0</DistanceMeters>
                <HeartRateBpm><Value>180</Value></HeartRateBpm>
                <Extensions><ns3:TPX><ns3:RunCadence>90</ns3:RunCadence></ns3:TPX></Extensions>
              </Trackpoint>
            </Track>
          </Lap>
        </Activity>
      </Activities>
    </TrainingCenterDatabase>`;

    const act = parseTcxActivity(tcxXml);
    expect(act.source).toBe('tcx_import');
    expect(act.title).toBe('Morning Track Session');
    expect(act.distanceMeters).toBe(800);
    expect(act.elapsedSec).toBe(200);
    expect(act.avgPaceSecPerKm).toBe(250);
    expect(act.elevationGainMeters).toBe(4);
    expect(act.elevationLossMeters).toBe(3);
    expect(act.maxHr).toBe(180);
    expect(act.avgCadenceSpm).toBe(180); // 88*2=176, 92*2=184, 90*2=180 -> avg 180
    expect(act.laps).toHaveLength(2);
    expect(act.laps[0]?.avgHr).toBe(162);
    expect(act.laps[1]?.maxHr).toBe(180);
  });

  it('decodes synthetic binary FIT v2 files with standard + compressed headers, dev fields, and CRC validation', () => {
    const startMs = Date.UTC(2025, 4, 14, 6, 0, 0);
    const fitBytes = buildSyntheticFitFile({
      startUnixMs: startMs,
      points: [
        {
          offsetSec: 0,
          latDeg: 31.2304,
          lonDeg: 121.4737,
          elevationM: 12.0,
          distanceM: 0,
          hrBpm: 142,
          halfCadence: 86,
        },
        {
          offsetSec: 10,
          latDeg: 31.2308,
          lonDeg: 121.4737,
          elevationM: 15.0,
          distanceM: 45,
          hrBpm: 158,
          halfCadence: 89,
          compressedHeader: true,
        },
        {
          offsetSec: 25,
          latDeg: 31.2314,
          lonDeg: 121.4737,
          elevationM: 18.0,
          distanceM: 100,
          hrBpm: 168,
          halfCadence: 91,
        },
      ],
    });

    const activity = parseFitActivity(fitBytes);
    expect(activity.source).toBe('fit_import');
    expect(activity.distanceMeters).toBe(100);
    expect(activity.elapsedSec).toBe(25);
    expect(activity.movingSec).toBe(25);
    expect(activity.avgPaceSecPerKm).toBe(250);
    expect(activity.avgHr).toBe(156);
    expect(activity.maxHr).toBe(168);
    expect(activity.avgCadenceSpm).toBe(178); // avg(86,89,91)=89 * 2 = 178
    expect(activity.trackpoints).toHaveLength(3);
    expect(activity.trackpoints?.[0]?.lat).toBeCloseTo(31.2304, 4);
    expect(activity.trackpoints?.[1]?.timestampMs).toBe(startMs + 10000); // compressed header decoded accurately!
    expect(activity.trackpoints?.[1]?.hrBpm).toBe(158);
    expect(activity.trackpoints?.[2]?.elevationM).toBeCloseTo(18.0, 1);

    // Corrupted file CRC should throw cleanly
    const corruptFit = buildSyntheticFitFile({
      startUnixMs: startMs,
      points: [
        {
          offsetSec: 0,
          latDeg: 31.23,
          lonDeg: 121.47,
          elevationM: 10,
          distanceM: 0,
          hrBpm: 150,
          halfCadence: 88,
        },
      ],
      corruptFileCrc: true,
    });
    expect(() => parseFitActivity(corruptFit)).toThrow(/CRC mismatch/i);
    // And ignoreCrc: true allows fallback recovery
    expect(parseFitActivity(corruptFit, { ignoreCrc: true }).avgHr).toBe(150);
  });
});

// ============================================================================
// 6. Xiaomi Watch Dual-Source Sensor Merge & Planned Workout Matcher
// ============================================================================

describe('mergeWatchSensorsIntoActivity & matchActivityToPlannedWorkout', () => {
  it('merges Xiaomi Watch HR/cadence with automatic clock drift alignment (+/-60s) and updates per-lap HR', () => {
    const t0 = Date.UTC(2025, 4, 15, 7, 0, 0);

    // Phone GPS run: 2 structured steps (0..60s warmup, 62..120s threshold), NO HR/cadence
    const phoneTrackpoints: TrackPoint[] = [];
    for (let s = 0; s <= 120; s += 2) {
      phoneTrackpoints.push({
        seq: phoneTrackpoints.length,
        timestampMs: t0 + s * 1000,
        lat: 31.23 + latOffsetForMeters(s * 4),
        lon: 121.47,
        cumDistanceM: s * 4,
        stepIndex: s < 60 ? 0 : 1,
      });
    }

    const phoneActivity: ActivityRecord = {
      id: 'phone_run_1',
      source: 'phone_gps',
      title: 'Threshold Run (Phone GPS)',
      startedAt: new Date(t0).toISOString(),
      endedAt: new Date(t0 + 120000).toISOString(),
      elapsedSec: 120,
      movingSec: 120,
      distanceMeters: 480,
      avgPaceSecPerKm: 250,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
      laps: [
        {
          lapIndex: 0,
          label: 'Warmup',
          stepIndex: 0,
          distanceMeters: 232,
          elapsedSec: 58,
          movingSec: 58,
          avgPaceSecPerKm: 250,
        },
        {
          lapIndex: 1,
          label: 'Threshold',
          stepIndex: 1,
          distanceMeters: 248,
          elapsedSec: 62,
          movingSec: 62,
          avgPaceSecPerKm: 250,
        },
      ],
      trackpoints: phoneTrackpoints,
    };

    // Xiaomi Watch recorded the same 120s run, but watch clock is +22 seconds ahead of phone!
    const clockDriftSec = 22;
    const watchSamples: WatchSensorSample[] = [];
    for (let s = 0; s <= 120; s += 4) {
      watchSamples.push({
        timestampMs: t0 + (s + clockDriftSec) * 1000,
        hrBpm: s < 60 ? 140 : 172,
        cadenceSpm: s < 60 ? 170 : 184,
      });
    }

    const result = mergeWatchSensorsIntoActivity(phoneActivity, watchSamples, {
      maxDriftSec: 5,
      autoDetectOffset: true,
      source: 'health_connect_merge',
    });

    expect(result.detectedOffsetSec).toBe(-22);
    expect(result.matchedHrPoints).toBe(phoneTrackpoints.length);
    expect(result.coverageRatio).toBe(1);
    expect(result.activity.hrSource).toBe('health_connect_merge');
    expect(result.activity.avgHr).toBeGreaterThanOrEqual(154);
    expect(result.activity.avgHr).toBeLessThanOrEqual(158);
    expect(result.activity.maxHr).toBe(172);
    expect(result.activity.avgCadenceSpm).toBeGreaterThanOrEqual(176);
    expect(result.activity.avgCadenceSpm).toBeLessThanOrEqual(178);

    // Verify linear interpolation at s=58 (midpoint between watch s=56 @140bpm and s=60 @172bpm -> 156bpm)
    const tpAt58 = result.activity.trackpoints?.find((tp) => tp.timestampMs === t0 + 58000);
    expect(tpAt58?.hrBpm).toBe(156);

    // Per-lap HR updated cleanly for both Warmup and Threshold steps!
    expect(result.activity.laps[0]?.avgHr).toBeGreaterThanOrEqual(140);
    expect(result.activity.laps[0]?.avgHr).toBeLessThanOrEqual(141);
    expect(result.activity.laps[1]?.avgHr).toBeGreaterThanOrEqual(170);
    expect(result.activity.laps[1]?.maxHr).toBe(172);

    // Also verify a synced watch that merely started 16s late keeps detectedOffsetSec = 0
    const lateStartWatchSamples: WatchSensorSample[] = [];
    for (let s = 16; s <= 120; s += 4) {
      lateStartWatchSamples.push({
        timestampMs: t0 + s * 1000,
        hrBpm: 155,
      });
    }
    const lateStartMerge = mergeWatchSensorsIntoActivity(phoneActivity, lateStartWatchSamples, {
      maxDriftSec: 5,
    });
    expect(lateStartMerge.detectedOffsetSec).toBe(0);
    expect(lateStartMerge.activity.avgHr).toBe(155);

    // Also verify passing a parsed watch ActivityRecord infers hrSource ('fit_merge')
    const watchFitActivity: ActivityRecord = {
      id: 'watch_fit_1',
      source: 'fit_import',
      startedAt: new Date(t0).toISOString(),
      endedAt: new Date(t0 + 120000).toISOString(),
      elapsedSec: 120,
      movingSec: 120,
      distanceMeters: 480,
      avgPaceSecPerKm: 250,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
      laps: [],
      trackpoints: [
        { seq: 0, timestampMs: t0, cumDistanceM: 0, hrBpm: 150, cadenceSpm: 176 },
        { seq: 1, timestampMs: t0 + 60000, cumDistanceM: 240, hrBpm: 162, cadenceSpm: 180 },
        { seq: 2, timestampMs: t0 + 120000, cumDistanceM: 480, hrBpm: 170, cadenceSpm: 182 },
      ],
    };
    const fitMerged = mergeWatchSensorsIntoActivity(phoneActivity, watchFitActivity, {
      maxDriftSec: 65,
    });
    expect(fitMerged.activity.hrSource).toBe('fit_merge');
    expect(fitMerged.activity.avgHr).toBeGreaterThanOrEqual(158);
    expect(fitMerged.activity.maxHr).toBe(170);
  });

  it('auto-matches a watch-only imported run to the right PlannedWorkout by date & distance similarity', () => {
    const watchOnlyRun: ActivityRecord = {
      id: 'xiaomi_watch_run',
      source: 'fit_import',
      startedAt: '2025-05-15T06:45:00.000Z',
      endedAt: '2025-05-15T07:35:00.000Z',
      elapsedSec: 3000,
      movingSec: 2980,
      distanceMeters: 10200,
      avgPaceSecPerKm: 292,
      elevationGainMeters: 45,
      elevationLossMeters: 45,
      laps: [],
    };

    const workouts: PlannedWorkout[] = [
      {
        id: 'w_rest',
        dayOfWeek: 4,
        date: '2025-05-15',
        type: 'rest',
        primary: { title: 'Rest Day', steps: [] },
      },
      {
        id: 'w_done',
        dayOfWeek: 4,
        date: '2025-05-15',
        type: 'easy',
        status: 'completed',
        primary: { title: 'Already Done', estimatedDistanceMeters: 10000, steps: [] },
      },
      {
        id: 'w_target',
        dayOfWeek: 4,
        date: '2025-05-15',
        type: 'tempo',
        status: 'planned',
        primary: { title: '10K Tempo Run', estimatedDistanceMeters: 10000, steps: [] },
      },
      {
        id: 'w_tomorrow',
        dayOfWeek: 5,
        date: '2025-05-16',
        type: 'long',
        status: 'planned',
        primary: { title: '20K Long Run', estimatedDistanceMeters: 20000, steps: [] },
      },
    ];

    const matched = matchActivityToPlannedWorkout(watchOnlyRun, workouts);
    expect(matched).not.toBeNull();
    expect(matched?.workoutId).toBe('w_target');
    expect(matched?.dateDiffDays).toBe(0);
    expect(matched?.score).toBeGreaterThan(0.95);
  });
});

// ============================================================================
// 7. Strava Bulk Export ZIP Archive Importer
// ============================================================================

describe('parseStravaArchiveZip', () => {
  it('imports running activities (.gpx, .tcx.gz, .fit.gz, and CSV-only), skips non-runs, and extracts shoes', () => {
    const gpxText = `<?xml version="1.0"?>
      <gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
        <trk><name>GPX File</name><trkseg>
          <trkpt lat="37.7700" lon="-122.4200"><ele>10</ele><time>2025-05-10T06:00:00Z</time>
            <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>152</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>
          </trkpt>
          <trkpt lat="37.7745" lon="-122.4200"><ele>14</ele><time>2025-05-10T06:02:00Z</time>
            <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>158</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>
          </trkpt>
        </trkseg></trk>
      </gpx>`;

    const tcxText = `<?xml version="1.0"?>
      <TrainingCenterDatabase>
        <Activities><Activity Sport="Running"><Id>2025-05-11T07:00:00Z</Id>
          <Lap StartTime="2025-05-11T07:00:00Z"><Track>
            <Trackpoint><Time>2025-05-11T07:00:00Z</Time><DistanceMeters>0</DistanceMeters><HeartRateBpm><Value>165</Value></HeartRateBpm></Trackpoint>
            <Trackpoint><Time>2025-05-11T07:04:00Z</Time><DistanceMeters>1000</DistanceMeters><HeartRateBpm><Value>175</Value></HeartRateBpm></Trackpoint>
          </Track></Lap>
        </Activity></Activities>
      </TrainingCenterDatabase>`;

    const fitBytes = buildSyntheticFitFile({
      startUnixMs: Date.UTC(2025, 4, 12, 7, 30, 0),
      points: [
        { offsetSec: 0, latDeg: 37.77, lonDeg: -122.42, elevationM: 20, distanceM: 0, hrBpm: 160, halfCadence: 90 },
        { offsetSec: 200, latDeg: 37.778, lonDeg: -122.42, elevationM: 25, distanceM: 800, hrBpm: 176, halfCadence: 92 },
      ],
    });

    const csv = [
      'Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Elapsed Time,Moving Time,Distance,Activity Gear,Filename',
      '101,"May 10, 2025, 6:00:00 AM","Easy Park Run",Run,"Sunny, light breeze",120,120,0.5,"ASICS Novablast 4",activities/101.gpx',
      '102,"May 11, 2025, 7:00:00 AM","1K Track Repeat",Run,"Fast legs",240,240,1.0,"Nike Vaporfly 3",activities/102.tcx.gz',
      '103,"May 12, 2025, 7:30:00 AM","Tempo Check-In",Trail Run,"",200,200,0.8,"Nike Vaporfly 3",activities/103.fit.gz',
      '104,"May 13, 2025, 8:00:00 AM","Morning Cycling",Ride,"Commute",1800,1800,15.0,"Road Bike",',
      '105,"May 14, 2025, 6:30:00 PM","Rainy Treadmill 5K",Virtual Run,"Indoor session",1500,1500,5.0,"ASICS Novablast 4",',
    ].join('\n');

    const zipBytes = zipSync({
      'activities.csv': strToU8(csv),
      'activities/101.gpx': strToU8(gpxText),
      'activities/102.tcx.gz': gzipSync(strToU8(tcxText)),
      'activities/103.fit.gz': gzipSync(fitBytes),
    });

    const imported = parseStravaArchiveZip(zipBytes);
    expect(imported.warnings).toHaveLength(0);
    expect(imported.skippedNonRunCount).toBe(1); // Ride skipped
    expect(imported.activities).toHaveLength(4);

    // Check GPX activity enriched with CSV metadata
    const a101 = imported.activities.find((a) => a.externalId === 'strava:101');
    expect(a101?.title).toBe('Easy Park Run');
    expect(a101?.notes).toBe('Sunny, light breeze');
    expect(a101?.avgHr).toBe(155);
    expect(a101?.source).toBe('strava_archive');

    // Check .tcx.gz activity
    const a102 = imported.activities.find((a) => a.externalId === 'strava:102');
    expect(a102?.distanceMeters).toBe(1000);
    expect(a102?.avgHr).toBe(170);

    // Check .fit.gz activity
    const a103 = imported.activities.find((a) => a.externalId === 'strava:103');
    expect(a103?.distanceMeters).toBe(800);
    expect(a103?.avgCadenceSpm).toBe(182);

    // Check CSV-only treadmill activity
    const a105 = imported.activities.find((a) => a.externalId === 'strava:105');
    expect(a105?.distanceMeters).toBe(5000);
    expect(a105?.avgPaceSecPerKm).toBe(300);

    // Check extracted shoes / gear
    expect(imported.gearNames).toContain('ASICS Novablast 4');
    expect(imported.gearNames).toContain('Nike Vaporfly 3');
    expect(imported.gearNames).not.toContain('Road Bike');
    expect(imported.activityGearMap['strava_102']).toBe('Nike Vaporfly 3');

    // Verify nested export subfolder inside ZIP (e.g. re-zipped folder) works identically
    const nestedZip = zipSync({
      'export_999/activities.csv': strToU8(
        'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Moving Time,Distance,Activity Gear,Filename\n' +
          '201,2025-05-10T06:00:00Z,Nested Park Run,Run,120,120,0.5,Saucony Endorphin Speed 4,activities/201.gpx',
      ),
      'export_999/activities/201.gpx': strToU8(gpxText),
    });
    const nestedImported = parseStravaArchiveZip(nestedZip);
    expect(nestedImported.activities).toHaveLength(1);
    expect(nestedImported.gearNames).toEqual(['Saucony Endorphin Speed 4']);
  });
});

// ============================================================================
// 8. Lossless JSON Backup & Restore
// ============================================================================

describe('createOpenRunnerBackup & parseOpenRunnerBackup', () => {
  it('round-trips backup data losslessly, redacts API keys, and validates integrity checksum', () => {
    const rawBackup = createOpenRunnerBackup(
      {
        profile: {
          id: 'athlete_1',
          displayName: 'Alex Runner',
          unitSystem: 'metric',
          locale: 'en',
          fitnessVdot: 50.2,
          maxHr: 192,
          restingHr: 48,
          allowOsAiDirectWrite: false,
          updatedAt: '2025-05-15T00:00:00.000Z',
        },
        shoes: [
          {
            id: 'shoe_1',
            name: 'ASICS Novablast 4',
            brand: 'ASICS',
            initialDistanceMeters: 0,
            loggedDistanceMeters: 120000,
            maxDistanceMeters: 600000,
            defaultForTypes: ['easy', 'long'],
            isRetired: false,
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
        aiProviders: [
          {
            id: 'prov_1',
            name: 'My OpenAI',
            providerType: 'openai_compat',
            baseUrl: 'https://api.openai.com/v1',
            modelId: 'gpt-4o',
            apiKey: 'sk-secret-do-not-export',
            isDefault: true,
          },
        ],
      },
      { exportedAt: '2025-05-15T12:00:00.000Z', appVersion: '0.1.0' },
    );

    // Ensure API key was redacted before serialization
    expect(rawBackup).not.toContain('sk-secret-do-not-export');

    const parsed = parseOpenRunnerBackup(rawBackup);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.warnings).toHaveLength(0);
      expect(parsed.bundle.format).toBe(OPENRUNNER_BACKUP_FORMAT);
      expect(parsed.bundle.schemaVersion).toBe(OPENRUNNER_BACKUP_SCHEMA_VERSION);
      expect(parsed.bundle.data.profile?.displayName).toBe('Alex Runner');
      expect(parsed.bundle.data.shoes).toHaveLength(1);
      expect(parsed.bundle.counts.shoes).toBe(1);
    }

    // Tampered payload triggers checksum warning (or hard error with strictChecksum: true)
    const tampered = rawBackup.replace('Alex Runner', 'Tampered Name');
    const softRes = parseOpenRunnerBackup(tampered);
    expect(softRes.ok).toBe(true);
    if (softRes.ok) {
      expect(softRes.warnings.some((w) => /checksum mismatch/i.test(w))).toBe(true);
    }
    const strictRes = parseOpenRunnerBackup(tampered, { strictChecksum: true });
    expect(strictRes.ok).toBe(false);

    // Unsupported major schema version rejected
    const v2Json = rawBackup.replace('"schemaVersion": "1.0.0"', '"schemaVersion": "2.0.0"');
    const v2Res = parseOpenRunnerBackup(v2Json);
    expect(v2Res.ok).toBe(false);
  });

  it('parses indoor/treadmill summary-only TCX files without Trackpoints (flat HeartRateBpm & Steps)', () => {
    const treadmillTcx = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<TrainingCenterDatabase creator="Watch Export" version="1.0" xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities>
    <Activity Sport="">
      <Id>2026-12-27T11:03:58.000Z</Id>
      <Calories>828</Calories>
      <Lap>
        <TotalTimeSeconds>4930</TotalTimeSeconds>
        <DistanceMeters>12990</DistanceMeters>
        <Calories>720</Calories>
        <HeartRateBpm>140</HeartRateBpm>
        <Steps>14491</Steps>
      </Lap>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`;

    const act = parseTcxActivity(treadmillTcx, { title: '20261227Treadmill' });
    expect(act.title).toBe('20261227Treadmill');
    expect(act.source).toBe('tcx_import');
    expect(act.startedAt).toBe('2026-12-27T11:03:58.000Z');
    expect(act.endedAt).toBe('2026-12-27T12:26:08.000Z');
    expect(act.elapsedSec).toBe(4930);
    expect(act.movingSec).toBe(4930);
    expect(act.distanceMeters).toBe(12990);
    expect(act.avgPaceSecPerKm).toBe(380); // 6:20/km
    expect(act.avgHr).toBe(140);
    expect(act.avgCadenceSpm).toBe(176); // 14491 / (4930 / 60) = 176.36
    expect(act.trackpoints).toHaveLength(0);
    expect(act.laps).toHaveLength(1);
    expect(act.laps[0]?.distanceMeters).toBe(12990);
    expect(act.laps[0]?.avgHr).toBe(140);
    expect(act.laps[0]?.avgCadenceSpm).toBe(176);

    // Also verifies merging summary-only watch HR/cadence into an existing phone activity
    const phoneOnly: ActivityRecord = {
      id: 'phone_1',
      source: 'phone_gps',
      startedAt: '2026-12-27T11:04:00.000Z',
      endedAt: '2026-12-27T12:26:10.000Z',
      elapsedSec: 4930,
      movingSec: 4930,
      distanceMeters: 12990,
      avgPaceSecPerKm: 380,
      elevationGainMeters: 0,
      elevationLossMeters: 0,
      laps: [],
      trackpoints: [],
    };
    const merged = mergeWatchSensorsIntoActivity(phoneOnly, act, { source: 'tcx_merge' });
    expect(merged.activity.avgHr).toBe(140);
    expect(merged.activity.avgCadenceSpm).toBe(176);
    expect(merged.activity.hrSource).toBe('tcx_merge');
    expect(merged.matchedHrPoints).toBe(1);
  });

  it('prefers watch-calibrated lap/extension distance, climb, flat HR, and steps in outdoor TCX & GPX', () => {
    const outdoorTcx = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<TrainingCenterDatabase creator="Watch Export" version="1.0" xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities><Activity Sport=""><Id>2026-12-22T21:05:10.000Z</Id>
    <Lap><TotalTimeSeconds>2357</TotalTimeSeconds><DistanceMeters>6003</DistanceMeters>
      <CumulativeClimb>17.84</CumulativeClimb><CumulativeDecrease>15.39</CumulativeDecrease>
      <HeartRateBpm>150</HeartRateBpm><Steps>6644</Steps>
      <Track>
        <Trackpoint><Time>2026-12-22T21:05:10.000Z</Time><Position><LatitudeDegrees>3.02915</LatitudeDegrees><LongitudeDegrees>101.62191</LongitudeDegrees><AltitudeMeters>57.6</AltitudeMeters></Position></Trackpoint>
        <Trackpoint><Time>2026-12-22T21:44:45.000Z</Time><Position><LatitudeDegrees>3.02932</LatitudeDegrees><LongitudeDegrees>101.62181</LongitudeDegrees><AltitudeMeters>58.3</AltitudeMeters></Position></Trackpoint>
      </Track>
    </Lap>
  </Activity></Activities>
</TrainingCenterDatabase>`;

    const tcxAct = parseTcxActivity(outdoorTcx);
    expect(tcxAct.distanceMeters).toBe(6003);
    expect(tcxAct.movingSec).toBe(2357);
    expect(tcxAct.avgPaceSecPerKm).toBe(393); // 6:33/km
    expect(tcxAct.avgHr).toBe(150);
    expect(tcxAct.avgCadenceSpm).toBe(169);
    expect(tcxAct.elevationGainMeters).toBe(17.8);
    expect(tcxAct.elevationLossMeters).toBe(15.4);

    const outdoorGpx = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<gpx version="1.0" xmlns="http://www.topografix.com/GPX/1/1">
  <name>20261222Outdoor running</name>
  <trk><extensions><totalDistance>6003</totalDistance><cumulativeClimb>17.83559</cumulativeClimb><cumulativeDecrease>15.385929</cumulativeDecrease></extensions>
    <trkseg>
      <trkpt lat="3.02915" lon="101.62191"><ele>57.6</ele><time>2026-12-22T21:05:10.000Z</time></trkpt>
      <trkpt lat="3.02932" lon="101.62181"><ele>58.3</ele><time>2026-12-22T21:44:45.000Z</time></trkpt>
    </trkseg>
  </trk>
</gpx>`;

    const gpxAct = parseGpxActivity(outdoorGpx);
    expect(gpxAct.distanceMeters).toBe(6003);
    expect(gpxAct.elevationGainMeters).toBe(17.8);
    expect(gpxAct.elevationLossMeters).toBe(15.4);
  });
});

describe('batchImport: consolidateCompanionActivities & isDuplicateActivity', () => {
  it('auto-merges same-run .gpx + .tcx companion pair and keeps separate-day runs distinct', () => {
    const gpxRun: ActivityRecord = {
      id: 'gpx_run_1',
      source: 'gpx_import',
      title: '20261222 Outdoor Run',
      startedAt: '2026-12-22T21:05:10.000Z',
      endedAt: '2026-12-22T21:44:27.000Z',
      elapsedSec: 2357,
      movingSec: 2357,
      distanceMeters: 5820,
      avgPaceSecPerKm: 405,
      elevationGainMeters: 12,
      elevationLossMeters: 10,
      laps: [],
      trackpoints: [
        { seq: 0, timestampMs: Date.parse('2026-12-22T21:05:10.000Z'), lat: 3.02915, lon: 101.62191, elevationM: 57.6, cumDistanceM: 0 },
        { seq: 1, timestampMs: Date.parse('2026-12-22T21:44:27.000Z'), lat: 3.03515, lon: 101.62591, elevationM: 58.3, cumDistanceM: 5820 },
      ],
    };

    const tcxCompanion: ActivityRecord = {
      id: 'tcx_run_1',
      source: 'tcx_import',
      title: '20261222 Outdoor Run Watch',
      startedAt: '2026-12-22T21:05:20.000Z', // 10s offset
      endedAt: '2026-12-22T21:44:37.000Z',
      elapsedSec: 2357,
      movingSec: 2357,
      distanceMeters: 6000, // calibrated watch distance (+3.1% over GPX)
      avgPaceSecPerKm: 393,
      avgHr: 148,
      maxHr: 168,
      avgCadenceSpm: 172,
      elevationGainMeters: 18,
      elevationLossMeters: 15,
      laps: [
        { lapIndex: 0, label: 'Lap 1', distanceMeters: 6000, elapsedSec: 2357, movingSec: 2357, avgPaceSecPerKm: 393, avgHr: 148, avgCadenceSpm: 172 },
      ],
      trackpoints: [],
    };

    const otherDayRun: ActivityRecord = {
      id: 'gpx_run_2',
      source: 'gpx_import',
      title: '20261225 Easy Run',
      startedAt: '2026-12-25T07:00:00.000Z',
      endedAt: '2026-12-25T07:45:00.000Z',
      elapsedSec: 2700,
      movingSec: 2700,
      distanceMeters: 7200,
      avgPaceSecPerKm: 375,
      elevationGainMeters: 30,
      elevationLossMeters: 28,
      laps: [],
      trackpoints: [
        { seq: 0, timestampMs: Date.parse('2026-12-25T07:00:00.000Z'), lat: 3.02915, lon: 101.62191, elevationM: 57.6, cumDistanceM: 0 },
      ],
    };

    const result = consolidateCompanionActivities([tcxCompanion, gpxRun, otherDayRun]);
    expect(result.mergedCompanionCount).toBe(1);
    expect(result.activities).toHaveLength(2);

    const fused = result.activities[0]!;
    expect(fused.trackpoints).toHaveLength(2);
    expect(fused.distanceMeters).toBe(6000);
    expect(fused.avgPaceSecPerKm).toBe(393);
    expect(fused.avgHr).toBe(148);
    expect(fused.maxHr).toBe(168);
    expect(fused.avgCadenceSpm).toBe(172);
    expect(fused.laps).toHaveLength(1);
    expect(result.activities[1]?.id).toBe('gpx_run_2');
  });

  it('detects duplicate re-uploaded runs within +/-2 min and +/-8% distance', () => {
    const existing: ActivityRecord[] = [
      {
        id: 'existing_1',
        source: 'tcx_import',
        startedAt: '2026-12-29T07:00:00.000Z',
        endedAt: '2026-12-29T07:45:12.000Z',
        elapsedSec: 2712,
        movingSec: 2712,
        distanceMeters: 7351,
        avgPaceSecPerKm: 369,
        elevationGainMeters: 42,
        elevationLossMeters: 40,
        laps: [],
      },
    ];

    // Re-upload shifted by 90s and +2% distance -> duplicate
    expect(
      isDuplicateActivity(
        {
          ...existing[0]!,
          id: 'dup_1',
          startedAt: '2026-12-29T07:01:30.000Z',
          distanceMeters: 7500,
        },
        existing,
      ),
    ).toBe(true);

    // Distinct run on same morning 30 min later -> not duplicate
    expect(
      isDuplicateActivity(
        {
          ...existing[0]!,
          id: 'distinct_1',
          startedAt: '2026-12-29T07:30:00.000Z',
          distanceMeters: 7351,
        },
        existing,
      ),
    ).toBe(false);

    // Same start time but completely different distance (e.g. 1km cooldown vs 7.3km main) -> not duplicate
    expect(
      isDuplicateActivity(
        {
          ...existing[0]!,
          id: 'distinct_2',
          startedAt: '2026-12-29T07:00:30.000Z',
          distanceMeters: 1200,
        },
        existing,
      ),
    ).toBe(false);
  });

  it('sequentially enriches existing GPX run when companion FIT/TCX is uploaded later', () => {
    const existingGpx: ActivityRecord = {
      id: 'act-saved-gpx',
      plannedWorkoutId: 'wo-tue-1',
      shoeId: 'shoe-main',
      rpe: 7,
      notes: 'Felt good',
      source: 'gpx_import',
      title: 'Evening Park Run',
      startedAt: '2026-12-22T10:00:00.000Z',
      endedAt: '2026-12-22T10:39:18.000Z',
      elapsedSec: 2358,
      movingSec: 2358,
      distanceMeters: 5820,
      avgPaceSecPerKm: 405,
      elevationGainMeters: 18,
      elevationLossMeters: 16,
      laps: [],
      trackpoints: [
        { seq: 0, timestampMs: Date.parse('2026-12-22T10:00:00.000Z'), lat: 3.02915, lon: 101.62191, elevationM: 57.6, cumDistanceM: 0 },
        { seq: 1, timestampMs: Date.parse('2026-12-22T10:05:00.000Z'), lat: 3.03015, lon: 101.62291, elevationM: 60.0, cumDistanceM: 750 },
      ],
    };

    const incomingFit: ActivityRecord = {
      id: 'act-new-fit',
      source: 'fit_import',
      title: 'FIT Run 2026-12-22',
      startedAt: '2026-12-22T10:00:20.000Z',
      endedAt: '2026-12-22T10:39:38.000Z',
      elapsedSec: 2358,
      movingSec: 2358,
      distanceMeters: 6000,
      avgPaceSecPerKm: 393,
      avgHr: 152,
      maxHr: 171,
      avgCadenceSpm: 174,
      elevationGainMeters: 20,
      elevationLossMeters: 18,
      laps: [
        { lapIndex: 0, label: 'Lap 1', distanceMeters: 1000, elapsedSec: 393, movingSec: 393, avgPaceSecPerKm: 393 },
      ],
      trackpoints: [
        { seq: 0, timestampMs: Date.parse('2026-12-22T10:00:00.000Z'), cumDistanceM: 0, hrBpm: 145, cadenceSpm: 170 },
        { seq: 1, timestampMs: Date.parse('2026-12-22T10:05:00.000Z'), cumDistanceM: 750, hrBpm: 158, cadenceSpm: 178 },
      ],
    };

    const match = findMatchingExistingActivity(incomingFit, [existingGpx]);
    expect(match?.id).toBe('act-saved-gpx');

    const { merged, changed } = mergeIntoExistingActivity(match!, incomingFit);
    expect(changed).toBe(true);
    expect(merged.id).toBe('act-saved-gpx');
    expect(merged.plannedWorkoutId).toBe('wo-tue-1');
    expect(merged.shoeId).toBe('shoe-main');
    expect(merged.rpe).toBe(7);
    expect(merged.notes).toBe('Felt good');
    expect(merged.title).toBe('Evening Park Run');
    expect(merged.distanceMeters).toBe(6000);
    expect(merged.avgHr).toBe(152);
    expect(merged.maxHr).toBe(171);
    expect(merged.avgCadenceSpm).toBe(174);
    expect(merged.laps).toHaveLength(1);
    expect(merged.trackpoints?.some((tp) => tp.lat !== undefined)).toBe(true);
    expect(merged.trackpoints?.some((tp) => tp.hrBpm !== undefined)).toBe(true);

    // Re-uploading the exact same FIT again yields changed: false
    const second = mergeIntoExistingActivity(merged, incomingFit);
    expect(second.changed).toBe(false);
  });

  it('reconciles noisy 1Hz TCX Haversine zig-zag drift to watch-calibrated <Lap><DistanceMeters> (fixing 10.64km vs 13.6km / GAP 5:09)', () => {
    // 4240s @ 1Hz with alternating lateral GPS jitter: raw Haversine sum ~13,600m vs calibrated 10,641m
    const startMs = Date.UTC(2026, 11, 20, 17, 14, 32);
    const totalSec = 4240;
    const baseLat = 3.033;
    const baseLon = 101.624;
    // Step ~2.51m north per second + alternating ±0.000018 deg (~±2m) east-west jitter (~3.21m/s raw -> ~13.6km!)
    const tpXml: string[] = [];
    for (let s = 0; s <= totalSec; s += 1) {
      const lat = baseLat + (s * 2.51) / 111_195;
      const lon = baseLon + (s % 2 === 0 ? 0.000018 : -0.000018);
      const ele = 30 + 3 * Math.sin(s / 180);
      tpXml.push(
        `<Trackpoint><Time>${new Date(startMs + s * 1000).toISOString()}</Time><Position><LatitudeDegrees>${lat.toFixed(7)}</LatitudeDegrees><LongitudeDegrees>${lon.toFixed(7)}</LongitudeDegrees></Position><AltitudeMeters>${ele.toFixed(1)}</AltitudeMeters></Trackpoint>`,
      );
    }

    const tcxXml = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase>
  <Activities>
    <Activity Sport="Running">
      <Id>${new Date(startMs).toISOString()}</Id>
      <Lap StartTime="${new Date(startMs).toISOString()}">
        <TotalTimeSeconds>${totalSec}</TotalTimeSeconds>
        <DistanceMeters>10641</DistanceMeters>
        <AverageHeartRateBpm><Value>155</Value></AverageHeartRateBpm>
        <Track>${tpXml.join('')}</Track>
      </Lap>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`;

    const parsed = parseTcxActivity(tcxXml);
    expect(parsed.distanceMeters).toBe(10641);
    expect(parsed.trackpoints?.at(-1)?.cumDistanceM).toBe(10641);
    expect(parsed.laps).toHaveLength(11); // 10 full km + 0.64km final lap, NOT 14!
    expect(parsed.avgPaceSecPerKm).toBe(398);
    expect(parsed.avgGapSecPerKm).toBeDefined();
    expect(Math.abs(parsed.avgGapSecPerKm! - parsed.avgPaceSecPerKm)).toBeLessThanOrEqual(15);
    expect(parsed.avgHr).toBe(155);
  });

  it('reconciles GPX <totalDistance> with noisy 1Hz trackpoints so splits and GAP match calibrated distance', () => {
    const startMs = Date.UTC(2026, 11, 20, 17, 14, 32);
    const totalSec = 4240;
    const baseLat = 3.033;
    const baseLon = 101.624;
    const pts: string[] = [];
    for (let s = 0; s <= totalSec; s += 1) {
      const lat = baseLat + (s * 2.51) / 111_195;
      const lon = baseLon + (s % 2 === 0 ? 0.000009 : -0.000009); // ±1m => 2m swing => ~3.21 m/s (~13.6 km)
      const ele = 30 + 3 * Math.sin(s / 180);
      pts.push(
        `<trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"><ele>${ele.toFixed(1)}</ele><time>${new Date(startMs + s * 1000).toISOString()}</time></trkpt>`,
      );
    }

    const gpxXml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="openRunner" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><time>${new Date(startMs).toISOString()}</time></metadata>
  <trk>
    <name>Calibrated GPX 10.64km</name>
    <extensions><totalDistance>10641</totalDistance></extensions>
    <trkseg>${pts.join('')}</trkseg>
  </trk>
</gpx>`;

    const parsed = parseGpxActivity(gpxXml);
    expect(parsed.distanceMeters).toBe(10641);
    expect(parsed.trackpoints?.at(-1)?.cumDistanceM).toBe(10641);
    expect(parsed.laps).toHaveLength(11);
    expect(parsed.avgPaceSecPerKm).toBe(398);
    expect(parsed.avgGapSecPerKm).toBeDefined();
    expect(parsed.avgGapSecPerKm!).toBeGreaterThanOrEqual(380);
    expect(parsed.avgGapSecPerKm!).toBeLessThanOrEqual(415);
  });

  it('reconciles jitter-inflated GPX trackpoints when paired with an accurate watch TCX (consolidate + mergeIntoExisting)', () => {
    const startMs = Date.UTC(2026, 11, 20, 17, 14, 32);
    const totalSec = 4240;
    const baseLat = 3.033;
    const baseLon = 101.624;
    const pts: string[] = [];
    for (let s = 0; s <= totalSec; s += 1) {
      const lat = baseLat + (s * 2.51) / 111_195;
      const lon = baseLon + (s % 2 === 0 ? 0.000009 : -0.000009); // ±1m => 2m swing => ~3.21 m/s (~13.6 km)
      const ele = 30 + 3 * Math.sin(s / 180);
      pts.push(
        `<trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"><ele>${ele.toFixed(1)}</ele><time>${new Date(startMs + s * 1000).toISOString()}</time></trkpt>`,
      );
    }

    const jitteredGpx = parseGpxActivity(`<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>Jittered GPX</name><trkseg>${pts.join('')}</trkseg></trk>
</gpx>`);
    expect(jitteredGpx.distanceMeters).toBeGreaterThan(13000);
    expect(jitteredGpx.laps.length).toBeGreaterThanOrEqual(13);

    const watchTcx: ActivityRecord = {
      id: 'tcx-watch-10641',
      source: 'tcx_import',
      title: 'Watch TCX 10.64km',
      startedAt: new Date(startMs).toISOString(),
      endedAt: new Date(startMs + totalSec * 1000).toISOString(),
      elapsedSec: totalSec,
      movingSec: totalSec,
      distanceMeters: 10641,
      avgPaceSecPerKm: 398,
      avgHr: 155,
      maxHr: 171,
      elevationGainMeters: 42,
      elevationLossMeters: 40,
      laps: [
        { lapIndex: 0, label: 'Lap 1', distanceMeters: 10641, elapsedSec: totalSec, movingSec: totalSec, avgPaceSecPerKm: 398, avgHr: 155 },
      ],
    };

    const consolidated = consolidateCompanionActivities([jitteredGpx, watchTcx]);
    expect(consolidated.mergedCompanionCount).toBe(1);
    expect(consolidated.activities).toHaveLength(1);
    const fused = consolidated.activities[0]!;
    expect(fused.distanceMeters).toBe(10641);
    expect(fused.trackpoints?.at(-1)?.cumDistanceM).toBe(10641);
    expect(fused.laps).toHaveLength(11);
    expect(fused.avgGapSecPerKm).toBeDefined();
    expect(Math.abs(fused.avgGapSecPerKm! - 398)).toBeLessThanOrEqual(15);
    expect(fused.avgHr).toBe(155);

    const mergedExisting = mergeIntoExistingActivity(jitteredGpx, watchTcx);
    expect(mergedExisting.changed).toBe(true);
    expect(mergedExisting.merged.distanceMeters).toBe(10641);
    expect(mergedExisting.merged.trackpoints?.at(-1)?.cumDistanceM).toBe(10641);
    expect(mergedExisting.merged.laps).toHaveLength(11);
    expect(Math.abs(mergedExisting.merged.avgGapSecPerKm! - 398)).toBeLessThanOrEqual(15);
  });
});
