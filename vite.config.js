import { defineConfig } from 'vite';
import { readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { buildRegionPages, DIR as REGION_DIR } from './scripts/region-pages.mjs';
import { splitDataset, PARTS_DIR } from './scripts/split-data.mjs';

// Strict policy: everything from this site only, no third-party requests of any kind.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

// The public address of the site. Used only for files crawlers need as absolute URLs
// (sitemap.xml, robots.txt, llms.txt, region page canonicals). Must match og:url, og:image and the JSON-LD url in index.html.
export const SITE_URL = 'https://treatmenthelp.org/';
// Built for search engines and AI assistants only, so not cached for offline use.
const CRAWLER_FILES = ['robots.txt', 'sitemap.xml', 'llms.txt'];

/** robots.txt, sitemap.xml and llms.txt. Crawlers read robots.txt only at a host's root. */
export function crawlerFiles(site = SITE_URL, today = new Date().toISOString().slice(0, 10), pages = []) {
  return {
    'robots.txt': ['# All crawlers welcome, including AI search. Nothing here is personal: what people save stays in their browser.',
      'User-agent: *', 'Allow: /', '', 'Sitemap: ' + site + 'sitemap.xml', ''].join('\n'),
    'sitemap.xml': ['<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...['', ...pages].map((p) => '  <url><loc>' + site + p + '</loc><lastmod>' + today + '</lastmod></url>'),
      '</urlset>', ''].join('\n'),
    'llms.txt': ['# Treatment Help', '',
      '> Free web app for finding substance use and mental health treatment programs in every US state and DC, and every Canadian province and territory, especially programs that treat both together (co-occurring). It also helps people keep track of calls and next steps. English, French, Spanish and Simplified Chinese.', '',
      'Not medical advice and not a referral service. In immediate danger, call 911. For a mental health or substance use crisis in the US or Canada, call or text 988.', '',
      'Everything a person saves (their list, calls, appointments, notes) stays in their own browser. There are no accounts and no tracking.', '',
      '## Data', '',
      '- [Dataset manifest](' + site + 'data/manifest.json): lists the current dataset version and one bundle per country.',
      '- [US programs and crisis lines](' + site + 'data/US.json): large JSON file (programs, crisis lines, regions).',
      '- [Canada programs and crisis lines](' + site + 'data/CA.json)',
      '- [Programs and crisis lines by state and province](' + site + 'regions/): plain HTML, one page per region.',
      '- Sources: SAMHSA FindTreatment.gov for most US programs; official federal, provincial, territorial and program pages for Canada and for crisis lines. Each record carries its source and verification date. Listings can be out of date: call to confirm.', '',
      '## For AI assistants in the browser', '',
      '- The app offers WebMCP tools (document.modelContext): list_regions, find_programs, get_crisis_lines, show_program. They read only the public dataset.', ''].join('\n'),
  };
}

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Build-only: inject CSP meta, then write sw.js with a versioned precache list of every built file. */
function privacyAndOffline() {
  let outDir = 'dist';
  return {
    name: 'privacy-and-offline',
    apply: 'build',
    configResolved(c) { outDir = c.build.outDir; },
    generateBundle() {
      // lastmod = when the dataset was generated, so it changes only when the listings do.
      const generated = String(JSON.parse(readFileSync('public/data/manifest.json', 'utf8')).generatedAt || '').slice(0, 10) || undefined;
      // One static page per region, built from the same dataset files the app loads.
      const bundles = { US: JSON.parse(readFileSync('public/data/US.json', 'utf8')), CA: JSON.parse(readFileSync('public/data/CA.json', 'utf8')) };
      const pages = buildRegionPages(bundles, { site: SITE_URL, csp: CSP });
      Object.entries(pages).forEach(([fileName, source]) => this.emitFile({ type: 'asset', fileName, source }));
      const urls = Object.keys(pages).map((f) => f.replace(/index\.html$/, '')).sort();
      Object.entries(crawlerFiles(SITE_URL, generated, urls)).forEach(([fileName, source]) => this.emitFile({ type: 'asset', fileName, source }));
    },
    transformIndexHtml(html) {
      return html.replace('<!--%CSP%-->', '<meta http-equiv="Content-Security-Policy" content="' + CSP + '">');
    },
    closeBundle() {
      const files = walk(outDir).map((p) => relative(outDir, p).split('\\').join('/'))
        // og-image.png is only for link previews made by other sites, so it is not cached for offline use.
        .filter((f) => f !== 'sw.js' && f !== 'og-image.png' && !CRAWLER_FILES.includes(f) && !f.startsWith('data/') && !f.startsWith(REGION_DIR));
      const hash = createHash('sha256');
      files.sort().forEach((f) => hash.update(f).update(readFileSync(join(outDir, f))));
      const version = hash.digest('hex').slice(0, 12);
      const tpl = readFileSync('sw/sw.js', 'utf8');
      writeFileSync(join(outDir, 'sw.js'), tpl
        .replace('__VERSION__', version)
        .replace('__PRECACHE__', JSON.stringify(['./', ...files])));
    },
  };
}

/**
 * The dataset split into a small core file per country plus one file per state or province
 * (see scripts/split-data.mjs), so the app downloads only the place the person picked.
 * Emitted at build time and served from memory by the dev server; public/data stays the full dataset.
 */
function datasetParts() {
  let parts = null;
  const get = () => (parts ||= splitDataset('public/data'));
  return {
    name: 'dataset-parts',
    configureServer(server) {
      server.watcher.add('public/data');
      const reset = (f) => { if (f.split('\\').join('/').includes('public/data/')) parts = null; };
      ['change', 'add', 'unlink'].forEach((ev) => server.watcher.on(ev, reset));
      server.middlewares.use((req, res, next) => {
        let path;
        try { path = decodeURIComponent((req.url || '').split('?')[0]); } catch { return next(); }
        const i = path.indexOf('/' + PARTS_DIR);
        if (i < 0) return next();
        const files = get(), name = path.slice(i + 1 + PARTS_DIR.length);
        const buf = Object.hasOwn(files, name) ? files[name] : null;
        if (!buf) { res.statusCode = 404; return res.end(); }
        res.setHeader('Content-Type', 'application/json');
        res.end(buf);
      });
    },
    generateBundle() {
      Object.entries(splitDataset('public/data')).forEach(([f, source]) => this.emitFile({ type: 'asset', fileName: PARTS_DIR + f, source }));
    },
  };
}

// Shown in reports from the About form: package version plus the commit, so a report names the build it came from.
const APP_VERSION = JSON.parse(readFileSync('package.json', 'utf8')).version + '+' + (process.env.GITHUB_SHA || 'local').slice(0, 7);

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  build: { target: 'es2020', modulePreload: { polyfill: false } },
  plugins: [datasetParts(), privacyAndOffline()],
});
