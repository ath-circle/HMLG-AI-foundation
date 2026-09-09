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
};
