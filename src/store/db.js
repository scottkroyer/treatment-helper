// Tiny key-value store on IndexedDB, with a localStorage fallback and, failing that, memory only.
// Everything stays in this browser. Nothing here talks to a network.
const DB = 'treatment-help';
const STORE = 'kv';
const LS_PREFIX = 'th:';

let dbp = null;
let mode = 'idb'; // 'idb' | 'ls' | 'memory'
const mem = new Map();

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no idb'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  }).catch((e) => {
    try { localStorage.setItem(LS_PREFIX + 'probe', '1'); localStorage.removeItem(LS_PREFIX + 'probe'); mode = 'ls'; }
    catch { mode = 'memory'; }
    throw e;
  });
  return dbp;
}

function tx(kind, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, kind);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r && r.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export async function get(key) {
  try { return await tx('readonly', (s) => s.get(key)); }
  catch {
    if (mode === 'ls') { const v = localStorage.getItem(LS_PREFIX + key); return v == null ? undefined : JSON.parse(v); }
    return mem.get(key);
  }
}

/** Returns true when the value was written to durable storage. */
export async function set(key, value) {
  try { await tx('readwrite', (s) => s.put(value, key)); return true; }
  catch {
    if (mode === 'ls') { try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(value)); return true; } catch { return false; } }
    mem.set(key, value);
    return false;
  }
}

export async function clearAll() {
  try { await tx('readwrite', (s) => s.clear()); } catch { /* fall through */ }
  try { Object.keys(localStorage).filter((k) => k.startsWith(LS_PREFIX)).forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
  mem.clear();
}

export function storageMode() { return mode; }

export async function del(key) {
  try { await tx('readwrite', (s) => s.delete(key)); } catch { /* fall through */ }
  try { localStorage.removeItem(LS_PREFIX + key); } catch { /* ignore */ }
  mem.delete(key);
}
