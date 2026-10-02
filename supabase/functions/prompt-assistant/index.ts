// =============================================================
// prompt-assistant · the Prompt Assistant page's backend (web/prompt-assistant/)
//
// Admin only. Reads/writes Airtable's Prompt Manager for the page (the token
// stays here) and keeps the tool's own source in prompt_assistant_docs
// (sql/92). All the logic is in handler.ts so it can be tested without Deno.
//
// Deploy:   supabase functions deploy prompt-assistant --no-verify-jwt --project-ref hblbiephzplhcjiyhugd
// (verify_jwt is off because the handler checks the caller itself - it has to
// see the signed-in user's own token and look the account up in app_users, the
// same way listing-api and admin-users do.)
//
// Env: AIRTABLE_API_KEY, AIRTABLE_BASE_ID (already set for sync-prompts),
//      SB_URL / SB_SERVICE_ROLE_KEY (injected by the platform),
//      AIRTABLE_SCHEMA_TOKEN (optional - see handler.ts).
// =============================================================
import { handle } from "./handler.ts";

Deno.serve((req) =>
  handle(req, {
    env: (key) => Deno.env.get(key),
    fetch: (input, init) => fetch(input, init),
  })
);
