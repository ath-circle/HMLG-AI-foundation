-- =============================================================
-- 191_drop_user_templates.sql · The user message of a field is automatic; the old template settings go
--
-- listing-api no longer reads plan_user_template / user_template of a field rule. Call 1 and a 1-call field are sent exactly
-- the ticked Facts and Attributes ("name: value" lines), Call 2 of a 2-call field exactly its plan. The two settings were also
-- never shown in the Field Prompt Manager, so nobody could see or edit them there.
--
-- Apply AFTER the listing-api that ignores them is deployed (the older one rendered an empty Call 1 message without them).
-- field_prompt_scope_versions (the published history) keeps them; a rollback brings them back and they are simply ignored.
-- =============================================================

update public.field_prompt_rules
   set settings = settings - 'plan_user_template' - 'user_template'
 where settings ?| array['plan_user_template', 'user_template'];

update fp_draft.field_prompt_rules
   set settings = settings - 'plan_user_template' - 'user_template'
 where settings ?| array['plan_user_template', 'user_template'];
