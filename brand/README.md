# Brand sources

Not shipped. Masters for the app's logo and icons.

- `public/logo-small.png`: Scott's own 84×84 downscale of the full logo, shown at 28px beside the title (on a light disc in dark mode). Supplied by Scott, not generated: replace it by hand.
- `logo-full-384.png`: Scott's full logo (heart, river path, compass ring), background removed. `public/logo.webp` is a 256px copy of it, shown on the Settings screen. It is also the source of the home-screen icons.
- `public/favicon.png` is the browser-tab icon: `logo-small.png` on a light disc (64px) so it shows on dark tab bars too. Chosen by Scott over the SVG mark. Made by hand: a #eef2ee circle filling 64×64, with `logo-small.png` scaled to 60×60 and centered on it (2px margin).
- Home-screen / install icons (`public/apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`): `logo-full-384.png` centred on an opaque #eef2ee square (the favicon disc colour; iOS turns transparency black). The logo fills 86% of the square, or 76% in the maskable icon so it stays inside Android's 80% safe circle. Run `node scripts/make-icons.mjs` (needs Playwright with Chromium). The 512px icons upscale the 384px master slightly; a larger master from Scott would sharpen them.
- `public/og-image.png`: the 1200×630 link-preview card (Open Graph / X `summary_large_image`), approved by Scott. Source: `og-card.html` (logo, Bitstream Charter title, Inter text, app colours), screenshot at 1200×630 with Playwright at scale 1. Needs the Bitstream Charter and Inter fonts installed (no @font-face), or the text renders in other fonts. Not in the offline cache.
