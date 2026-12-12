# Report Worker

A small Cloudflare Worker that turns the app's **Report a problem or make a suggestion** form (About page) into a GitHub issue, so people can report without a GitHub account. The GitHub token lives only in the Worker, as a secret.

## What it sends and keeps

- The app sends `POST /api/report` (same site, so the page's `connect-src 'self'` allows it) with: `kind` (`problem` or `suggestion`), the `text` the person typed, the app `version`, the UI `lang`, an empty honeypot field `website`, and `ms` (how long the form was open). Nothing saved in the app goes with it.
- The Worker reads only those fields. It does not read, log or store the visitor's IP address, cookies or other headers, and Workers logging is off (`[observability] enabled = false`). Cloudflare itself still sees the visit, as it does for every page of the site.
- The issue holds the kind, version, language and the text, in a code block so no @mention, link, image or formatting in it is acted on. Its title is "Problem from the app: …" or "Suggestion from the app: …".

## Spam guard (no extra script on the page)

Same-origin check (`Origin` must be `ALLOWED_ORIGIN`), JSON only, 32 KB body limit, 10 to 4,000 characters, at most 3 links, the hidden honeypot field, at least 3 seconds between opening the app and sending, and one **site-wide** rate limit of 5 reports a minute (per Cloudflare location, approximate). The rate limit is not per person, so no IP address is used. A filled honeypot or a send sooner than 3 seconds gets a quiet "ok" and is dropped (the app itself waits out the 3 seconds, so people never hit this). Too many links gets a visible error. Optionally, a **daily cap** (default 50 issues a day) through a Cloudflare KV namespace that stores only a count per date.

What this can't stop: someone who writes a script against `/api/report` can fake the Origin, the honeypot and the timing, so they could open up to 5 issues a minute (or the daily cap, if set up), and while they do, real reports get "try again in a minute". If that happens: revoke the token or remove the route to stop it at once, bulk-close the issues, and then consider Turnstile.

If spam gets through anyway, the next step would be Cloudflare Turnstile on the About page only. That adds a Cloudflare script and a check that runs in the browser, so the privacy text would need to say so; it is not used now.

## Setup checklist (Scott)

1. **Pick where reports go.** `REPO` in `wrangler.toml` is `scottkroyer/treatment-helper` (public issues). For a private repository instead, create it, set `REPO` to it, set `SHOW_LINK = "false"`, and tell Claude so the app's text stops saying reports are public.
2. **Make a GitHub token.** GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
   - Resource owner: you. Repository access: **Only select repositories** → the `REPO` above.
   - Permissions → Repository permissions → **Issues: Read and write**. Leave everything else at No access (Metadata: Read-only is added by itself).
   - Pick an expiry (up to a year) and put a reminder in your calendar to renew it. When it expires, reports fail and the app offers the GitHub link instead.
3. **Deploy the Worker** (from a computer with Node.js):
   ```sh
   cd worker
   npx wrangler login            # opens Cloudflare in the browser
   npx wrangler deploy           # creates the Worker and the route treatmenthelp.org/api/report
   npx wrangler secret put GITHUB_TOKEN   # paste the token when asked
   ```
   Recommended: set up the daily cap before or after deploying: `npx wrangler kv namespace create COUNTS`, paste the id into the commented `[[kv_namespaces]]` block in `wrangler.toml`, remove its `#` signs, and `npx wrangler deploy` again.
   If `deploy` says the rate limit isn't available on your plan, delete the `[[ratelimits]]` block and deploy again; the Worker runs without it.
4. **Check it** (this opens a real issue; close it afterwards):
   ```sh
   curl -i -X POST https://treatmenthelp.org/api/report \
     -H 'Origin: https://treatmenthelp.org' -H 'Content-Type: application/json' \
     -d '{"kind":"problem","text":"Test report from setup, please close.","version":"test","lang":"en","website":"","ms":5000}'
   ```
   Expect `200` with `{"ok":true,...}`. `503` means the token secret or `REPO` is missing; `502` means GitHub refused the token.
5. **Tell Claude it works.** The form is off in the app (`REPORT.enabled = false` in `src/report.js`) until the Worker answers, so the live site never shows a form that can't send. Turning it on is a one-line change.

## Changing it later

- Move reports to another repository: change `REPO` (and `SHOW_LINK`), make a token for that repository, `npx wrangler deploy`, `npx wrangler secret put GITHUB_TOKEN`.
- Turn reports off: set `REPORT.enabled = false` in the app, or remove the route in the Cloudflare dashboard (the app then shows "It couldn't be sent" and the GitHub link).
