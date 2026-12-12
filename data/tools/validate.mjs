#!/usr/bin/env node
// Validate built bundles in dist/ against schema/dataset.schema.json plus rules
// JSON Schema can't express. Zero dependencies, so the scheduled job needs only Node.
//
//   node tools/validate.mjs [distDir] [--previous prevDistDir] [--max-removed-pct 5]
//
// Exit code 1 on any error. Warnings are printed but don't fail the run.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i > -1 ? args[i + 1] : dflt; };
const distDir = args[0] && !args[0].startsWith('--') ? args[0] : join(root, 'dist');
const prevDir = opt('--previous', null);
const maxRemovedPct = Number(opt('--max-removed-pct', 5));
const STALE_DAYS = Number(opt('--stale-days', 365));

const schema = JSON.parse(readFileSync(join(root, 'schema/dataset.schema.json'), 'utf8'));
const errors = [], warnings = [];
const err = (p, m) => errors.push(`${p}: ${m}`);
const warn = (p, m) => warnings.push(`${p}: ${m}`);

// ---- minimal JSON Schema (the subset our schema uses) ----
function resolve(ref) { return ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], schema); }
function typeOf(v) { return Array.isArray(v) ? 'array' : v === null ? 'null' : Number.isInteger(v) ? 'integer' : typeof v; }
function check(s, v, p) {
  if (s.$ref) return check(resolve(s.$ref), v, p);
  if (s.type) {
    const t = typeOf(v);
    const ok = s.type === t || (s.type === 'number' && t === 'integer');
    if (!ok) return err(p, `expected ${s.type}, got ${t}`);
  }
  if (s.enum && !s.enum.includes(v)) err(p, `"${v}" not in [${s.enum.join(', ')}]`);
  if (typeof v === 'string') {
    if (s.minLength && v.length < s.minLength) err(p, 'too short');
    if (s.pattern && !new RegExp(s.pattern).test(v)) err(p, `"${v}" does not match ${s.pattern}`);
    if (s.format === 'uri' && !/^https:\/\//.test(v)) err(p, `"${v}" must be an https URL`);
  }
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) err(p, `< ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) err(p, `> ${s.maximum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems && v.length < s.minItems) err(p, `needs at least ${s.minItems} item(s)`);
    if (s.uniqueItems && new Set(v.map(x => JSON.stringify(x))).size !== v.length) err(p, 'duplicate items');
    if (s.items) v.forEach((x, i) => check(s.items, x, `${p}[${i}]`));
  }
  if (typeOf(v) === 'object') {
    for (const k of s.required || []) if (!(k in v)) err(p, `missing "${k}"`);
    for (const [k, x] of Object.entries(v)) {
      if (s.properties && s.properties[k]) check(s.properties[k], x, `${p}.${k}`);
      else if (s.additionalProperties === false) err(p, `unknown field "${k}"`);
    }
  }
}

// ---- semantic rules ----
const today = new Date().toISOString().slice(0, 10);
const daysAgo = d => (Date.parse(today) - Date.parse(d)) / 864e5;
const PHONE = /^(\+1\d{10}|\d{3,7})$/;

function semantic(b, file) {
  const regionCodes = new Set(b.regions.map(r => r.code));
  const sourceIds = new Set(b.sources.map(s => s.id));
  const ids = new Set();
  for (const r of b.regions) if (!r.code.startsWith(b.country + '-')) err(file, `region ${r.code} not in country ${b.country}`);

  const common = (rec, p) => {
    if (ids.has(rec.id)) err(p, `duplicate id ${rec.id}`); ids.add(rec.id);
    for (const s of rec.sourceIds) if (!sourceIds.has(s)) err(p, `unknown source "${s}"`);
    for (const c of rec.contacts) {
      if (['call', 'text', 'tty'].includes(c.kind) && !PHONE.test(c.value)) err(p, `bad phone "${c.value}" (E.164 +1XXXXXXXXXX or 3-7 digit short code)`);
      if (['chat', 'web'].includes(c.kind) && !/^https:\/\//.test(c.value)) err(p, `chat/web contact must be https`);
    }
    const a = rec.audience;
    if (a.ageMin !== undefined && a.ageMax !== undefined && a.ageMin > a.ageMax) err(p, 'ageMin > ageMax');
    if (a.youth === 'adults_only' && a.ageMax !== undefined && a.ageMax < 18) err(p, 'adults_only but ageMax < 18');
    const v = rec.verification;
    if (v.lastVerified > today) err(p, `lastVerified ${v.lastVerified} is in the future`);
    else if (daysAgo(v.lastVerified) > STALE_DAYS) warn(p, `not verified in ${STALE_DAYS}+ days`);
    if (v.level === 'unconfirmed') warn(p, `unconfirmed: ${v.note || 'no note'}`);
  };

  b.crisisLines.forEach((c, i) => {
    const p = `${file} crisisLines[${i}] ${c.id}`;
    common(c, p);
    if (c.scope.level !== 'national' && !(c.scope.regions || []).length) err(p, 'non-national line needs scope.regions');
    for (const r of c.scope.regions || []) if (!regionCodes.has(r)) err(p, `unknown region ${r}`);
    for (const l of c.languagesSometimes || []) if (!c.languages.includes(l)) err(p, `languagesSometimes ${l} is not in languages`);
    if (c.is24x7 && !/24\/7/.test(c.hours.en)) warn(p, 'is24x7 true but hours text does not say 24/7');
  });
  if (!b.crisisLines.some(c => c.contacts.some(x => x.value === '988') && c.status === 'active'))
    err(file, '988 must be present and active');

  const aliasOwner = new Map();
  b.programs.forEach((r, i) => {
    const p = `${file} programs[${i}] ${r.id}`;
    common(r, p);
    if (!regionCodes.has(r.region)) err(p, `unknown region ${r.region}`);
    if (r.status === 'active' && !r.contacts.some(c => c.kind === 'call')) err(p, 'active program needs a phone number');
    if (r.care.coOccurring === 'yes' && !(r.care.substanceUse && r.care.mentalHealth)) err(p, 'coOccurring yes needs substanceUse and mentalHealth true');
    if (!r.care.substanceUse && !r.care.mentalHealth) warn(p, 'neither substanceUse nor mentalHealth set');
    if (r.status !== 'active' && !r.statusSince) err(p, 'tombstone needs statusSince');
    if (!r.address && (r.addressConfirmed !== undefined || r.addressNote || r.addressSource)) err(p, 'address metadata without address');
    if (r.addressConfirmed === false && !r.addressNote) err(p, 'addressConfirmed false needs addressNote');
    if (r.addressConfirmed === true) warn(p, 'omit addressConfirmed when the address is confirmed');
    for (const a of r.aliases || []) {
      if (aliasOwner.has(a)) err(p, `alias ${a} also on ${aliasOwner.get(a)}`);
      aliasOwner.set(a, r.id);
    }
  });
  for (const a of aliasOwner.keys()) if (ids.has(a)) err(file, `alias ${a} collides with a live id`);

  const loIds = new Set();
  (b.localOffices || []).forEach((o, i) => {
    const p = `${file} localOffices[${i}] ${o.id}`;
    if (loIds.has(o.id)) err(p, `duplicate id ${o.id}`); loIds.add(o.id);
    if (!regionCodes.has(o.region)) err(p, `unknown region ${o.region}`);
    if (o.phone !== undefined && !PHONE.test(o.phone)) err(p, `bad phone "${o.phone}" (E.164 +1XXXXXXXXXX or 3-7 digit short code)`);
    if (o.kind === 'intake_line' && !o.phone) err(p, 'intake_line needs a phone');
    const v = o.verification;
    if (v.level === 'imported') err(p, 'local offices are hand-checked; use official_source or unconfirmed');
    if (v.lastVerified > today) err(p, `lastVerified ${v.lastVerified} is in the future`);
    else if (daysAgo(v.lastVerified) > STALE_DAYS) warn(p, `not verified in ${STALE_DAYS}+ days`);
    if (v.level === 'unconfirmed') warn(p, `unconfirmed: ${v.note || 'no note'}`);
  });
  // A region served only by one area-limited record leaves people elsewhere in it with nothing that fits.
  for (const r of b.regions) {
    const recs = (b.localOffices || []).filter(o => o.region === r.code);
    if (recs.length === 1 && recs[0].area) warn(file, `${r.code} only has a record for ${recs[0].area}; the rest of the region has none`);
  }
  const missing = b.regions.map(r => r.code).filter(c => !(b.localOffices || []).some(o => o.region === c));
  if (b.localOffices && missing.length) warn(file, `no local office for ${missing.join(', ')}`);
  return { ids, aliases: aliasOwner, loIds };
}

// ---- run ----
const manifest = JSON.parse(readFileSync(join(distDir, 'manifest.json'), 'utf8'));
for (const entry of manifest.bundles) {
  const file = entry.file;
  const b = JSON.parse(readFileSync(join(distDir, file), 'utf8'));
  const before = errors.length;
  check(schema, b, file);
  if (b.schemaVersion !== manifest.schemaVersion) err(file, 'schemaVersion differs from manifest');
  if (b.datasetVersion !== manifest.datasetVersion) err(file, 'datasetVersion differs from manifest');
  if (errors.length > before) continue; // semantic checks assume structure is right
  const { ids, aliases, loIds } = semantic(b, file);

  // Continuity: an id published before must never vanish. It can stay, become a
  // tombstone (status closed/unlisted), or be listed in another record's aliases.
  if (prevDir && existsSync(join(prevDir, file))) {
    const prev = JSON.parse(readFileSync(join(prevDir, file), 'utf8'));
    let removed = 0;
    for (const r of [...prev.programs, ...prev.crisisLines, ...(prev.localOffices || [])]) {
      if (!ids.has(r.id) && !aliases.has(r.id) && !loIds.has(r.id)) err(file, `id ${r.id} disappeared; keep it as a tombstone or alias`);
    }
    const prevActive = prev.programs.filter(r => r.status === 'active').length;
    const nowActive = b.programs.filter(r => r.status === 'active').length;
    removed = prevActive - nowActive;
    if (prevActive && removed / prevActive * 100 > maxRemovedPct)
      err(file, `${removed} of ${prevActive} active programs dropped (> ${maxRemovedPct}%). Likely a bad import; needs a human.`);
  }
}

for (const w of warnings) console.warn('warn  ' + w);
for (const e of errors) console.error('ERROR ' + e);
console.log(`${errors.length} error(s), ${warnings.length} warning(s)`);
process.exit(errors.length ? 1 : 0);
