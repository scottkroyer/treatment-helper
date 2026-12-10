import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeTools, registerTools, MAX_LIMIT } from '../src/agent/tools.js';

const BUNDLES = {
  US: JSON.parse(readFileSync(new URL('../public/data/US.json', import.meta.url))),
  CA: JSON.parse(readFileSync(new URL('../public/data/CA.json', import.meta.url))),
};
const loads = [];
const shown = [];
const tools = makeTools({
  getBundle: async (c) => { loads.push(c); return BUNDLES[c] || null; },
  lang: () => 'en',
  country: () => 'CA',
  showProgram: (p, c) => shown.push([p.id, c]),
});
const tool = (n) => tools.find((x) => x.name === n);
const run = (n, input) => tool(n).execute(input, { signal: new AbortController().signal });

test('tool definitions are well formed and read-only except show_program', () => {
  assert.deepEqual(tools.map((x) => x.name), ['list_regions', 'find_programs', 'get_crisis_lines', 'show_program']);
  for (const x of tools) {
    assert.ok(x.description.length > 20 && x.inputSchema.type === 'object' && typeof x.execute === 'function');
    assert.match(x.name, /^[a-z_]+$/);
    assert.equal(!!(x.annotations && x.annotations.readOnlyHint), x.name !== 'show_program');
  }
  assert.equal(makeTools({ getBundle: async () => null, lang: () => 'en' }).length, 3, 'no show_program without a callback');
});

test('no tool reads anything saved on the device', () => {
  const code = readFileSync(new URL('../src/agent/tools.js', import.meta.url), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
  assert.deepEqual(code.match(/from '[^']+'/g), ["from '../data/filter.js'"], 'imports only the pure filters');
  assert.doesNotMatch(code, /store|indexedDB|localStorage|myPrograms|papers|tasks|app\.state/);
});

test('list_regions covers both countries and resolves names by language', async () => {
  const all = await run('list_regions', {});
  assert.ok(all.regions.some((r) => r.code === 'US-MN' && r.name === 'Minnesota'));
  assert.ok(all.regions.some((r) => r.code === 'CA-QC'));
  const ca = await run('list_regions', { country: 'CA', language: 'fr' });
  assert.ok(ca.regions.every((r) => r.country === 'CA'));
  assert.ok((await run('list_regions', { country: 'MX' })).error);
});

test('find_programs matches the app filter and validates input', async () => {
  const r = await run('find_programs', { region: 'US-MN', audience: 'women', limit: 5 });
  assert.equal(r.region, 'US-MN');
  assert.ok(r.total >= 19 && r.programs.length === 5);
  assert.ok(r.programs.every((p) => p.region === 'US-MN' && p.audience.gender === 'women_only' && p.id && p.name));
  assert.ok(r.programs.every((p) => Array.isArray(p.sources) && p.verification), 'each record says where it came from');
  const byName = await run('find_programs', { region: 'minnesota', query: 'rochester' });
  assert.equal(byName.region, 'US-MN', 'names resolve, case and accents ignored');
  assert.ok(byName.programs.every((p) => /rochester/i.test(p.city + p.name + (p.address || ''))));
  const qc = await run('find_programs', { region: 'Québec' });
  assert.equal(qc.region, 'CA-QC');
  const both = await run('find_programs', { region: 'US-MN', need: 'both', limit: MAX_LIMIT });
  assert.ok(both.programs.every((p) => p.care.coOccurring === 'yes' || (p.care.substanceUse && p.care.mentalHealth)));
  for (const bad of [{}, { region: 'US-ZZ' }, { region: 'US-MN', need: 'detox' }, { region: 'US-MN', audience: 'x' },
    { region: 'US-MN', youth: 'yes' }, { region: 'US-MN', limit: 0 }, { region: 'US-MN', limit: MAX_LIMIT + 1 }, { region: 'US-MN', query: 5 }]) {
    const out = await run('find_programs', bad);
    assert.equal(typeof out.error, 'string', JSON.stringify(bad));
  }
});

test('get_crisis_lines returns dataset lines only, grouped like the app', async () => {
  const r = await run('get_crisis_lines', { region: 'US-MN', audience: 'lgbtq', youth: true });
  assert.equal(r.emergency, '911');
  const ids = [...r.local, ...r.forYou, ...r.national].map((l) => l.id);
  const known = new Set(BUNDLES.US.crisisLines.map((l) => l.id));
  assert.ok(ids.length && ids.every((id) => known.has(id)), 'nothing outside the dataset');
  assert.ok(r.national.some((l) => l.contacts.some((c) => c.value === '988')));
  assert.ok(r.forYou.length > 0);
  assert.ok((await run('get_crisis_lines', { region: 'nowhere' })).error);
});

test('show_program looks in the app country first and rejects unknown ids', async () => {
  loads.length = 0;
  const caId = BUNDLES.CA.programs.find((p) => p.status === 'active').id;
  const out = await run('show_program', { programId: caId });
  assert.equal(out.shown, caId);
  assert.deepEqual(shown.at(-1), [caId, 'CA']);
  assert.deepEqual(loads, ['CA'], 'did not load the US data to find a Canadian program');
  assert.ok((await run('show_program', { programId: 'nope' })).error);
  assert.ok((await run('show_program', {})).error);
});

test('registerTools: does nothing without WebMCP, registers with one abort signal when present', () => {
  assert.equal(registerTools(tools, {}), null);
  const got = [];
  const doc = { modelContext: { registerTool: (t, o) => { got.push([t.name, o.signal]); return Promise.resolve(); } } };
  const ac = registerTools(tools, doc);
  assert.equal(got.length, tools.length);
  assert.ok(got.every(([, s]) => s === ac.signal));
  const throws = { modelContext: { registerTool: () => { throw new Error('old API'); } } };
  assert.ok(registerTools(tools, throws), 'a throwing registerTool does not break the app');
});
