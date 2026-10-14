# SET prompts - drafts (not live)

One `<Marketplace>-SET` per marketplace, each a copy of that marketplace's live `-ALL` prompt
(taken from the active prompt_versions on 2026-10-14). Nothing here is published.

Files: one `<Marketplace>-SET.md` each (the two System Prompts in full, plus the link fields),
and `set-prompts.json` (the same, machine-readable, for publishing later).

## What differs from `-ALL`

| Field | SET prompt |
|---|---|
| Call 1 Fact for AI | the marketplace's `-ALL` list **+ `bundle_components`** |
| Call 1 Attributes for AI | same as `-ALL` |
| Call 1 Required Any Of | `long_description`, `features`, `bundle_components` (`-ALL` requires `long_description`, which about 3 in 4 sets lack, so those sets would be skipped as Missing Info) |
| Scope | Dining Sets, Bedroom Set, Living Room Set, Youth Bedroom Set, Office Set, Mattress Set |
| Call 1 System Prompt | one new section "SET / MULTI-PIECE PRODUCT", inserted before the title section (Wholesale: before the description section) |
| Call 2 System Prompt | one new section "SET COPY RULES", inserted before the title section (Wholesale: before the product_description section) |
| everything else | identical to `-ALL` (User Templates, Output Schemas, Optimization Preferences, Validation Rules, Photo, Models) |

Not in Scope on purpose: **Sectional Set** (381, one sofa made of modules), **Dining Set Packs** (39, one-SKU packs),
**Office Sets** (1, a one-SKU pack), **Occasional Sets** (11, website type, no components). They follow `-ALL`.

## How the AI sees bundle_components

`listing-api` renders it as one line per piece under the packed facts line:

```
bundle_components: 5 pieces in this set
  1. Queen Bed x1 - size 64.5 x 87 x 60H | fabric Chenille, 100% polyester | features: ...
  2. Night Stand x1 - size 26.5 x 18 x 26.5H | features: ...
```

The carton count in "(3) Queen Bed" is dropped; a piece's own long_description (the collection blurb, repeated on every
piece) and measured attributes are left out.

## Known limits

- The set's own description ("5pc Set (QB+NS+DR+MR+CH)") is not a fact the AI receives; the piece count comes from
  adding up bundle_components. 15 sets still lack their first piece (no `<root>*` row exists), so their count is one short.
- Overstock and THD carry 9 attributes (seat width, depth, ...). They are kept as in `-ALL`; they describe whichever piece the
  attribute rows came from.
