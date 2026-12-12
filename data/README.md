# Dataset: crisis lines and programs

The app reads only `public/data/` (a copy of `data/dist/`). Everything here builds those files.
Design doc: https://claude.ai/artifact/LLHjHxPrpPPT8KTpP3NfyA

```
schema/dataset.schema.json          JSON Schema, schemaVersion 1.0.0
src/regions.json                    US states + DC, Canadian provinces/territories, translated names
src/crisis-lines/US.json, CA.json   hand-maintained crisis lines
src/local-offices/US.json, CA.json  hand-maintained coverage / intake offices (schema 1.1.0, `localOffices`)
src/imports/<source>/*.json         written only by importers (never hand-edit)
src/overlays/programs/<REGION>.json hand-curated: records, patches, links, suppress
tools/import-samhsa.mjs             SAMHSA FindTreatment importer (mapping checked against live samples)
tools/build.mjs                     merge -> dist, tombstones, sha256
tools/validate.mjs                  schema + semantic + continuity checks
dist/                               built bundles (committed)
```

## Common tasks

- Edit a crisis line or curated program in `src/`, then `npm run build:dataset`.
  That rebuilds, validates against the published `public/data/`, and copies the result there.
- Fix an imported program: add a `patches` entry in its region's overlay. Never edit `src/imports/`.
- The monthly refresh runs in `.github/workflows/dataset-refresh.yml` and opens a PR. It never auto-merges.

## Local offices (`localOffices`, schema 1.1.0)

Where a person finds the local office that handles public coverage or intake, for the Plan step
"Find which county or health authority handles coverage". One or more records per region:

- US: the state's official page listing county (or regional) human services / Medicaid offices
  (`county_lookup`), or, where applications are central, the official apply page and line (`intake_line`).
- Canada: the health authority's mental health and addictions intake line or lookup page.
  BC has one record per health authority (`area`).
- `phone` only when the number is region- or authority-wide. Never a guessed county number.
- Official government sources only, cited in `sourceUrl`, with `verification.lastVerified`. The `url` the app opens is the checked page.
- `lo:` ids are permanent like program ids: a published id must not disappear (validate checks this).
- A region with no official source is left out; `validate.mjs` warns about it. Gap as of 2026-12-12: US-OH
  (the ODJFS county directory page has no readable list; the only copy is a 2021 PDF) and NL outside St. John’s.

## Rules

- Program ids are permanent; the device's saved tracking keys on them. A program that disappears
  stays as a tombstone (`status: unlisted`). Merging a curated record into an import moves the old id to `aliases`.
- Mark anything not checked against an official source as `verification.level: "unconfirmed"` with a note.
- Data ships whole per country so no request reveals which state or province someone looks at.

## Known gaps (2026-12-05)

- US programs come from the SAMHSA import (about 19.1k) plus 20 Minnesota curated records.
- SAMHSA has no stable facility id; ids are name + street + ZIP, so a move or rename tombstones the old record.
- NT and NU have no in-territory treatment programs (NT has only the territorial referral office; NU has none listed). ON and QC are still thin outside Indigenous centres, Renascent and the Outaouais region. NS youth (IWK) not added: site could not be read.
- 4 program records are `unconfirmed` (run `npm run validate:dataset` to list them). Every crisis line phone number is checked against an operator or government page; a few hours or language details the sources leave out are noted in `verification.note`.
