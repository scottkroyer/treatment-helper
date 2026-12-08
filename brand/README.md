# Brand sources

Not shipped. Masters for the app's logo and icons.

- `logo-mark.svg`: the simple heart-and-compass mark, hand-built from Scott's mark image. The header draws the same shapes inline (index.html) so its colors can follow dark mode.
- `logo-full-384.png`: Scott's full logo (heart, river path, compass ring), background removed. `public/logo.webp` is a 256px copy of it, shown on the Settings screen.
- `public/icon.svg` is the favicon: the same mark with a thicker outline and a solid needle so it still reads at 16px.
- PNG app icons (`public/apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`) come from `logo-mark.svg`: run `node scripts/make-icons.mjs` (needs Playwright with Chromium).
