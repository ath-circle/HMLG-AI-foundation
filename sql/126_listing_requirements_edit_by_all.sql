-- sql/126: Listing Requirements - any active user can change any sheet.
--
-- sql/124 let only a sheet's author (and admins) update it. The sheets are shared working documents (account
-- managers write them, whoever builds the prompts corrects them), so every active app_users row, whatever its
-- role (reviewer / editor / admin), can now update any sheet, including archiving and restoring it.
-- created_by is not touched by the page, so the sheet keeps its original author.
--
-- Insert stays "as yourself" (created_by = auth.uid()), and nobody can delete from the browser (sql/125): a sheet
-- only goes away through the 30-day purge of archived sheets.

drop policy if exists listing_requirements_update on listing_requirements;

create policy listing_requirements_update on listing_requirements
  for update to authenticated
  using (current_user_active())
  with check (current_user_active());
