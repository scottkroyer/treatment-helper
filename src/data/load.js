// The only module that knows where the program and crisis-line dataset lives.
// Layout (from the dataset thread): data/manifest.json lists one bundle per country
// ({country, file, bytes, sha256, counts}); each bundle follows schema/dataset.schema.json v1.
// A new bundle replaces the last good one only if its hash, country and schema major check out.
import * as db from '../store/db.js';

export const SUPPORTED_MAJOR = '1';
const BASE = 'data/';

async function sha256Hex(buf) {
  if (!globalThis.crypto || !crypto.subtle) return null; // non-secure context: cannot verify
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function majorOf(v) { return String(v || '').split('.')[0]; }

export function checkBundle(bundle, country, manifest) {
  if (!bundle || typeof bundle !== 'object') return 'not an object';
  if (majorOf(bundle.schemaVersion) !== SUPPORTED_MAJOR) return 'unknown schema ' + bundle.schemaVersion;
  if (bundle.country !== country) return 'wrong country';
  if (manifest && bundle.datasetVersion !== manifest.datasetVersion) return 'version mismatch';
  if (!Array.isArray(bundle.programs) || !Array.isArray(bundle.crisisLines) || !Array.isArray(bundle.regions)) return 'missing arrays';
  return '';
}

/**
 * Load the bundle for a country. Returns {bundle, stale, error}.
 * stale = true when the network copy failed a check or could not be fetched and the last good copy is used.
 * persist = false: no copy is read from or saved on the device (an assistant asked about another country).
 */
export async function loadCountry(country, fetchImpl = fetch, { persist = true } = {}) {
  const key = 'bundle:' + country;
  const dbGet = (k) => (persist ? db.get(k) : null);
  let error = '';
  try {
    const mres = await fetchImpl(BASE + 'manifest.json', { cache: 'no-cache' });
    if (!mres.ok) throw new Error('manifest ' + mres.status);
    const manifest = await mres.json();
    if (majorOf(manifest.schemaVersion) !== SUPPORTED_MAJOR) throw new Error('unknown schema ' + manifest.schemaVersion);
    const entry = (manifest.bundles || []).find((b) => b.country === country);
    if (!entry) throw new Error('no bundle for ' + country);
    const last = await dbGet(key);
    if (last && last.datasetVersion === manifest.datasetVersion && last.sha256 === entry.sha256) {
      return { bundle: last.bundle, stale: false, error: '' };
    }
    const bres = await fetchImpl(BASE + entry.file, { cache: 'no-cache' });
    if (!bres.ok) throw new Error('bundle ' + bres.status);
    const buf = await bres.arrayBuffer();
    const hex = await sha256Hex(buf);
    if (hex && entry.sha256 && hex !== entry.sha256) throw new Error('hash mismatch');
    const bundle = JSON.parse(new TextDecoder().decode(buf));
    const bad = checkBundle(bundle, country, manifest);
    if (bad) throw new Error(bad);
    if (persist) await db.set(key, { datasetVersion: manifest.datasetVersion, sha256: entry.sha256, bundle });
    return { bundle, stale: false, error: '' };
  } catch (e) {
    error = String(e && e.message || e);
  }
  const last = await dbGet(key);
  if (last && last.bundle) return { bundle: last.bundle, stale: true, error };
  return { bundle: null, stale: true, error };
}

/** Build lookups: id -> program, alias -> canonical id, region code -> region. */
export function indexBundle(bundle) {
  const byId = new Map();
  const alias = new Map();
  const regions = new Map();
  if (!bundle) return { byId, alias, regions, bundle };
  bundle.programs.forEach((p) => {
    byId.set(p.id, p);
    (p.aliases || []).forEach((a) => alias.set(a, p.id));
  });
  bundle.regions.forEach((r) => regions.set(r.code, r));
  return { byId, alias, regions, bundle };
}

export function resolveId(index, id) {
  if (index.byId.has(id)) return id;
  let cur = id;
  for (let i = 0; i < 5 && index.alias.has(cur); i++) cur = index.alias.get(cur);
  return index.byId.has(cur) ? cur : null;
}
