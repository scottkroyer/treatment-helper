#!/usr/bin/env node
// Build the shipped bundles from source files.
//
//   node tools/build.mjs [--previous prevDistDir] [--out dist]
//
// Inputs (all under src/):
//   regions.json                     region codes + translated names
//   crisis-lines/<COUNTRY>.json      hand-maintained crisis lines (small, curated)
//   local-offices/<COUNTRY>.json     hand-maintained county / health authority coverage offices (optional)
//   imports/<sourceId>/*.json        normalized bulk imports, written by tools/import-*.mjs
//                                    shape: { source: {...}, programs: [program, ...] }
//   overlays/programs/*.json         hand-curated layer, never touched by imports:
//     records:  full program records that no bulk source has (ids start cur:)
//     patches:  [{ id, set: {field: value}, reason }]   shallow-merge onto an imported record
//     links:    [{ curatedId, importedId, reason }]       curated record matched to an import:
//                                                        imported id wins, curated fields win,
//                                                        curated id becomes an alias
//     suppress: [{ id, reason }]                          hide an imported record (status unlisted)
//
// Merge order: imports -> links -> patches -> records -> suppress -> tombstones from previous.
// Output: dist/manifest.json, dist/US.json, dist/CA.json
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i > -1 ? args[i + 1] : d; };
const outDir = opt('--out', join(root, 'dist'));
const prevDir = opt('--previous', null);
const SCHEMA_VERSION = '1.1.0';
const read = p => JSON.parse(readFileSync(p, 'utf8'));
const jsonFiles = d => existsSync(d) ? readdirSync(d).filter(f => f.endsWith('.json')).map(f => join(d, f)) : [];
const now = new Date();
const today = now.toISOString().slice(0, 10);

const regions = read(join(root, 'src/regions.json'));
const prevManifest = prevDir && existsSync(join(prevDir, 'manifest.json')) ? read(join(prevDir, 'manifest.json')) : null;
let seq = 1;
const datePart = today.replaceAll('-', '.');
if (prevManifest && prevManifest.datasetVersion.startsWith(datePart)) seq = Number(prevManifest.datasetVersion.split('-')[1]) + 1;
const datasetVersion = `${datePart}-${seq}`;

const log = [];
function buildCountry(country) {
  const sources = new Map();
  const addSources = list => (list || []).forEach(s => sources.set(s.id, s));
  const crisis = read(join(root, `src/crisis-lines/${country}.json`));
  addSources(crisis.sources);

  // 1. imports
  const programs = new Map();
  const importDir = join(root, 'src/imports');
  for (const srcDir of existsSync(importDir) ? readdirSync(importDir) : []) {
    for (const f of jsonFiles(join(importDir, srcDir))) {
      const imp = read(f);
      addSources([imp.source]);
      for (const p of imp.programs) if (p.region.startsWith(country + '-')) programs.set(p.id, p);
    }
  }
  const imported = programs.size;

  // 2-5. overlays
  for (const f of jsonFiles(join(root, 'src/overlays/programs'))) {
    const ov = read(f);
    if (!ov.overlayFor.startsWith(country + '-')) continue;
    addSources(ov.sources);
    if (!sources.has('curated')) sources.set('curated', { id: 'curated', name: 'Treatment Help curated entries', url: 'https://github.com/scottkroyer/treatment-helper', license: 'curated (project)', retrievedAt: today });
    const byCurId = new Map((ov.records || []).map(r => [r.id, r]));
    for (const l of ov.links || []) {
      const imp = programs.get(l.importedId), cur = byCurId.get(l.curatedId);
      if (!imp || !cur) { log.push(`link ${l.curatedId} -> ${l.importedId} skipped: missing side (import dropped?)`); continue; }
      const { id, aliases = [], sourceIds = [], ...curFields } = cur;
      programs.set(imp.id, { ...imp, ...curFields, id: imp.id, curated: true,
        aliases: [...new Set([...(imp.aliases || []), id, ...aliases])],
        sourceIds: [...new Set([...imp.sourceIds, ...sourceIds])] });
      byCurId.delete(l.curatedId);
    }
    for (const pt of ov.patches || []) {
      const imp = programs.get(pt.id);
      if (!imp) { log.push(`patch ${pt.id} skipped: not in imports`); continue; }
      programs.set(pt.id, { ...imp, ...pt.set, curated: true, sourceIds: [...new Set([...imp.sourceIds, 'curated'])] });
    }
    for (const r of byCurId.values()) programs.set(r.id, r);
    for (const s of ov.suppress || []) {
      const imp = programs.get(s.id);
      if (imp && imp.status === 'active') programs.set(s.id, { ...imp, status: 'unlisted', statusSince: today });
    }
  }

  // 6. tombstones: anything published before that is now missing stays, marked unlisted,
  //    so a person's saved tracking still shows its name and phone.
  let tombstoned = 0;
  if (prevDir && existsSync(join(prevDir, `${country}.json`))) {
    const prev = read(join(prevDir, `${country}.json`));
    const aliased = new Set([...programs.values()].flatMap(p => p.aliases || []));
    for (const p of prev.programs) {
      if (!programs.has(p.id) && !aliased.has(p.id)) {
        programs.set(p.id, p.status === 'active' ? { ...p, status: 'unlisted', statusSince: today } : p);
        for (const s of p.sourceIds) if (!sources.has(s)) { const ps = prev.sources.find(x => x.id === s); if (ps) sources.set(s, ps); }
        tombstoned++;
      }
    }
  }

  // sourceRecordId only matters for matching on refresh; the device never shows it, so keep it out of dist.
  for (const [id, p] of programs) if ('sourceRecordId' in p) { const { sourceRecordId, ...rest } = p; programs.set(id, rest); }
  const list = [...programs.values()].sort((a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name));
  const loFile = join(root, `src/local-offices/${country}.json`);
  const localOffices = existsSync(loFile) ? [...(read(loFile).localOffices || [])]
    .sort((a, b) => a.region.localeCompare(b.region) || (a.area || '').localeCompare(b.area || '') || a.id.localeCompare(b.id)) : [];
  log.push(`${country}: ${imported} imported, ${list.length} programs total, ${tombstoned} tombstoned, ${crisis.crisisLines.length} crisis lines, ${localOffices.length} local offices`);
  return {
    schemaVersion: SCHEMA_VERSION, datasetVersion, country, generatedAt: now.toISOString(),
    sources: [...sources.values()], regions: regions[country],
    crisisLines: [...crisis.crisisLines].sort((a, b) => (b.priority || 0) - (a.priority || 0)),
    programs: list,
    localOffices,
  };
}

mkdirSync(outDir, { recursive: true });
const bundles = [];
for (const country of ['US', 'CA']) {
  const b = buildCountry(country);
  const text = JSON.stringify(b);
  const file = `${country}.json`;
  writeFileSync(join(outDir, file), text);
  bundles.push({ country, file, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'),
    counts: { programs: b.programs.filter(p => p.status === 'active').length, crisisLines: b.crisisLines.length, localOffices: b.localOffices.length } });
}
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, datasetVersion, generatedAt: now.toISOString(), bundles }, null, 1));
log.forEach(l => console.log(l));
console.log(`datasetVersion ${datasetVersion} -> ${outDir}`);
