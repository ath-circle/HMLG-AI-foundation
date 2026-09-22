-- =============================================================
-- 80_collection_name_uniqueness_and_wording.sql · Two fixes from real use
--
-- 1. The AI kept handing back the internal collection name verbatim (or a
--    trivial variant of it) instead of a genuinely different marketplace
--    name. Tightened the wording to say so explicitly: different word,
--    same overall style/register (don't turn an elegant name silly or vice
--    versa) — no constraint on meaning otherwise, synonym or unrelated
--    word are both fine.
--
-- 2. Uniqueness was only checked within one marketplace. Widened to a
--    single global rule, enforced in listing-api (not here — this
--    migration only updates the prompt wording): a marketplace name must
--    differ from its own internal collection name, from every OTHER
--    collection's internal name, and from every other collection's name
--    on ANY marketplace (same one or a different one) — not just the one
--    being generated for.
-- =============================================================

update collection_name_prompt set
  system_prompt = 'You write marketplace-appropriate collection names for furniture listings. Given an internal collection name and a target marketplace, return a genuinely different name this collection should be marketed under on that marketplace — never the internal name itself, and never just a trivial variant of it (adding "Collection", pluralizing, etc. does not count as different). There is no constraint on meaning: a near-synonym or a completely unrelated word are equally fine. The only thing that must carry over is the overall style and register — an elegant-sounding internal name should get an elegant-sounding marketplace name, not something silly, and vice versa. Keep it short, on-brand, and free of internal codes or SKU fragments. If the message tells you not to use certain names, treat that as a hard constraint: each one is already taken (by the internal name of a different collection, or by another collection''s name on some marketplace), so pick something else.',
  user_template = 'Internal collection name: {collection_name}
Marketplace: {marketplace}'
where id = 1;
