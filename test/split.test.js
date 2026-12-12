import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { splitDataset } from '../scripts/split-data.mjs';
import { loadCountry } from '../src/data/load.js';

const parts = splitDataset(fileURLToPath(new URL('../public/data', import.meta.url)));
const index = JSON.parse(parts['index.json']);
const US = JSON.parse(readFileSync(new URL('../public/data/US.json', import.meta.url)));
const CA = JSON.parse(readFileSync(new URL('../public/data/CA.json', import.meta.url)));

const res = (buf) => ({ ok: true, status: 200, json: async () => JSON.parse(buf.toString()), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) });
/** Serves data/parts/ from the split; records every URL asked for. */
function server(files = parts) {
  const asked = [];
  const f = async (url) => {
    asked.push(url);
    const name = url.startsWith('data/parts/') ? url.slice('data/parts/'.length) : null;
    const buf = name && files[name];
    return buf ? res(buf) : { ok: false, status: 404 };
  };
  return { f, asked };
}

test('split: every program lands in exactly one region file, and each file matches its hash', () => {
  for (const [cc, whole] of [['US', US], ['CA', CA]]) {
    const c = index.countries[cc];
    const core = JSON.parse(parts[c.core.file]);
    assert.deepEqual(core.programs, []);
    assert.deepEqual(core.crisisLines, whole.crisisLines, 'crisis lines are all in the small core file');
    assert.deepEqual(core.regions, whole.regions);
    assert.deepEqual(core.localOffices, whole.localOffices);
    const ids = [];
    for (const [code, info] of Object.entries(c.regions)) {
      const buf = parts[info.file];
      assert.equal(createHash('sha256').update(buf).digest('hex'), info.sha256);
      assert.equal(buf.length, info.bytes);
      const p = JSON.parse(buf);
      assert.equal(p.region, code);
      assert.equal(p.programs.length, info.programs);
      assert.ok(p.programs.every((x) => x.region === code));
      p.programs.forEach((x) => ids.push(x.id));
    }
    assert.equal(ids.length, whole.programs.length);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(whole.regions.every((r) => c.regions[r.code]), 'a file for every region, even one with no programs');
  }
  // The biggest single download is a small fraction of the old whole-country file.
  const biggest = Math.max(...Object.values(index.countries.US.regions).map((r) => r.bytes));
  assert.ok(biggest < US.programs.length * 1000 / 8, 'largest region file is well under the whole US file');
  assert.ok(index.countries.US.core.bytes < 100000, 'US core file under 100 KB');
});

test('loads the core and only the asked-for regions', async () => {
  const s = server();
  const r = await loadCountry('US', s.f, { regions: ['US-MN'] });
  assert.equal(r.stale, false);
  assert.deepEqual(r.regions, ['US-MN']);
  assert.deepEqual(r.failed, []);
  assert.equal(r.bundle.crisisLines.length, US.crisisLines.length);
  assert.equal(r.bundle.regions.length, US.regions.length);
  assert.equal(r.bundle.programs.length, US.programs.filter((p) => p.region === 'US-MN').length);
  assert.deepEqual(s.asked, ['data/parts/index.json', 'data/parts/' + index.countries.US.core.file, 'data/parts/' + index.countries.US.regions['US-MN'].file]);
  // Adding a region downloads just that region; the others come from this page's memory.
  const s2 = server();
  const r2 = await loadCountry('US', s2.f, { regions: ['US-MN', 'US-WI', 'CA-ON'] });
  assert.deepEqual(r2.regions.sort(), ['US-MN', 'US-WI']);
  assert.equal(r2.bundle.programs.length, US.programs.filter((p) => p.region === 'US-MN' || p.region === 'US-WI').length);
  assert.deepEqual(s2.asked, ['data/parts/index.json', 'data/parts/' + index.countries.US.regions['US-WI'].file]);
  // No region yet: crisis lines and the list of states only.
  const r3 = await loadCountry('CA', server().f);
  assert.equal(r3.bundle.programs.length, 0);
  assert.equal(r3.bundle.crisisLines.length, CA.crisisLines.length);
});

test('a tampered region file is refused; offline uses the copies on the device', async () => {
  const idx = JSON.parse(JSON.stringify(index));
  idx.datasetVersion = '2099.01.01-1'; // a new dataset: nothing from memory
  idx.countries.US.regions['US-MN'].sha256 = 'f'.repeat(64); // a new Minnesota file, which arrives altered
  const files = { ...parts, 'index.json': Buffer.from(JSON.stringify(idx)) };
  const mn = idx.countries.US.regions['US-MN'].file;
  files[mn] = Buffer.from(parts[mn].toString().replace(/"name":"/, '"name":"Evil '));
  await loadCountry('US', server().f, { regions: ['US-MN', 'US-WI'] }); // a good load first, saved on the device
  const r = await loadCountry('US', server(files).f, { regions: ['US-MN'] });
  // The device copy from that good load is used instead, marked stale.
  assert.equal(r.stale, true);
  assert.match(r.error, /hash/);
  assert.ok(r.bundle.programs.length > 0 && !r.bundle.programs.some((p) => p.name.startsWith('Evil')));
  const off = await loadCountry('US', async () => { throw new Error('offline'); }, { regions: ['US-MN', 'US-WI', 'US-TX'] });
  assert.equal(off.stale, true);
  assert.equal(off.bundle.crisisLines.length, US.crisisLines.length, 'crisis lines work offline');
  assert.deepEqual(off.regions.sort(), ['US-MN', 'US-WI']);
  assert.deepEqual(off.failed, ['US-TX']);
  // Nothing saved for an assistant's lookups: offline with persist false has nothing.
  const none = await loadCountry('CA', async () => { throw new Error('offline'); }, { persist: false, regions: ['CA-ON'] });
  assert.equal(none.bundle, null);
});

test('a region an assistant looked up first is still saved on the device when the app loads it', async () => {
  await loadCountry('CA', server().f, { persist: false, regions: ['CA-ON'] });
  await loadCountry('CA', server().f, { regions: ['CA-ON'] });
  const off = await loadCountry('CA', async () => { throw new Error('offline'); }, { regions: ['CA-ON'] });
  assert.deepEqual(off.regions, ['CA-ON']);
  assert.equal(off.bundle.programs.length, CA.programs.filter((p) => p.region === 'CA-ON').length);
});

test('a host that answers the index with the app page falls back to the whole-country file', async () => {
  const whole = { 'data/manifest.json': readFileSync(new URL('../public/data/manifest.json', import.meta.url)), 'data/CA.json': readFileSync(new URL('../public/data/CA.json', import.meta.url)) };
  const f = async (url) => (url === 'data/parts/index.json' ? { ok: true, status: 200, json: async () => { throw new SyntaxError('html'); } } : whole[url] ? res(whole[url]) : { ok: false, status: 404 });
  const r = await loadCountry('CA', f, { persist: false, regions: ['CA-ON'] });
  assert.equal(r.bundle.programs.length, CA.programs.length);
  assert.ok(r.regions.includes('CA-ON'));
  assert.deepEqual(r.failed, []);
});

test('offline, a region with no copy of its own comes from the older whole-country copy', async () => {
  const db = await import('../src/store/db.js');
  await db.set('bundle:CA', { datasetVersion: CA.datasetVersion, bundle: CA });
  const off = await loadCountry('CA', async () => { throw new Error('offline'); }, { regions: ['CA-ON', 'CA-AB'] });
  assert.deepEqual(off.regions.sort(), ['CA-AB', 'CA-ON']);
  assert.equal(off.bundle.programs.length, CA.programs.filter((p) => p.region === 'CA-AB' || p.region === 'CA-ON').length);
  await db.del('bundle:CA');
});

test('an assistant lookup offline can read device copies but never saves', async () => {
  const db = await import('../src/store/db.js');
  const off = async () => { throw new Error('offline'); };
  const r = await loadCountry('US', off, { persist: false, readSaved: true, regions: ['US-MN'] });
  assert.deepEqual(r.regions, ['US-MN']);
  await db.del('region:CA-BC');
  await loadCountry('CA', server().f, { persist: false, regions: ['CA-BC'] });
  assert.equal(await db.get('region:CA-BC'), undefined, 'nothing saved');
});
