import type { FeatureCollection } from 'geojson';

const DATABASE = 'places-gpx-geometry';
const VERSION = 'v0';
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 1000;
const MAX_PENDING = 32;
const encoder = new TextEncoder();
let connection: Promise<IDBDatabase | undefined> | undefined;

function openDatabase(): Promise<IDBDatabase | undefined> {
  connection ??= new Promise<IDBDatabase | undefined>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('geometry');
      request.result.createObjectStore('sizes');
    };
    request.onerror = () => reject(request.error ?? new Error('Failed to open geometry cache'));
    request.onblocked = () => resolve(undefined);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      db.onclose = () => { connection = undefined; };
      resolve(db);
    };
  }).catch(() => undefined);
  return connection;
}

export interface GpxCacheLookup {
  key: string;
  json?: string;
}

export async function readGpxGeometry(xml: string): Promise<GpxCacheLookup | undefined> {
  try {
    const db = await openDatabase();
    if (!db) return;
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(xml));
    const key = VERSION + ':' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const json = await new Promise<unknown>((resolve, reject) => {
      const transaction = db.transaction('geometry');
      const request = transaction.objectStore('geometry').get(key);
      transaction.onabort = () => reject(transaction.error ?? new Error('Geometry cache read aborted'));
      request.onsuccess = () => resolve(request.result);
    });
    return { key, json: typeof json === 'string' ? json : undefined };
  } catch {
    return undefined;
  }
}

const pending = new Map<string, FeatureCollection>();
let scheduled = false;

export function queueGpxGeometry(key: string, geometry: FeatureCollection): void {
  if (pending.size >= MAX_PENDING) return;
  pending.set(key, geometry);
  if (scheduled) return;
  scheduled = true;
  const run = () => { void flush(); };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 100 });
  else window.setTimeout(run, 16);
}

async function flush(): Promise<void> {
  scheduled = false;
  const batch = [...pending];
  pending.clear();
  try {
    const db = await openDatabase();
    if (!db) return;
    const writes = batch.map(([key, geometry]) => ({ key, json: JSON.stringify(geometry) }));
    const transaction = db.transaction(['geometry', 'sizes'], 'readwrite');
    const store = transaction.objectStore('geometry');
    const sizes = transaction.objectStore('sizes');
    const request = sizes.get('entries');
    request.onsuccess = () => {
      try {
        const stored: unknown = request.result;
        const entries = new Map<string, number>();

        if (Array.isArray(stored)) {
          for (const pair of stored) {
            if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'number'
              && Number.isSafeInteger(pair[1]) && pair[1] >= 0) entries.set(pair[0], pair[1]);
          }
        }
        for (const { key, json } of writes) {
          const bytes = encoder.encode(json).length;
          if (bytes > MAX_BYTES) continue;
          entries.delete(key);
          entries.set(key, bytes);
          store.put(json, key);
        }
        let total = 0;
        for (const bytes of entries.values()) total += bytes;
        for (const [key, bytes] of entries) {
          if (total <= MAX_BYTES && entries.size <= MAX_ENTRIES) break;
          store.delete(key);
          entries.delete(key);
          total -= bytes;
        }
        sizes.put([...entries], 'entries');
      } catch {
        transaction.abort();
      }
    };
    transaction.onerror = event => event.stopPropagation();
  } catch {
    return;
  }
}
