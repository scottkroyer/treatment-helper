import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCountry } from '../src/data/load.js';

const files = {
  'data/manifest.json': readFileSync(new URL('../public/data/manifest.json', import.meta.url)),
  'data/US.json': readFileSync(new URL('../public/data/US.json', import.meta.url)),
};
const res = (buf) => ({ ok: true, status: 200, json: async () => JSON.parse(buf.toString()), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) });
const fake = (over = {}) => async (url) => { const f = over[url] || files[url]; if (!f) return { ok: false, status: 404 }; return res(f); };

test('loads a bundle whose hash matches, then keeps it when a tampered one arrives', async () => {
  const good = await loadCountry('US', fake());
  assert.equal(good.stale, false);
  assert.equal(good.bundle.programs.length, JSON.parse(files['data/US.json']).programs.length);
  assert.ok(good.bundle.programs.some((p) => p.id === 'cur:mn-wayside' || (p.aliases || []).includes('cur:mn-wayside')));
  const m = JSON.parse(files['data/manifest.json']);
  m.datasetVersion = '2099.01.01-1';
  const tampered = Buffer.from(files['data/US.json'].toString().replace('Wayside', 'Evil'));
  const r = await loadCountry('US', fake({ 'data/manifest.json': Buffer.from(JSON.stringify(m)), 'data/US.json': tampered }));
  assert.equal(r.stale, true);
  assert.match(r.error, /hash/);
  assert.ok(r.bundle.programs.some((p) => p.name.includes('Wayside')), 'last good bundle kept');
});

test('offline falls back to last good copy', async () => {
  const r = await loadCountry('US', async () => { throw new Error('offline'); });
  assert.equal(r.stale, true);
  assert.equal(r.bundle.country, 'US');
});
