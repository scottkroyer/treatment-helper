# Report Worker

A small Cloudflare Worker that turns the app's **Report a problem or make a suggestion** form (About page) into a GitHub issue, so people can report without a GitHub account. The GitHub token lives only in the Worker, as a secret.

## What it sends and keeps

- The app sends `POST /api/report` (same site, so the page's `connect-src 'self'` allows it) with: `kind` (`problem` or `suggestion`), the `text` the person typed, the app `version`, the UI `lang`, and an empty honeypot field `website`. Nothing saved in the app goes with it.
- The Worker reads only those fields. It does not read, log or store the visitor's IP address, cookies or other headers, and Workers logging is off (`[observability] enabled = false`). Cloudflare itself still sees the visit, as it does for every page of the site.
- The issue holds the kind, version, language and the text, in a code block so no @mention, link, image or formatting in it is acted on. Its title is "Problem from the app: …" or "Suggestion from the app: …".

## Spam guard (no extra script on the page)

Same-origin check (`Origin` must be `ALLOWED_ORIGIN`), JSON only, 32 KB body limit, 10 to 4,000 characters, at most 3 links, and a hidden honeypot field. Two **site-wide** limits, not per person, so no IP address is used: Cloudflare's rate limiting binding (5 reports a minute, from the first deploy) and, in the `COUNTS` KV namespace, `DAILY_MAX` (50 a day) and a softer `MINUTE_MAX` (5). KV counts only per minute and per date. KV is eventually consistent (a read can be up to a minute old), so during a burst the daily cap can be exceeded several times over; the rate limit binding is the firm limit. If KV can't be read, reports are refused (the app offers the GitHub link) rather than let through. A filled honeypot gets a quiet "ok" and is dropped. Too many links gets a visible error.

What this can't stop: someone who writes a script against `/api/report` can fake the Origin and the honeypot, so they could open up to the caps, and while they do, real reports get "try again in a minute" (or "try tomorrow" once the daily cap is reached). If that happens: delete the token in GitHub or remove the route in Cloudflare (both stop it at once), or set `DAILY_MAX = "0"` (once KV is set up); then close the issues and consider Turnstile.

Turnstile (Cloudflare's browser check) would add a Cloudflare script to the About page, so the privacy text would need to say so; it is not used now.

## Setup checklist (Scott, in the browser, no command line)

Do this after the treatmenthelp.org DNS move shows **Active** in Cloudflare: the Worker's route needs the site's zone.

**1. Make a GitHub token** (lets the Worker create issues in the private repo, nothing else)
1. On github.com, click your picture (top right) → **Settings** → **Developer settings** (bottom of the left menu) → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. Token name: `treatment-help reports`. Expiration: pick a date up to a year out, and put a reminder in your calendar to renew it.
3. Resource owner: you. Repository access: **Only select repositories** → `scottkroyer/treatment-helper-maint`.
4. Permissions → **Repository permissions** → **Issues** → **Read and write**. Leave everything else at No access (Metadata: Read-only is added by itself).
5. **Generate token**, then copy it (it starts with `github_pat_`). Keep the tab open until step 2.4; GitHub shows it only once.

**2. Create the Worker from this repository** (Cloudflare then redeploys it by itself when `worker/` changes on main)
1. In the Cloudflare dashboard: **Workers & Pages** → **Create application** → choose to import or connect a **GitHub** repository. If asked, let Cloudflare's GitHub app see `scottkroyer/treatment-helper`.
2. Pick `scottkroyer/treatment-helper`. Set:
   - Project / Worker name: `treatment-help-report` (must match exactly, or the build fails).
   - Production branch: `main`.
   - **Root directory** (under advanced or build settings): `worker`.
   - Build command: leave empty. Deploy command: leave the default (`npx wrangler deploy`).
3. **Save and Deploy**. The first build takes a minute or two. If it fails with a message about `ratelimits`, tell Claude (the rate limit may not be on your plan; it can be removed). It also creates the routes `treatmenthelp.org/api/report` and `www.treatmenthelp.org/api/report` (the site is served at www). The `www` DNS record must be proxied (orange cloud) for its route to apply.
4. Open the Worker → **Settings** → **Variables and Secrets** → **Add** → Type **Secret**, Name `GITHUB_TOKEN`, Value: paste the token → **Deploy** (or Save).
5. Optional tidy-up: Settings → Builds → turn off builds for non-production branches.

**3. Set up the daily cap** (needed before the form is turned on)
1. **Storage & Databases** → **Workers KV** → **Create** (namespace / instance). Name: `treatment-help-report-counts`.
2. Copy its **ID** (a long hex string; it isn't secret) and send it to Claude, who adds it to `wrangler.toml`. The next build connects it.

**4. Check the route**
- Open https://www.treatmenthelp.org/api/report and https://treatmenthelp.org/api/report in a browser (the second may redirect to the first). You should see `{"ok":false,"code":"method"}`: that is the Worker answering (it only accepts the app's form). A GitHub Pages "404" page means the route isn't working yet.

**5. Turn the form on.** `REPORT.enabled` in `src/report.js` (on since 2026-12-12). Send a test report from About and check it shows up in treatment-helper-maint's Issues.

If a report fails: `503` = the `GITHUB_TOKEN` secret is missing (`code` "config") or the KV counter can't be read (`code` "unavailable"); `502` = GitHub refused the token (expired, or wrong repo or permission); `504` = GitHub was slow (the issue may still have been made). Workers logging is off on purpose, so these codes are the main clue.

## Changing it later

- Another repository: change `REPO` (and `SHOW_LINK`, `true` only for a public repo) in `wrangler.toml`, make a token for that repository, and replace the `GITHUB_TOKEN` secret. If the new repo is public, also set `REPORT.public = true` in `src/report.js` so the form warns that reports are public.
- Pause reports: set `DAILY_MAX = "0"` in `wrangler.toml` (needs the KV step done), or set `REPORT.enabled = false` in the app, or remove the route in the Cloudflare dashboard.
- For someone with Node.js: `cd worker && npx wrangler deploy` and `npx wrangler secret put GITHUB_TOKEN` do the same as the dashboard steps.
