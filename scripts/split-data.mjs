// Splits each country bundle in public/data into small files the app can fetch as needed:
// one "core" file per country (regions, crisis lines, local offices, sources: everything but programs)
// and one file of programs per state or province. Run at build time (and served by the dev server),
// so the dataset itself (manifest.json + {country}.json, written by the refresh process) is unchanged
// and can still be replaced on its own.
//
// Layout written under data/parts/:
//   index.json                       fetched every visit (no-cache); lists every part with its sha256
//   {CC}-core.{hash8}.json           a country's bundle with "programs": []
//   {CC-RR}.{hash8}.json             {schemaVersion, datasetVersion, country, region, programs}
// Part names carry a content hash, so a part never changes under the same name.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export const PARTS_DIR = 'data/parts/';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * @param {string} dir folder with manifest.json and the bundles it lists (public/data)
 * @returns {Record<string, Buffer>} file name (under data/parts/) -> contents
 */
export function splitDataset(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const files = {};
  const add = (name, obj) => {
    const buf = Buffer.from(JSON.stringify(obj));
    const hex = sha(buf);
    const file = name + '.' + hex.slice(0, 8) + '.json';
    files[file] = buf;
    return { file, bytes: buf.length, sha256: hex };
  };
  const index = {
    schemaVersion: manifest.schemaVersion,
    datasetVersion: manifest.datasetVersion,
    generatedAt: manifest.generatedAt,
    countries: {},
  };
  for (const entry of manifest.bundles || []) {
    const bundle = JSON.parse(readFileSync(join(dir, entry.file), 'utf8'));
    const { programs = [], ...rest } = bundle;
    const byRegion = new Map((bundle.regions || []).map((r) => [r.code, []]));
    programs.forEach((p) => {
      if (!byRegion.has(p.region)) byRegion.set(p.region, []);
      byRegion.get(p.region).push(p);
    });
    const core = add(entry.country + '-core', { ...rest, programs: [] });
    const regions = {};
    [...byRegion.keys()].sort().forEach((code) => {
      const list = byRegion.get(code);
      regions[code] = {
        ...add(code, { schemaVersion: bundle.schemaVersion, datasetVersion: bundle.datasetVersion, country: bundle.country, region: code, programs: list }),
        programs: list.length,
      };
    });
    index.countries[entry.country] = { source: { file: entry.file, sha256: entry.sha256 }, core, regions };
  }
  files['index.json'] = Buffer.from(JSON.stringify(index));
  return files;
}
