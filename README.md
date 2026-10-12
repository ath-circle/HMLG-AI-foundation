# HMLG AI Foundation

## Homelegance Listing Automation

Turns the Excel-based marketplace listing workflow into a pipeline:
product facts live in Supabase, AI writes the listing copy, people review and
edit the results in Airtable.

```
Web form  ---->  Supabase Edge Function  ---->  OpenAI
(marketplace +        |  product facts            |
 model numbers)       |  prompt + mapping         v
                      |                       Airtable
                      +-- Postgres            (review / edit)
```

## Layers

| Layer | Owns |
|---|---|
| `web/index.html` | Home page — links to the apps below. |
| `web/listing-generator.html` | The Listing Generator app (Generate / Payload Viewer / Upload Catalog tabs). Holds only the anon key; open to anyone with the URL — no passcode as of 2026-09-02. |
| `web/wholesale-generator.html` | Wholesale Generator — a separate front end over the same `listing-api` for the one marketplace `website-wholesale` (tabs: Generate, Content Import, Payload Viewer; no catalog upload or collection names). **Content Import** (editor / admin; `web/wholesale-generator/content-*.js`, Edge Function `import-content`, `sql/95` + `sql/96`) saves each month's New Arrival copy (`long_description`, `selling_features`, `collection_copy`) and New Template attributes (`filter_*` in `product_attributes`, options in `attribute_options`) into the database — parse in the browser, stage, preview, Apply — and exports them back to Excel (a new New Arrival sheet, or a New Template filled in place). `scripts/test_content_import.mjs` covers it. To the backend it is just another custom marketplace: it needs a Marketplace option on Airtable's Batches / Generation Items / Prompt Manager and a published Prompt Manager row. Guide at `/wholesale-generator/guide`. |
| `web/export-template.html` | Export Template app — saves Airtable rows marked Status = Reviewed into the `reviewed_listings` Supabase table. Not linked from the home page yet ("Coming soon"), but live at this path. |
| `web/dropbox-export/` | Dropbox Photo Export app — search by Supplier SKU or internal model_number (batched, one per line), pick a marketplace, and it saves the ordered Dropbox photo links to Supabase (`dropbox_media_links`), shown in a "Saved links" table on the same page that copies straight into the marketplace upload template. Requires sign-in. |
| `web/prompt-assistant/` | Prompt Assistant (admin only: the home page lists it only for admins, the page and its function refuse everyone else) — build a Prompt Manager row out of cells, shared blocks and variables, check it, push it to Airtable, publish / retire / delete. Has a guided tour, a guide (`/prompt-assistant/guide`, Chinese and English) and a 中 / EN switch (the page itself is fully bilingual). Its own source lives in `prompt_assistant_docs` (sql/92); Airtable only ever holds the expanded text. |
| `supabase/functions/prompt-assistant` | The Prompt Assistant's backend: Airtable access (the token stays here) and the source documents. See `docs/ARCHITECTURE.md` §4; tests: `node scripts/test_prompt_assistant.mjs`. |
| `supabase/functions/listing-api` | Batch orchestration, LLM calls, writing results to Airtable, plus admin actions (payload viewer, on-demand prompt sync, save_reviewed). All secrets live here. |
| `supabase/functions/import-catalog` | Writes a parsed Website Export sheet (Catalog / Bundle / Image Link) to Postgres. |
| `supabase/functions/sync-prompts` | Airtable Prompt Manager → `prompt_versions`. Nothing polls this automatically; it's called by `listing-api`'s Sync Prompts action or directly. |
| `supabase/functions/dropbox-export` | Dropbox search + `dropbox_media_links` save/list for the Photo Export app (no Airtable since sql/98). Model-number search on Overstock/Walmart guesses the Supplier SKU by trying known per-marketplace prefixes directly against Dropbox (sql/65-67 cover the reverse direction and the marketplaces with no derivable prefix). |
| Postgres (`sql/`) | Product facts, prompt versions, field mappings, batch state. |
| Airtable | Reviewing and editing generated copy; editing prompts. |

## Repository layout

```
sql/          Schema and functions, applied in numeric order
scripts/      PowerShell: data import and test harness (Management API)
supabase/     Edge Functions
web/          Single-page form
docs/         Reference docs for working in this repo
context*.md   Design history, oldest to newest — superseded, see below
```

**`docs/SCHEMA.md` is the current schema reference** — table purposes, what
writes what, and a cookbook of common queries (find a product's bundle
components, its attributes, which prompt applies, what was actually sent to
OpenAI...). It's generated from live database introspection, not from the
`sql/*.sql` files, specifically because this repo has hit real drift
between the two more than once.

**New to this repo? Start with `docs/ARCHITECTURE.md`** — tech stack, data
flow diagram, a file-by-file map of where things live, and exactly how to
deploy each type of change (SQL vs Edge Function vs web form vs Airtable
prompt content all use different mechanisms, and mixing them up is the
easiest way to think a fix landed when it didn't).

The `context-v*.md` files predate the split-first taxonomy pivot and the
prompt-scope rework — treat them as history, not as current design.
`airtable-context.md` covers the Airtable side and is still current.

Published diagrams:
[table relationships](https://claude.ai/code/artifact/4df2f75b-22d6-42a1-93f4-6fda601ec24c) ·
[SQL deployment checklist](https://claude.ai/code/artifact/8d689024-f021-4941-96b4-d5e8ca861b38)

## Getting set up

1. `cp .env.example .env` and fill it in.
2. Apply `sql/*.sql` in numeric order (`scripts/setup_11_deploy_wf2_sql.ps1`
   shows the pattern).
3. Set the Edge Function secrets in the Supabase dashboard:
   `AIRTABLE_API_KEY`, `AIRTABLE_BASE_ID`, `OPENAI_API_KEY`.
4. `supabase functions deploy listing-api`
5. Open `web/index.html`.

## Things worth knowing before changing anything

**Facts are whitelisted in SQL, not in application code.** A prompt version's
`input_schema.fact_whitelist` decides which product fields can reach the model.
Anything outside it — including `additional_product_info.pi_extra`, which holds
internal manufacturing data with known-bad values — cannot be selected at all.
This is deliberate: it does not depend on the calling code behaving well.

**Active config is immutable.** A trigger blocks edits to any `ACTIVE` row in
`prompt_versions`, `mapping_sets` or `template_versions`. Changing a live prompt
means publishing a new version; rolling back means flipping `status`. This is
why `prompt_publish()` exists instead of a plain `UPDATE`.

**One LLM call fills many template fields.** A single response is fanned out
across `batch_field_values` rows by each mapping rule's `output_path`
(`$.product_name`, `$.feature_bullets[0]`, ...). One call keeps the copy
consistent; separate rows keep review and overrides per-field.

**Human edits survive regeneration.** `system_value` holds what the AI wrote,
`override_value` what a person changed it to. Re-running generation refreshes
`system_value` but never overwrites an existing override.

**Generation can see the product photo, not just text.** When a product has
a matching image, `listing-api` sends it to OpenAI as a vision input
alongside the usual facts — it's a real additional source (visible color,
silhouette, stitching...), not just a sanity check, per every current
System Prompt's `SOURCE PRECEDENCE` section. It still can't be a source for
a number: dimensions, materials, and weight capacity always have to come
from text.

## Not committed here

`.env` (secrets) and `Partial Raferance/` (source workbooks, ~29 MB of company
catalog data). See `.gitignore`.
