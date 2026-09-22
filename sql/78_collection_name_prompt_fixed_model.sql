-- =============================================================
-- 78_collection_name_prompt_fixed_model.sql · Model and output shape are
-- fixed in code, not configurable
--
-- Follow-up to sql/77: confirmed the model should always be gpt-5.6-luna
-- and the output shape (one field, collection_name) never needs to change,
-- so listing-api now hardcodes both (COLLECTION_MODEL_CONFIG /
-- COLLECTION_OUTPUT_SCHEMA) instead of reading them from this table. The
-- admin panel only ever edits system_prompt/user_template.
--
-- Dropping the columns instead of leaving them unused: they were never
-- read by anything after this change, and an admin editing them in a
-- future direct-SQL session would reasonably expect that to do something.
-- =============================================================

alter table collection_name_prompt
  drop column if exists output_schema,
  drop column if exists model_config;

-- Slightly tightened wording — mentions the "do not use" list
-- listing-api appends to the user message on a name collision, so the
-- model treats it as a real constraint rather than an unexplained oddity
-- in the input.
update collection_name_prompt set
  system_prompt = 'You write marketplace-appropriate collection names for furniture listings. Given an internal collection name and a target marketplace, return the name this collection should be marketed under on that marketplace — short, on-brand, and free of internal codes or SKU fragments. If the message tells you not to use certain names, treat that as a hard constraint: every name on that list is already taken by a different collection on the same marketplace, so pick something else.'
where id = 1;
