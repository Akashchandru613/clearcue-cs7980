// Tiny IndexedDB key/value store for large per-browser items (source photos of
// custom 3D faces, uploaded GLB models). Every call tolerates storage being
// unavailable (private windows, blocked site data) and resolves to null.

const DB_NAME = 'voice-live-lab';
const STORE = 'blobs';

let dbPromise = null;

function open() {
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function run(mode, fn) {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export const blobStore = {
  get: (key) => run('readonly', (s) => s.get(key)),
  put: (key, value) => run('readwrite', (s) => s.put(value, key)),
  delete: (key) => run('readwrite', (s) => s.delete(key)),
};
