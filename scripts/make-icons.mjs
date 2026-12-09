// Regenerates the PNG app icons (home screen / install) from Scott's logo, brand/logo-full-384.png.
// Run by hand after changing the logo:
//   node scripts/make-icons.mjs
// Needs Playwright with Chromium installed somewhere Node can find it. Not part of the build or CI;
// the PNGs it writes are committed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

// Same light green-grey as the favicon disc. Icons are opaque: iOS fills transparent pixels with black.
const BG = '#eef2ee';
// Paths are from the repo root, wherever the script is run from.
const root = (p) => fileURLToPath(new URL('../' + p, import.meta.url));
const src = 'data:image/png;base64,' + readFileSync(root('brand/logo-full-384.png')).toString('base64');

// [file, size in px, share of the square the logo fills]
// The logo is round. Maskable icons keep it inside the 80% safe circle, so it is drawn smaller.
const ICONS = [
  ['public/apple-touch-icon.png', 180, 0.86],
  ['public/icon-192.png', 192, 0.86],
  ['public/icon-512.png', 512, 0.86],
  ['public/icon-maskable-512.png', 512, 0.76],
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
