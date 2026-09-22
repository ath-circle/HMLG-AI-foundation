-- =============================================================
-- 79_collection_names_caller_email.sql · Record the signed-in caller's
-- real email alongside the free-text name
--
-- created_by/confirmed_by are the same free-text "Your Name" field every
-- other tab in this app uses — it can say anything. These two new columns
-- capture the actual Supabase Auth email of whoever was signed in when the
-- request was made (listing-api's callerEmail()), for real accountability
-- on who generated or confirmed a given name. Null when nobody was signed
-- in — Collection Names still doesn't require login, this just records
-- identity when it's there.
-- =============================================================

alter table collection_marketplace_names
  add column if not exists created_by_email   text,
  add column if not exists confirmed_by_email text;
