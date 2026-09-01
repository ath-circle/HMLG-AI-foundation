// =============================================================
// import-catalog · Website Export (Catalog sheet) → product_info_master
//
// Parsing the .xlsx happens in the browser (web/index.html), not here: a
// first version parsed it in this function and hit the Edge Function's CPU
// limit on the ~3 MB real file (WORKER_RESOURCE_LIMIT) — a browser tab has
// no such budget, so the parsing moved there. This function's only job now
// is forwarding the already-parsed rows to the database function that does
// the actual writing (sql/41_upc_two_columns.sql, which is the file to
// read for what happens to the data) using the service role key, which
// must never reach the browser.
//
// Sent in chunks, not one call for the whole file: the connection this RPC
// runs on has a platform-level statement_timeout of 8 seconds (Supabase's
// authenticator role, which PostgREST holds the session under regardless of
// which key calls it). A single call for all ~4938 rows sat right at that
// edge and tipped over the moment the database function did a little more
// work. Chunking keeps each call comfortably inside the budget no matter how
// large the file grows, instead of hoping the next one still fits.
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

  // Comfortably under the 8s ceiling even for the heaviest chunk (a run full
  // of multi-carton UPC cells and Additional Dimension text). 500 rows of
  // this file's shape ran in ~1-2s in testing, leaving headroom to grow.
  const CHUNK_SIZE = 500;
  const totals = {
    products_written: 0, products_with_single_upc: 0, products_with_master_upc: 0,
    attributes_written: 0, products_with_extra_dims: 0,
  };
  let sourceFileId: unknown = null;

  try {
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const chunk = rows.slice(i, i + CHUNK_SIZE);
      const resp = await fetch(`${SB_URL}/rest/v1/rpc/wf0_import_website_export`, {
        method: "POST",
        headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          p_rows: chunk,
          p_file_name: payload.file_name ?? null,
          p_file_hash: payload.file_hash ?? null,
        }),
      });
      const text = await resp.text();
      if (!resp.ok) {
        let msg = text;
        try { msg = JSON.parse(text).message ?? text; } catch { /* keep raw */ }
        return json({
          error: msg,
          rows_sent: rows.length,
          rows_completed_before_error: i,
          partial_totals: totals,
        }, 502);
      }
      const result = JSON.parse(text);
      sourceFileId = result.source_file_id ?? sourceFileId;
      totals.products_written += result.products_written ?? 0;
      totals.products_with_single_upc += result.products_with_single_upc ?? 0;
      totals.products_with_master_upc += result.products_with_master_upc ?? 0;
      totals.attributes_written += result.attributes_written ?? 0;
      totals.products_with_extra_dims += result.products_with_extra_dims ?? 0;
    }
    return json({ source_file_id: sourceFileId, rows_sent: rows.length, ...totals });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
