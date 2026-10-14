# SET prompts - drafts (not live)

One `<Marketplace>-SET` per marketplace, each a copy of that marketplace's live `-ALL` prompt
(taken from the active prompt_versions on 2026-10-14). Nothing here is published.

Files: one `<Marketplace>-SET.md` each (the two System Prompts in full, plus the link fields),
and `set-prompts.json` (the same, machine-readable, for publishing later).

## What differs from `-ALL` (as published 2026-10-14, v2; Walmart-SET v5)

| Field | SET prompt |
|---|---|
| Call 1 Fact for AI | `features`, `long_description`, `marketplace_collection_name` (not Wholesale), `bundle_components`. Master-level fabric_type / fabric_color / setup_size_raw / product_type are dropped: each piece in bundle_components carries its own size, color and fabric (product_type is empty for every set) |
| Call 1 Attributes for AI | same as `-ALL` |
| Call 1 Required Any Of | `features`, `bundle_components` |
| Scope | Dining Sets, Bedroom Set, Living Room Set, Youth Bedroom Set, Office Set, Mattress Set |
| Call 1 System Prompt | one new section "SET / MULTI-PIECE PRODUCT" |
| Call 2 System Prompt | one new section "SET COPY RULES" |
| everything else | identical to `-ALL` |

Naming rule: a type ending in **Set / Sets** uses the SET prompt; a type ending in **Set Packs** (Sectional, Dining, Office, Occasional) follows `-ALL`.

## How the AI sees bundle_components

`listing-api` renders one block per piece under the packed facts line:

```
bundle_components: 5 pieces in this set
  1. Queen Bed x1 - size 64.5 x 87 x 60H | color Ivory | fabric Chenille, 100% polyester
     features: ...
     description: Bold geometrical styling ... Asteria Collection. ...
  2. Night Stand x1 - size 26.5 x 18 x 26.5H
     features: ...
     description: Flat black finished metal bar hardware fronts the drawers ...
```

The carton count in "(3) Queen Bed" is dropped. A sentence that repeats across pieces is shown once, under the first piece.
Measured attributes are left out.

## Known limits

- The set's own description ("5pc Set (QB+NS+DR+MR+CH)") is not a fact the AI receives; the piece count comes from
  adding up bundle_components. 15 sets still lack their first piece (no `<root>*` row exists), so their count is one short.
- Overstock and THD carry 9 attributes (seat width, depth, ...). They are kept as in `-ALL`; they describe whichever piece the
  attribute rows came from.
- Wholesale checks facts for conflicts: with the per-piece descriptions in, a description that disagrees with the feature list
  (e.g. 4522*3 credenza: "keyboard drawer and four drawers" vs "4 dovetail drawers") now comes back as a review flag instead of copy.
