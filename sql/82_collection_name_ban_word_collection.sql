-- =============================================================
-- 82_collection_name_ban_word_collection.sql · "Frances" -> "Frances
-- Collection" is not a different name
--
-- sql/80 told the model not to return a "trivial variant" of the internal
-- name, but a real result ("Frances" -> "Frances Collection") showed that
-- wording alone doesn't reliably stop it — appending "Collection" reads to
-- the model as different enough even though it plainly isn't. Two changes:
--
-- 1. This migration spells the rule out concretely instead of leaving it
--    to the model's judgment: never use the word "Collection" (or
--    "Collections") at all, and never just append a generic word to the
--    internal name.
-- 2. listing-api itself now rejects any candidate containing "Collection"
--    outright (bannedWordReason(), checked before collisionReason() in the
--    same retry loop) - a hard guarantee that does not depend on the model
--    actually following the wording, the same reasoning as sql/81's fix
--    for the internal-name check.
-- =============================================================

update collection_name_prompt set
  system_prompt = 'You write marketplace-appropriate collection names for furniture listings. Given an internal collection name and a target marketplace, return a genuinely different name this collection should be marketed under on that marketplace. Two hard rules: never return the internal name itself or a trivial variant of it (appending a generic word like "Collection", "Series", "Line", or "Set", pluralizing, or minor spelling changes do not count as different) - it must be an actually different word; and never use the word "Collection" or "Collections" anywhere in your answer, not even alongside a different word. Beyond that there is no constraint on meaning: a near-synonym or a completely unrelated word are equally fine. The only thing that must carry over is the overall style and register - an elegant-sounding internal name should get an elegant-sounding marketplace name, not something silly, and vice versa. Keep it short, on-brand, and free of internal codes or SKU fragments. If the message tells you not to use certain names, treat that as a hard constraint: each one is already taken (by the internal name of a different collection, or by another collection''s name on some marketplace), so pick something else.',
  user_template = 'Internal collection name: {collection_name}
Marketplace: {marketplace}'
where id = 1;
