#!/usr/bin/env node
// App-side check of the dataset files the app will serve: manifest present, schema major known,
// each bundle's sha256/bytes match the manifest, country and versions agree.
// The full schema validation lives with the dataset tooling (dataset thread); this guards the build.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const dir = process.argv[2] || 'public/data';
const fail = (m) => { console.error('check-data: ' + m); process.exit(1); };
let manifest;
try { manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')); } catch (e) { fail('cannot read manifest.json: ' + e.message); }
if (String(manifest.schemaVersion).split('.')[0] !== '1') fail('unknown schema major ' + manifest.schemaVersion);
if (!Array.isArray(manifest.bundles) || !manifest.bundles.length) fail('manifest has no bundles');
for (const b of manifest.bundles) {
  const buf = readFileSync(join(dir, b.file));
  const hex = createHash('sha256').update(buf).digest('hex');
  if (hex !== b.sha256) fail(b.file + ': sha256 mismatch');
  if (b.bytes != null && b.bytes !== buf.length) fail(b.file + ': byte count mismatch');
  const j = JSON.parse(buf.toString('utf8'));
  if (j.country !== b.country) fail(b.file + ': country mismatch');
  if (j.datasetVersion !== manifest.datasetVersion) fail(b.file + ': datasetVersion mismatch');
  if (j.schemaVersion !== manifest.schemaVersion) fail(b.file + ': schemaVersion mismatch');
  console.log('check-data: ' + b.file + ' ok (' + j.programs.length + ' programs, ' + j.crisisLines.length + ' crisis lines)');
}
