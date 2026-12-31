import type { TrackPoint } from '@openrunner/core';

const DB_NAME = 'openrunner_trackpoints_v1';
const STORE_NAME = 'trackpoints';
const DB_VERSION = 1;

interface StoredTrackpointsRecord {
  activityId: string;
  points: TrackPoint[];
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

function cloneTrackpoints(points: readonly TrackPoint[]): TrackPoint[] {
  return points.map((p) => ({ ...p }));
}

function getIndexedDbFactory(): MinimalIdbFactory | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as { indexedDB?: MinimalIdbFactory }).indexedDB;
  if (!candidate || typeof candidate.open !== 'function') return null;
  return candidate;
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

export async function putWebTrackpoints(
  activityId: string,
  points: TrackPoint[],
): Promise<void> {
  if (!activityId) return;
  const cloned = cloneTrackpoints(points);
  const db = await openTrackpointDb();
  if (!db) {
    memoryFallback.set(activityId, cloned);
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({ activityId, points: cloned });
    await waitForTransaction(tx);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

export async function putWebTrackpointsBulk(
  entries: Array<{ activityId: string; points: TrackPoint[] }>,
): Promise<void> {
  const valid = entries.filter((e) => Boolean(e.activityId));
  if (valid.length === 0) return;

  const clonedEntries = valid.map((e) => ({
    activityId: e.activityId,
    points: cloneTrackpoints(e.points),
  }));

  const db = await openTrackpointDb();
  if (!db) {
    for (const entry of clonedEntries) {
      memoryFallback.set(entry.activityId, entry.points);
    }
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const entry of clonedEntries) {
      store.put(entry);
    }
    await waitForTransaction(tx);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

export async function getWebTrackpoints(activityId: string): Promise<TrackPoint[]> {
  if (!activityId) return [];
  const db = await openTrackpointDb();
  if (!db) {
    const hit = memoryFallback.get(activityId);
    return hit ? cloneTrackpoints(hit) : [];
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const record = await requestToPromise(tx.objectStore(STORE_NAME).get(activityId));
    if (!record || !Array.isArray(record.points)) return [];
    return cloneTrackpoints(record.points);
  } catch (error) {
    dbPromise = null;
    throw error;
  }
}

export async function getWebTrackpointsBulk(
  activityIds: string[],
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
      const hit = memoryFallback.get(id);
      if (hit) result.set(id, cloneTrackpoints(hit));
    }
    return result;
  }

  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const reads = uniqueIds.map(async (id) => {
      const record = await requestToPromise(store.get(id));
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

export async function deleteWebTrackpoints(activityId: string): Promise<void> {
  if (!activityId) return;
  const db = await openTrackpointDb();
  if (!db) {
    memoryFallback.delete(activityId);
    return;
  }
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(activityId);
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
