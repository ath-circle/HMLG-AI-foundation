// =============================================================
// Airtable automation script — "Start Generation"
//
// WHERE THIS GOES
//   Airtable base "AEO copy" -> Automations -> Create automation
//   Name:    Start Generation
//   Trigger: When record matches conditions
//            Table:     Batches
//            Condition: Status  is  Generating
//   Action:  Run a script  ->  paste everything below
//   Then press "Test", and turn the automation ON.
//
// BEFORE IT WILL WORK
//   Replace PASTE_YOUR_ANON_KEY_HERE with your Supabase anon key:
//   Supabase dashboard -> Project Settings -> API -> Project API keys
//   -> "anon" / "public".
//
//   Use the ANON key, not the service_role key. The anon key is meant to be
//   embedded in clients and carries no privileges by itself. All privileged
//   work happens inside the Edge Function using its own server-side secrets,
//   which never leave Supabase.
//
// WHY THE SCRIPT IS THIS SHORT
//   Airtable caps automation scripts at roughly 30 seconds, which is far less
//   than a full batch needs. So this script only kicks off the run. The Edge
//   Function works in short rounds and re-invokes itself until the batch is
//   finished, updating Status and Run Log as it goes.
// =============================================================

const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhibGJpZXBoenBsaGNqaXlodWdkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODcyNTAzMDcsImV4cCI6MjEwMjgyNjMwN30.qFMwXYfLrJHy3sEGJL5qQsN4lBF7YrvdO0Jh3U4GAcA";
const FUNCTION_URL =
  "https://hblbiephzplhcjiyhugd.supabase.co/functions/v1/generate-listing-batch";

const resp = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: {
        Authorization: "Bearer " + SUPABASE_ANON_KEY,
        "Content-Type": "application/json",
    },
    body: JSON.stringify({ chain: 0 }),
});

const text = await resp.text();
console.log("HTTP " + resp.status);
console.log(text);

if (!resp.ok) {
    // Fail loudly. A silent failure here would leave the batch stuck on
    // "Generating" with no explanation anywhere.
    throw new Error("Edge Function returned " + resp.status + ": " + text);
}
