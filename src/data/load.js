// The only module that knows where the program and crisis-line dataset lives.
// Layout (from the dataset thread): data/manifest.json lists one bundle per country
// ({country, file, bytes, sha256, counts}); each bundle follows schema/dataset.schema.json v1.
// At build time each bundle is also split into data/parts/ (a small core file per country and one file
// of programs per state or province, listed with their hashes in data/parts/index.json), so the app
// downloads only the places it needs. A new part replaces the last good one only if its hash,
// country, region and schema major check out.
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
 * The whole bundle for a country in one file (manifest.json, then {country}.json).
 * Used only when the split files (data/parts/) are not there, such as a static server run on public/.
 * Returns {bundle, stale, error}.
 */
async function loadWhole(country, fetchImpl, { persist }) {
  const gen = generation;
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
    if (persist && gen === generation) await db.set(key, { datasetVersion: manifest.datasetVersion, sha256: entry.sha256, bundle });
    return { bundle, stale: false, error: '' };
  } catch (e) {
    error = String(e && e.message || e);
  }
  const last = await dbGet(key);
  if (last && last.bundle) return { bundle: last.bundle, stale: true, error };
  return { bundle: null, stale: true, error };
}

export function checkRegionPart(part, country, region, version) {
  if (!part || typeof part !== 'object') return 'not an object';
  if (majorOf(part.schemaVersion) !== SUPPORTED_MAJOR) return 'unknown schema ' + part.schemaVersion;
  if (part.country !== country || part.region !== region) return 'wrong region';
  if (version && part.datasetVersion !== version) return 'version mismatch';
  if (!Array.isArray(part.programs)) return 'missing programs';
  return '';
}

// Parts already read on this page, by sha256, so loading one more region does not re-read the others.
// sha256 -> {data, saved}: saved = also on the device (an assistant's lookups are not saved).
const seen = new Map();
let seenVersion = '';
// key ('core:US', 'region:US-MN') -> data last read on this page, for when the index can't be fetched later.
const lastRead = new Map();
/** Forget what this page has read (after Erase everything, so parts are saved on the device again). */
export function resetDataMemory() { seen.clear(); lastRead.clear(); seenVersion = ''; generation++; }
// Bumped by resetDataMemory: a fetch that was running during Erase everything must not save afterwards.
let generation = 0;

/**
 * One split file: from this page's memory, else the device copy when its hash matches, else the network
 * (hash-checked, then saved on the device). If the network fails, the last good device copy of any version
 * is used and marked stale. Throws when there is nothing to show.
 */
async function getPart(fetchImpl, key, info, check, persist, readSaved) {
  const gen = generation;
  const hit = seen.get(info.sha256);
  if (hit) {
    // A save that failed once (storage full) is not tried again on this page.
    if (persist && hit.saved === false && canStore(key)) { const ok = await db.set(key, { sha256: info.sha256, data: hit.data }); if (gen === generation) hit.saved = ok || 'failed'; }
    if (persist && gen === generation) lastRead.set(key, hit.data);
    return { data: hit.data, stale: false, saved: hit.saved === true };
  }
  const last = persist || readSaved ? await db.get(key) : null;
  if (last && last.sha256 === info.sha256 && last.data) {
    if (gen === generation) { seen.set(info.sha256, { data: last.data, saved: true }); lastRead.set(key, last.data); }
    return { data: last.data, stale: false, saved: true }; }
  try {
    const res = await fetchImpl(BASE + 'parts/' + info.file);
    if (!res.ok) throw new Error(key + ' ' + res.status);
    const buf = await res.arrayBuffer();
    const hex = await sha256Hex(buf);
    if (hex && hex !== info.sha256) throw new Error('hash mismatch');
    const data = JSON.parse(new TextDecoder().decode(buf));
    const bad = check(data);
    if (bad) throw new Error(bad);
    if (gen !== generation) throw new Error('erased');
    // db.set is false when the device's storage is full (the part is then kept in memory only).
    const saved = persist && canStore(key) ? await db.set(key, { sha256: info.sha256, data }) : false;
    if (gen === generation) { seen.set(info.sha256, { data, saved: saved || (persist && canStore(key) ? 'failed' : false) }); if (persist) lastRead.set(key, data); }
    return { data, stale: false, saved };
  } catch (e) {
    if (last && last.data && !check(last.data, true)) return { data: last.data, stale: true, error: String(e && e.message || e) };
    // Kept in memory only (the device's storage was full): still better than nothing.
    const mem = lastRead.get(key);
    if (mem && !check(mem, true)) return { data: mem, stale: true, error: String(e && e.message || e) };
    throw e;
  }
}

/**
 * Delete the whole-country copy an earlier version of the app saved. The caller decides when: once every
 * place it needs has its own copy, since offline that older copy is the fallback for the rest.
 */
export function dropWholeCopy(country) { return db.del('bundle:' + country).catch(() => {}); }

/** A whole-country bundle holds every region's programs: one it doesn't list has none. */
function wholeRegions(bundle, want) { return [...new Set([...bundle.regions.map((r) => r.code), ...want])]; }

/**
 * Program listings are not saved in the localStorage fallback (used when IndexedDB is unavailable; the small
 * core file with the crisis lines still is): it holds about 5 MB, which a
 * few big states would fill, and then the person's own list could no longer be saved.
 */
function canStore(key) { return !key.startsWith('region:') || db.storageMode() !== 'ls'; }

/** The device copies only (no network, or the list of parts could not be read). */
async function loadSaved(country, regions, readSaved, error) {
  const failed = [];
  if (!readSaved) return { bundle: null, stale: true, error, regions: [], failed: regions.slice() };
  // What this page already read comes first (it may not have fit in the device's storage), then the device.
  const saved = async (key) => { if (lastRead.has(key)) return lastRead.get(key); const v = await db.get(key); return v && v.data; };
  let core = await saved('core:' + country);
  if (core && checkBundle(core, country)) core = null; // another schema, or damaged: as if missing
  // Saved by an earlier version of the app: the whole country in one copy (kept until every region has its own).
  // Large (17 MB for the US), so read only when something is missing.
  let wholeRead = null;
  const getWhole = () => (wholeRead ||= db.get('bundle:' + country));
  if (!core) {
    const whole = await getWhole();
    if (whole && whole.bundle) return { bundle: whole.bundle, stale: true, error, regions: wholeRegions(whole.bundle, regions), failed };
    return { bundle: null, stale: true, error, regions: [], failed: regions.slice() };
  }
  const programs = [];
  const loaded = [];
  for (const code of regions) {
    const part = await saved('region:' + code);
    if (part && !checkRegionPart(part, country, code)) { programs.push(...part.programs); loaded.push(code); }
    else {
      const whole = await getWhole();
      if (whole && whole.bundle) { programs.push(...whole.bundle.programs.filter((p) => p.region === code)); loaded.push(code); }
      else failed.push(code);
    }
  }
  return { bundle: { ...core, programs }, stale: true, error, regions: loaded, failed };
}

/** No split files: the whole-country file, else (say a brief deploy error) the split copies on the device. */
async function whole(country, fetchImpl, persist, readSaved, want) {
  const r = await loadWhole(country, fetchImpl, { persist });
  if (r.bundle) return { ...r, regions: wholeRegions(r.bundle, want), failed: [] };
  return loadSaved(country, want, readSaved, r.error);
}

/**
 * Load a country's crisis lines, regions and local offices, plus the programs of the given states or
 * provinces only (the dataset is split by region at build time; see scripts/split-data.mjs).
 * Returns {bundle, stale, error, regions, failed}: bundle has the usual shape with programs from the
 * loaded regions only; regions = codes whose programs are in it; failed = codes that could not be loaded.
 * stale = true when any part came from an older copy on the device. split = true when it came from data/parts/;
 * saved = true when every part is stored on the device.
 * persist = false: nothing is saved on the device (an assistant's lookup); readSaved (default: persist) = the
 * copies already on the device may be read, as when offline.
 */
export async function loadCountry(country, fetchImpl = fetch, { persist = true, regions = [], readSaved = persist } = {}) {
  const want = [...new Set(regions.filter((r) => typeof r === 'string' && r.startsWith(country + '-')))];
  let index;
  try {
    const res = await fetchImpl(BASE + 'parts/index.json', { cache: 'no-cache' });
    if (res.status === 404) return await whole(country, fetchImpl, persist, readSaved, want);
    if (!res.ok) throw new Error('index ' + res.status);
    // A host that answers every path with the app page (status 200) has no split files either. A body that
    // could not be read (a dropped connection) is a network failure, not that: the device copies are used.
    const text = typeof res.text === 'function' ? await res.text() : null;
    try { index = text == null ? await res.json() : JSON.parse(text); } catch (e) { if (text == null && !(e instanceof SyntaxError)) throw e; index = null; }
    if (!index || typeof index.countries !== 'object') return await whole(country, fetchImpl, persist, readSaved, want);
    if (majorOf(index.schemaVersion) !== SUPPORTED_MAJOR) throw new Error('unknown schema ' + index.schemaVersion);
  } catch (e) {
    return loadSaved(country, want, readSaved, String(e && e.message || e));
  }
  if (index.datasetVersion !== seenVersion) { seen.clear(); seenVersion = index.datasetVersion; }
  const entry = index.countries && index.countries[country];
  if (!entry) return loadSaved(country, want, readSaved, 'no bundle for ' + country);
  const v = index.datasetVersion;
  // Core and regions in parallel: one round trip after the index.
  const corep = getPart(fetchImpl, 'core:' + country, entry.core, (b, old) => checkBundle(b, country, old ? null : index), persist, readSaved).catch((e) => ({ error: String(e && e.message || e) }));
  const parts = want.map((code) => {
    const info = entry.regions[code];
    if (!info) return Promise.resolve({ code, data: { programs: [] } }); // a region with no programs in this dataset
    return getPart(fetchImpl, 'region:' + code, info, (p, old) => checkRegionPart(p, country, code, old ? '' : v), persist, readSaved)
      .then((r) => ({ code, ...r }), (e) => ({ code, error: String(e && e.message || e) }));
  });
  const core = await corep;
  const got = await Promise.all(parts);
  if (!core.data) return loadSaved(country, want, readSaved, core.error);
  const programs = [];
  const loaded = [];
  const failed = [];
  let stale = !!core.stale;
  let error = core.error || '';
  got.forEach((g) => {
    if (g.data) { programs.push(...g.data.programs); loaded.push(g.code); stale = stale || !!g.stale; error = error || g.error || ''; }
    else { failed.push(g.code); error = error || g.error; }
  });
  // The whole-country copy an earlier version of the app kept (17 MB for the US) is no longer needed.
  // saved: every part of this load is on the device (so an older whole-country copy may go).
  const saved = !!core.saved && got.every((g) => !g.data || g.saved || !g.data.region);
  return { bundle: { ...core.data, programs }, stale, error, regions: loaded, failed, split: true, saved };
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
