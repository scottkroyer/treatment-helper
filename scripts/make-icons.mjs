// Regenerates the PNG app icons from brand/logo-mark.svg. Run by hand after changing the mark:
//   node scripts/make-icons.mjs
// Needs Playwright with Chromium installed somewhere Node can find it. Not part of the build or CI;
// the PNGs it writes are committed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BG = '#f3f5f7'; // same as the app background and manifest background_color
// Paths are from the repo root, wherever the script is run from.
const root = (p) => fileURLToPath(new URL('../' + p, import.meta.url));
const svg = readFileSync(root('brand/logo-mark.svg'), 'utf8');
const src = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');

// [file, size in px, share of the square the mark fills]
// Maskable icons keep the mark inside the 80% safe circle, so it is drawn smaller.
const ICONS = [
  ['public/apple-touch-icon.png', 180, 0.78],
  ['public/icon-192.png', 192, 0.78],
  ['public/icon-512.png', 512, 0.78],
  ['public/icon-maskable-512.png', 512, 0.6],
];

const browser = await chromium.launch();
try {
  for (const [file, size, fill] of ICONS) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    const m = Math.round(size * fill);
    await page.setContent('<body style="margin:0;width:' + size + 'px;height:' + size + 'px;background:' + BG +
      ';display:flex;align-items:center;justify-content:center"><img src="' + src + '" width="' + m + '" height="' + m + '"></body>');
    await page.locator('img').evaluate((img) => img.decode());
    await page.screenshot({ path: root(file), omitBackground: false });
    await page.close();
    console.log('wrote', file);
  }
} finally {
  await browser.close();
}
