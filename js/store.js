// Tiny IndexedDB key-value store: caches too big for localStorage (trail map tiles), the ride being recorded,
// and what you save yourself (list entries under 'routes:<id>' and 'rides:<id>', the points apart under 'route:<id>' and 'ride:<id>').

/**
 * Put text in localStorage without ever throwing (it's small, about 5 MB, and can be off in private mode). When it's
 * full, the soil lookups make room: they can be asked for again, your reports and settings can't. True when stored.
 */
export function keep(key, text) {
  try { localStorage.setItem(key, text); return true; } catch { /* full, or not allowed */ }
  if (key.startsWith('soil:')) return false;
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('soil:')) localStorage.removeItem(k);
    localStorage.setItem(key, text);
    return true;
  } catch { return false; }
}

let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open('dirttype', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => { req.result.onclose = () => { dbp = null; }; resolve(req.result); };
      req.onerror = () => { dbp = null; reject(req.error); };
    });
  }
  return dbp;
}

export async function idbGet(key) {
  try {
    const d = await db();
    return await new Promise((resolve) => {
      const r = d.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => resolve(r.result ?? null);
      r.onerror = () => resolve(null);
    });
  } catch { return null; }
}

export async function idbSet(key, value) {
  try {
    const d = await db();
    await new Promise((resolve) => {
      const tx = d.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = tx.onerror = () => resolve();
    });
  } catch {}
}

/** Every value stored under a `prefix…` key, or null when the store can't be read (so a failed read never looks empty). */
export async function idbList(prefix) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const d = await db();
      return await new Promise((resolve, reject) => {
        const r = d.transaction('kv').objectStore('kv').getAll(IDBKeyRange.bound(prefix, prefix + '\uffff'));
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    } catch { dbp = null; }
  }
  return null;
}

/** Run one write transaction; true once it's really stored. iOS can drop the connection while the app is in the
 *  background, so a failure reopens it and tries once more. */
async function write(fn) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const d = await db();
      await new Promise((resolve, reject) => {
        const tx = d.transaction('kv', 'readwrite');
        fn(tx.objectStore('kv'));
        tx.oncomplete = resolve;
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
      return true;
    } catch { dbp = null; }
  }
  return false;
}
/** Store several [key, value] pairs together: all of them or none. */
export const idbPutAll = (entries) => write((s) => { for (const [k, v] of entries) s.put(v, k); });
/** Delete `prefix` itself and every `prefix:…` key. */
export const idbDeletePrefix = (prefix) => write((s) => { s.delete(prefix); s.delete(IDBKeyRange.bound(prefix + ':', prefix + ':\uffff')); });
/** Delete exactly these keys, together. */
export const idbDelete = (keys) => write((s) => { for (const k of keys) s.delete(k); });
