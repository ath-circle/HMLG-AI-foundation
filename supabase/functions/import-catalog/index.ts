// =============================================================
// import-catalog · ERP catalog export → erp_catalog_raw (sql/150), then raw →
// product_info_master / product_relations. (The Website Export kinds
// "catalog" / "bundle" / "images" are retired and answer 410.)
//
// Parsing the .xlsx happens in the browser (web/erp-upload/), not here: a
// first version parsed it in this function and hit the Edge Function's CPU
// limit on the ~3 MB real file (WORKER_RESOURCE_LIMIT) — a browser tab has
// no such budget, so the parsing moved there. This function's only job now
// is forwarding the already-parsed rows to the database function that does
// the actual writing, using the service role key, which must never reach
// the browser.
//
// `kind` picks what to run: "erp_ingest" stores rows (the same
// (p_rows, p_file_name, p_file_hash) shape, returns a jsonb object of
// counts); "erp_status", "erp_diff", "erp_apply_catalog" and
// "erp_apply_relations" take no rows.
//
// Sent in chunks, not one call for the whole file: the connection this RPC
// runs on has a platform-level statement_timeout of 8 seconds (Supabase's
// authenticator role, which PostgREST holds the session under regardless of
// which key calls it). Chunking keeps each call comfortably inside the
// budget no matter how large the file grows, instead of hoping it still fits.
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

  const kind = typeof payload.kind === "string" ? payload.kind : "";

  // The website export is no longer an input: product data comes from the ERP export (sql/150).
  if (kind === "catalog" || kind === "bundle" || kind === "images") {
    return json({
      error: "The website export upload is retired. Upload the ERP catalog export on the ERP Catalog page (/erp-upload/) instead.",
    }, 410);
  }

  // No-row calls: each runs one database function once and returns its result. The apply steps work in
  // chunks (the caller repeats while "remaining" > 0) because one call must stay inside the 8s statement limit.
  const SINGLE: Record<string, { rpc: string; args: Record<string, unknown> }> = {
    erp_status: { rpc: "erp_status", args: {} },
    erp_diff: { rpc: "erp_diff", args: {} },
    erp_apply_catalog: { rpc: "erp_apply_catalog", args: { p_limit: 100 } },
    erp_apply_relations: { rpc: "erp_apply_relations", args: { p_limit: 40 } },
  };
  if (SINGLE[kind]) {
    const { rpc, args } = SINGLE[kind];
    try {
      const resp = await fetch(`${SB_URL}/rest/v1/rpc/${rpc}`, {
        method: "POST",
        headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "content-type": "application/json" },
        body: JSON.stringify(args),
      });
      const text = await resp.text();
      if (!resp.ok) {
        let msg = text;
        try { msg = JSON.parse(text).message ?? text; } catch { /* keep raw */ }
        return json({ error: msg }, 502);
      }
      return json({ result: JSON.parse(text) });
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  }

  const rows = payload.rows;
  if (!Array.isArray(rows) || rows.length === 0) {
    return json({ error: "rows must be a non-empty array." }, 400);
  }

  const RPCS: Record<string, string> = {
    erp_ingest: "erp_ingest",
  };
  const rpcName = RPCS[kind];
  if (!rpcName) {
    return json({ error: `Unknown kind "${kind}". Expected one of: ${Object.keys(RPCS).join(", ")}.` }, 400);
  }

  // An ERP line carries ~60 non-empty cells; 200 of them keep the request small and the insert well under the 8s ceiling.
  const CHUNK_SIZE = 200;
  // The database function returns a jsonb object of counts (lines_new, lines_changed, ...), summed across chunks.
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
