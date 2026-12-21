// Tiny IndexedDB key-value store: caches too big for localStorage (trail map tiles), and the ride being recorded.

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
