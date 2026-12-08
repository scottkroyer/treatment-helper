import { defineConfig } from 'vite';
import { readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';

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
    transformIndexHtml(html) {
      return html.replace('<!--%CSP%-->', '<meta http-equiv="Content-Security-Policy" content="' + CSP + '">');
    },
    closeBundle() {
      const files = walk(outDir).map((p) => relative(outDir, p).split('\\').join('/'))
        // og-image.png is only for link previews made by other sites, so it is not cached for offline use.
        .filter((f) => f !== 'sw.js' && f !== 'og-image.png' && !f.startsWith('data/'));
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

export default defineConfig({
  base: './',
  build: { target: 'es2020', modulePreload: { polyfill: false } },
  plugins: [privacyAndOffline()],
});
