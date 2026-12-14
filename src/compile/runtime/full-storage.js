// IndexedDB persistence for the full firmware UI.
//
// Stores:
//   uploads    — uploaded library ZIPs (bytes + verified sha256), survive reload.
//   state      — selected libraries, last source per FQBN, selected FQBN/example.
//   results    — compile results keyed by sha256(fqbn + source + argv + libraries
//                + ZIP hashes). An unchanged key means ZERO new compile steps.
//   zipObjects — durable record of every object compiled from an uploaded ZIP
//                library: ZIP sha256, FQBN, flagsHash, core pack sha256, TU
//                sha256, exact argv, object bytes + sha256 and compile steps.
//                A matching record is reused across reloads with 0 compile steps.
//
// No source is ever patched and no pack is ever fabricated here.
const DB_NAME = 'openhw-firmware-ui';
const DB_VERSION = 2;
const STORES = ['uploads', 'state', 'results'];
const ZIP_OBJECTS = 'zipObjects';

let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const s of STORES) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
        if (!d.objectStoreNames.contains(ZIP_OBJECTS)) {
          const s = d.createObjectStore(ZIP_OBJECTS, { keyPath: 'key' });
          s.createIndex('byZip', 'zipSha256', { unique: false });
          s.createIndex('byFqbn', 'fqbn', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e) => { dbPromise = null; throw e; });
  }
  return dbPromise;
}
function tx(store, mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
export const getUpload = (sha) => tx('uploads', 'readonly', (s) => s.get(sha));
export const putUpload = (rec) => tx('uploads', 'readwrite', (s) => s.put(rec, rec.sha256));
export const listUploads = () => tx('uploads', 'readonly', (s) => s.getAll());
export const deleteUpload = (sha) => tx('uploads', 'readwrite', (s) => s.delete(sha));
export const getState = (key) => tx('state', 'readonly', (s) => s.get(key));
export const putState = (key, value) => tx('state', 'readwrite', (s) => s.put(value, key));
export const getResult = (key) => tx('results', 'readonly', (s) => s.get(key));
export const putResult = (key, value) => tx('results', 'readwrite', (s) => s.put(value, key));
export const deleteResult = (key) => tx('results', 'readwrite', (s) => s.delete(key));

// ---- durable ZIP-library object records -----------------------------------
// The key is a hash over the exact compile identity (see web/zip-cache.js).
// Object bytes stay in IndexedDB so a reload can reuse them without clang.
export const getZipObject = (key) => tx(ZIP_OBJECTS, 'readonly', (s) => s.get(key));
export const putZipObject = (rec) => tx(ZIP_OBJECTS, 'readwrite', (s) => s.put(rec));
export const deleteZipObject = (key) => tx(ZIP_OBJECTS, 'readwrite', (s) => s.delete(key));
export const listZipObjects = () => tx(ZIP_OBJECTS, 'readonly', (s) => s.getAll());
export const listZipObjectsForZip = (zipSha256) =>
  tx(ZIP_OBJECTS, 'readonly', (s) => s.index('byZip').getAll(zipSha256));

export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Strip nothing: artifact bytes stay in IDB so a cached build can be downloaded
 *  after a reload. Values are plain structured-clone data, never live objects. */
function clone(value) {
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (ArrayBuffer.isView(value)) return value.slice();
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)]));
  }
  return value;
}
export function serializableResult(result) {
  return clone({
    ...result,
    artifact: result.artifact ?? null,
    merged: result.merged ?? null,
  });
}
