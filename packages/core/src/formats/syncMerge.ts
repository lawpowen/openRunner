import type {
  ActivityRecord,
  AiProposal,
  AiProviderConfig,
  AthleteProfile,
  CoachMemory,
  CoachMemoryEntry,
  DailyFitnessMetric,
  DistanceCategory,
  OpenRunnerPlanV1,
  PersonalRecord,
  PlannedWorkout,
  ShoeRecord,
  TrackPoint,
} from '../types';
import { reconcileShoesWithActivities } from '../stats/shoeMileage';
import { reconcileTrackpointsToDistance } from './gpx';
import { isDuplicateActivity, mergeIntoExistingActivity } from './batchImport';

export interface SyncableStoredPlan {
  id: string;
  status: 'draft' | 'active' | 'completed' | 'archived';
  plan: OpenRunnerPlanV1;
  rawSourceJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface SyncableAppState {
  profile: AthleteProfile;
  plans: SyncableStoredPlan[];
  activities: ActivityRecord[];
  prs: PersonalRecord[];
  shoes: ShoeRecord[];
  dailyFitness: DailyFitnessMetric[];
  aiProviders: AiProviderConfig[];
  proposals: AiProposal[];
}

export interface SyncEntityCounts {
  plans: number;
  activities: number;
  prs: number;
  shoes: number;
  total: number;
}

export interface SyncMergeStats {
  addedActivities: number;
  mergedActivities: number;
  addedPlans: number;
  addedPrs: number;
  addedShoes: number;
  resolvedConflicts: number;
}

export interface SyncMergeResult {
  merged: SyncableAppState;
  stats: SyncMergeStats;
}

const SENSITIVE_HEADER_PATTERN = /authorization|api[-_]?key|x-api-key|token|secret|cookie/i;

// FIPS 180-4 SHA-256 initial hash values & round constants
const SHA256_H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Encode(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Pure TypeScript FIPS 180-4 SHA-256 over UTF-8 bytes.
 * Zero Node/WebCrypto dependencies — identical output on Node, Web, and Hermes.
 */
export function sha256Hex(input: string): string {
  const msg = utf8Encode(input);
  const bitLen = msg.length * 8;
  const paddedLen = Math.ceil((msg.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(msg);
  padded[msg.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = SHA256_H0[0]!;
  let h1 = SHA256_H0[1]!;
  let h2 = SHA256_H0[2]!;
  let h3 = SHA256_H0[3]!;
  let h4 = SHA256_H0[4]!;
  let h5 = SHA256_H0[5]!;
  let h6 = SHA256_H0[6]!;
  let h7 = SHA256_H0[7]!;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => x.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Strips API keys and sensitive custom HTTP headers before backups or cloud sync.
 */
export function sanitizeAiProvidersForSync(
  providers: ReadonlyArray<AiProviderConfig>,
): AiProviderConfig[] {
  return providers.map((provider) => {
    let cleanHeaders: Record<string, string> | undefined;
    if (provider.customHeaders) {
      const entries = Object.entries(provider.customHeaders).filter(
        ([key]) => !SENSITIVE_HEADER_PATTERN.test(key),
      );
      cleanHeaders = entries.length > 0 ? Object.fromEntries(entries) : undefined;
    }
    return {
      ...provider,
      apiKey: undefined,
      customHeaders: cleanHeaders,
    };
  });
}

/**
 * Counts core user entities safely across both app snapshots (`prs`) and backup bundles (`personalRecords`).
 */
export function countSnapshotEntities(raw: unknown): SyncEntityCounts {
  if (!raw || typeof raw !== 'object') {
    return { plans: 0, activities: 0, prs: 0, shoes: 0, total: 0 };
  }
  const obj = raw as Record<string, unknown>;
  const data = (obj.data && typeof obj.data === 'object' ? obj.data : obj) as Record<
    string,
    unknown
  >;

  const plans =
    (Array.isArray(data.plans) ? data.plans.length : 0) +
    (Array.isArray(data.planRecords) ? data.planRecords.length : 0);
  const activities = Array.isArray(data.activities) ? data.activities.length : 0;
  const prs =
    (Array.isArray(data.prs) ? data.prs.length : 0) +
    (Array.isArray(data.personalRecords) ? data.personalRecords.length : 0);
  const shoes = Array.isArray(data.shoes) ? data.shoes.length : 0;

  return {
    plans,
    activities,
    prs,
    shoes,
    total: plans + activities + prs + shoes,
  };
}

const DEFAULT_DISPLAY_NAMES = new Set(['runner', '跑者', 'alex chen', '']);

/**
 * Returns true when a snapshot or backup bundle contains meaningful non-default
 * local user state that must NOT be silently overwritten without merging or rollback.
 * Covers core entities (plans/activities/prs/shoes) as well as AI providers, proposals,
 * coach memory, and customized profile attributes.
 */
export function hasMeaningfulLocalUserState(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  if (countSnapshotEntities(raw).total > 0) {
    return true;
  }
  const obj = raw as Record<string, unknown>;
  const data = (obj.data && typeof obj.data === 'object' ? obj.data : obj) as Record<
    string,
    unknown
  >;

  if (Array.isArray(data.aiProviders) && data.aiProviders.length > 0) {
    return true;
  }
  if (Array.isArray(data.proposals) && data.proposals.length > 0) {
    return true;
  }

  const profile = data.profile;
  if (profile && typeof profile === 'object') {
    const p = profile as Record<string, unknown>;
    const mem = p.coachMemory;
    if (mem && typeof mem === 'object') {
      const m = mem as Record<string, unknown>;
      if (Array.isArray(m.entries) && m.entries.length > 0) {
        return true;
      }
      if (typeof m.runnerSummary === 'string' && m.runnerSummary.trim().length > 0) {
        return true;
      }
    }
    const displayName =
      typeof p.displayName === 'string' ? p.displayName.trim().toLowerCase() : '';
    if (displayName && !DEFAULT_DISPLAY_NAMES.has(displayName)) {
      return true;
    }
    if (
      typeof p.fitnessVdot === 'number' &&
      Number.isFinite(p.fitnessVdot) &&
      Math.abs(p.fitnessVdot - 45) > 1e-6
    ) {
      return true;
    }
    if (
      p.thresholdPaceSecPerKm !== undefined ||
      p.maxHr !== undefined ||
      p.restingHr !== undefined ||
      p.gender !== undefined ||
      p.birthYear !== undefined ||
      p.heightCm !== undefined ||
      p.weightKg !== undefined ||
      (typeof p.bio === 'string' && p.bio.trim().length > 0) ||
      p.allowOsAiDirectWrite === true
    ) {
      return true;
    }
  }

  return false;
}

function parseTimestampMs(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function mergeCoachMemory(
  local?: CoachMemory,
  remote?: CoachMemory,
): CoachMemory | undefined {
  if (!local && !remote) return undefined;
  if (!local) return remote;
  if (!remote) return local;

  const byId = new Map<string, CoachMemoryEntry>();
  const semanticToId = new Map<string, string>();

  const makeKey = (entry: CoachMemoryEntry) =>
    `${entry.category}|${entry.content.trim().toLowerCase().replace(/\s+/g, ' ')}`;

  const ingest = (entry: CoachMemoryEntry) => {
    const key = makeKey(entry);
    const existingId = byId.has(entry.id) ? entry.id : semanticToId.get(key);
    if (!existingId) {
      byId.set(entry.id, entry);
      semanticToId.set(key, entry.id);
      return;
    }
    const existing = byId.get(existingId)!;
    const prevMs = parseTimestampMs(existing.updatedAt);
    const nextMs = parseTimestampMs(entry.updatedAt);
    if (nextMs >= prevMs) {
      byId.delete(existingId);
      byId.set(entry.id, entry);
      semanticToId.set(key, entry.id);
    }
  };

  for (const e of local.entries ?? []) ingest(e);
  for (const e of remote.entries ?? []) ingest(e);

  const localMs = parseTimestampMs(local.updatedAt);
  const remoteMs = parseTimestampMs(remote.updatedAt);
  const primary = remoteMs > localMs ? remote : local;
  const secondary = remoteMs > localMs ? local : remote;

  const localOrgMs = parseTimestampMs(local.lastOrganizedAt);
  const remoteOrgMs = parseTimestampMs(remote.lastOrganizedAt);
  const lastOrganizedAt =
    remoteOrgMs > localOrgMs ? remote.lastOrganizedAt : local.lastOrganizedAt;

  const mergedEntries = Array.from(byId.values()).sort(
    (a, b) => parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt),
  );

  return {
    entries: mergedEntries,
    runnerSummary: primary.runnerSummary ?? secondary.runnerSummary,
    lastOrganizedAt,
    updatedAt: new Date(Math.max(localMs, remoteMs, Date.now())).toISOString(),
  };
}

function mergeProfiles(local: AthleteProfile, remote: AthleteProfile): AthleteProfile {
  const localMs = parseTimestampMs(local.updatedAt);
  const remoteMs = parseTimestampMs(remote.updatedAt);
  const primary = remoteMs > localMs ? remote : local;
  const secondary = remoteMs > localMs ? local : remote;

  return {
    ...primary,
    thresholdPaceSecPerKm: primary.thresholdPaceSecPerKm ?? secondary.thresholdPaceSecPerKm,
    maxHr: primary.maxHr ?? secondary.maxHr,
    restingHr: primary.restingHr ?? secondary.restingHr,
    gender: primary.gender ?? secondary.gender,
    birthYear: primary.birthYear ?? secondary.birthYear,
    heightCm: primary.heightCm ?? secondary.heightCm,
    weightKg: primary.weightKg ?? secondary.weightKg,
    bio: primary.bio ?? secondary.bio,
    coachMemory: mergeCoachMemory(local.coachMemory, remote.coachMemory),
    updatedAt:
      remoteMs > localMs
        ? remote.updatedAt
        : local.updatedAt || new Date().toISOString(),
  };
}

function mergeWorkoutsPreservingCompletion(
  baseWorkout: PlannedWorkout,
  otherWorkout: PlannedWorkout,
): { workout: PlannedWorkout; conflicted: boolean } {
  const baseDone = baseWorkout.status === 'completed' || Boolean(baseWorkout.linkedActivityId);
  const otherDone = otherWorkout.status === 'completed' || Boolean(otherWorkout.linkedActivityId);

  if (!baseDone && otherDone) {
    return {
      workout: {
        ...baseWorkout,
        status: otherWorkout.status ?? 'completed',
        linkedActivityId: otherWorkout.linkedActivityId ?? baseWorkout.linkedActivityId,
        activeVariant: otherWorkout.activeVariant ?? baseWorkout.activeVariant,
      },
      conflicted: true,
    };
  }

  if (baseDone && !baseWorkout.linkedActivityId && otherWorkout.linkedActivityId) {
    return {
      workout: {
        ...baseWorkout,
        linkedActivityId: otherWorkout.linkedActivityId,
      },
      conflicted: true,
    };
  }

  return { workout: baseWorkout, conflicted: false };
}

function mergePlans(
  localPlans: ReadonlyArray<SyncableStoredPlan>,
  remotePlans: ReadonlyArray<SyncableStoredPlan>,
): { plans: SyncableStoredPlan[]; addedPlans: number; resolvedConflicts: number } {
  const byId = new Map<string, SyncableStoredPlan>();
  for (const lp of localPlans) {
    byId.set(lp.id, lp);
  }

  let addedPlans = 0;
  let resolvedConflicts = 0;

  for (const rp of remotePlans) {
    const lp = byId.get(rp.id);
    if (!lp) {
      byId.set(rp.id, rp);
      addedPlans += 1;
      continue;
    }

    const localMs = parseTimestampMs(lp.updatedAt);
    const remoteMs = parseTimestampMs(rp.updatedAt);
    const base = remoteMs > localMs ? rp : lp;
    const other = remoteMs > localMs ? lp : rp;

    const otherWorkoutsById = new Map<string, PlannedWorkout>();
    for (const week of other.plan.weeks) {
      for (const wo of week.workouts) {
        otherWorkoutsById.set(wo.id, wo);
      }
    }

    let planModified = false;
    const mergedWeeks = base.plan.weeks.map((week) => ({
      ...week,
      workouts: week.workouts.map((wo) => {
        const otherWo = otherWorkoutsById.get(wo.id);
        if (!otherWo) return wo;
        const result = mergeWorkoutsPreservingCompletion(wo, otherWo);
        if (result.conflicted) {
          planModified = true;
          resolvedConflicts += 1;
        }
        return result.workout;
      }),
    }));

    if (planModified) {
      const mergedPlan: OpenRunnerPlanV1 = { ...base.plan, weeks: mergedWeeks };
      byId.set(rp.id, {
        ...base,
        plan: mergedPlan,
        rawSourceJson: JSON.stringify(mergedPlan, null, 2),
        updatedAt: new Date(Math.max(localMs, remoteMs, Date.now())).toISOString(),
      });
    } else {
      byId.set(rp.id, base);
    }
  }

  const plans = Array.from(byId.values()).sort(
    (a, b) => parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt),
  );
  return { plans, addedPlans, resolvedConflicts };
}

/**
 * Per-field-group edit clocks for same-id activity conflicts. Without a common
 * ancestor, whole-record `updatedAt` cannot tell an orthogonal edit (Device A
 * changes the shoe, Device B merges watch HR) from a stale replica, so each
 * edit path stamps the group it touched. A group's value is taken from the side
 * with the strictly newer stamp; when neither side carries a stamp, the
 * whole-record newest-wins semantics apply unchanged (incl. explicit clears).
 */
export type ActivityFieldGroup = 'meta' | 'hr';
export type ActivityFieldClocks = Partial<Record<ActivityFieldGroup, string>>;
export type ActivityWithFieldClocks = ActivityRecord & { fieldUpdatedAt?: ActivityFieldClocks };

/** Gear / journal fields (group `meta`). */
const META_FIELDS = ['shoeId', 'rpe', 'notes'] as const;
/**
 * HR fields whose change counts as an HR edit (group `hr`, which also carries
 * derived `computedTrimp` and per-point `hrBpm`; trimp alone is recomputed on calibration).
 */
const HR_STAMP_FIELDS = ['avgHr', 'maxHr', 'hrSource'] as const;

export function readActivityFieldClocks(act: ActivityRecord): ActivityFieldClocks | undefined {
  const raw = (act as ActivityWithFieldClocks).fieldUpdatedAt;
  if (!raw || typeof raw !== 'object') return undefined;
  const out: ActivityFieldClocks = {};
  if (typeof raw.meta === 'string' && parseTimestampMs(raw.meta) > 0) out.meta = raw.meta;
  if (typeof raw.hr === 'string' && parseTimestampMs(raw.hr) > 0) out.hr = raw.hr;
  return out.meta || out.hr ? out : undefined;
}

function didPointHrChange(
  previous: TrackPoint[] | undefined,
  next: TrackPoint[] | undefined,
): boolean {
  const prevHr = new Map<number, number>();
  if (previous) {
    for (const p of previous) {
      if (typeof p.hrBpm === 'number' && p.hrBpm > 0) {
        prevHr.set(p.timestampMs, p.hrBpm);
      }
    }
  }
  let nextCount = 0;
  if (next) {
    for (const p of next) {
      if (typeof p.hrBpm === 'number' && p.hrBpm > 0) {
        nextCount += 1;
        if (prevHr.get(p.timestampMs) !== p.hrBpm) return true;
      }
    }
  }
  return nextCount !== prevHr.size;
}

/**
 * Stamps the field groups that differ between `previous` (the stored record) and
 * `next` (the record about to be saved) with a monotonic timestamp guaranteed to
 * be strictly later than every stamp previously seen on either record (protecting
 * against wall-clock skew between offline devices). Bumps `updatedAt` whenever a
 * group stamp changes so callers cannot accidentally save with a stale `updatedAt`.
 *
 * Known limitation (#5): mixed-version clients that do not emit `fieldUpdatedAt`
 * fall back to whole-record newest-wins semantics until upgraded.
 */
function canonicalMetaKey(act: ActivityRecord): string {
  return JSON.stringify([act.shoeId ?? null, act.rpe ?? null, act.notes ?? null]);
}

function canonicalHrKey(act: ActivityRecord): string {
  const hrPts: Array<[number, number]> = [];
  if (act.trackpoints) {
    for (const p of act.trackpoints) {
      if (typeof p.hrBpm === 'number' && p.hrBpm > 0) hrPts.push([p.timestampMs, p.hrBpm]);
    }
    hrPts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  }
  return JSON.stringify([
    act.avgHr ?? null,
    act.maxHr ?? null,
    act.hrSource ?? null,
    hrPts,
  ]);
}

function stripPointHr(tps: TrackPoint[] | undefined): TrackPoint[] | undefined {
  if (!tps || tps.length === 0) return tps;
  let changed = false;
  const next = tps.map((p) => {
    if (p.hrBpm === undefined) return p;
    changed = true;
    const { hrBpm: _removed, ...rest } = p;
    return rest;
  });
  return changed ? next : tps;
}

export function stampActivityFieldClocks(
  previous: ActivityRecord | undefined,
  next: ActivityRecord,
  nowIso: string,
): ActivityWithFieldClocks {
  const prevClocks = previous ? readActivityFieldClocks(previous) : undefined;
  const nextClocks = readActivityFieldClocks(next);
  const clocks: ActivityFieldClocks = {};
  const mergedMeta = maxClock(prevClocks?.meta, nextClocks?.meta);
  const mergedHr = maxClock(prevClocks?.hr, nextClocks?.hr);
  if (mergedMeta) clocks.meta = mergedMeta;
  if (mergedHr) clocks.hr = mergedHr;
  let changed = false;
  if (previous) {
    const metaChanged = META_FIELDS.some((f) => previous[f] !== next[f]);
    const hrChanged =
      HR_STAMP_FIELDS.some((f) => previous[f] !== next[f]) ||
      didPointHrChange(previous.trackpoints, next.trackpoints);
    if (metaChanged || hrChanged) {
      const nowMs = parseTimestampMs(nowIso);
      const maxSeenMs = Math.max(
        parseTimestampMs(previous.updatedAt),
        parseTimestampMs(next.updatedAt),
        parseTimestampMs(clocks.meta),
        parseTimestampMs(clocks.hr),
      );
      const nextStampMs = Math.max(nowMs, maxSeenMs > 0 ? maxSeenMs + 1 : 0);
      const nextStampIso = new Date(nextStampMs).toISOString();
      if (metaChanged) clocks.meta = nextStampIso;
      if (hrChanged) clocks.hr = nextStampIso;
      changed = true;
    }
  }
  const { fieldUpdatedAt: _drop, ...rest } = next as ActivityWithFieldClocks;
  const nextUpdatedAt = changed
    ? new Date(
        Math.max(
          parseTimestampMs(next.updatedAt),
          parseTimestampMs(clocks.meta),
          parseTimestampMs(clocks.hr),
        ),
      ).toISOString()
    : rest.updatedAt;
  return clocks.meta || clocks.hr
    ? { ...rest, updatedAt: nextUpdatedAt, fieldUpdatedAt: clocks }
    : rest;
}

function maxClock(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return parseTimestampMs(b) > parseTimestampMs(a) ? b : a;
}

/**
 * Copies per-point `hrBpm` from `source` onto `target` points matched by timestamp.
 * When `override` is true (`source` owns the strictly newer `hr` clock), `source`
 * is authoritative: existing `target` values are replaced and cleared samples are
 * removed instead of resurrected.
 */
function carryPointHr(
  target: TrackPoint[] | undefined,
  source: TrackPoint[] | undefined,
  override = false,
): TrackPoint[] | undefined {
  if (!target || target.length === 0) return target;
  const hrByTs = new Map<number, number>();
  if (source) {
    for (const p of source) {
      if (typeof p.hrBpm === 'number' && p.hrBpm > 0) hrByTs.set(p.timestampMs, p.hrBpm);
    }
  }
  if (!override && hrByTs.size === 0) return target;
  let changed = false;
  const next = target.map((p) => {
    if (override) {
      const hr = hrByTs.get(p.timestampMs);
      if (hr === p.hrBpm) return p;
      changed = true;
      if (hr === undefined) {
        const { hrBpm: _removed, ...rest } = p;
        return rest;
      }
      return { ...p, hrBpm: hr };
    }
    if (typeof p.hrBpm === 'number' && p.hrBpm > 0) return p;
    const hr = hrByTs.get(p.timestampMs);
    if (hr === undefined || hr === p.hrBpm) return p;
    changed = true;
    return { ...p, hrBpm: hr };
  });
  return changed ? next : target;
}

function trackDriftRatio(act: ActivityRecord): number | null {
  const tps = act.trackpoints;
  if (!tps || tps.length < 2 || act.distanceMeters <= 0) return null;
  const lastCum = tps[tps.length - 1]?.cumDistanceM ?? 0;
  if (!Number.isFinite(lastCum) || lastCum <= 0) return null;
  return Math.abs(lastCum - act.distanceMeters) / Math.max(1, act.distanceMeters);
}

function mergeActivities(
  localActivities: ReadonlyArray<ActivityRecord>,
  remoteActivities: ReadonlyArray<ActivityRecord>,
): { activities: ActivityRecord[]; addedActivities: number; mergedActivities: number } {
  const result: ActivityRecord[] = localActivities.slice();
  const idxById = new Map<string, number>();
  result.forEach((act, idx) => idxById.set(act.id, idx));

  let addedActivities = 0;
  let mergedActivities = 0;

  for (const remoteAct of remoteActivities) {
    const existingIdx = idxById.get(remoteAct.id);
    if (existingIdx !== undefined) {
      const localAct = result[existingIdx]!;
      const localUpdatedMs = parseTimestampMs(localAct.updatedAt);
      const remoteUpdatedMs = parseTimestampMs(remoteAct.updatedAt);

      const localClocks = readActivityFieldClocks(localAct);
      const remoteClocks = readActivityFieldClocks(remoteAct);
      const hasAnyFieldClocks = Boolean(localClocks || remoteClocks);

      if (
        (localUpdatedMs !== remoteUpdatedMs && Math.max(localUpdatedMs, remoteUpdatedMs) > 0) ||
        hasAnyFieldClocks
      ) {
        const newer = remoteUpdatedMs > localUpdatedMs ? remoteAct : localAct;
        const older = newer === remoteAct ? localAct : remoteAct;
        const newerClocks = newer === remoteAct ? remoteClocks : localClocks;
        const olderClocks = newer === remoteAct ? localClocks : remoteClocks;
        const newerHrMs = parseTimestampMs(newerClocks?.hr);
        const olderHrMs = parseTimestampMs(olderClocks?.hr);
        const newerMetaMs = parseTimestampMs(newerClocks?.meta);
        const olderMetaMs = parseTimestampMs(olderClocks?.meta);
        // A group stamped strictly later on the older record was edited there after
        // the newer record's own edit of that group (or the newer never touched it).
        // On equal non-zero clocks, break ties deterministically on canonical content
        // so merge(A, B) and merge(B, A) always choose the same winner.
        const equalUpdatedAt = localUpdatedMs === remoteUpdatedMs;
        const olderOwnsMeta =
          olderMetaMs > newerMetaMs ||
          (equalUpdatedAt &&
            olderMetaMs > 0 &&
            olderMetaMs === newerMetaMs &&
            canonicalMetaKey(older) > canonicalMetaKey(newer));
        const olderOwnsHr =
          olderHrMs > newerHrMs ||
          (equalUpdatedAt &&
            olderHrMs > 0 &&
            olderHrMs === newerHrMs &&
            canonicalHrKey(older) > canonicalHrKey(newer));
        const newerHasAuthoritativeHr = newerHrMs > 0 && !olderOwnsHr;
        const carryTrack = (newer.trackpoints?.length ?? 0) === 0 && (older.trackpoints?.length ?? 0) > 0;
        const carryHr =
          olderOwnsHr ||
          (!newerHasAuthoritativeHr &&
            !(newer.avgHr && newer.avgHr > 0) &&
            Boolean(older.avgHr && older.avgHr > 0));
        const carryCadence =
          !(newer.avgCadenceSpm && newer.avgCadenceSpm > 0) &&
          Boolean(older.avgCadenceSpm && older.avgCadenceSpm > 0);

        const carriedTrack = carryTrack
          ? newer.distanceMeters > 0
            ? reconcileTrackpointsToDistance(older.trackpoints!, newer.distanceMeters)
            : older.trackpoints
          : undefined;
        const nextTrackpoints = carryTrack
          ? newerHasAuthoritativeHr
            ? stripPointHr(carriedTrack)
            : carriedTrack
          : carryHr
            ? carryPointHr(newer.trackpoints, older.trackpoints, olderOwnsHr)
            : newer.trackpoints;

        const metaCarried =
          olderOwnsMeta && META_FIELDS.some((field) => older[field] !== newer[field]);
        const mergedClocks: ActivityFieldClocks = {
          meta: maxClock(newerClocks?.meta, olderClocks?.meta),
          hr: maxClock(newerClocks?.hr, olderClocks?.hr),
        };

        const mergedAct: ActivityWithFieldClocks = {
          ...newer,
          trackpoints: nextTrackpoints,
          ...(olderOwnsHr
            ? {
                avgHr: older.avgHr,
                maxHr: older.maxHr,
                hrSource: older.hrSource,
                computedTrimp: older.computedTrimp,
              }
            : carryHr
              ? {
                  avgHr: older.avgHr,
                  maxHr: older.maxHr,
                  hrSource: newer.hrSource ?? older.hrSource,
                  computedTrimp: newer.computedTrimp ?? older.computedTrimp,
                }
              : {}),
          ...(carryCadence ? { avgCadenceSpm: older.avgCadenceSpm } : {}),
          ...(metaCarried
            ? { shoeId: older.shoeId, rpe: older.rpe, notes: older.notes }
            : {}),
          ...(mergedClocks.meta || mergedClocks.hr
            ? {
                fieldUpdatedAt: {
                  ...(mergedClocks.meta ? { meta: mergedClocks.meta } : {}),
                  ...(mergedClocks.hr ? { hr: mergedClocks.hr } : {}),
                },
              }
            : {}),
        };

        result[existingIdx] = mergedAct;
        if (
          newer === remoteAct ||
          carryTrack ||
          carryHr ||
          carryCadence ||
          metaCarried ||
          mergedClocks.meta !== localClocks?.meta ||
          mergedClocks.hr !== localClocks?.hr
        ) {
          mergedActivities += 1;
        }
        continue;
      }

      const { merged, changed } = mergeIntoExistingActivity(localAct, remoteAct);
      // Also preserve notes/rpe/shoeId/plannedWorkoutId if local lacked them
      const enriched: ActivityRecord = {
        ...merged,
        notes: localAct.notes ?? remoteAct.notes,
        rpe: localAct.rpe ?? remoteAct.rpe,
        shoeId: localAct.shoeId ?? remoteAct.shoeId,
        plannedWorkoutId: localAct.plannedWorkoutId ?? remoteAct.plannedWorkoutId,
      };
      const localDrift = trackDriftRatio(localAct);
      const remoteDrift = trackDriftRatio(remoteAct);
      const preferReconciledRemote =
        remoteDrift !== null &&
        remoteDrift <= 0.05 &&
        localDrift !== null &&
        localDrift >= 0.15;

      const finalAct: ActivityRecord = preferReconciledRemote
        ? {
            ...enriched,
            distanceMeters: remoteAct.distanceMeters,
            avgPaceSecPerKm: remoteAct.avgPaceSecPerKm,
            avgGapSecPerKm: remoteAct.avgGapSecPerKm,
            laps: remoteAct.laps,
            trackpoints: remoteAct.trackpoints,
            computedRtss: remoteAct.computedRtss,
          }
        : enriched;

      const metaChanged =
        enriched.notes !== localAct.notes ||
        enriched.rpe !== localAct.rpe ||
        enriched.shoeId !== localAct.shoeId ||
        enriched.plannedWorkoutId !== localAct.plannedWorkoutId;
      result[existingIdx] = finalAct;
      if (changed || metaChanged || preferReconciledRemote) {
        mergedActivities += 1;
      }
      continue;
    }

    // Check near-identical physical run deduplication (e.g. same run imported on both devices)
    if (isDuplicateActivity(remoteAct, result)) {
      const dupIdx = result.findIndex((existing) => isDuplicateActivity(remoteAct, [existing]));
      if (dupIdx >= 0) {
        const { merged, changed } = mergeIntoExistingActivity(result[dupIdx]!, remoteAct);
        result[dupIdx] = merged;
        if (changed) {
          mergedActivities += 1;
        }
      }
      continue;
    }

    idxById.set(remoteAct.id, result.length);
    result.push(remoteAct);
    addedActivities += 1;
  }

  result.sort((a, b) => parseTimestampMs(b.startedAt) - parseTimestampMs(a.startedAt));
  return { activities: result, addedActivities, mergedActivities };
}

function normalizePrAllTimeBest(prs: ReadonlyArray<PersonalRecord>): PersonalRecord[] {
  const bestByCat = new Map<DistanceCategory, PersonalRecord>();
  for (const pr of prs) {
    const prev = bestByCat.get(pr.distanceCategory);
    if (!prev || pr.durationSec < prev.durationSec) {
      bestByCat.set(pr.distanceCategory, pr);
    }
  }
  return prs.map((pr) => ({
    ...pr,
    isAllTimeBest: bestByCat.get(pr.distanceCategory)?.id === pr.id,
  }));
}

function mergePrs(
  localPrs: ReadonlyArray<PersonalRecord>,
  remotePrs: ReadonlyArray<PersonalRecord>,
): { prs: PersonalRecord[]; addedPrs: number } {
  const byId = new Map<string, PersonalRecord>();
  const semanticKeys = new Set<string>();

  const makeKey = (p: PersonalRecord) =>
    `${p.distanceCategory}|${Math.round(p.durationSec)}|${p.achievedAt.slice(0, 10)}`;

  for (const p of localPrs) {
    byId.set(p.id, p);
    semanticKeys.add(makeKey(p));
  }

  let addedPrs = 0;
  for (const rp of remotePrs) {
    if (byId.has(rp.id) || semanticKeys.has(makeKey(rp))) {
      continue;
    }
    byId.set(rp.id, rp);
    semanticKeys.add(makeKey(rp));
    addedPrs += 1;
  }

  const prs = normalizePrAllTimeBest(
    Array.from(byId.values()).sort(
      (a, b) => parseTimestampMs(b.achievedAt) - parseTimestampMs(a.achievedAt),
    ),
  );
  return { prs, addedPrs };
}

function pickShoeWinner(winner: ShoeRecord, loser: ShoeRecord): ShoeRecord {
  const earliestCreatedAt =
    winner.createdAt && loser.createdAt
      ? parseTimestampMs(winner.createdAt) <= parseTimestampMs(loser.createdAt)
        ? winner.createdAt
        : loser.createdAt
      : winner.createdAt || loser.createdAt;

  return {
    ...winner,
    name: winner.name || loser.name,
    brand: winner.brand ?? loser.brand,
    initialDistanceMeters: winner.initialDistanceMeters,
    maxDistanceMeters:
      winner.maxDistanceMeters > 0 ? winner.maxDistanceMeters : loser.maxDistanceMeters,
    defaultForTypes: Array.isArray(winner.defaultForTypes)
      ? [...winner.defaultForTypes]
      : [...(loser.defaultForTypes ?? [])],
    isRetired: winner.isRetired,
    mileageBaselineDate: winner.mileageBaselineDate,
    mileageBaselineRuns: winner.mileageBaselineRuns,
    mileageLocked: winner.mileageLocked,
    createdAt: earliestCreatedAt,
    updatedAt: winner.updatedAt,
  };
}

function mergeShoes(
  localShoes: ReadonlyArray<ShoeRecord>,
  remoteShoes: ReadonlyArray<ShoeRecord>,
): { shoes: ShoeRecord[]; addedShoes: number } {
  const byId = new Map<string, ShoeRecord>();
  for (const s of localShoes) {
    byId.set(s.id, s);
  }

  let addedShoes = 0;
  for (const rs of remoteShoes) {
    const ls = byId.get(rs.id);
    if (!ls) {
      byId.set(rs.id, rs);
      addedShoes += 1;
      continue;
    }

    const localMs = parseTimestampMs(ls.updatedAt);
    const remoteMs = parseTimestampMs(rs.updatedAt);

    // 1. Deterministic newest-wins when one side has a strictly newer updatedAt
    if (localMs !== remoteMs) {
      const winner = remoteMs > localMs ? rs : ls;
      const loser = remoteMs > localMs ? ls : rs;
      byId.set(rs.id, pickShoeWinner(winner, loser));
      continue;
    }

    // 2. Tied or missing updatedAt: prefer locked shoe over legacy unlocked shoe
    const localLocked = ls.mileageLocked === true;
    const remoteLocked = rs.mileageLocked === true;
    if (localLocked !== remoteLocked) {
      const winner = remoteLocked ? rs : ls;
      const loser = remoteLocked ? ls : rs;
      byId.set(rs.id, pickShoeWinner(winner, loser));
      continue;
    }

    // 3. Both locked with tied/missing updatedAt: never Math.max initialDistanceMeters
    if (localLocked && remoteLocked) {
      const localDate = ls.mileageBaselineDate ?? '';
      const remoteDate = rs.mileageBaselineDate ?? '';
      const winner = remoteDate > localDate ? rs : ls;
      const loser = remoteDate > localDate ? ls : rs;
      byId.set(rs.id, pickShoeWinner(winner, loser));
      continue;
    }

    // 4. Both legacy unlocked with no/tied updatedAt
    const mergedDefaultTypes = Array.from(
      new Set([...(ls.defaultForTypes ?? []), ...(rs.defaultForTypes ?? [])]),
    );
    byId.set(rs.id, {
      ...ls,
      brand: ls.brand ?? rs.brand,
      initialDistanceMeters: Math.max(ls.initialDistanceMeters, rs.initialDistanceMeters),
      maxDistanceMeters:
        ls.maxDistanceMeters > 0 ? ls.maxDistanceMeters : rs.maxDistanceMeters,
      defaultForTypes: mergedDefaultTypes,
      isRetired: ls.isRetired || rs.isRetired,
    });
  }

  return { shoes: Array.from(byId.values()), addedShoes };
}

function mergeAiProviders(
  localProviders: ReadonlyArray<AiProviderConfig>,
  remoteProviders: ReadonlyArray<AiProviderConfig>,
): AiProviderConfig[] {
  const byId = new Map<string, AiProviderConfig>();
  for (const p of sanitizeAiProvidersForSync(localProviders)) {
    byId.set(p.id, p);
  }
  for (const rp of sanitizeAiProvidersForSync(remoteProviders)) {
    if (!byId.has(rp.id)) {
      byId.set(rp.id, rp);
    }
  }

  const all = Array.from(byId.values());
  const localDefaultId = localProviders.find((p) => p.isDefault)?.id;
  const preferredDefaultId =
    localDefaultId && byId.has(localDefaultId)
      ? localDefaultId
      : all.find((p) => p.isDefault)?.id ?? all[0]?.id;

  return all.map((p) => ({
    ...p,
    isDefault: p.id === preferredDefaultId,
  }));
}

function mergeProposals(
  localProposals: ReadonlyArray<AiProposal>,
  remoteProposals: ReadonlyArray<AiProposal>,
): AiProposal[] {
  const byId = new Map<string, AiProposal>();
  for (const p of localProposals) {
    byId.set(p.id, p);
  }
  for (const rp of remoteProposals) {
    const lp = byId.get(rp.id);
    if (!lp) {
      byId.set(rp.id, rp);
      continue;
    }
    const localResolved = lp.status !== 'pending';
    const remoteResolved = rp.status !== 'pending';
    if (!localResolved && remoteResolved) {
      byId.set(rp.id, rp);
    } else if (localResolved === remoteResolved) {
      const lMs = parseTimestampMs(lp.resolvedAt ?? lp.createdAt);
      const rMs = parseTimestampMs(rp.resolvedAt ?? rp.createdAt);
      if (rMs > lMs) {
        byId.set(rp.id, rp);
      }
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => parseTimestampMs(b.createdAt) - parseTimestampMs(a.createdAt),
  );
}

/**
 * Lossless deterministic union merge across two device snapshots.
 * Guarantees neither device silently loses runs, PRs, shoes, plans, or completed workouts.
 */
export function mergeSyncSnapshots(
  local: SyncableAppState,
  remote: SyncableAppState,
): SyncMergeResult {
  const profile = mergeProfiles(local.profile, remote.profile);
  const { plans, addedPlans, resolvedConflicts } = mergePlans(local.plans, remote.plans);
  const { activities, addedActivities, mergedActivities } = mergeActivities(
    local.activities,
    remote.activities,
  );
  const { prs, addedPrs } = mergePrs(local.prs, remote.prs);
  const { shoes: rawMergedShoes, addedShoes } = mergeShoes(local.shoes, remote.shoes);
  const shoes = reconcileShoesWithActivities(rawMergedShoes, activities);
  const aiProviders = mergeAiProviders(local.aiProviders, remote.aiProviders);
  const proposals = mergeProposals(local.proposals, remote.proposals);

  return {
    merged: {
      profile,
      plans,
      activities,
      prs,
      shoes,
      dailyFitness: local.dailyFitness.length >= remote.dailyFitness.length
        ? local.dailyFitness
        : remote.dailyFitness,
      aiProviders,
      proposals,
    },
    stats: {
      addedActivities,
      mergedActivities,
      addedPlans,
      addedPrs,
      addedShoes,
      resolvedConflicts,
    },
  };
}
