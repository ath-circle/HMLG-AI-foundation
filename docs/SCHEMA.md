# Supabase schema context

This is the current, verified state of the database — pulled from live
introspection (`information_schema`, `pg_proc`, `pg_views`), not from the
`sql/*.sql` files. Those files are the change history and are the right
place to see *why* something is shaped the way it is, but this session
found real drift twice: a documented `NOT NULL` that didn't exist on the
live table, and a function believed dead that turned out to still be
writing to a column every run. **Read this for what's true today. Read
`sql/*.sql` in order for why.** If the two disagree, the live database is
right and this file needs updating — not the other way around.

Superseded `context-v*.md` design docs at the repo root predate the
split-first taxonomy pivot (`sql/26_split_first_taxonomy.sql` onward) and
the prompt-scope rework (`sql/32`–`sql/33`). Don't treat them as current.

---

## The shape of the data, in one paragraph

One product = one row in `product_info_master`, keyed by `model_number`
(unique, enforced) with a surrogate `id` (uuid) that everything else hangs
off. A product's facts fan out into satellite tables — `product_attributes`
(numeric/boolean specs), `product_identifiers` (per-marketplace SKUs/ASINs),
`product_assets` (images), `product_relations` (bundle components). A
*prompt* (`prompt_versions`) is scoped to zero or more `(category, item_type)`
pairs via `prompt_version_scopes` and picked per-product by
`resolve_prompt_version()`. A *mapping rule* (`mapping_rules`) says which
template field a value goes into and where it comes from — a canonical fact,
a static string, or a prompt's JSON output. A *batch* (`batches` →
`batch_items` → `batch_field_values`) is one run of that machinery over a
list of models, and it's the only place AI output and human edits actually
meet: `system_value` is what the model said, `override_value` is what a
person changed it to, and nothing ever lets the former clobber the latter.

---

## Tables

### Product data

**ERP catalog layer (`sql/150`, `153`-`155`)** — product data comes from the ERP's
"Catalog Report By Master" export, not the website export any more.
- **`erp_catalog_raw`** keeps every ERP line as it came (JSONB keyed by the ERP
  header; a repeated header gets " (2)", " (3)"), one row per `(master_model,
  single_model)`: a plain single (`row_kind` SINGLE), a set's own line (MASTER) or
  one of a set's components (COMPONENT, with `QTY`). It holds cost/vendor/factory
  columns, so it is `service_role` only. `erp_catalog_changes` logs the cells an
  upload changed. Only `erp_ingest(rows)` writes it - the Upload page today, an
  ERP API sync later.
- **`erp_field_map`** (ERP column -> product field) and **`erp_value_map`** (value
  replacements) are the translation config; an ERP column not listed stays in the
  raw table only. After editing the map run `erp_rehash()`.
- **`erp_diff()`** previews what the pending lines would change;
  **`erp_apply_catalog(n)`** and **`erp_apply_relations(n)`** write the product
  tables in chunks (`erp_write_products`, `erp_write_relations`), the Upload page
  repeats them while `remaining > 0`. A line is pending when its `apply_hash`
  (only the cells the apply step reads) changes, so stock counts or sale dates
  changing in the ERP queue nothing.
- **Taxonomy** (`sql/164`-`168`): the PIM category / item type of a product comes from the ERP
  `Categories` text through **`erp_category_map`** (rows: phase 1 = the exact ERP text, phase 2 =
  refine by components and description, e.g. a master with components whose description is not a
  carton count `(N)` is `<Department> Set`, a sectional with components is `Sectionals`),
  resolved by `erp_taxonomy_resolve()` inside `derive_product_taxonomy()` /
  `apply_bundle_set_labels()`; no rule matching a product with a category gives item type `Other`.
  The default for an ERP text no row mentions is the split at ";" (left = category, right =
  item type). **`pim_taxonomy`** (renamed from `prompt_ref_taxonomy`) is the list of valid PIM
  categories and item types that prompts, field prompts and the review table scope by; it is
  topped up from the products by `pim_taxonomy_sync()`. `erp_taxonomy_diff()` shows what a rule
  change would alter before it is applied.
- **`set_rollup_fields`** (`sql/168`): the product columns a set takes from its components when
  its own value is empty and the components agree on one value (fabric type / content / color,
  cleaning code, country, collection name, long description); `set_rollup_apply()` does it and
  `wf0_refresh_bundle_components` calls it. Piece-specific data stays per piece in
  `bundle_components`.
- **ERP-only values** (`sql/171`): `erp_write_products` writes the ERP cell as the value (an empty ERP cell empties
  the field; it used to keep the old value). `erp_clear_non_erp()` empties product fields no ERP row feeds
  (rollup fields on sets and `long_description_imported` texts are left); the pre-clean copy is
  `_bak_pim_before_erp_only`. R2 photos are the only non-ERP data.
- **Set facts for the AI** (`sql/174`, replaces `sql/172`): `set_rollup_fields` is switched off (all rows inactive) and
  `v_product_for_ai` is the plain columns again. `ai_facts_fill(product_id, facts)` is called where an AI call's facts are
  built (`wf2_field_context`, `field_test_context`): for a product whose ERP MASTER row has `Single (2)` = False and an
  empty `Bullet Point 2`, each empty fact in its list (description, long_description, setup_size_raw, carton_dimension_raw,
  cbf, weights, features, fabric_*, country_of_origin, selling_features) becomes `{component model: value or "-"}`.
  Nothing is stored. `wf0_refresh_bundle_components` no longer copies features (`sql/173`).
- **`erp_catalog_wide`** (`sql/170`): `erp_catalog_raw` with every Excel column as a real text column (service_role).
- `assembly_required` is the ERP's `Need Assembled` flag (written by
  `erp_apply_catalog`); the features text is not parsed for it any more.
- **`product_upc_codes`** (`sql/159`) keeps every `(code_type, upc)` pair of an ERP
  line (HMLG, WFAIR, AMZLEX, OVSTK, WMDV, HOMDP, ...), replaced per product on each
  apply. `wf_lookup_model_numbers_by_upc` / `wf_lookup_model_upcs` search it besides
  `upc` / `master_upc`, so a new set (which has no multi-carton `master_upc`) or a
  marketplace's own code is found.
- **`erp_orphans()`** (`sql/160`) lists the products the ERP does not list, with the
  batch items, relations, reviewed listings, generation items and R2 files that point
  at each: read it before removing products that came from the old website export.
- **`erp_purge_orphans(dry_run, limit)`** (`sql/163`) removes the products the ERP does not
  list, except ones with batch items, generation items or reviewed listings and ones that
  are a component of a set that stays; run it with `dry_run = true` first, then repeat
  the real run while `remaining > 0`. Only meaningful after a full ERP export is loaded.
- Page: `/erp-upload/`; function: `import-catalog` (kinds `erp_ingest`,
  `erp_status`, `erp_diff`, `erp_apply_catalog`, `erp_apply_relations`).
- Retired with it: the website export upload, `wf0_import_website_export`,
  `wf0_import_bundle`, `wf0_import_images` (`sql/154`), and the columns
  `product_url`, `promo_expire_on`, `oversea_direct_price`, `confirmed_raw`,
  `estimated_raw`, `availability_raw`, `factory_item_no`, `field_provenance`,
  `primary_source_record_id` (`sql/155`).

**`product_info_master`** — one row per model. `model_number` is the real
identity (`uk_pim_model`, unique); `id` is a surrogate key that seven other
tables' foreign keys point at, so a model can be renamed without a
cascading update across all of them.

Columns split by where they come from:
- **ERP export** (`erp_catalog_raw` -> `erp_write_products`): `description`,
  `long_description` (ERP `Product Romance`), `internal_category_raw` (ERP
  `Categories`), `collection_name`, `setup_size_raw`, `carton_dimension_raw`,
  `cbf`, `gross_weight`, `net_weight`, `pcs_raw`, `freight_type_raw`, `features`
  (ERP `Bullet Point 1-15`), the `fabric_*` columns, `country_of_origin`,
  pricing (`unit_price`, `promo_price` - absent from the Report By Master
  layout, which then leaves the stored value alone) and `upc` (the ERP UPC
  entry typed HMLG). `master_upc` (multi-carton codes) has no ERP source and is
  kept as it was.
- **Derived from the above**, not written directly by the importer's
  column list: `internal_category`, `internal_item_type` (split from
  `internal_category_raw` by `derive_product_taxonomy()`, called at the end
  of every import). As of `sql/88_bundle_component_rollup_and_taxonomy.sql`
  (2026-09-30), that same function gives a confirmed bundle/master row
  (one with `product_relations` children) an `internal_item_type` of
  `"<Department> Set"` instead of leaving it null or inheriting a
  single-piece type from the split — a 2pc sofa+loveseat master used to
  read as plain `"Sofas"`, indistinguishable from an actual single sofa.
  Pre-existing set-level labels the website already got right (`"Dining
  Sets"`, `"Bed Frames"`) are left alone; see the full blacklist in that
  file's `derive_product_taxonomy()` body.
- **`bundle_components`** (jsonb, default `[]`) — as of `sql/88`, only
  non-empty on a confirmed bundle/master row. A structured rollup of every
  `product_relations` component's own `model_number`/`description`/
  `long_description`/`features`/`fabric_type`/`fabric_content`/
  `setup_size_raw`/`quantity`/`attributes`, built from `v_product_for_ai` /
  `v_product_facts` (never the raw columns — same AI cost/supplier
  boundary as everything else in that view). A prompt whitelists it like
  any other fact to write copy that actually knows what's in the set.
  Built/refreshed by `wf0_refresh_bundle_components()`, called
  automatically at the end of `erp_write_relations()` for the master codes
  that import touched. Deliberately does **not** get written to a master's
  own `long_description` — confirmed live that a master's own
  `long_description`, when it has one, is collection-level boilerplate
  shared verbatim across every product in that collection (e.g. "The
  Cinderella Collection is your little child's dream...", no per-piece
  detail), not a description of this specific set, so the two fields serve
  different jobs and don't need reconciling. Same function also
  conservatively backfills the master's own `fabric_type`/`fabric_content`
  (only when every component agrees on one non-null value) and `features`
  (deduplicated union) when those columns are still empty on the master.
  Only ever populated for a master that already has components defined —
  992 master-shaped codes (as of 2026-09-30) have none yet and get neither
  this nor the taxonomy fix above until their Bundle sheet rows are
  imported.
- **ERP catalog files** (`Catalog - by model.xlsx`, `Catalog - by
  master.xlsx`, the old Product Info Sheet) — only ever run at small-scale
  validation, never full production volume: `mbs_type`, `homelegance_item_no`,
  `factory_item_no`, `port_of_origin`, `product_style`, `product_type`,
  `pieces_per_carton`, `case_pack`, `product_packing`, `packing_material`,
  `packing_standard`, `carton_burst_strength`, `variant_group_key`. Expect
  these mostly empty until someone runs those imports at full scale.
- **`upc` vs `master_upc`** — mutually exclusive by design, not by
  coincidence. `upc` is a normal single barcode. `master_upc` (a plain
  `text[]`) holds every carton barcode for a multi-piece set — no
  uniqueness rule on its contents, because two different composite SKUs
  can legitimately share a physical carton (two sizes of the same bed
  sharing a footboard-storage box, for instance). Never assume exactly one
  of the two is set without checking — a row with neither means this
  product's UPC cell was blank in every import so far.
- **`internal_category_code`** — frozen: nothing writes it any more (the ERP
  apply step does not align it) and 217 of the products still carry an old
  value. Still read by `wf2_prepare_batch` (it joins `marketplace_categories` on
  it for the legacy template pick) and selected by `v_product_for_ai`/
  `v_product_public`; `resolve_prompt_version` uses
  `internal_category`/`internal_item_type` instead. Don't build anything
  new on it; dropping it means reworking `wf2_prepare_batch` first. The same-named column was already dropped from
  `selection_rules` for being fully unreferenced there.
- **`internal_only_info`** (jsonb) — the AI-visibility boundary.
  `v_product_for_ai` physically does not `SELECT` this column, so a prompt
  cannot see it no matter what a whitelist says. Nothing currently writes
  to it (the script that would have — `import_06_product_info.ps1` — was
  deleted; its role is meant to be replaced by a converter that reshapes
  the Product Info Sheet into Website Export format and feeds it through
  the same import path, not yet built).
- **`additional_product_info`** (jsonb) has two keys in practice:
  `component_dimensions` (unrecognised Additional Dimension labels from
  Website Export, zero-loss fallback) and `pi_extra` (leftover from the
  now-deleted Product Info Sheet importer, 5 rows only).
- **`data_version`** increments on every write via `erp_write_products`
  — a churn counter, not a meaningful version number on its own.

**`product_attributes`** — one row per `(product, canonical_field)`, numeric
specs (seat height, weight capacity...) plus the `assembly_required`/`swivel`
booleans. `unique(product_id, canonical_field_id)` — a product has at most
one value per field. Populated from two paths: Website Export's Additional
Dimension columns matched against `attribute_label_aliases`, and a
regex pull of "Weight capacity: N lbs" out of the Features text (only when
the Additional Dimension parse didn't already provide one for that
product+field).

**`attribute_label_aliases`** — the lookup Website Export's free-text
Additional Dimension labels ("seat height", "weight capacity/seat"...) are
matched against to land on a `canonical_fields` row. Edit this table, not a
hardcoded copy in an import script, to teach the importer a new label —
`wf0_import_website_export` reads it live.

**`canonical_fields`** — the field dictionary. `field_code` is what you
join on (`seat_height`, `weight_capacity`, `assembly_required`, `swivel`,
...).

**`product_identifiers`** — real per-marketplace identifiers only (ASIN,
SKU, UPC as registered on a specific channel), one row per
`(product, marketplace, identifier_type)`. The website's own UPC does
**not** live here any more — that's `product_info_master.upc`/`master_upc`
now (see above). Only 73 rows exist today, all from a small validation
run of the ERP by-master file; the Wayfair/Amazon/Overstock/WMDV imports
have not been run at production scale.

**Images** — there is no images table. The website export's image links (`product_assets`, 70k rows) were
cleared in `sql/158` and the table dropped in `sql/169`. Image columns of the marketplace templates (ASSET
mapping rules) and the batch field values read the R2 photos through `product_image_urls(product_id)`
(`sql/157`): the model's `walmart` photos ordered by the `_N` suffix, else its `wholesale` photo, as public
`app_settings.r2_image_base` links.

The best-matching image (`wf2_next_items()`'s pick, same ranking logic
either way) is not just metadata any more — as of 2026-09-03 `listing-api`
attaches it to the OpenAI call as a vision input whenever one exists, and
every current system prompt lists "the Product Photo (when provided)" as a
real Product Truth source alongside `features`/`long_description`/facts —
not merely a verification aid, per the `SOURCE PRECEDENCE` section of each
prompt (tier 4, never allowed to override a conflicting text fact, never a
source for a number). A product with no matching row simply generates
text-only, same as before.

**How the photo actually gets there has changed twice since.** The source
images live on a single un-accelerated ERP server and run 2-7MB apiece —
handing OpenAI the bare URL meant *OpenAI's own fetcher* had to pull a
multi-megabyte file from that one slow server, which regularly missed
OpenAI's fetch timeout and failed an otherwise-fine call for a reason that
had nothing to do with the product or the prompt. `listing-api` now fetches
and shrinks the image itself (`fetchCompactImageDataUrl()`: an 8s fetch
timeout, resize to a 1024px max dimension, re-encode as JPEG quality 70)
and sends the resulting bytes inline as a `data:` URL instead of a remote
link — a slow/broken source image degrades to "no photo" (logged, not
thrown) rather than failing the item. Second: as of 2026-09-08, the photo
is **Call 1 (SELECT) only** — Call 2 (WRITE) never received it in the
two-stage path to begin with (SELECT already did the visual grounding; see
the two-stage note above), and Call 1 itself now only attaches it on the
**first** attempt (`callLLMWithRetries(..., imageAttempts: 1)`, `listing-api`)
— a retry after a failed first attempt goes text-only rather than paying
for the download/shrink/vision-token cost twice. Every other
`callLLMWithRetries` caller keeps the older default (`imageAttempts: 2`,
photo on both loop attempts before a final text-only fallback).

**`product_relations`** — bundle/component structure. `parent_product_id`
cascades on delete (deleting a bundle head deletes its component links);
`child_product_id` is `RESTRICT` (a component can't be deleted while still
referenced). This asymmetry means a bulk delete across
`product_info_master` can fail outright if it hits a child row, not just
cascade unexpectedly. Written by `erp_apply_relations`
(from the ERP's Master/Single/QTY lines: the ERP's component list replaces the
stored one for each set it covers, and a component the ERP no longer lists is
removed) and `import_05_catalog_master.ps1`. A "Single" row whose
model doesn't exist yet in `product_info_master` is skipped, not an error —
some bundle components are pure sub-identifiers with no catalog row of
their own; the RPC reports `singles_not_found`/`masters_not_found` counts
rather than failing the batch over it. As of `sql/88` (2026-09-30),
`erp_write_relations` also calls `wf0_refresh_bundle_components()` for every
master code it just wrote a relation for — see `bundle_components` above.
**Neither that function nor `derive_product_taxonomy()`'s bundle-Set pass
filters on `product_relations.active`** — both treat any row with
`relation_type = 'COMPONENT'` as live regardless of `active`, unlike the
cookbook query below. Harmless today (every row is `active = true`, no
code path ever sets it false), but re-check both functions before ever
soft-deactivating a relation instead of deleting it.

**`wf0_create_bundle_master(text[])`** (`sql/89`, 2026-09-30) — a different
gap from the two above: a master model number with **no
`product_info_master` row at all** (not "master exists but has no
components" — that's `sql/88`'s case). Given a fixed, hardcoded naming
rule — `root*2` = `root-2`/`root-3`, `root*3` = `root-1`/`root-2`/`root-3`,
`root*2PW`/`root*3PW` the same with a `PW` suffix on every component too —
it looks up the required components, refuses if any is missing or they
don't agree on department (the split-first half of
`internal_category_raw`), otherwise creates the master row (`description`
is the components' own descriptions joined with `, `, `internal_category_raw`
is the shared bare department name so `derive_product_taxonomy()`
classifies it the same way any naturally-imported bare-department bundle
would), the `product_relations` links, and calls
`wf0_refresh_bundle_components()` immediately — a created master comes back
fully populated, not needing a separate Bundle-sheet upload afterward. Only
these four exact suffixes are recognized; the bedroom/dining `*4`/`*5`/
`*6`/`*7`/`*9`-style codes (see `bundle_components`'s "992 master-shaped
codes" note above) are a different, non-fixed composition per code and
aren't handled by this rule. Exposed as `listing-api`'s
`create_bundle_masters` action (same `editor`/`admin` gate as the rest of
Upload Catalog) and the "Create a Set from the naming rule" box at the
bottom of the Upload Catalog tab.

### Prompts and generation config

**`prompt_versions`** — one row per published version of a prompt.
`marketplace_id` is `NOT NULL` (every other config table already was; this
one had drifted). `status IN ('DRAFT','ACTIVE','RETIRED')`; a trigger
(`guard_active_config`) blocks editing anything on an `ACTIVE` row except
`status`/`updated_at`/`retired_at` — publish a new version instead
(`prompt_publish()`), don't `UPDATE` a live prompt directly.
`optimization_preferences` and `system_prompt` are assembled together at
generation time by `assemble_system_message()` — call that function, don't
concatenate them yourself, or the Airtable preview and the real call can
say different things.

**`prompt_versions.stage`** (`sql/52_two_stage_generation.sql`, 2026-09-07)
— `'SELECT'` or `'WRITE'` (default `'WRITE'`, so every prompt that existed
before this column shipped is correctly one automatically). Generation for
a given `(marketplace, category, item_type)` scope can run as two chained
LLM calls instead of one:
- **SELECT** (content planning) — takes the same raw facts/attributes/photo
  a single-stage prompt would, and produces a structured Content Plan
  (ranked selling points, which facts ground which output field) — no
  ecommerce copy.
- **WRITE** (copywriting) — takes that Content Plan (not raw facts — see
  the `{content_plan}` slot below) and turns it into final marketplace
  copy. Does not redo the merchandising selection SELECT already did.

A SELECT prompt is not a parallel system — it's a normal `prompt_versions`
row: its own `prompt_code`, version history, whitelist, User Template,
Output Schema, model config, publish/retire lifecycle, Live Info preview,
all unmodified by this feature. The only thing `stage` changes is that
`prompt_publish()`'s "two prompt_codes can't hold the same live scope"
clash-check is scoped by `(marketplace_id, stage)` — a SELECT and a WRITE
prompt are allowed to cover the identical scope simultaneously, since
they're two different steps of one generation, not two competitors for the
same step. `resolve_prompt_version()` takes a `p_stage` argument
(default `'WRITE'`) for the same reason.

Rollout is per-scope and gradual: `wf2_next_items()` resolves SELECT and
WRITE **separately** (`item.select_prompt` / `item.write_prompt` in the
payload `listing-api` reads) and deliberately does not union their
fact/attribute whitelists — `item.select_facts`/`item.select_attributes`
are a distinct payload, scoped to the SELECT prompt's own whitelist only,
so that whitelist is the sole gate on what raw Product Truth the Content
Planner sees. A scope with no SELECT prompt published yet gets
`select_prompt: null` and runs exactly like before this feature existed
(the legacy single-stage path, unchanged code). See `listing-api`'s
`handleProcess` for the three-way branch (two-stage / misconfigured /
legacy) this drives.

**`prompt_publish_pair()` / `prompt_retire_pair()` / `prompt_current_pair()`**
(`sql/54_prompt_pair_publish.sql`, 2026-09-07) — the Airtable-facing
authoring layer on top of the two rows described above. Two-stage
generation shipped (`sql/52`) with one Airtable row per `(marketplace,
stage)` — a SELECT row and a WRITE row, published independently. That made
it possible to tick Publish on one without its paired counterpart having
caught up (or ever existing), which nearly shipped a broken Wayfair
generation mid-rollout. `sql/54` closes that gap by moving to **one**
Airtable row per marketplace: the pre-existing fields (renamed 2026-09-09
to `Call 1 System Prompt`, `Call 1 Optimization Preferences`, `Call 1 User
Template`, `Call 1 Fact for AI`, `Call 1 Attributes for AI`, `Call 1
Required Any Of`, `Call 1 Output Schema` — no "Call 1" prefix before that
date, same fields) are **Call 1** (SELECT), and three new fields —
`Call 2 System Prompt`, `Call 2 User Template`, `Call 2 Output Schema` —
hold **Call 2** (WRITE). Call 2 has no fact/attribute whitelist of its own
by design; it's driven by `{content_plan}`, not raw Product Truth. Both
calls share one `Model` field. A `Call 1 Photo` field (also added
2026-09-09) controls whether Call 1 attaches the product photo: `Always
attach`, `First attempt only` (the default when blank — matches behavior
before this field existed), or `Never attach`; stored as `image_attempts`
(2/1/0) inside the shared `model_config` and read only by `listing-api`'s
SELECT-stage call. Ticking Publish once calls `prompt_publish_pair()`, which derives
two internal prompt_codes (`<code>-select` / `<code>-write`, since
`uk_pv_code_version`'s `UNIQUE(prompt_code, version)` needs distinct codes
per stage) and calls `prompt_publish()` for each inside one `plpgsql`
function — an exception on either half raises out of the whole function,
so Postgres rolls back both and a partial pair is structurally impossible.
The `-select`/`-write` split is purely internal SQL naming; nobody editing
Airtable ever sees it. `prompt_retire_pair()` is the matching teardown
(tolerant of one side already being retired/absent, so it's idempotent).
`prompt_current_pair()` builds the Live Info preview for both halves from
the existing `prompt_current()`, unmodified. `sync-prompts/index.ts`'s
`liveFieldsPair()` renders both halves' `Live Info` into one combined
string with `========== CALL 1 · SELECT ==========` / `========== CALL 2 ·
WRITE ==========` headers.

The legacy two-row model (a standalone `Stage` single-select field, one
row per stage) is superseded but the `Stage` field itself was left in
place in Airtable (the connector can't delete fields) — it's vestigial
and no longer read by `sync-prompts.ts`.

**`prompt_versions.validation_config`** (`sql/55_write_validation_config.sql`,
2026-09-07) — WRITE-only deterministic *content* validation, distinct from
`output_schema`'s *structural* validation: `output_schema` (OpenAI strict
`json_schema`) guarantees the response is valid JSON shaped the way it was
asked (right keys, right types, an array's item count) but cannot express
"13-25 words" — that requirement lived entirely in System Prompt prose
("REQUIRED LENGTH: ... revise until satisfied"), enforced only by the
model's own claim to have checked. `validation_config` is a second,
code-side check of the same rule, keyed by output field name:
```json
{
  "product_name": { "min_words": 13, "max_words": 25 },
  "product_description": { "min_words": 138, "max_words": 188,
                     "target_min_words": 155, "target_max_words": 165 },
  "feature_bullets": { "exact_items": 5,
                        "item_min_words": 15, "item_max_words": 25,
                        "total_min_words": 88, "total_max_words": 113,
                        "target_item_min_words": 18, "target_item_max_words": 22 }
}
```
Lengths can be written in words or in characters, whichever the prompt itself uses (both may be given, each is checked on its own): a scalar field takes `min_words`/`max_words` and/or `min_chars`/`max_chars`; an array takes `exact_items`, `item_min_words`/`item_max_words` and/or `item_min_chars`/`item_max_chars` (per item), and `total_min_words`/`total_max_words` and/or `total_min_chars`/`total_max_chars` (summed over the items). When a field has a character rule, its retry request asks in characters.

`min_*`/`max_*`/`exact_items`/`item_*`/`total_*` are hard PASS/FAIL;
`target_*` are generation guidance only — never checked, only used to phrase
a failed field's retry request tighter than the bare legal range. Empty
object (the default) means no content validation, always PASS — this is a
no-op for every prompt that hasn't opted in.

Authored in Airtable as the new **Call 2 Validation Rules** field (renamed
2026-09-09; no `Call 2` prefix before that), Call 2 (WRITE)
only, plain JSON text like the two Output Schema fields. Synced through
`prompt_publish_pair()`'s `p_call2_validation_config` param (Call 1/SELECT
always publishes with `'{}'::jsonb` — a Content Plan has nothing to
validate against a word-count contract). `prompt_current()`'s
`assembled_preview` shows it under a `VALIDATION RULES` heading for any
WRITE-stage row, so Airtable's Live Info reflects what's actually being
enforced without a separate lookup.

Enforcement lives in `listing-api`, not SQL — `validateListingOutput()`
runs after a WRITE call parses successfully; on failure `targetedRetry()`
does **one** retry round, rewriting only the field(s) (or, for an array
field, only the specific flagged item(s)) that actually failed — never the
whole listing, never re-running SELECT. A scalar field retry asks for
plain revised text (`callLLM`'s new `plainText` param skips
`response_format` entirely, since forcing `json_schema` there would make
the model invent the *other* fields too); an array field failing on count
or a *total*-words rule (not localizable to one item) regenerates the
whole array via a small ad hoc schema. The result is re-validated once and
saved either way — validation gates *visibility* (a `— VALIDATION: still
failing after retry: ...` suffix on the Airtable Notes, plus the full
`{valid, errors}` result in `ai_responses.last_validation`), not whether
the item saves at all, since every generated item already goes through
human review in Airtable.

**`prompt_version_scopes`** — which products a prompt version applies to.
One prompt can have several scope rows (an Airtable linked-record field is
naturally multi-select). A row with both `internal_category` and
`internal_item_type` null is the **ALL** catch-all — that's a real,
intentional row you pick, not "forgot to fill this in". No rows at all
means the prompt applies to nothing. Two different `prompt_code`s can
never hold an overlapping ACTIVE scope for the same marketplace —
`prompt_publish()` checks this and rejects the second one outright
(`"Prompt X is already live for one of these scopes"`), so resolution
never has to arbitrate between two live candidates. Republishing under
the *same* `prompt_code` is exempt — that's a new version replacing its
own history, not a conflict — which is also the fix when a scope is
stuck behind a prompt whose Airtable row got renamed away from it: retype
the exact old `prompt_code` (named in the error) to reclaim it, or use
`prompt_retire()` (below) if nothing should hold that scope any more.

This exemption is an exact string match on `prompt_code`, which bit every
marketplace that migrated from the pre-`sql/54` single-stage scheme:
`prompt_publish_pair()` publishes under **derived** codes (`<code>-select` /
`<code>-write`), so a marketplace whose old single-stage prompt was still
ACTIVE under the bare code (e.g. `"12"`) collided with its own successor
(`"12-write"`) — different code, same scope, `prompt_publish()` correctly
refused it. Amazon, Home Depot and Overstock all hit this the same way
(Wayfair had been migrated manually earlier and didn't). `sql/57_pair_
publish_retires_legacy_code.sql` closes it: `prompt_publish_pair()` now
retires any ACTIVE row still sitting on the bare `p_prompt_code` for that
marketplace *before* publishing the new pair — a no-op for a code that has
always been published as a pair, and a one-time, invisible migration step
the first time an old code gets republished after the switch. Nothing to
do manually for any marketplace still on the legacy path; it self-heals on
its next publish.

**`prompt_publish()`** — a blank `User Template` gets a real default
(`sql/46_prompt_publish_defaults.sql`): it auto-builds one
`Existing <field>:\n{field}` paragraph per whitelisted fact. Passing an
actually-empty array counts as blank, since empty and "not provided" are the
same thing coming from Airtable's linked-record fields.

**`Required Any Of`** (`sql/103_required_any_of_optional.sql`) is optional:

- **empty** — no requirement; every item is sent to the AI. It is stored as
  `{}` in `input_schema.required_any_of`.
- **filled** — at least one of the listed Facts must have a value for the item,
  otherwise the item is skipped (`has_required_facts` is false, "Missing
  Info"). It can only list Facts (its Airtable link target is `Fact Fields`).

Before `sql/103` a blank list was silently replaced at publish by the whole
Fact + Attribute whitelist (`sql/46`, `sql/48`), because `bool_or` over an
empty list is NULL and the generator reads NULL as "missing information", so
an empty list used to mean "nothing ever passes". `wf2_next_items` now
returns TRUE for an empty list (`coalesce(bool_or(...), true)`), and
`prompt_publish` leaves a blank list blank. Versions published earlier keep
the list they were stored with until they are published again. If you edit
`prompt_publish()` or `wf2_next_items()` again, check
`input_schema.required_any_of` in `prompt_versions` after a real publish —
the function existing in `sql/*.sql` is not proof it's the version actually
running.

**User Template rendering (`listing-api`'s `renderTemplate()`, not SQL)** —
`prompt_publish()` only validates that a template's `{slot}`s are legal; the
actual `{slot}` → real-data substitution happens client-side in the Edge
Function, on `user_template` only. `system_prompt` never goes through this —
`assemble_system_message()` is a plain `concat_ws()`, so a `{slot}`-looking
string typed into System Prompt is never filled in and reaches OpenAI
verbatim as literal curly braces. Five kinds of slot exist in a User
Template, and mixing them up is the single easiest way to silently drop a
fact:
- **A real fact's own name** (`{features}`, `{fabric_type}`, ...) — renders
  that fact's value, or the literal text `(not provided)` if it's null for
  this product.
- **`{existing_features}` / `{existing_long_description}`** —
  aliases for `features`/`long_description` (`sql/50_existing_field_aliases.sql`,
  2026-09-03). Added because every System Prompt's own prose calls these
  "Existing Features"/"Existing Long Description", so templates drafted
  directly in Airtable naturally reached for those names instead of the
  real column names. `prompt_publish()`'s validator resolves the alias back
  to the real name before checking Fact Whitelist — whitelisting `features`
  is still required, the alias doesn't bypass that.
- **`{attributes}`** — packs every whitelisted Attribute into one line,
  `field: value unit; field2: value2 unit2`, `(none)` if the whitelist is
  empty. Zero-maintenance: adding or removing an Attribute for AI entry
  never requires touching the template.
- **`{additional_verified_facts}`** (`sql/49_additional_verified_facts_slot.sql`,
  2026-09-03) — the Fact-side equivalent of `{attributes}`: packs every
  whitelisted fact **except** `features`/`long_description` into one
  `field: value; field2: value2` line, same zero-maintenance property. Those
  two are excluded on purpose — they're long-form (an array, a paragraph)
  and every System Prompt gives them field-specific instructions ("FACT
  SOURCE ONLY - do not reuse its wording") that a packed one-liner can't
  carry, so they keep their own named (or aliased) slot instead.
- **`{content_plan}`** (`sql/52_two_stage_generation.sql`, 2026-09-07) —
  renders the SELECT stage's parsed Content Plan as pretty-printed JSON,
  `(none)` if absent. Only meaningful in a WRITE-stage template, and using
  it there is a declaration: `listing-api` detects a WRITE template
  referencing this slot (`/\{content_plan\}/.test(...)`) and, if no SELECT
  prompt resolves for that scope, fails the item outright rather than
  rendering `(none)` and letting the model write plan-free copy that looks
  fine but skipped the merchandising-selection step entirely. In the
  two-stage path WRITE's `facts`/`attributes` are rendered against empty
  objects on purpose — see `prompt_versions.stage` above — so a two-stage
  WRITE template should rely on `{content_plan}`, not on the other four
  slot kinds, for its actual content.

`prompt_publish()`'s returned `unused_whitelist` diagnostic (surfaced in
Airtable's Live Info) knows about all four *fact-whitelist* kinds as of
`sql/50` (`{content_plan}` isn't a whitelist entry, so it's simply exempted
from this check the same way `{attributes}` is) — a fact
counts as "used" if its literal name, its alias, or the bundle keyword
appears in the template. Before that fix, the instant a template stopped
giving every fact its own explicit `{field}` slot, this flagged every
single whitelisted fact as unused (technically true of the literal string,
actively misleading about what the model actually received).

**`prompt_retire(p_prompt_code)`** — the opposite of `prompt_publish()`:
retires whatever is currently `ACTIVE` for a code, no new version. Exists
so freeing a scope doesn't require direct database access — see the
Airtable-side note below for how it's triggered.

**`mapping_sets`** / **`mapping_rules`** — mapping rules say which
template field (`target_field_key` + `target_sheet` + `target_field_instance`)
gets which value, and where that value comes from
(`source_type`: `CANONICAL` / `GENERATED` / `STATIC` / ...). A `GENERATED`
rule's `output_path` (`$.product_name`, `$.feature_bullets[2]`) is a JSON
pointer into the prompt's response — this is the contract
`wf2_check_prompt_contract()` verifies isn't broken by a prompt swap.
`effective_mapping_rules()` resolves a mapping set's own rules plus its
parent's (`parent_mapping_set_id`), child overriding parent.

Generation does **not** require a mapping_rule to exist — that changed in
`sql/45_decouple_generation_from_mapping.sql`. Before it, `wf2_next_items`
built its candidate list by joining through `effective_mapping_rules()`, so
a product in a category with a prompt but no mapping_rules would never even
reach the model. Now it only needs a prompt to resolve
(`resolve_prompt_version()`); mapping_rules still decide where a value lands
in an export template, but that's asked separately, later, only when a
template actually exists for that (marketplace, category). See
`v_generated_results_latest` below for how to read AI output that has no
mapping_rules yet.

**Airtable's Prompt Manager table** is the editing surface `sync-prompts`
reads to build the `prompt_publish()` call above — not itself a Supabase
table, but worth documenting here since the two sides drift if only one
of them is. `Call 1 Fact for AI` / `Call 1 Attributes for AI` / `Call 1
Required Any Of` (renamed 2026-09-09, no `Call 1` prefix before that) are
linked-record fields into two small reference tables (`Fact Fields`,
`Attribute Fields` — each just a `Field Name` per valid whitelist value,
rebuilt from `v_product_for_ai` columns and from `canonical_fields` codes
that actually have measured `product_attributes` data), not free text —
picking wrong is structurally impossible, unlike the old text fields they
replaced. `Model` is a select for the same reason: `sync-prompts` always
sets `provider: "openai"`, so a non-OpenAI model name would just fail at
OpenAI, not do anything useful. Its choice list changes as models get
tried (see the `max_completion_tokens` Known Drift entry below before
adding a reasoning-family model to it) — don't treat any specific list of
names here as current, check the live field.

Retiring a prompt (freeing whatever scope it holds) is self-service from
Airtable: link the Taxonomy row **"REMOVE — retire this prompt (no new
version)"** as `Scope` and tick `Publish`. `sync-prompts` recognizes that
row by name (not by `Level` — the field-update tool this base is managed
through can rename/describe a select field but can't touch its choice
list, so there's no fourth `Level` value for it) and calls
`prompt_retire()` instead of `prompt_publish()`.

As of 2026-09-09 there are no leftover free-text fields shadowing the
linked-record/select ones above — an earlier version of this doc warned
about four such fields (`Fact Whitelist`, `Attribute Whitelist`, `Required
Any Of`, `Model`, all free text) still sitting in the base; they no longer
exist. If you're reading old context that mentions these by
name, it's stale — use the reference-table versions.

**`value_mappings`** — controlled-vocabulary translation (internal value →
marketplace's allowed value) for a mapping set.

**`template_versions`** / **`marketplace_fields`** — the destination
template's shape: which sheets, which columns, which are required. Only
one exists today (`WFAIR_ACCENT_CHAIR`).

**`marketplace_categories`** — an older, largely retired categorisation
concept (1 row total). `prompt_publish()`/`prompt_current()` still touch
it, but `sync-prompts` always calls with `p_category_code: null` now — in
practice this pathway is inert. Don't build new logic on it;
`internal_category`/`internal_item_type` + `prompt_version_scopes` is the
live system.

**`selection_rules`** — Wayfair Selection Guide rules, keyed on
`(internal_category, internal_item_type)` (website vocabulary, remapped
from the original Selection Guide wording — see
`scripts/setup_19_remap_selection_rules.ps1`). `selection_mode` is
`ADD_ALL` / `DO_NOT_ADD` / `QUALIFIED_ONLY`. The `*_condition` jsonb columns
hold the raw guide text (e.g. `"3A or C: 250LBS and Above"`) — **not
evaluated**; a `QUALIFIED_ONLY` match always lands as `NEEDS_REVIEW` for a
person. This is a stated boundary, and also currently unavoidable: fewer
than 5 products in the whole catalog have both `packing_standard` and
`weight_capacity` populated, so there usually isn't data to evaluate the
condition against even if the logic existed.

**`prompt_assistant_docs`** (sql/92, 2026-10-02) — the Prompt Assistant
tool's own SOURCE (`web/prompt-assistant/`): one row per document, `kind` =
`prompt` / `block` / `group`, `body` jsonb. A `prompt` document holds the
cells with their `⟦variables⟧`, the limit values and a snapshot of what
Airtable held when the tool last read or wrote that row
(`body->>'airtableId'` pairs it with the Prompt Manager row, unique per row).
`block` is a shared piece of text used by many prompts, `group` a user-defined
set of prompts a block can be scoped to. **Nothing at generation time reads
this table** — `prompt_versions` still comes only from `sync-prompts`
reading Airtable's expanded text. `rev` is optimistic concurrency:
`assistant_save_docs(docs jsonb, user uuid)` saves each document only if the
caller quotes its current `rev` (otherwise it is returned as a conflict with
the current copy; reasons `rev` / `deleted` / `exists` / `duplicate`);
`assistant_delete_doc(kind, key, base_rev)` likewise. RLS on, no policies,
anon/authenticated revoked: only the `prompt-assistant` Edge Function
(service role) touches it. jsonb does not keep key order — compare
documents canonically (sorted keys), as the page does.

### Batches (the generation pipeline's own state)

**`batches`** → **`batch_items`** → **`batch_field_values`**, plus
**`batch_issues`** for anything that went wrong along the way.
`batch_field_values.system_value` (what the model produced) and
`.override_value` (what a person changed it to) are separate columns
specifically so re-running generation can refresh the former without ever
touching the latter — every write path checks `override_value is not
null` before deciding whether to overwrite `final_value`.

**`batch_items.prompt_version_id` / `.prompt_code` / `.prompt_version`**
(`sql/51_batch_items_prompt_tracking.sql`, 2026-09-04) — which exact prompt
version produced this item's last generated content, set unconditionally by
`wf2_write_result()`. Exists because `batch_field_values.prompt_version_id`
only gets a row when `effective_mapping_rules()` finds a mapping_set +
template_version for that marketplace/category — true for very little of
the catalog today — so most generated content had no stored link back to
its prompt version at all before this. `prompt_code`/`prompt_version` are a
denormalized snapshot (looked up once, at write time) alongside the FK, so
a query against `batch_items` alone — no join to `prompt_versions` needed —
already tells you which prompt wrote it. This is the foundation for any
future "which prompt version, on which product, drove what outcome"
analysis (e.g. against marketplace sales data) — that data itself isn't
tracked anywhere in this schema yet, this only closes the prompt-attribution
half. These three columns always describe the **WRITE** stage, whether or
not a SELECT stage ran too — they weren't renamed when two-stage generation
was added (`sql/52`), which added a parallel, equally-named set instead:

**`batch_items.selection_prompt_version_id` / `.selection_prompt_code` /
`.selection_prompt_version`** (`sql/52_two_stage_generation.sql`,
2026-09-07) — the SELECT-stage counterpart, set the same
unconditional-and-`coalesce`-safe way, null for any item that ran the
legacy single-stage path (no SELECT prompt configured for its scope).
`ai_responses` gets the matching trace fields — `last_selection_raw`,
`last_selection_parsed`, `last_selection_sent_system`,
`last_selection_sent_user` — alongside the existing `last_raw`/
`last_parsed`/`sent_system_prompt`/`sent_user_message`, which continue to
describe the WRITE call. A failed SELECT call (bad JSON, or a bad Output
Schema rejected outright by OpenAI) still gets fully recorded this way even
though WRITE never runs for that item — `workflow2_status` lands on
`'FAILED'` and `last_raw` explains why in place of real WRITE output.

**`wf2_cancel_batch()`** (`sql/56_cancel_batch.sql`, 2026-09-07) — lets the
web form stop a running batch. There was no way to interrupt one before
this: `handleProcess()` in `listing-api` self-chains (`spawnRound()`) purely
by checking `wf2_batch_status()`'s `pending` count, with no cancel flag
anywhere in that loop, so a batch someone wanted to abandon just kept
consuming OpenAI calls until every item resolved on its own. `wf2_cancel_
batch(p_batch_id)` flips every still-`PENDING` `batch_items` row to
`FAILED` and sets `batches.status = 'CANCELLED'` — the *next* round's
`wf2_next_items()` then finds nothing, so the chain stops itself within one
round-trip; anything already `GENERATED` is untouched. `listing-api`'s
`cancel` action (called from the web form's Cancel button, next to the
progress bar) calls this and best-effort patches the Airtable batch row's
`Status`/`Progress Log` to match. There is no "pause and resume" — a
cancelled batch's un-generated items need resubmitting as a new batch.

**`source_files`** / **`source_records`** — provenance. Every import run
registers a `source_files` row (dedup'd on `file_hash`); `source_records`
is the staging table for the two workflows that actually use it (New
Arrival → Workflow 1, and manual web-form pastes). The catalog-family
imports (ERP export, Catalog by Model/Master) write straight to their
target tables and never touch `source_records` — its being nearly empty
for those source types is normal, not a failed import.

### Views

- **`v_product_for_ai`** — the *only* view a prompt-assembly function should
  read from. Deliberately excludes `internal_only_info`, `unit_price`,
  `promo_price`, `port_of_origin`
  — physically absent from the `SELECT`, not filtered by convention.
- **`v_product_public`** — a wider export view; also excludes
  `internal_only_info` but does include pricing.
- **`v_product_facts`** — one row per product, all its `product_attributes`
  collapsed into a single jsonb object keyed by `field_code`. What
  `wf2_next_items` actually joins against for the AI payload's fact set.
- **`v_product_upc`** — pivots `product_identifiers` into one column per
  marketplace (`upc_hmlg`, `upc_ovstk`, ...). `upc_hmlg` reads
  the marketplace-null UPC slot in `product_identifiers`, which
  `erp_write_products` still fills (together with
  `product_info_master.upc`); the multi-carton codes in `master_upc` have
  no row there.
- **`v_generated_results`** / **`v_generated_results_latest`** — every
  `batch_items` row with `workflow2_status = 'GENERATED'`, flattened out of
  `ai_responses.last_parsed` and joined to `marketplaces` for
  `marketplace_code`. Exists independently of mapping_rules or a template —
  see the cookbook entry below. `_latest` is deduplicated to one row per
  `(marketplace_code, model_number)`, the most recently generated.

---

## Cookbook: how to find things

### "What's in this product's master/bundle set?"

```sql
-- Quick read: the AI-facing rollup, already joined and shaped (sql/88)
select bundle_components from product_info_master where model_number = '1303K-1CK*';

-- The actual relation graph, if you need quantity/relation_type or the
-- rollup is empty (this master has no components defined yet)
select child.model_number, r.relation_type, r.quantity
from product_relations r
join product_info_master parent on parent.id = r.parent_product_id
join product_info_master child  on child.id  = r.child_product_id
where parent.model_number = '1303K-1CK*'
  and r.active;

-- Which bundle(s) is this component part of?
select parent.model_number
from product_relations r
join product_info_master parent on parent.id = r.parent_product_id
join product_info_master child  on child.id  = r.child_product_id
where child.model_number = '<component model>' and r.active;
```

`bundle_components` (see Product data above) is a point-in-time snapshot —
it only reflects a component's own facts as of the last
`wf0_refresh_bundle_components()` run, so re-run it (or re-import the
Bundle sheet) after editing a component's own `long_description`/
`features`/etc. if the set's copy needs to see the change.

See `product_relations` above for where the relation data comes from — the
Upload Catalog tab's "Bundle" path is the one to re-run for a full-scale refresh;
`import_05_catalog_master.ps1` (ERP Catalog by Master) has only been run at
small-scale validation (31 rows' worth of products) so far. `mbs_type` on
`product_info_master` (`M`/`B`/`S`) is the cheaper signal when you don't
need the actual relation graph: Master / Bundle-component / Single.

A multi-carton item's barcodes are simpler to reach directly, without the
relation graph, via `product_info_master.master_upc` (see below) — that's
populated for every multi-carton row Website Export has ever listed, at
full catalog scale, independent of whether Catalog by Master has been run.

### "The master isn't in the catalog at all — can I create it?"

```sql
-- Only for the four root*2/*3/*2PW/*3PW patterns (see wf0_create_bundle_master
-- above); refuses and reports why if a component is missing or they
-- disagree on department, rather than creating a partial/wrong set.
select wf0_create_bundle_master(array['9646DV*3']);
```

Same call the Upload Catalog tab's "Create a Set from the naming rule" box
makes. Everything else — a master that already exists but is missing its
`product_relations`, or a bedroom/dining-style composition code this rule
doesn't cover — needs an actual Bundle-sheet row instead (see above).

### "What are this product's attributes / specs?"

```sql
-- Everything, via the view (one row, all fields as jsonb)
select * from v_product_facts where model_number = '4208BLK-1';

-- One specific field
select pa.value_number, pa.unit
from product_attributes pa
join canonical_fields cf on cf.id = pa.canonical_field_id
join product_info_master p on p.id = pa.product_id
where p.model_number = '4208BLK-1' and cf.field_code = 'weight_capacity';
```

### "Which prompt applies to this product, and why?"

```sql
select resolve_prompt_version('WFAIR', 'Seating', 'Accent Chairs');
-- returns a prompt_version_id, or null if nothing is scoped for it

-- Human-readable: every scope a given prompt version carries
select prompt_scope_label(id) from prompt_versions where prompt_code = 'WFAIR_ACCENT_CHAIR_LISTING' and status = 'ACTIVE';
```

Resolution order: `marketplace_id` is a hard filter (never ranked, never
falls back cross-marketplace), then inside that marketplace: item-type
scope beats category scope beats the ALL catch-all; ties within a level go
to the newest `version`.

### "What did we actually send to OpenAI for a given generation?"

```sql
select wf2_item_detail('<batch_id>', '<model_number>');
```

Returns the real `sent_system_prompt` / `sent_user_message` (post-template-
fill, real product data) alongside the raw and parsed response and every
field it wrote — this is what the web form's Payload Viewer tab calls.
Only populated for batches run after `sql/36_store_sent_payload.sql`
(2026-09-01) landed; earlier batches only have the response, not the
request.

To preview what a prompt *would* send without running a batch:

```sql
select prompt_current('WFAIR_ACCENT_CHAIR_LISTING');
-- ->'assembled_preview' has the slot-templated (not fact-filled) version
```

### "What's the latest generated copy for this marketplace + model, regardless of template/mapping status?"

```sql
select product_name, product_description, feature_bullets, generated_at
from v_generated_results_latest
where marketplace_code = 'WFAIR' and model_number = '<model number>';
```

This is the table to build a "fill in the template later" step against: one
row per `(marketplace_code, model_number)`, always the most recent
generation, present whether or not that category has mapping_rules or a
template yet (as of `sql/45_decouple_generation_from_mapping.sql`,
generation only needs a resolvable prompt — see the mapping_rules entry
above). Drop the `_latest` suffix to see every generation, not just the
newest, e.g. to compare what changed between two runs.

### "Is this model actually being generated, and what happened?"

```sql
select wf2_batch_status('<batch_id>');          -- progress + per-item status/notes
select wf2_claim_failed_items('<batch_id>');    -- why each failed item failed
```

### "What does the Selection Guide say about this product type?"

```sql
select selection_mode, size_condition, package_condition, other_condition
from selection_rules
where internal_category = 'Seating' and internal_item_type = 'Accent Chairs'
  and marketplace_id = (select id from marketplaces where marketplace_code = 'WFAIR')
  and status = 'ACTIVE';
```

Remember: `QUALIFIED_ONLY` conditions are text, not evaluated logic. A
match there always means "flag for a person," never an automatic verdict.

### "I need to re-run the catalog import / add a new label alias"

- New ERP export file → the **ERP Catalog** page (`/erp-upload/`): store the file
  in `erp_catalog_raw`, preview the changes (`erp_diff()`), then write them
  (`erp_apply_catalog`, then `erp_apply_relations`). Reading the file in the
  browser is what handles the report's title rows above the column names.
- Same thing from SQL: `select erp_ingest(rows)` (rows = jsonb array of
  header->value objects, ≤200 per call), then `select erp_apply_catalog(40)` and
  `erp_apply_relations(40)` until their `remaining` is 0. Keep the chunks small:
  the `authenticator` role has an 8s `statement_timeout`, a platform limit, and
  each apply call also re-derives taxonomy and variant groups for everything.
- New Additional Dimension label → insert into `attribute_label_aliases`
  directly; no code change needed, `wf0_import_website_export` reads it
  live on the next run.
- New prompt / prompt edit → Airtable Prompt Manager, tick Publish, then
  actually run the sync — nothing polls `sync-prompts` automatically (no
  cron job exists for it, and Airtable's own Automation can't make an
  outbound HTTP call through this connector). The web form's Generate tab
  has a **Sync Prompts** button next to Generate for this, scoped to
  whichever marketplace is selected there; calling `sync-prompts` directly
  works the same way (optional `{"marketplace": "Wayfair"}` body limits it
  to one marketplace's rows, no body syncs every row). Never `UPDATE
  prompt_versions` directly on an `ACTIVE` row — the guard trigger blocks
  everything except status transitions; use `prompt_publish()` for a new
  version or `prompt_retire()` to take one down (see the Airtable-side
  note under `prompt_versions` above for how to trigger either from
  Airtable without direct database access).

---

## Known drift / things worth re-verifying before relying on them

- `v_product_upc.upc_hmlg` is stale (see Views, above).
- `marketplace_categories` / `*.marketplace_category_id` is technically
  live code but not actually driving any decision — confirm before adding
  to it.
- `product_info_master.internal_category_code`,
  `batch_items.internal_category_code` — written or historical, not read
  for any decision. `batch_items`' copy in particular is frozen from
  before the taxonomy pivot (old codes like `UPH_ACCENT_CHAIR`), not
  produced by any current function.
- Row counts in this file are a snapshot (2026-09-01). Check
  `pg_stat_user_tables.n_live_tup` for current numbers rather than trusting
  the ones written down here as they age.
- The web form (`web/index.html`) has no passcode gate as of 2026-09-02 —
  it and the Edge Functions behind it (`listing-api`, `import-catalog`)
  are open to anyone with the URL. This was a deliberate request, not an
  oversight; if that changes, the gate logic is straightforward to restore
  (git history has the removed version) and `APP_PASSCODE` just needs a
  real value set again in Supabase secrets.
- **Fixed 2026-09-08**: `supabase/functions/sync-prompts/index.ts` used to
  read `f["Required Any Of 2"]` and `f["Model 2"]`, but the live Airtable
  base's real fields are `Required Any Of` and `Model` (no `2`) — both reads
  silently came back `undefined`, so `Required Any Of` always fell through
  to its default and `Model` always published under the hardcoded
  `"gpt-5.4-mini"` regardless of what was actually selected in Airtable.
  Discovered when the base's `Model` column was set to `gpt-5.5` for every
  marketplace and publishing kept landing on `gpt-5.4-mini` anyway. Both
  field names are corrected now; a published prompt's `Model` column is
  what actually ships.
- Edge Function deployments can lag behind this repo silently — nothing
  flags it. `listing-api` was missing a `Generation Items."Prompt Used"`
  write that had been in the checked-out source for a while (found
  2026-09-03: every row had the same "prompt_code vN" string sitting in
  `Notes` but never in `Prompt Used`, across old *and* new rows, which only
  makes sense if the deployed function predated that line). Fixed by
  `supabase functions deploy listing-api`. If a written field or an SQL
  function's behavior doesn't match what the checked-out file says it
  should do, suspect a stale deploy before suspecting the code.
- **`max_completion_tokens` is a shared budget with a reasoning model's
  hidden thinking, not just its visible output** — hit 2026-09-08 switching
  every marketplace's `Model` to `gpt-5.5`. The hardcoded
  `max_completion_tokens: 2000` in `sync-prompts/index.ts`'s `modelConfig`
  (same object for both calls) was sized for `gpt-5.4-mini`, a
  non-reasoning model where every token of that budget becomes visible
  output. `gpt-5.5` spends part of the same budget on internal reasoning
  tokens (`usage.completion_tokens_details.reasoning_tokens` in the OpenAI
  response) *before* writing anything visible — confirmed by replaying a
  real WRITE call verbatim against `gpt-5.5`: `finish_reason: "length"`,
  `reasoning_tokens: 2000`, visible `content` **0 characters**. That's a
  deterministic, 100%-reproducible failure for that prompt/model
  combination, not a flaky timeout — `listing-api` reports it identically
  to a real malformed response ("The writing (WRITE) stage response could
  not be read as JSON, even after a retry.") with nothing in `Raw AI
  Output`, which looks like a parsing bug rather than an exhausted budget
  unless you check `usage` on a direct API call. Reverted to
  `gpt-5.4-mini` the same day; if a reasoning-family model is deliberately
  chosen again, raise `max_completion_tokens` well past 2000 first and
  verify with a direct API call (checking `finish_reason` and
  `reasoning_tokens`) before trusting it against real batches — a slow
  response and a token-starved one look identical from `listing-api`'s
  side (both come back as "could not be read as JSON"), but only a longer
  `OPENAI_FETCH_TIMEOUT_MS` fixes the first, and only a bigger token budget
  fixes the second.
- `supabase/functions/listing-api/index.ts` and `sync-prompts/index.ts`
  used to each keep their own copy of the marketplace-name → code map
  (`MARKETPLACE_CODE`). Adding `"Walmart": "WMDV"` to one copy but not the
  other (2026-09-07) meant `sync-prompts` fell through to a hardcoded
  `?? "WFAIR"` default for any name it didn't recognize — a Walmart prompt
  publish was silently attempted *as Wayfair*, and only failed because it
  happened to collide with Wayfair's own live scope (see the
  `prompt_publish()` scope-clash note above). Both files now import one
  map from `supabase/functions/_shared/marketplaces.ts`, and the silent
  `?? "WFAIR"` fallback is gone — an unrecognized marketplace name now
  fails that Airtable row loudly (`Live Status: Failed`, naming the
  problem) instead of borrowing another marketplace's code. Add a new
  marketplace in exactly one place (`_shared/marketplaces.ts`) going
  forward; there is no longer a second copy to forget.
- **Fixed 2026-09-30**: `wf2_next_items()`'s `has_required_facts` /
  `select_has_required_facts` gate (decides whether an item is skipped as
  "Missing Info" instead of being sent to the AI) checked `fact_payload ?
  req` — jsonb key *existence*, not content. `product_info_master.features`
  is `text[] not null default '{}'`, and `to_jsonb('{}'::text[])` is `[]`,
  which is neither SQL `null` nor jsonb `'null'` — so a product with a
  completely empty `features` array still had a present `"features": []`
  key in `fact_payload`, and `fact_payload ? 'features'` came back `true`.
  Any prompt with `features` in `Required Any Of` (Wayfair's does) would
  then wave through an item with genuinely nothing else filled in either —
  confirmed live against a bundle/master row (`8517PWT*2`: `long_description`
  null, `features` `'{}'`, `attributes` `'{}'`) that would have sailed past
  the gate and gone to the AI almost empty-handed instead of being skipped.
  `sql/87_required_any_of_ignores_empty_values.sql` changes both gates to
  require the value be non-null **and** not one of `'[]'`/`'{}'`/`'""'` —
  the empty placeholders a `NOT NULL DEFAULT` column can produce. If a
  future column follows the same `NOT NULL DEFAULT '{}'`/`'[]'` pattern and
  ends up in a `Fact Whitelist`, this same class of false-positive is worth
  checking for again.
- **`sql/88_bundle_component_rollup_and_taxonomy.sql`'s "<Department> Set"
  `internal_item_type` labels are placeholders**, not a considered naming
  scheme — `Bedroom Set` / `Dining Sets` (kept plural to match the
  website's own pre-existing label, not `Dining Set`) / `Living Room Set` /
  `Youth Bedroom Set` / `Office Set` / `Mattress Set`. Renaming one needs no
  redeploy: `update product_info_master set internal_item_type = '<new>'
  where internal_item_type = '<old>'` — but check `prompt_version_scopes`
  first, since a live scope keyed on the old label would stop matching.
  `wf0_refresh_bundle_components()`/`derive_product_taxonomy()`'s bundle
  pass don't filter on `product_relations.active` — see the
  `product_relations` caveat above.
- `wf0_create_bundle_master()`'s synthesized `description` (`sql/89`,
  2026-09-30) is the components' own full descriptions joined with `, `
  (e.g. "3pc Set: Double Reclining Sofa, Double Reclining Love Seat with
  Center Console, Reclining Chair") — deliberately not abbreviated down to
  the terser "Sofa, Love" style a naturally-imported `*2`/`*3` master
  usually has, since guessing a short generic word per component seemed
  more likely to be wrong than verbose. A cosmetic field only (not read by
  generation), safe to hand-edit afterward if the wording matters for a
  given case.
