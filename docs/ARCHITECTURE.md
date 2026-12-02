# Architecture & tech stack

> **Airtable removed 2026-11-24 (listing-api v136, sql/180):** the Airtable base, the `generation_items` / `generation_batches`
> mirror tables, the Airtable sync and `save_reviewed` are gone; everything below that describes them is history. Generation
> and review now live only in Supabase (the Copy Table is the review screen). The current description is `handoff/00-START-HERE.md`.
>
> **Removed 2026-11-24 (sql/178):** the Prompt Assistant (`web/prompt-assistant/`, `supabase/functions/prompt-assistant`,
> `scripts/prompt-assistant/`), the `sync-prompts` Edge Function, listing-api's `sync_prompts` action, the tables
> `prompt_assistant_docs`, `prompt_rows`, `prompt_settings` and the functions `assistant_save_docs` / `assistant_delete_doc`.
> Every marketplace is written field by field (Field Prompt Manager) and `wf2_next_items` needs no Prompt Manager prompt (sql/177).
> The parts of this document that describe the removed pieces are history. `prompt_versions` / `prompt_version_scopes` remain as
> the record of what past items used.


For a new engineer picking this up. `README.md` is the 2-minute pitch,
`docs/SCHEMA.md` is the database reference; this is the "how is this thing
actually built, and where do I go to change X" doc. Written 2026-09-03 by
walking every deployed function and the live Supabase project directly —
not from the design docs, which have drifted from reality before (see
`docs/SCHEMA.md`'s own warning about that).

---

## 1. Tech stack

| Layer | Technology | Notes |
|---|---|---|
| Database | **PostgreSQL**, hosted by Supabase | All business logic that must not depend on client code lives here as `plpgsql` functions (`sql/*.sql`), called over Postgres RPC. |
| Serverless compute | **Supabase Edge Functions** — Deno runtime, TypeScript, no framework | Just `Deno.serve(...)` per function. No Express, no router library, no npm dependencies — everything is `fetch()` and the Deno standard library. |
| Frontend | **Vanilla HTML/CSS/JS**, no build step, no framework | `web/index.html` (the form) and `web/guide.html` (a static walkthrough page) are single files each — open them and read top to bottom, there's no bundler output to untangle. [SheetJS](https://sheetjs.com) is pulled from a CDN client-side to parse the uploaded Website Export `.xlsx` in-browser before it's sent to `import-catalog`. |
| Low-code / review layer | **Airtable** | Base name "Listing Content". Two jobs: (1) `Prompt Manager` table is the editing surface for prompt config, synced into Supabase by `sync-prompts`; (2) `Batches`/`Generation Items` are where a human reviews and edits AI output after `listing-api` writes it there. |
| AI | **OpenAI Chat Completions API** | Structured Outputs (`response_format: json_schema`, `strict: true`) so a malformed response is a hard API error, not silent type drift. Vision input added 2026-09-03; as of 2026-09-08 it's fetched/shrunk server-side and sent inline (not a bare URL), Call 1 (SELECT) only, first attempt only — see `docs/SCHEMA.md`'s `product_assets` section. Every OpenAI call has an explicit fetch timeout (`OPENAI_FETCH_TIMEOUT_MS`) since a stalled call with none used to be able to silently kill the whole self-chaining batch — see `docs/SCHEMA.md`'s Known Drift entry on `max_completion_tokens` for a related, easy-to-confuse-with-a-timeout failure mode. |
| Ops / scripting | **PowerShell** (`scripts/*.ps1`) | Windows-native, talks to Supabase over its **Management API** directly (`scripts/lib_supabase.ps1`), not the CLI or a Postgres client library — that's a deliberate choice, see §5. |
| Deployment tooling | **Supabase CLI** for Edge Functions, **Supabase Management API** for SQL, **Wrangler / Cloudflare Pages** for the web form | Three different mechanisms for three different artifact types — see §5, this trips people up. |
| Version control | **Git + GitHub** | `ath-circle/HMLG-AI-foundation`. No CI configured — deploys are manual, run from whoever's machine has `.env` and the Supabase CLI. |

No JS framework, no ORM, no test framework, no CI/CD pipeline anywhere in
this stack. That's intentional for a project this size, not an oversight —
don't introduce one without a real justification against a real pain point.
(The one automated test suite, `node scripts/test_prompt_assistant.mjs`, is plain
Node with no dependencies — see the Prompt Assistant entries below.)

---

## 2. Data flow

```
                          ┌─────────────────────────┐
                          │ Airtable: Listing Content│
                          │  Prompt Manager (edit)   │
                          └────────────┬─────────────┘
                                       │ Publish ticked
                                       ▼
                          ┌─────────────────────────┐
                          │   sync-prompts (Edge Fn) │──▶ prompt_publish() (SQL)
                          │   Airtable → Supabase    │◀── writes prompt_versions,
                          └─────────────────────────┘    validates User Template
                                       ▲
                                       │ nothing polls this — see §4
                                       │
┌──────────────┐   paste model#s   ┌──┴──────────────────┐
│ web/index.html│ ─────────────────▶│  listing-api (Edge)  │
│ (Cloudflare   │                   │  action=start/process │
│  Pages)       │                   └──────────┬───────────┘
└──────────────┘                              │
      │  upload Website Export .xlsx           │ wf2_next_items() → facts +
      ▼                                        │ attributes + rendered prompt
┌──────────────┐                               ▼
│ import-catalog│                     ┌──────────────────┐
│  (Edge Fn)    │                     │  OpenAI Chat API  │
│  → wf0_import_*()                   │  (+ vision input) │
└──────┬────────┘                     └─────────┬─────────┘
       ▼                                        │ parsed JSON
┌──────────────────────────┐                    ▼
│ Postgres (Supabase)       │◀── wf2_write_result()
│ product_info_master,      │
│ product_attributes,       │──▶ Airtable "Generation Items"
│ prompt_versions,          │    (human review / edit / final copy)
│ batches, batch_items, ... │
└──────────────────────────┘
```

---

## 3. Where things live

```
sql/                        Schema + plpgsql functions, apply in numeric order.
  00_README.md                 The ORIGINAL design doc (tables 01-11 only) —
                                historical, superseded by docs/SCHEMA.md.
  NN_*.sql                     One migration per file, never edit an already-
                                applied one in place — add a new number instead.
  ALL_IN_ONE.sql                Concatenation of everything, for a from-scratch setup.

supabase/
  config.toml                  Local Supabase CLI project config.
  functions/
    listing-api/index.ts         THE orchestrator. web form → here → OpenAI →
                                  Supabase + Airtable. verify_jwt=false (the
                                  web form only holds the anon key).
    sync-prompts/index.ts        Airtable Prompt Manager → prompt_publish()/
                                  prompt_retire(). verify_jwt=true.
    import-catalog/index.ts      Website Export .xlsx (parsed client-side) →
                                  wf0_import_website_export/_bundle/_images().
                                  verify_jwt=false.
    dropbox-export/index.ts      web/dropbox-export → here → Dropbox API →
                                  dropbox_media_links (sql/75, sql/98): one
                                  row per (marketplace_code, Supplier SKU,
                                  case-insensitive), media as JSONB,
                                  overwritten wholesale on a re-run. No
                                  Airtable any more; action "list" reads the
                                  rows back for the page's Saved links table.
                                  Requires a signed-in user. Model-number search
                                  on Overstock tries every known
                                  Supplier-SKU prefix for that marketplace
                                  directly against Dropbox rather than a
                                  database crosswalk — see the file's own
                                  header comment and sql/65-67.
    prompt-assistant/            web/prompt-assistant → here → Airtable's Prompt
                                  Manager (the Airtable token stays here) and
                                  prompt_assistant_docs (sql/92: the tool's own
                                  SOURCE — cells, ⟦variables⟧, shared blocks —
                                  Airtable only ever holds the expanded text).
                                  Admin only; verify_jwt=false because the
                                  handler looks the caller up in app_users
                                  itself (config.toml). handler.ts has all the
                                  logic and runs under plain Node (the tests);
                                  index.ts is just Deno.serve around it.
    _shared/marketplaces.ts      The one marketplace name → code map, shared
                                  by listing-api and sync-prompts (both
                                  `import` it — see §7). Add a new
                                  marketplace here, not per-function.
                                  `resolveMarketplaceCode()` (sql/59's
                                  `wf0_ensure_marketplace()` pairs with it)
                                  lets a name outside this map — the web
                                  form's "Other" option, or a value typed
                                  straight into an Airtable Marketplace field —
                                  register itself as its own code instead of
                                  being rejected, for testing new prompts
                                  without a real marketplace.

web/
  index.html                   Home page — links to the apps below (Export
                                Template is shown disabled, "Coming soon",
                                until it's ready to expose to everyone; the
                                page itself is already live at its own path).
  listing-generator.html       The Listing Generator app: Generate / Payload
                                Viewer / Upload Catalog tabs. No build step —
                                edit and deploy the file directly (§5).
  export-template.html         Export Template app: pick a marketplace, save
                                every Airtable "Generation Items" row with
                                Status = Reviewed into reviewed_listings
                                (sql/60), then flips those rows to Exported.
  dropbox-export/index.html    Dropbox Photo Export app: paste values grouped
                                into "families" by blank lines (one family =
                                one product's colorways for Overstock; every
                                other marketplace just gets size-1 families,
                                unchanged from pasting one value per line),
                                pick a marketplace, and it writes media links
                                into the matching Supabase table —
                                Boscov get sequential image fields, Overstock
                                assembles a real Product Image 1-20/Variation
                                Image 1-20 sequence per family from a business
                                rule (single item vs multi-colorway; see the
                                edge function's own header comment), Amazon is
                                UPC-only (no Supplier SKU/model-number toggle
                                — the UPC IS the Supplier SKU and the Dropbox
                                filename match) and gets a single assembly-
                                instructions PDF field. Links come back as
                                raw=1 for Overstock/Boscov, dl=1 for
                                Amazon (MarketplaceConfig.linkFormat).
                                Reuses export-template's shared.js/tool.css
                                for auth, i18n, and the
                                theme toggle.
  listing-requirements/        Listing Requirements (any signed-in user): a
                                marketplace account manager fills in what a
                                listing must look like — marketplace,
                                taxonomies, voice, unit preferences, final
                                format, and per section (title / description /
                                bullets / added ones) a format, examples, info
                                for AI, things to avoid and a length range.
                                Sheets can be forked and exported as CSV (one
                                row per section). No Edge Function: the page
                                talks to Supabase directly (sql/124: table +
                                RLS, listing_req_options(),
                                listing_req_example()). model.js is pure and
                                tested by scripts/test_listing_requirements.mjs.
  prompt-assistant/            Prompt Assistant (admin only): split a Prompt
                                Manager row into cells, shared blocks and
                                variables (lengths, field lists, Call 1 → Call 2
                                names), check it, push the expanded text to
                                Airtable, publish / retire / delete. Plain
                                scripts, no build: boot.js signs in (same
                                Supabase session as the other tools) then loads
                                js/*.js in order — js/00-util.js has the map.
                                Only js/70-flows.js and boot.js touch the
                                network. Nothing is embedded in the page: all
                                data comes from the prompt-assistant function.
                                Admin only on three levels: the home page lists
                                the tile only for an active admin (it reads its
                                own app_users row), boot.js shows anyone else a
                                notice instead of the app, and the function
                                answers 403 NOT_ADMIN — the function is the real
                                lock (static files are public; nothing in them
                                is data). js/80-tour.js points the shared tour
                                (export-template/tour.js) at the page;
                                guide.html is the guide in Chinese and English
                                (two copies of the content, same 中 / EN switch;
                                screenshots in img/ and img/en/), content shown
                                only after an admin is confirmed.
                                The page is in Chinese or English (the 中 / EN slide
                                switch in the top right, stored under the same
                                'lang' key as the other tools): every word is
                                written twice in place, tr('中文', 'English'), in
                                js/01-i18n.js's terms. The guide has both languages.
  guide.html                   Static prose walkthrough of the whole pipeline,
                                meant for a human reading it in a browser.

scripts/                     PowerShell. Three families:
  lib_supabase.ps1              Shared helper: reads .env, calls the Supabase
                                Management API (Get-SbEnv, Invoke-SbSql).
  lib_xlsx.ps1                  Shared helper for reading local .xlsx files.
  import_*.ps1                  One-off / repeatable local data imports
                                (ERP catalog files, images, bundles...).
  setup_*.ps1 / test_*.ps1      Prompt-pipeline setup and end-to-end test
                                harnesses — test_wf2_generate.ps1 in particular
                                re-implements listing-api's renderTemplate()
                                logic in PowerShell so you can dry-run a
                                generation without deploying anything.

scripts/prompt-assistant/      Node, no dependencies (Node 24+). fakes.mjs is a
  scripts/test_prompt_assistant.mjs   fake Airtable + Supabase seeded from
                                airtable-backup/; the tests run the REAL
                                prompt-assistant handler and the page's real
                                scripts against it; dev_server.mjs serves the
                                page at http://localhost:8533/prompt-assistant/?dev=1
                                so the whole thing can be tried without
                                touching Airtable or Supabase.

docs/
  SCHEMA.md                     Database reference: tables, functions, the
                                template-slot mechanism, a cookbook of common
                                queries. Kept in sync with live introspection,
                                not with sql/*.sql — read its own header.
  ARCHITECTURE.md               This file.

context*.md, airtable-context.md   Design history, oldest to newest. Superseded
                                by README.md/docs/SCHEMA.md for anything they
                                disagree on — see README's own note.

Partial Raferance/            Source ERP workbooks (~29MB), gitignored,
                                local-only.
```

---

## 4. The Edge Functions

(Historically called "the three Edge Functions" — that's stale, there are more now; not fully re-audited here, see `mapping-ai` too.)

| Function | Trigger | `verify_jwt` | Job |
|---|---|---|---|
| `listing-api` | POST from `web/listing-generator.html` or `web/export-template.html`, or an admin PowerShell/curl call | `false` | Everything the web form does: start a batch, self-chain (`action=process`) until done, `action=cancel` to stop a running batch early (`wf2_cancel_batch()`, `docs/SCHEMA.md`; the web form's Cancel button next to the progress bar), payload-viewer lookups, proxies a `sync_prompts` action to `sync-prompts` on the service-role key so the browser never needs it, and `action=save_reviewed` (Export Template's one button) — pulls Airtable "Generation Items" rows at `Status = Reviewed` for one marketplace into `reviewed_listings` (`wf3_save_reviewed_listings()`, sql/60) and flips them to `Exported`. |
| `sync-prompts` | **Nothing polls this automatically.** Called by `listing-api`'s `sync_prompts` action (the Generate tab's "Sync Prompts" button), or directly. | `true` | Reads every Airtable `Prompt Manager` row; a `Publish`-ticked row calls `prompt_publish()`/`prompt_retire()`, everything else gets a read-only mirror refresh (`Live Status`/`Live Info`). |
| `prompt-assistant` | POST from `web/prompt-assistant/` (signed-in admins only) | `false` (set in `config.toml`; the handler checks the caller) | Everything the Prompt Assistant page needs: `load` (documents + Airtable rows and reference tables), `save` / `delete_doc` (the tool's source in `prompt_assistant_docs`, optimistic `rev` — a stale save comes back as a conflict, never overwrites), `push` (writes one Prompt Manager row: linked fields mapped name → record id, never via typecast; a new Marketplace option only if `AIRTABLE_SCHEMA_TOKEN` is set), `publish` / `retire` (ticks Publish, calls sync-prompts for that marketplace; refuses if another row of it is ticked), `delete_check` / `delete_prompt` (a row can only be deleted when `prompt_active_scopes()` shows nothing live for it — retire first, sql/47). |
| `import-catalog` | POST from `web/index.html`'s Upload Catalog tab | `false` | Takes the client-parsed Website Export sheets and calls `wf0_import_website_export`/`_bundle`/`_images` in ≤500-row chunks (the `authenticator` role's 8s `statement_timeout` forces the chunking). |
| `dropbox-export` | POST from `web/dropbox-export/index.html` (signed-in users only) | `true` | For a batch of Supplier SKUs, model numbers, or (Amazon only) UPCs — grouped into "families" by blank lines, only Overstock uses the grouping — finds each one's media under the matching Dropbox root and saves the links into Postgres' `dropbox_media_links` (sql/75, sql/98: one row per marketplace_code + case-insensitive Supplier SKU, media as JSONB, `last_run`/`batch_order` keep the pasted order; written through `dml_upsert()`, which also reports created vs updated). Airtable's "Dropbox Image URL" base is no longer written. The same function's `action: "list"` feeds the page's Saved links table (latest run / all, search, copy in upload-template column order, CSV). Overstock model-number search guesses the Supplier SKU by trying that marketplace's known prefixes directly against Dropbox — see the file's header comment for why this isn't a database crosswalk, and for Overstock's Product/Variation Image rule (two reference sets, switch `OVERSTOCK_RULES`; default = the two correct template files: no room scene / line drawing, a master's gallery pulls in its component pieces' shots, a master's Variation Image is its whole gallery). Amazon is UPC-only: no crosswalk, the UPC is both the Supplier SKU and the exact Dropbox filename match (`InstallationManual_<UPC>.pdf`); `wf_lookup_model_numbers_by_upc` (sql/77) is a best-effort reverse lookup just for the Internal Model Number column. |

A fourth function, `generate-listing-batch`, existed as an earlier
orchestrator (predating `listing-api`) and was deleted 2026-09-04 — see §7
if you find a reference to it in something older than that date.

**Where the prompt rows live (2026-10-29).** The Prompt Manager rows are kept in Supabase now: `prompt_rows` plus the
reference lists `pim_taxonomy` (was prompt_ref_taxonomy) / `prompt_ref_fact_fields` / `prompt_ref_attribute_fields` (sql/121). The switch is
`prompt_settings` key `prompt_source` (sql/122): `supabase` (current) or `airtable` (the old way, kept so it can be
flipped back with one `update`; run `scripts/import_prompt_rows.py` first so the rows match). Everything follows it:
`sync-prompts` (no `source` in the body = the switch), the Prompt Assistant (`prompt-assistant/sbstore.ts`), and
`scripts/build_wholesale_attribute_prompts.py`. Publishing from Supabase = set `publish` on a row (the Assistant does it)
and call `sync-prompts`; the result is in the row's `last_publish_result`. Backup: `airtable-backup/prompt-rows.json`
(`scripts/export_prompt_rows.py`, part of "update backup"; `--restore` puts it back without publishing). The Airtable
Prompt Manager table is no longer edited; it is a stale copy from the day of the switch. Generation Items / Batches are
still Airtable.

**Ticking "Publish" in Airtable does not, by itself, do anything** — it's a
flag `sync-prompts` reads on its next invocation, and nothing invokes
`sync-prompts` on a timer. If a prompt edit isn't showing up, the fix is
almost always "actually call sync-prompts," not "wait longer."

---

## 5. How to deploy a change

Three different artifact types, three different mechanisms — mixing these
up is the most common way to think a fix landed when it didn't.

**A SQL change** (new function, altered function, new table):
```powershell
. .\scripts\lib_supabase.ps1
$envMap = Get-SbEnv
Invoke-SbSql -SqlText (Get-Content -Raw "sql\NN_your_migration.sql") -EnvMap $envMap
```
This hits the Supabase **Management API** (`api.supabase.com`), not `supabase
db push` — there is no local Postgres shadow DB in this setup, `.env`'s
`ACCESS_TOKEN` is a personal access token, not a DB password. `supabase db
push` will not work here without first `supabase link`-ing the project, and
nobody has set that up. Add a new numbered file; don't edit an already-run
one and assume it'll re-apply itself — the file existing in the repo is not
proof the same code is what's running (this bit twice in one week: `sql/48`
sat unapplied for days, see `docs/SCHEMA.md`).

**An Edge Function change** (any `supabase/functions/*/index.ts`):
```bash
ACCESS_TOKEN=$(grep -E "^ACCESS_TOKEN=" .env | cut -d= -f2-)
export SUPABASE_ACCESS_TOKEN="$ACCESS_TOKEN"
supabase functions deploy <function-name> --project-ref hblbiephzplhcjiyhugd
```
Editing the `.ts` file changes nothing live until this runs. This also bit
twice in one week — `listing-api` was missing a field write that had been
sitting in the checked-out source for a while, because nobody had redeployed
since it was added.

**A web form change** (`web/index.html`, `web/guide.html`): deployed to
Cloudflare Pages via Wrangler (`.wrangler/` holds its local cache — see
`CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` in `.env.example`). No build
step; the file you edit is the file that ships.

**Where the web app lives:** Pages project `hmlg-ai-listing`, served at
`https://ai.homelegance.work` (custom domain, DNS in the same Cloudflare
account; CNAME `ai` -> `hmlg-ai-listing.pages.dev`) and still at
`hmlg-ai-listing.pages.dev`. Nothing in the code or SQL knows the domain
(Edge Function CORS is `*`, password-reset links use `window.location.origin`),
but Supabase Auth's **Site URL** and **Redirect URLs** (Dashboard ->
Authentication -> URL Configuration) must list the domain, otherwise reset /
invite emails link to the wrong place or are rejected. That setting is not in
the repo and the project's access token cannot write it (needs
`project_admin_write`), so it is changed by hand in the dashboard. The
registrar's email-forwarding MX/SPF records on the apex `homelegance.work`
are unrelated to the app; leave them alone.

**A prompt content change** (`Call 1 System Prompt`, `Call 1 User
Template`, `Call 1` Fact/Attribute whitelists, `Call 1 Output Schema`,
`Call 1 Photo` — and/or `Call 2 System Prompt` / `Call 2 User Template` /
`Call 2 Output Schema`): edit in Airtable's
`Prompt Manager`, tick `Publish` **once** (both calls publish together —
`prompt_publish_pair()`, `docs/SCHEMA.md`), then trigger `sync-prompts` —
either the web form's "Sync Prompts" button, or directly:
```powershell
Invoke-WebRequest -Uri "https://hblbiephzplhcjiyhugd.supabase.co/functions/v1/sync-prompts" `
  -Method Post -Headers @{ Authorization = "Bearer $anonKey" } `
  -ContentType "application/json" -Body "{}"
```
Check the result: a failed publish shows up in that row's `Live Info`, not
as an error anywhere else you'd naturally look.

**A Prompt Assistant change** (`web/prompt-assistant/`, `supabase/functions/prompt-assistant/`,
`sql/92`): run `node scripts/test_prompt_assistant.mjs` first (about 10 seconds, touches nothing),
and try the page locally with `node scripts/prompt-assistant/dev_server.mjs`. The function deploys with
`supabase functions deploy prompt-assistant --no-verify-jwt --project-ref hblbiephzplhcjiyhugd` (it uses
the same `AIRTABLE_API_KEY` / `AIRTABLE_BASE_ID` secrets as sync-prompts; optionally
`AIRTABLE_SCHEMA_TOKEN`, a token with `schema.bases:write`, so a new Marketplace option can be created
instead of added by hand in Airtable); the page is part of `web/` like the others. The tour
(`js/80-tour.js`) finds its targets by selector and the tests check that every one of them is on the
rendered page, so a markup change that moves one fails `test_tour.mjs` — fix the selector there. The
script list in `boot.js` (`FILES`) and the test harness (`CLIENT_FILES`) must stay the same (also tested).
New words go in as `tr('中文', 'English')` (never one language alone; words that end up *inside* a prompt — cell text, enum values, field names — are the prompt's own and are not translated); `test_i18n.mjs` draws every prompt, side tab and dialog in English and fails on any Chinese left over.
Airtable can refuse API writes to individual fields (see the comment above `atPatch` in sync-prompts): the page
names the field when that happens.

**After any of the above**, verify with a real generation rather than
trusting that the deploy succeeded — `scripts/test_wf2_generate.ps1` runs
one item through the real Supabase functions and a real OpenAI call without
needing a browser, or use `listing-api`'s `action: "start"` directly against
one model number.

---

## 6. Concepts worth internalizing before changing prompt config

These are covered in depth in `docs/SCHEMA.md` and `README.md` — this is
just the index so you know they exist:

- **Fact whitelisting is a SQL-enforced security boundary**, not an
  application-code convention (README, "Things worth knowing").
- **Active config is immutable** — publish a new version, don't `UPDATE` a
  live row (`docs/SCHEMA.md`, `prompt_versions`).
- **Five kinds of User Template slot** — a fact's own name, its
  `{existing_*}` alias, `{attributes}`, `{additional_verified_facts}`,
  `{content_plan}` — each with different maintenance properties
  (`docs/SCHEMA.md`, `prompt_publish()` section). Get this wrong and a
  whitelisted fact is silently never sent to the model, with no error
  anywhere.
- **`system_prompt` is never slot-filled** — only `user_template` is. A
  `{something}` typed into System Prompt reaches OpenAI as literal text.
- **Generation can be one LLM call or two.** A `(marketplace, category,
  item_type)` scope with a published SELECT prompt runs content planning
  first (raw facts → a structured Content Plan) and then copywriting
  (that plan → final copy); a scope with none still runs the original
  single-stage path unchanged. `docs/SCHEMA.md`'s `prompt_versions.stage`
  entry covers the mechanics; the short version is that a WRITE template
  referencing `{content_plan}` is committing to two-stage-only — it fails
  outright rather than degrading if no matching SELECT prompt exists.
- **`output_schema` checks structure; `validation_config` checks content.**
  Strict `json_schema` can guarantee a WRITE response is valid JSON shaped
  right; it cannot express "13-25 words". `validation_config` (Call 2 /
  WRITE only, Airtable's "Call 2 Validation Rules" field) is a code-side word-count
  check run after parsing — on failure, `listing-api` retries only the
  specific field(s)/item(s) that failed, once, then saves either way and
  flags the outcome in Airtable Notes + `ai_responses.last_validation`. See
  `docs/SCHEMA.md`'s `prompt_versions.validation_config` entry.
- **One Airtable row, one Publish, both calls, or neither.** Two-stage
  generation is still two `prompt_versions` rows under the hood
  (`stage = 'SELECT'` / `'WRITE'`, derived `prompt_code`s `<code>-select` /
  `<code>-write`), but as of `sql/54_prompt_pair_publish.sql` (2026-09-07)
  Airtable only ever shows **one** row per marketplace with a Call 1
  (SELECT) and Call 2 (WRITE) field group, published atomically by
  `prompt_publish_pair()`. This replaced an earlier one-row-per-stage
  design that made it possible to publish one stage without its paired
  counterpart — see `docs/SCHEMA.md`'s `prompt_publish_pair()` entry.
- **`sent_system_prompt`/`sent_user_message` in `wf2_item_detail()`** show
  you exactly what a past call actually sent — the fastest way to confirm
  a slot rendered correctly instead of guessing from the template source.

---

## 7. Known legacy / cleanup candidates

- **`generate-listing-batch`** — ~~deployed, older than every other
  function, not mentioned anywhere in README's or SCHEMA.md's description
  of the current pipeline~~. Deleted 2026-09-04
  (`supabase functions delete generate-listing-batch`, source removed from
  `supabase/functions/`). The repo also had `airtable-automation-script.js`
  at the root — real setup instructions for an Airtable Automation named
  **"Start Generation"** (Base "Listing Content" → Automations, triggered when a
  `Batches` row's `Status` becomes `Generating`) whose script called this
  function by URL. That's confirmation an automation matching that
  description may genuinely still exist and be turned on. **If so, it now
  errors every time it fires** (calling a deleted function's URL) — check
  Airtable → Automations for "Start Generation" and turn it off if it's
  there; it isn't part of the current flow (that's `listing-api`'s
  `action=start` from the web form instead) so disabling it costs nothing.
  Deleted the setup script alongside the function since it now documents
  wiring up something that no longer exists.
- **Fixed 2026-09-08** — `sync-prompts/index.ts` used to read
  `f["Required Any Of 2"]` / `f["Model 2"]`, fields that don't exist in the
  live Airtable base (the real names have no `2`), so both silently
  no-opped — a `Model` selection in Airtable was never actually reaching a
  published prompt. Found because an Airtable-wide switch to `gpt-5.5` kept
  publishing as `gpt-5.4-mini` regardless. Both field names are corrected
  now; see `docs/SCHEMA.md`'s "Known drift" section for the full story
  (including a second, unrelated `gpt-5.5` trap it uncovered — a reasoning
  model's hidden thinking tokens sharing the same `max_completion_tokens`
  budget as its visible output).
- **`_shared/marketplaces.ts`** (2026-09-07) — `listing-api` and
  `sync-prompts` each used to keep their own copy of the marketplace name →
  code map. They drifted (`"Walmart"` added to one, not the other) and the
  stale copy's silent `?? "WFAIR"` fallback nearly published a Walmart
  prompt as Wayfair's — see `docs/SCHEMA.md`'s "Known drift" section. Both
  functions now import one map from this file; add a new marketplace there
  once, not in two places.
