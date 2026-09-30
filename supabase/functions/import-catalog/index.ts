// =============================================================
// import-catalog · Website Export sheets → product_info_master /
// product_relations / product_assets
//
// Parsing the .xlsx happens in the browser (web/index.html), not here: a
// first version parsed it in this function and hit the Edge Function's CPU
// limit on the ~3 MB real file (WORKER_RESOURCE_LIMIT) — a browser tab has
// no such budget, so the parsing moved there. This function's only job now
// is forwarding the already-parsed rows to the database function that does
// the actual writing, using the service role key, which must never reach
// the browser.
//
// `kind` picks which sheet's rows these are and which database function
// writes them — "catalog" (sql/42_fix_upc_mutual_exclusion.sql), "bundle"
// or "images" (sql/44_import_bundle_and_images.sql). All three take the
// same (p_rows, p_file_name, p_file_hash) shape and return a jsonb object
// of counts, so one function forwards for all three instead of one per kind.
//
// Sent in chunks, not one call for the whole file: the connection this RPC
// runs on has a platform-level statement_timeout of 8 seconds (Supabase's
// authenticator role, which PostgREST holds the session under regardless of
// which key calls it). A single call for all ~4938 catalog rows sat right at
// that edge and tipped over the moment the database function did a little
// more work. Chunking keeps each call comfortably inside the budget no
// matter how large the file grows, instead of hoping the next one still fits.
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

// Listing Generator's Upload Catalog tab is editor/admin only (see
// listing-api's requireAnyRole/EXPORT_ROLES for the same pattern — this
// function is separate so it needs its own copy). Resolves the caller's own
// Supabase Auth access token (sent by sb.functions.invoke once someone is
// signed in, not the shared anon key) to their app_users role.
const EDITOR_ROLES = ["editor", "admin"];
async function callerRole(req: Request): Promise<{ role: string; active: boolean } | null> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const userResp = await fetch(`${SB_URL}/auth/v1/user`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${token}` },
  });
  const user = userResp.ok ? await userResp.json().catch(() => null) : null;
  if (!user?.id) return null;
  const roleResp = await fetch(
    `${SB_URL}/rest/v1/app_users?user_id=eq.${user.id}&select=role,active`,
    { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } },
  );
  const rows = roleResp.ok ? await roleResp.json().catch(() => []) : [];
  return rows?.[0] ?? null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  let payload: Record<string, unknown> = {};
  try { payload = await req.json(); } catch { /* empty body */ }

  if (APP_PASSCODE && String(payload.passcode ?? "") !== APP_PASSCODE) {
    return json({ error: "PASSCODE_REQUIRED", message: "Wrong or missing passcode." }, 401);
  }

  const role = await callerRole(req);
  if (!role?.active || !EDITOR_ROLES.includes(role.role)) {
    return json({ error: "Your account doesn't have permission to import the catalog — ask an admin for editor access." }, 403);
  }

  const rows = payload.rows;
  if (!Array.isArray(rows) || rows.length === 0) {
    return json({ error: "rows must be a non-empty array." }, 400);
  }

  const RPCS: Record<string, string> = {
    catalog: "wf0_import_website_export",
    bundle: "wf0_import_bundle",
    images: "wf0_import_images",
  };
  const kind = typeof payload.kind === "string" ? payload.kind : "catalog";
  const rpcName = RPCS[kind];
  if (!rpcName) {
    return json({ error: `Unknown kind "${kind}". Expected one of: ${Object.keys(RPCS).join(", ")}.` }, 400);
  }

  // Comfortably under the 8s ceiling even for the heaviest chunk (a run full
  // of multi-carton UPC cells and Additional Dimension text). 500 rows of
  // this file's shape ran in ~1-2s in testing, leaving headroom to grow.
  const CHUNK_SIZE = 500;
  // Every database function returns a jsonb object of counts; which keys
  // depends on `kind` (products_written for catalog, relations_written for
  // bundle, images_written for images), so totals are summed generically
  // rather than naming each kind's fields here.
  const totals: Record<string, number> = {};
  let sourceFileId: unknown = null;

  try {
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const chunk = rows.slice(i, i + CHUNK_SIZE);
      const resp = await fetch(`${SB_URL}/rest/v1/rpc/${rpcName}`, {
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
      for (const [key, value] of Object.entries(result)) {
        if (key === "source_file_id" || key === "rows_in_file") continue;
        if (typeof value === "number") totals[key] = (totals[key] ?? 0) + value;
      }
    }
    return json({ source_file_id: sourceFileId, rows_sent: rows.length, ...totals });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
