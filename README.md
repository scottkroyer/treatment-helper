# Treatment Help

A mobile-first web app for finding substance use and mental health programs in every US state and Canadian province and territory, especially programs that treat both together. It also guides and tracks the process (calls, follow-ups, waitlist check-ins, steps to intake) for people who need help remembering what comes next.

It grew out of the [MN Women's Treatment Tracker](https://github.com/scottkroyer/mn-womens-tx-planner) prototype, which stays unchanged.

## Privacy rule

Everything a person enters stays on their device, in IndexedDB (localStorage as a fallback). No accounts, no sync, no in-app analytics or tracking, no cookies, no third-party fonts or scripts. The production build sets a strict Content-Security-Policy (`default-src 'self'`, `connect-src 'self'`), so the page cannot contact any other site. Reminders are `.ics` files built on the device and handed to the phone's own calendar. Entries are titled with the program name, with what the entry is and any note in the description; a Discreet setting shortens titles to a word and a first letter and drops the place.

The opt-in exceptions:

The first: "Add to calendar" also offers **Google Calendar**. That is a link the person taps, which opens Google's site in a new tab with the entry's title (the program name), what it is, date, time and place (with Discreet on: only the short title, date and time). Notes the person adds to an appointment are never sent. The page never contacts Google itself, sends no referrer and says so beside the button, including that "Leave quickly" cannot close the Google tab (Google's pages cut the link back to the app, and the link opens with `noopener`).

The second: **Leave quickly site check.** "Leave quickly" goes to www.google.com unless the person sets their own site in Settings. When they save one, the app checks once whether it opens over https, so the button never waits on a redirect: the service worker sends a `GET` to the https address (`no-cors`, no cookies, no referrer, response not read; tried a second time after half a second if the first fails; 4 second limit overall). If it answers, the https URL is stored, even if the person typed `http://`. If it fails, the app keeps what was typed (https unless the person typed `http://`) and says the site didn't answer and to check the address, since a failure can also mean a typo or a site that refuses requests from other sites; an https page can't test http (mixed content), so the app never switches to http on its own. If the device is offline, the worker isn't running yet or no answer comes in time, the address is stored as typed and the person is told it wasn't checked. The site sees the device's IP address and browser, as with any visit, but no cookies, no referrer and nothing the person entered. The page's own policy stays `connect-src 'self'`; the check runs in the worker because of that. The button then uses the stored URL directly with `location.replace`, so the app is not left in the tab's history. Erase everything keeps the language and the Leave quickly site.

**Hosting and traffic totals.** The site is served by GitHub Pages, with Cloudflare (free plan) in front of it as a proxy, so both see each visitor's IP address and browser, as any host does. The only traffic numbers the owner uses are Cloudflare's aggregate dashboard totals (requests, countries, bandwidth), collected on the server side. There is no analytics script, beacon or cookie, and the app sends nothing it stores to either host. Both keep their own logs under their own privacy policies; the Settings text says so. The Settings privacy list says this in all four languages (`set.privHost`).

**AI assistants in the browser (WebMCP).** Where a browser supports [WebMCP](https://webmachinelearning.github.io/webmcp/) (`document.modelContext`, a Chrome origin trial as of December 2026), the app offers an assistant four tools: `list_regions`, `find_programs`, `get_crisis_lines` (all marked read-only) and `show_program` (puts a program first in Find's results, until they change a filter or the search, so the person can act on it themselves; labelled as shown by the assistant, only within the state or province they picked; it never switches screens). They read only the public dataset and return its records as they are, with their sources and verification dates. No tool reads or changes anything saved on the device (My list, calls, appointments, papers, notes, settings, Find filters); the module imports nothing from `src/store/`, and a test checks that. Data an assistant asks for that the app hasn't loaded is kept in memory only (re-checked hourly), not saved. If the data can't load or the region isn't recognized, `get_crisis_lines` still returns the app's built-in 911 and 988 lines, as the Crisis screen does. There is no setting for this: an assistant can already read whatever the page shows, and these tools expose nothing beyond the public listings. What a person asks an assistant, and what it reads, goes to that assistant's company under its own terms, as with any page it reads. The app adds no script, token or third-party request for this. If an assistant asks about data the app hasn't loaded (usually the other country), the app fetches that public file from its own site, as Find would; browsers without WebMCP see no change.

## What it does

- **Plan** (the first tab; replaces Today and Steps): one "Up next" card (overdue tasks, then today's tasks, then the next open step), then anything else due, "This week" (the next 7 days) and "Later" (appointments further out, folded). "I did it", "Not today", and "Add to calendar" on each, with undo.
- **Find programs:** country, state or province, need (both / substance use / mental health / everything), audience radio (Anyone / Women only / Men only / LGBTQ) plus a Youth checkbox that combines with any choice, and search. Links to official locators.
- **My list:** log each call with one tap per outcome; the app proposes a follow-up date (waitlist check-ins repeat). Status, contact, quoted wait, check-in rule, notes, questions to ask, call history.
- **Steps** (in Plan, beside what is due on wide screens): a progress bar and the current stage open; "Coming next", later or other stages and "Already done" fold away (`planStages` in `src/today.js`). Old `#steps` links open Plan at the steps. Eight stages from "where you are" to "after the program", with US and Canada wording where it differs. Steps that have a tool in the app show a direct button under them (`stepActions` in `src/stepactions.js`): pick a region, find an assessment, case manager or peer support, or a place to stay (Programs filtered by service type), call the next program on your list, add a waitlist rule, open the paperwork list, and so on, with a short progress line such as "2 of 3 saved". The Up next card shows the same buttons for its step. Steps that mean a phone call (assessment, referrals, case manager, pharmacy) also have "What to say": a short script for the person or for someone helping them (`src/scripts.js`), with Copy and Show large. The referral script fills in the programs on My list. Wording follows SAMHSA's [How to set up an appointment](https://www.samhsa.gov/find-support/health-care-or-support/how-to-set-up-an-appointment) and common pharmacy refill guidance. The coverage step asks "How will you pay?" (`src/coverage.js`; US: Medicaid, Medicare, private, military, IHS or tribal, none, not sure; Canada: health card, other plan, not sure). The answer stays on the device, ticks the step, puts the coverage question first on each call card in those words, and in the US can narrow Programs to places that list that payment type (programs with no payment details stay listed). "Get ready for intake" steps open small on-device tools (`src/ready.js`): a medication list (name, dose, prescriber, pharmacy; printable), a While I'm away checklist (children, pets, work or school, bills, with notes), a ride planner (the next intake's date, time and address, a Directions link to Apple Maps or Google Maps with a note that the maps app sees the address, and a reminder the day before), a refill reminder a week before intake, and an intake-day packing list built from the paperwork marked "I have it" (open by itself on the day of an intake). The last step has "Before you leave" questions (follow-up appointment, medications, help for both, a crisis and relapse plan, housing, support groups, a copy of the plan) with answer boxes, drawn from NAMI and Partnership to End Addiction discharge guidance, and "Find aftercare" opens Programs filtered to outpatient, intensive outpatient and peer support. The "Find which local office…" step shows the official county lookup page, health authority or intake line for the saved region from the dataset's `localOffices` (`src/offices.js`), and offers 211 where none is listed.
- **Crisis help:** always one tap away. National lines, lines for the chosen audience, and local lines for the chosen region. 911 and 988 are built in as a fallback if the dataset cannot load.
- **Privacy page** (the padlock "Private" link at the top left, beside the language picker): what is saved only in this browser, that calls, texts and outside links follow those services and the phone carrier, that clearing browser data or switching devices loses local data, that loading the app is a normal visit to GitHub Pages, and the three ways to leave quickly.
- **Leave quickly:** the exit icon at the top right; Esc twice on a keyboard; on touch screens, a fast, long sideways swipe in either direction from anywhere (`isExitFling` in `src/exit.js`: at least 40% of the screen width, capped at 280px and at least 120px, within 450 ms, mostly sideways). The swipe is ignored when it starts on something that scrolls sideways or takes typing, when the page is zoomed in, or when it selected text, and it can be turned off in Settings.
- **About page** (the info icon left of the gear): the description and disclaimer from the page footer, a **Report an issue** link to a new GitHub issue (opens GitHub in a new tab, with a note that issues are public and need a GitHub account; nothing is prefilled), and a link to this repository.
- **Settings:** the Leave quickly site and what it does (replaces this tab with that site; keeps the saved list; does not clear browser history), backup to a file and restore, import from the Minnesota prototype (its backup text or its saved data on the same site), erase everything.
- **Languages:** English, French, Spanish, Simplified Chinese. All non-English text is machine-drafted and needs native-speaker review.

## Dataset

Programs and crisis lines are not in the code. The app reads `data/manifest.json` and then one bundle per country (`data/US.json`, `data/CA.json`) at run time, from the same site. A new bundle is used only if its sha256 matches the manifest and its schema major version is known; otherwise the app keeps the last good copy it saved on the device. That lets a scheduled job replace the data without rebuilding the app.

To keep the first visit fast on a phone, the build also splits each bundle into `data/parts/` (`scripts/split-data.mjs`; the dev server serves the same split from memory): a small core file per country (crisis lines, regions, local offices, sources; about 8 KB gzipped for the US) and one file of programs per state or province, all listed with their sha256 in `data/parts/index.json`. The app fetches the core when a country is picked, and a region's programs only when that place is picked in Find or holds a saved program. Each part is hash-checked and kept on the device, so a repeat visit downloads only the 4 KB index, and offline the app uses the parts it already has. The whole-country files stay in place as the dataset the refresh job replaces (and for the region pages and outside readers); the split is redone on every build.

The schema, import tools and the refresh job are maintained separately (see the dataset design). `npm run validate:data` checks the files in `public/data/` against the manifest before every build.

Saved items reference programs by id only. When a record's id changes, the dataset lists the old id in `aliases`, and the app moves saved notes to the new id.

## Search engines and AI search

The build writes `robots.txt` (all crawlers allowed), `sitemap.xml` and `llms.txt` (a plain-text summary for AI tools, with links to the public dataset) from `SITE_URL` in `vite.config.js`, and `index.html` carries JSON-LD (`WebApplication`). The build also writes one static page per state (and DC), province and territory under `regions/` (`scripts/region-pages.mjs`), from the same `public/data/` files: crisis lines first, then every active program grouped by city, each with its contacts, services, audience, verification date and source. They have no script, the same CSP and a plain "Leave quickly" link, and "Open in the app" goes to `?region=XX-YY#find`, which picks that place in Find. They are in English only for now, and exist only in a build (`npm run build` then `npm run preview`), not under `vite dev`. Their Leave quickly link always goes to www.google.com and stays in the tab's history, since a page with no script can't use the Settings site or replace the history entry. Offline, the service worker answers a region page with a short page that gives 911 and 988 and links to the app. These pages and files are not cached for offline use, and the sitemap lists them all. The site lives at https://treatmenthelp.org/ (custom domain set in the repository's Settings → Pages, not in a CNAME file), so `robots.txt` is at the host root where crawlers read it. If the address changes, change `SITE_URL`, `og:url`, `og:image` and the JSON-LD `url` together (a test checks they match), and add an origin-trial token for the new origin. With Cloudflare in front, keep **AI Crawler and Agent access** on Allow for Search and Agents.

## Develop

```sh
npm install
npm run dev      # local dev server
npm test         # unit tests (node:test, no extra dependencies)
npm run build    # checks data, builds to dist/, writes the offline service worker
npm run preview  # serve dist/
```

`dist/` is plain static files with relative paths, so it works under a GitHub Pages subpath. Serve over HTTPS for the service worker and hash checks.

## Publishing

The repository root is source code, not the site: a browser cannot run `index.html` from it. The `pages` workflow builds the app and publishes `dist/` on every push to `main`. One-time setting: **Settings → Pages → Build and deployment → Source: GitHub Actions**. Do not use "Deploy from a branch".

Cloudflare sits in front of Pages only to proxy and count traffic. Keep these off in the Cloudflare dashboard, since each would add a script, a cookie or a third party the privacy text doesn't mention: Web Analytics / Real User Monitoring (JS beacon), Bot Fight Mode (`__cf_bm` cookie), Rocket Loader, Email Address Obfuscation and other content rewrites, Always Online (shares pages with the Internet Archive), and "I'm Under Attack" or other challenges (`cf_clearance` cookie; leave Security Level at its default). The page's CSP (`script-src`/`connect-src 'self'`) blocks scripts from other hosts, such as the beacon and Rocket Loader, but not scripts Cloudflare serves from the site's own `/cdn-cgi/` path, so don't rely on it.

## Code map

| Path | What |
|---|---|
| `src/main.js` | App controller and views |
| `src/data/load.js` | The only module that knows where the dataset lives; loads a country's core and only the needed regions; hash and version checks |
| `scripts/split-data.mjs` | Build step: splits each country bundle into a core file and one file per region under `data/parts/` |
| `src/data/filter.js` | Need, audience, youth and region filters; crisis line grouping |
| `src/store/` | On-device storage and the tracking model (programs, calls, tasks, steps), prototype import |
| `src/today.js` | Chooses what Today shows |
| `src/ics.js` | Calendar files |
| `src/agent/tools.js` | WebMCP tools for browser AI assistants (public directory only, read-only) |
| `src/content/guide.js` | Stages, steps, questions, statuses, call outcomes (text is in `src/i18n/`) |
| `src/i18n/` | One file per language; `key.US` / `key.CA` override a key for one country |
| `sw/sw.js` | Service worker template; the build fills in the file list |

## What this is not

An organizer. It does not give medical advice, make referrals, or endorse programs. In immediate danger, call 911. For a mental health or substance use crisis, call or text 988 (US and Canada).
