// =============================================================
// import-catalog · Website Export (Catalog sheet) → product_info_master
//
// Parsing the .xlsx happens in the browser (web/index.html), not here: a
// first version parsed it in this function and hit the Edge Function's CPU
// limit on the ~3 MB real file (WORKER_RESOURCE_LIMIT) — a browser tab has
// no such budget, so the parsing moved there. This function's only job now
// is forwarding the already-parsed rows to the database function that does
// the actual writing (sql/38_import_website_export.sql, which is the file
// to read for what happens to the data) using the service role key, which
// must never reach the browser.
// =============================================================
const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_KEY =
  Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const APP_PASSCODE = Deno.env.get("APP_PASSCODE") ?? "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  let payload: Record<string, unknown> = {};
  try { payload = await req.json(); } catch { /* empty body */ }

  if (APP_PASSCODE && String(payload.passcode ?? "") !== APP_PASSCODE) {
    return json({ error: "PASSCODE_REQUIRED", message: "Wrong or missing passcode." }, 401);
  }

  const rows = payload.rows;
  if (!Array.isArray(rows) || rows.length === 0) {
    return json({ error: "rows must be a non-empty array." }, 400);
  }

  try {
    const resp = await fetch(`${SB_URL}/rest/v1/rpc/wf0_import_website_export`, {
      method: "POST",
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        p_rows: rows,
        p_file_name: payload.file_name ?? null,
        p_file_hash: payload.file_hash ?? null,
      }),
    });
    const text = await resp.text();
    if (!resp.ok) {
      let msg = text;
      try { msg = JSON.parse(text).message ?? text; } catch { /* keep raw */ }
      return json({ error: msg, rows_sent: rows.length }, 502);
    }
    const result = JSON.parse(text);
    return json({ ...result, rows_sent: rows.length });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
