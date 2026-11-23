// =================================================================
// _shared/marketplaces.ts · The one place marketplace name -> code lives
//
// listing-api and sync-prompts each used to keep their own copy of this
// map. Adding "Walmart" to listing-api's copy but not sync-prompts' left
// sync-prompts falling through to `?? "WFAIR"` for it (see below) - a
// Walmart prompt publish was silently treated as a Wayfair publish and
// only failed because it happened to collide with Wayfair's own live
// scope (sql/57). A name missing from this file now fails loudly in both
// functions instead of silently borrowing another marketplace's code.
// =================================================================
export const MARKETPLACE_CODE: Record<string, string> = {
  "Wayfair": "WFAIR",
  "Amazon": "AMZLEX",
  "Home Depot": "HD",
  "Overstock": "OVSTK",
  "Wayfair LA": "WFAIR_LA",
  "Walmart": "WMDV",
  // No AI call for this one — listing-api's handleProcess branches on the
  // marketplace name itself (sql/69_website_marketplace.sql) and copies
  // product_info_master's own long_description/features straight across
  // instead of resolving a prompt.
  "Website": "WEB",
  // No AI call either: listing-api returns each model's facts / attributes / R2 image link as one JSON
  // text, picked by an admin-edited setting (sql/134_extract_data.sql). Not written to Airtable.
  "Extract Data": "EXTRACT",
};

// A name outside the fixed map above is a test marketplace (the web form's
// "Other" option, or an ad hoc value typed into Airtable's Marketplace
// field) — treated as its own code, verbatim, rather than rejected. Whoever
// types it must use the same string everywhere it appears (Marketplace
// field, this code, Prompt Manager rows); the caller is responsible for
// registering the marketplaces row on first use (wf0_ensure_marketplace).
export function resolveMarketplaceCode(marketplace: string): string {
  return MARKETPLACE_CODE[marketplace] ?? marketplace.trim();
}

// The two letters at the front of a batch code (e.g. "WF-20260907...").
// Derived from each marketplace's own code above (first two letters,
// uppercased) rather than a second hand-maintained map — one fewer place
// to forget to update when a marketplace is added, same reasoning as
// consolidating MARKETPLACE_CODE itself. Batches used to be stamped "WF-"
// unconditionally regardless of marketplace, which made every Amazon/Home
// Depot/Overstock/Walmart batch code read as if it were Wayfair's.
//
// Anything not in the fixed map (the web form's "Other" option, or an ad
// hoc Marketplace value) collapses to one shared "OT" prefix rather than
// deriving a code from whatever name was typed - a one-off test
// marketplace doesn't need, and shouldn't get, its own permanent-looking
// two-letter identity in every batch code it ever produces.
export function batchCodePrefix(marketplace: string): string {
  const code = MARKETPLACE_CODE[marketplace];
  if (code) return code.slice(0, 2).toUpperCase();
  // A custom marketplace that is a real, permanent one (not an ad hoc test
  // value) gets its own prefix here. It stays out of MARKETPLACE_CODE on
  // purpose: being in that map skips listing-api's "is this a Marketplace
  // option in Airtable yet" check and the wf0_ensure_marketplace call.
  return PERMANENT_CUSTOM_PREFIX[marketplace] ?? "OT";
}

// Web front end: web/wholesale-generator.html.
const PERMANENT_CUSTOM_PREFIX: Record<string, string> = {
  "website-wholesale": "WS",
};
// The permanent custom marketplaces by name. Prompt Assistant lists them next to MARKETPLACE_CODE as production
// marketplaces (they are real, not tests), without moving them into MARKETPLACE_CODE (see above).
export const PERMANENT_MARKETPLACES: string[] = Object.keys(PERMANENT_CUSTOM_PREFIX);

// The six marketplaces Prompt Manager rows may belong to (the same six the Field Prompt Manager offers). Names, as the
// Marketplace column holds them; Wholesale's is the permanent custom one above. Website / Extract Data have no prompt, and
// there are no test marketplaces any more: a row for any other name is refused.
export const PROMPT_MARKETPLACES: string[] = ["Wayfair", "Amazon", "Home Depot", "Overstock", "Walmart", "website-wholesale"];
