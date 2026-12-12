import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeTools, registerTools, MAX_LIMIT } from '../src/agent/tools.js';

const BUNDLES = {
  US: JSON.parse(readFileSync(new URL('../public/data/US.json', import.meta.url))),
  CA: JSON.parse(readFileSync(new URL('../public/data/CA.json', import.meta.url))),
};
const FALLBACK = [{ id: 'fb:911', name: { en: '911' }, scope: { level: 'national' }, contacts: [{ kind: 'call', value: '911' }], status: 'active' }];
const loads = [];
const shown = [];
// Like the app: without a region a bundle has no programs (they are fetched by state or province).
const sliced = (c, region) => BUNDLES[c] && { ...BUNDLES[c], programs: region ? BUNDLES[c].programs.filter((p) => p.region === region) : [] };
const tools = makeTools({
  getBundle: async (c, region) => { loads.push(region ? c + ':' + region : c); return sliced(c, region) || null; },
  lang: () => 'en',
  country: () => 'CA',
  region: () => 'CA-AB',
  fallbackLines: FALLBACK,
  showProgram: (p, c) => { shown.push([p.id, c]); return p.region === 'CA-AB' || p.region === 'US-MN' ? {} : { error: 'other region' }; },
});
const offline = makeTools({ getBundle: async () => null, lang: () => 'en', fallbackLines: FALLBACK });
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
  assert.deepEqual(code.match(/from '[^']+'/g), ["from '../data/filter.js'", "from '../data/search.js'"], 'imports only the pure filters');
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
  loads.length = 0;
  const qc = await run('find_programs', { region: 'Québec' });
  assert.equal(qc.region, 'CA-QC');
  assert.deepEqual(loads, ['CA', 'CA:CA-QC'], 'a name is looked up in the app country first, then only that region\'s programs load');
  assert.equal((await run('find_programs', { region: 'Ile du Prince Edouard' })).region, 'CA-PE', 'hyphens and accents optional');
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
  const ctl = [...r.national, ...r.forYou].find((l) => l.id === BUNDLES.US.crisisLines.find((x) => (x.contacts || []).some((c) => c.keyword)).id);
  assert.ok(ctl && ctl.contacts.some((c) => c.keyword), 'text keywords (HOME, START...) are kept');
  const badAud = await run('get_crisis_lines', { region: 'US-MN', audience: 'kids' });
  assert.ok(badAud.error && badAud.emergency === '911' && badAud.national.length, 'bad input still gets the built-in numbers');
  const bad = await run('get_crisis_lines', { region: 'nowhere' });
  assert.ok(bad.error && bad.emergency === '911' && Array.isArray(bad.national), 'an unknown region still gets the built-in numbers');
});

test('offline: says the data could not load, and crisis lines fall back to the built-in numbers', async () => {
  const run2 = (n, i) => offline.find((x) => x.name === n).execute(i, {});
  const f = await run2('find_programs', { region: 'US-MN' });
  assert.match(f.error, /could not be loaded/);
  const c = await run2('get_crisis_lines', { region: 'US-MN' });
  assert.match(c.error, /could not be loaded/);
  assert.equal(c.emergency, '911');
  assert.deepEqual(c.national.map((l) => l.id), ['fb:911']);
});

test('show_program looks in the app country first and rejects unknown ids', async () => {
  loads.length = 0;
  const caId = BUNDLES.CA.programs.find((p) => p.status === 'active' && p.region === 'CA-AB').id;
  const out = await run('show_program', { programId: caId });
  assert.equal(out.shown, caId);
  assert.deepEqual(shown.at(-1), [caId, 'CA']);
  assert.deepEqual(loads, ['CA:CA-AB'], 'loads only the app region, not the US data, to find a Canadian program');
  assert.ok((await run('show_program', { programId: 'nope' })).error);
  const onId = BUNDLES.CA.programs.find((p) => p.status === 'active' && p.region === 'CA-ON').id;
  assert.match((await run('show_program', { programId: onId })).error, /CA-AB, the state or province picked in the app/, 'a program outside the app region: says which region is picked');
  const noRegion = makeTools({ getBundle: async (c, r) => sliced(c, r), lang: () => 'en', country: () => 'CA', region: () => '', showProgram: () => ({}) });
  assert.match((await noRegion.find((x) => x.name === 'show_program').execute({ programId: onId })).error, /not picked a state or province/);
  assert.ok((await run('show_program', {})).error);
  const usId = BUNDLES.US.programs.find((p) => p.status === 'active').id;
  loads.length = 0;
  assert.ok((await run('show_program', { programId: usId })).error, 'only looks in the app country');
  assert.deepEqual(loads, ['CA:CA-AB']);
});

test('registerTools: does nothing without WebMCP, registers with one abort signal when present', () => {
  assert.equal(registerTools(tools, {}, {}), null);
  const old = []; registerTools(tools, {}, { modelContext: { registerTool: (t) => old.push(t.name) } });
  assert.equal(old.length, tools.length, 'falls back to the older navigator.modelContext');
  const got = [];
  const doc = { modelContext: { registerTool: (t, o) => { got.push([t.name, o.signal]); return Promise.resolve(); } } };
  const ac = registerTools(tools, doc);
  assert.equal(got.length, tools.length);
  assert.ok(got.every(([, s]) => s === ac.signal));
  const throws = { modelContext: { registerTool: () => { throw new Error('old API'); } } };
  assert.ok(registerTools(tools, throws), 'a throwing registerTool does not break the app');
});
