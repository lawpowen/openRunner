import type { TrackPoint } from '@openrunner/core';

const DB_NAME = 'openrunner_trackpoints_v1';
const STORE_NAME = 'trackpoints';
const DB_VERSION = 1;
const GENERATION_SEPARATOR = '::';

interface StoredTrackpointsRecord {
  activityId: string;
  points: TrackPoint[];
  generation?: string;
}

interface MinimalIdbCursor {
  key: string;
  delete(): MinimalIdbRequest<unknown>;
  continue(): void;
}

interface MinimalIdbRequest<T = unknown> {
  result: T;
  error: Error | null;
  onsuccess: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

interface MinimalIdbObjectStore {
  get(key: string): MinimalIdbRequest<StoredTrackpointsRecord | undefined>;
  put(value: StoredTrackpointsRecord): MinimalIdbRequest<unknown>;
  delete(key: string): MinimalIdbRequest<unknown>;
  clear(): MinimalIdbRequest<unknown>;
  getAllKeys?(): MinimalIdbRequest<unknown[]>;
  openCursor?(): MinimalIdbRequest<MinimalIdbCursor | null>;
}

interface MinimalIdbTransaction {
  objectStore(name: string): MinimalIdbObjectStore;
  oncomplete: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onabort: ((ev: unknown) => void) | null;
  error: Error | null;
}

interface MinimalIdbDatabase {
  objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string, options: { keyPath: string }): MinimalIdbObjectStore;
  transaction(storeName: string, mode: 'readonly' | 'readwrite'): MinimalIdbTransaction;
  onclose: ((ev: unknown) => void) | null;
  onversionchange: ((ev: unknown) => void) | null;
  close(): void;
}

interface MinimalIdbOpenRequest extends MinimalIdbRequest<MinimalIdbDatabase> {
  onupgradeneeded: ((ev: unknown) => void) | null;
  onblocked: ((ev: unknown) => void) | null;
}

interface MinimalIdbFactory {
  open(name: string, version: number): MinimalIdbOpenRequest;
}

const memoryFallback = new Map<string, TrackPoint[]>();
let dbPromise: Promise<MinimalIdbDatabase | null> | null = null;
let fallbackSticky = false;
let generationCounter = 0;

function cloneTrackpoints(points: readonly TrackPoint[]): TrackPoint[] {
  return points.map((p) => ({ ...p }));
}

function getIndexedDbFactory(): MinimalIdbFactory | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as { indexedDB?: MinimalIdbFactory }).indexedDB;
  if (!candidate || typeof candidate.open !== 'function') return null;
  return candidate;
}

export function hasBrowserIndexedDb(): boolean {
  return typeof globalThis !== 'undefined' && typeof (globalThis as { indexedDB?: unknown }).indexedDB !== 'undefined';
}

function makeStorageKey(activityId: string, generation?: string): string {
  return generation ? `${generation}${GENERATION_SEPARATOR}${activityId}` : activityId;
}

function createGenerationId(): string {
  generationCounter += 1;
  return `g${Date.now().toString(36)}_${generationCounter.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function openTrackpointDb(): Promise<MinimalIdbDatabase | null> {
  if (fallbackSticky) return Promise.resolve(null);
  const factory = getIndexedDbFactory();
  if (!factory) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<MinimalIdbDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: MinimalIdbDatabase | null) => {
      if (settled) return;
      settled = true;
      if (!db) {
        fallbackSticky = true;
        dbPromise = null;
      }
      resolve(db);
    };

    try {
      const request = factory.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        try {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'activityId' });
          }
        } catch {
          finish(null);
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => {
          dbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close errors during version change
          }
          dbPromise = null;
        };
        finish(db);
      };
      request.onerror = () => {
        finish(null);
      };
      request.onblocked = () => {
        finish(null);
      };
    } catch {
      finish(null);
    }
  });

  return dbPromise;
}

function waitForTransaction(tx: MinimalIdbTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction error'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function requestToPromise<T>(req: MinimalIdbRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request error'));
  });
}

function deleteMatchingKeysInStore(
  store: MinimalIdbObjectStore,
  shouldDelete: (key: string) => boolean,
): Promise<void> {
  if (typeof store.getAllKeys === 'function') {
    return requestToPromise(store.getAllKeys()).then((keys) => {
      for (const rawKey of keys) {
        if (typeof rawKey === 'string' && shouldDelete(rawKey)) {
          store.delete(rawKey);
        }
      }
    });
  }
  if (typeof store.openCursor === 'function') {
    return new Promise<void>((resolve, reject) => {
      const req = store.openCursor!();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        if (typeof cursor.key === 'string' && shouldDelete(cursor.key)) {
          cursor.delete();
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB cursor error'));
    });
  }
  return Promise.reject(new Error('IndexedDB object store does not support key iteration.'));
}

function shouldRequireDurable(options?: { requireDurable?: boolean }): boolean {
  return options?.requireDurable ?? hasBrowserIndexedDb();
}

export async function putWebTrackpoints(
  activityId: string,
  points: TrackPoint[],
  options?: { requireDurable?: boolean; generation?: string },
): Promise<void> {
  if (!activityId) return;
  const storageKey = makeStorageKey(activityId, options?.generation);
  const cloned = cloneTrackpoints(points);
  const db = await openTrackpointDb();
  if (!db) {
    if (shouldRequireDurable(options)) {
      throw new Error('IndexedDB is unavailable; durable trackpoint storage is required.');
    }
    memoryFallback.set(storageKey, cloned);
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({
      activityId: storageKey,
      points: cloned,
      ...(options?.generation ? { generation: options.generation } : {}),
    });
    await waitForTransaction(tx);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

export async function putWebTrackpointsBulk(
  entries: Array<{ activityId: string; points: TrackPoint[] }>,
  options?: { requireDurable?: boolean; generation?: string },
): Promise<{ durable: boolean }> {
  const valid = entries.filter((e) => Boolean(e.activityId));
  if (valid.length === 0) {
    const db = await openTrackpointDb();
    if (!db && shouldRequireDurable(options)) {
      throw new Error('IndexedDB is unavailable; durable trackpoint storage is required.');
    }
    return { durable: Boolean(db) };
  }

  const clonedEntries = valid.map((e) => ({
    activityId: makeStorageKey(e.activityId, options?.generation),
    points: cloneTrackpoints(e.points),
    ...(options?.generation ? { generation: options.generation } : {}),
  }));

  const db = await openTrackpointDb();
  if (!db) {
    if (shouldRequireDurable(options)) {
      throw new Error('IndexedDB is unavailable; durable trackpoint storage is required.');
    }
    for (const entry of clonedEntries) {
      memoryFallback.set(entry.activityId, entry.points);
    }
    return { durable: false };
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const entry of clonedEntries) {
      store.put(entry);
    }
    await waitForTransaction(tx);
    return { durable: true };
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

export async function getWebTrackpoints(
  activityId: string,
  generation?: string,
): Promise<TrackPoint[]> {
  if (!activityId) return [];
  const primaryKey = makeStorageKey(activityId, generation);
  const db = await openTrackpointDb();
  if (!db) {
    if (memoryFallback.has(primaryKey)) {
      return cloneTrackpoints(memoryFallback.get(primaryKey)!);
    }
    if (generation) {
      const legacy = memoryFallback.get(activityId);
      return legacy ? cloneTrackpoints(legacy) : [];
    }
    return [];
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    let record = await requestToPromise(store.get(primaryKey));
    if (record === undefined && generation) {
      record = await requestToPromise(store.get(activityId));
    }
    if (!record || !Array.isArray(record.points)) return [];
    return cloneTrackpoints(record.points);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

export async function getWebTrackpointsBulk(
  activityIds: string[],
  generation?: string,
): Promise<Map<string, TrackPoint[]>> {
  const result = new Map<string, TrackPoint[]>();
  const uniqueIds = Array.from(new Set(activityIds.filter(Boolean)));
  if (uniqueIds.length === 0) return result;
  for (const id of uniqueIds) {
    result.set(id, []);
  }

  const db = await openTrackpointDb();
  if (!db) {
    for (const id of uniqueIds) {
      const primaryKey = makeStorageKey(id, generation);
      if (memoryFallback.has(primaryKey)) {
        result.set(id, cloneTrackpoints(memoryFallback.get(primaryKey)!));
      } else if (generation && memoryFallback.has(id)) {
        result.set(id, cloneTrackpoints(memoryFallback.get(id)!));
      }
    }
    return result;
  }

  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const reads = uniqueIds.map(async (id) => {
      const primaryKey = makeStorageKey(id, generation);
      let record = await requestToPromise(store.get(primaryKey));
      if (record === undefined && generation) {
        record = await requestToPromise(store.get(id));
      }
      if (record && Array.isArray(record.points)) {
        result.set(id, cloneTrackpoints(record.points));
      }
    });
    await Promise.all([Promise.all(reads), waitForTransaction(tx)]);
    return result;
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

export async function deleteWebTrackpoints(
  activityId: string,
  generation?: string,
): Promise<void> {
  if (!activityId) return;
  const primaryKey = makeStorageKey(activityId, generation);
  const db = await openTrackpointDb();
  if (!db) {
    memoryFallback.delete(primaryKey);
    if (generation) {
      memoryFallback.delete(activityId);
    }
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(primaryKey);
    if (generation) {
      store.delete(activityId);
    }
    await waitForTransaction(tx);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

export async function clearWebTrackpoints(): Promise<void> {
  const db = await openTrackpointDb();
  if (!db) {
    memoryFallback.clear();
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    await waitForTransaction(tx);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

/**
 * Stages a full replacement generation of trackpoints inside ONE IndexedDB
 * `readwrite` transaction WITHOUT deleting the currently active generation.
 * Callers must commit the returned `generation` pointer in `localStorage` first,
 * then call `pruneWebTrackpointsExceptGeneration(generation)` on success or
 * `abortWebTrackpointsGeneration(generation)` on failure.
 */
export async function stageWebTrackpointsGeneration(
  entries: Array<{ activityId: string; points: TrackPoint[] }>,
  options?: { requireDurable?: boolean; generation?: string },
): Promise<{ generation: string }> {
  const generation = options?.generation?.trim() || createGenerationId();
  const valid = entries.filter((e) => Boolean(e.activityId));
  const clonedEntries: StoredTrackpointsRecord[] = valid.map((e) => ({
    activityId: makeStorageKey(e.activityId, generation),
    points: cloneTrackpoints(e.points),
    generation,
  }));

  const db = await openTrackpointDb();
  if (!db) {
    if (shouldRequireDurable(options)) {
      throw new Error('IndexedDB is unavailable; durable trackpoint storage is required.');
    }
    for (const entry of clonedEntries) {
      memoryFallback.set(entry.activityId, entry.points);
    }
    return { generation };
  }

  if (clonedEntries.length === 0) {
    return { generation };
  }

  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const entry of clonedEntries) {
      store.put(entry);
    }
    await waitForTransaction(tx);
    return { generation };
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

/**
 * Removes all trackpoint records that do not belong to `keepGeneration`
 * (including older generations and legacy unprefixed records).
 */
export async function pruneWebTrackpointsExceptGeneration(keepGeneration: string): Promise<void> {
  const trimmed = keepGeneration.trim();
  if (!trimmed) {
    throw new Error('keepGeneration must be a non-empty string.');
  }
  const keepPrefix = `${trimmed}${GENERATION_SEPARATOR}`;
  const db = await openTrackpointDb();
  if (!db) {
    for (const key of Array.from(memoryFallback.keys())) {
      if (!key.startsWith(keepPrefix)) {
        memoryFallback.delete(key);
      }
    }
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    await deleteMatchingKeysInStore(store, (key) => !key.startsWith(keepPrefix));
    await waitForTransaction(tx);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

/**
 * Removes only the staged entries belonging to `generation`, leaving all
 * previously committed generations and legacy records intact.
 */
export async function abortWebTrackpointsGeneration(generation: string): Promise<void> {
  const trimmed = generation.trim();
  if (!trimmed) {
    throw new Error('generation must be a non-empty string.');
  }
  const targetPrefix = `${trimmed}${GENERATION_SEPARATOR}`;
  const db = await openTrackpointDb();
  if (!db) {
    for (const key of Array.from(memoryFallback.keys())) {
      if (key.startsWith(targetPrefix)) {
        memoryFallback.delete(key);
      }
    }
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    await deleteMatchingKeysInStore(store, (key) => key.startsWith(targetPrefix));
    await waitForTransaction(tx);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

/**
 * Atomically clears the trackpoints store and inserts all replacement entries
 * inside ONE single IndexedDB `readwrite` transaction. If any put fails or the
 * transaction aborts (e.g. quota exceeded), IndexedDB rolls back the clear so
 * existing trackpoints are never lost.
 */
export async function replaceAllWebTrackpoints(
  entries: Array<{ activityId: string; points: TrackPoint[] }>,
  options?: { requireDurable?: boolean },
): Promise<void> {
  const valid = entries.filter((e) => Boolean(e.activityId));
  const clonedEntries = valid.map((e) => ({
    activityId: e.activityId,
    points: cloneTrackpoints(e.points),
  }));

  const db = await openTrackpointDb();
  if (!db) {
    if (shouldRequireDurable(options)) {
      throw new Error('IndexedDB is unavailable; durable trackpoint storage is required.');
    }
    memoryFallback.clear();
    for (const entry of clonedEntries) {
      memoryFallback.set(entry.activityId, entry.points);
    }
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.clear();
    for (const entry of clonedEntries) {
      store.put(entry);
    }
    await waitForTransaction(tx);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}
