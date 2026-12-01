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
//   review_regen {batch_item_id, field, note?}: rewrites one cell from its open notes (editor / admin). It calls the model with
//     the cell's current text, the other parts of the same listing, the agent's own note and the photo link of the row; it reads
//     nothing from the PIM. The result is saved as a new 'regen' version and the notes it used are marked resolved.
// Approving and regenerating are for editor and admin; a reviewer can edit, comment and return.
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

const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY") ?? "";
const REGEN_MODEL = Deno.env.get("AGENT_COPY_MODEL") ?? "gpt-6-luna";
const LABEL: Record<string, string> = { product_name: "product title", product_description: "product description paragraph", feature_bullets: "feature bullets" };

async function get(path: string): Promise<any[]> {
  const r = await fetch(`${URL_}/rest/v1/${path}`, { headers: H });
  if (!r.ok) throw new HttpError(500, `${path.split("?")[0]}: ${await r.text()}`);
  return await r.json();
}

const NL = String.fromCharCode(10);
const asText = (v: unknown) => v === null || v === undefined ? "" : Array.isArray(v) ? v.map((x) => `- ${x}`).join(NL) : String(v);

async function regenerate(listingId: string, field: string, typed: string, who: string) {
  if (!OPENAI_API_KEY) throw new HttpError(500, "OPENAI_API_KEY is not set");
  const rows = await get(`agent_written_listings?id=eq.${listingId}&select=*`);
  const row = rows[0];
  if (!row) throw new HttpError(404, "That row does not exist.");
  // the current value of each field: the latest edit, else what the agent wrote
  const versions = await get(`agent_copy_versions?listing_id=eq.${listingId}&select=field,value,id&order=id.desc`);
  const current: Record<string, unknown> = { product_name: row.product_title, product_description: row.product_description, feature_bullets: row.feature_bullets };
  const seen = new Set<string>();
  for (const v of versions) if (!seen.has(v.field)) { seen.add(v.field); current[v.field] = v.value; }
  const open = await get(`agent_copy_notes?listing_id=eq.${listingId}&field=eq.${encodeURIComponent(field)}&resolved=eq.false&select=id,body&order=id`);
  const asks = [typed.trim(), ...open.map((n: { body: string }) => n.body)].filter(Boolean);
  if (!asks.length) throw new HttpError(400, "Write a note or type a request first: there is nothing to apply.");

  const isList = field === "feature_bullets";
  const label = LABEL[field];
  const system = [
    `You revise one part of a furniture marketplace listing that another AI agent wrote: the ${label}. A reviewer left notes on it.`,
    `Rewrite only the ${label} so that it applies every reviewer note.`,
    "Keep every fact the current copy, the other parts of the listing or the photo already give. Do not add sizes, materials, features or claims that none of them confirms.",
    "Keep the same format and about the same length unless a note says otherwise." + (isList ? " Return the bullets as a list of strings, in the same style as the current ones." : ""),
    'Return JSON: {"value": ' + (isList ? '["..."]' : '"..."') + "}.",
  ].join(NL);
  const other = ["product_name", "product_description", "feature_bullets"].filter((f) => f !== field)
    .map((f) => `## ${LABEL[f]}${NL}${asText(current[f]) || "(empty)"}`).join(NL + NL);
  const user = [
    `Model number: ${row.model_number ?? ""}`,
    `## Current ${label}${NL}${asText(current[field]) || "(empty)"}`,
    other,
    row.notes ? `## The writing agent's own note${NL}${row.notes}` : "",
    `## Reviewer notes${NL}${asks.map((a) => `- ${a}`).join(NL)}`,
  ].filter(Boolean).join(NL + NL);
  const schema = { type: "object", properties: { value: isList ? { type: "array", items: { type: "string" } } : { type: "string" } }, required: ["value"], additionalProperties: false };

  const call = async (withPhoto: boolean) => {
    const content: unknown = withPhoto && row.photo_url
      ? [{ type: "text", text: user }, { type: "image_url", image_url: { url: row.photo_url, detail: "low" } }]
      : user;
    return await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: REGEN_MODEL, max_completion_tokens: 4000,
        messages: [{ role: "system", content: system }, { role: "user", content }],
        response_format: { type: "json_schema", json_schema: { name: "regen", strict: true, schema } },
      }),
      signal: AbortSignal.timeout(90000),
    });
  };
  let resp = await call(true);
  if (!resp.ok && row.photo_url) resp = await call(false);        // an unreachable photo link must not block the rewrite
  if (!resp.ok) throw new HttpError(502, `The model call failed: ${(await resp.text()).slice(0, 300)}`);
  const data = await resp.json();
  let value: unknown;
  try { value = JSON.parse(data.choices?.[0]?.message?.content ?? "").value; } catch { /* below */ }
  if (isList ? !Array.isArray(value) || !value.length : typeof value !== "string" || !value.trim()) {
    throw new HttpError(422, "The model's answer could not be read. Try again.");
  }
  const saved = await rpc("agent_copy_save_cell", {
    p_listing: listingId, p_field: field, p_value: value, p_base: null, p_user: who, p_source: "regen", p_note: asks.join(NL),
  });
  for (const n of open) await rpc("agent_copy_note_resolve", { p_id: n.id, p_resolved: true, p_user: "regenerate" });
  return { value, version_id: saved.version_id, reopened: !!saved.reopened, resolved_notes: open.map((n: { id: number }) => n.id) };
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
      case "review_regen":
        needCell();
        if (!canApprove) throw new HttpError(403, "Regenerate is for editor and admin accounts.");
        return json(await regenerate(item, field, String(p.note ?? ""), me.name));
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
        await rpc("agent_copy_note_delete", { p_id: Number(p.id), p_user: me.name });
        return json({ ok: true });
      default:
        throw new HttpError(400, `Unknown action: ${action}`);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
