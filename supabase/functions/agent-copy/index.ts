// =============================================================
// agent-copy · backend of the Product Copy table page (web/agent-copy/)
//
// Reviews the listings other agents wrote into agent_written_listings (sql/187). It reads and writes only that table and
// agent_copy_versions / agent_copy_status / agent_copy_notes (sql/189). It never touches a PIM table, so nothing done on
// the page can change the PIM. The signed-in user's token is checked against app_users (admin, editor or reviewer);
// the tables themselves are closed to the browser and read with the service key.
//
// The action names are the Copy Table's, so the page code is the same:
//   review_me, list_batches, review_load {batch_id}, review_save_cell, review_history, review_status,
//   review_note_add / review_note_resolve / review_note_delete
// Approving is for editor and admin; a reviewer can edit, comment and return.
//
// Deploy: python scripts/deploy_function.py agent-copy   (verify_jwt off: the function checks the caller)
// =============================================================

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const URL_ = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL") ?? "";
const KEY = Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = ["product_name", "product_description", "feature_bullets"];

interface Caller { name: string; role: string }

async function requireCaller(req: Request): Promise<Caller> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new HttpError(401, "Sign in first.");
  const u = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: KEY, Authorization: `Bearer ${token}` } });
  const user = u.ok ? await u.json().catch(() => null) : null;
  if (!user?.id) throw new HttpError(401, "Sign in first.");
  const r = await fetch(`${URL_}/rest/v1/app_users?user_id=eq.${encodeURIComponent(user.id)}&select=display_name,role,active`, { headers: H });
  const row = r.ok ? (await r.json())?.[0] : null;
  if (!row?.active || !["admin", "editor", "reviewer"].includes(row.role)) throw new HttpError(403, "This account cannot use the Product Copy table.");
  return { name: row.display_name || user.email || "unknown", role: row.role };
}

async function rpc(fn: string, args: Record<string, unknown>): Promise<any> {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: H, body: JSON.stringify(args) });
  const text = await r.text();
  if (!r.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch { /* raw */ }
    throw new HttpError(400, msg);
  }
  return text ? JSON.parse(text) : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (req.method !== "POST") throw new HttpError(405, "POST only");
    if (!URL_ || !KEY) throw new HttpError(500, "SB_URL / SB_SERVICE_ROLE_KEY are not set");
    const me = await requireCaller(req);
    let p: Record<string, unknown> = {};
    try { p = await req.json(); } catch { throw new HttpError(400, "The body is not JSON"); }
    const action = String(p.action ?? "");
    const canApprove = me.role === "admin" || me.role === "editor";
    const meOut = { name: me.name, can_regen: canApprove, is_admin: me.role === "admin" };
    const item = String(p.batch_item_id ?? "");
    const field = String(p.field ?? "");
    const needCell = () => {
      if (!UUID.test(item) || !FIELDS.includes(field)) throw new HttpError(400, "batch_item_id and a known field are required");
    };

    switch (action) {
      case "review_me":
        return json({ me: meOut });
      case "list_batches":
        return json(await rpc("agent_copy_batches", {}));
      case "review_load": {
        if (!p.batch_id) throw new HttpError(400, "batch_id is required");
        const rows = await rpc("agent_copy_rows", { p_batch: String(p.batch_id) });
        return json({ batch_code: String(p.batch_id) === "__none__" ? "(no batch)" : String(p.batch_id), rows, me: meOut });
      }
      case "review_save_cell":
        needCell();
        return json(await rpc("agent_copy_save_cell", {
          p_listing: item, p_field: field, p_value: p.value ?? null, p_base: Number(p.base ?? 0), p_user: me.name,
        }));
      case "review_history":
        needCell();
        return json(await rpc("agent_copy_history", { p_listing: item, p_field: field }));
      case "review_status": {
        const status = String(p.status ?? "");
        const ids = (Array.isArray(p.batch_item_ids) ? p.batch_item_ids : []).map(String);
        if (!["approved", "returned", "pending"].includes(status)) throw new HttpError(400, "status must be approved, returned or pending");
        if (!ids.length || ids.length > 500 || !ids.every((x) => UUID.test(x))) throw new HttpError(400, "Pick between 1 and 500 rows.");
        if (!canApprove) {
          if (status === "approved") throw new HttpError(403, "Approving is for editor and admin accounts.");
          const locked = await fetch(`${URL_}/rest/v1/agent_copy_status?listing_id=in.(${ids.join(",")})&status=eq.approved&select=listing_id`, { headers: H });
          if (locked.ok && (await locked.json()).length) throw new HttpError(403, "Some of these rows are already approved; only editor and admin can change them.");
        }
        return json(await rpc("agent_copy_set_status", { p_items: ids, p_status: status, p_user: me.name, p_reason: String(p.reason ?? "") || null }));
      }
      case "review_note_add":
        needCell();
        return json(await rpc("agent_copy_note_add", { p_listing: item, p_field: field, p_kind: String(p.kind ?? "comment"), p_body: String(p.body ?? ""), p_user: me.name }));
      case "review_note_resolve":
        await rpc("agent_copy_note_resolve", { p_id: Number(p.id), p_resolved: p.resolved !== false, p_user: me.name });
        return json({ ok: true });
      case "review_note_delete":
        await rpc("agent_copy_note_delete", { p_id: Number(p.id) });
        return json({ ok: true });
      default:
        throw new HttpError(400, `Unknown action: ${action}`);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
