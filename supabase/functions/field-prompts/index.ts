// =============================================================
// field-prompts · backend of the Field Prompt Manager page (web/field-prompts/)
//
// Admins read and write, editors only read, everyone else is refused. The tables (field_prompt_rules,
// marketplace_selection_rules, marketplace_brand_voice, taxonomy_preferences, compliance_rules) stay closed to
// the browser; this function reads them with the service key after checking the caller's own token against
// app_users (the same lookup as prompt-assistant and listing-api).
//
//   {action: "load"}                    the DRAFT + the reference lists + who you are + version / pending status
//   {action: "save", changes: {...}}    admin only; writes the draft in one transaction (sql/143, sql/144)
//   {action: "publish", scopes, note}   admin only; draft -> published rules for the chosen scopes (a marketplace code
//                                       or "shared"), each gets its own new version (sql/145)
//   {action: "versions", scope}         that scope's version history (newest first)
//   {action: "rollback", scope, version} admin only; that scope's version becomes its published rules and draft
//   {action: "discard", scope?}         admin only; the draft of that scope (or all) goes back to what is published
// listing-api reads only the published tables; the page edits the draft (schema fp_draft).
//
// Deploy: python scripts/deploy_function.py field-prompts   (verify_jwt off: the function checks the caller)
// =============================================================

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class HttpError extends Error {
  constructor(public status: number, message: string, public code: string | null = null) { super(message); }
}

const URL_ = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL") ?? "";
const KEY = Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

interface Caller { user_id: string; display_name: string; email: string | null; role: string }

async function requireCaller(req: Request): Promise<Caller> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new HttpError(401, "请先登录。", "NOT_SIGNED_IN");
  const u = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: KEY, Authorization: `Bearer ${token}` } });
  const user = u.ok ? await u.json().catch(() => null) : null;
  if (!user?.id) throw new HttpError(401, "请先登录。", "NOT_SIGNED_IN");
  const rows = await get(`app_users?user_id=eq.${encodeURIComponent(user.id)}&select=user_id,display_name,role,active`);
  const row = rows?.[0];
  if (!row?.active || (row.role !== "admin" && row.role !== "editor")) {
    throw new HttpError(403, "这个账号没有使用 Field Prompt Manager 的权限（需要 editor 或 admin）。", "NOT_ALLOWED");
  }
  return { user_id: row.user_id, display_name: row.display_name ?? "", email: user.email ?? null, role: row.role };
}

async function get(path: string): Promise<any[]> {
  const r = await fetch(`${URL_}/rest/v1/${path}`, { headers: H });
  if (!r.ok) throw new HttpError(500, `${path.split("?")[0]}: ${await r.text()}`);
  return await r.json();
}
async function rpc(fn: string, args: Record<string, unknown>): Promise<any> {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: H, body: JSON.stringify(args) });
  const text = await r.text();
  if (!r.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch { /* raw */ }
    throw new HttpError(400, `${fn}: ${msg}`);
  }
  return text ? JSON.parse(text) : null;
}

async function actionLoad(me: Caller) {
  const [doc, status, compliance, marketplaces, taxonomy, facts, attrs, sources] = await Promise.all([
    rpc("field_prompts_doc", { p_source: "draft" }),
    rpc("field_prompts_status", {}),
    get("compliance_rules?select=topic,rule,source,applies_to,active&order=topic"),
    get("marketplaces?select=marketplace_code,marketplace_name,parent_marketplace_id,id,active&order=marketplace_code"),
    get("pim_taxonomy?select=category,item_type&category=not.is.null"),
    get("prompt_ref_fact_fields?select=name&order=name"),
    get("prompt_ref_attribute_fields?select=name&order=name"),
    // where each Fact / Attribute comes from (the ERP column, or why it is not one), shown next to it in the menus (sql/184)
    rpc("field_menu_sources", {}),
  ]);
  return {
    me: { email: me.email, displayName: me.display_name, role: me.role, canEdit: me.role === "admin" },
    rules: doc.rules, selection: doc.selection, voices: doc.voices, preferences: doc.preferences, compliance, status,
    marketplaces: marketplaces.map((m) => ({ code: m.marketplace_code, name: m.marketplace_name, active: m.active })),
    taxonomy, facts: facts.map((f) => f.name), attributes: attrs.map((a) => a.name), sources,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (req.method !== "POST") throw new HttpError(405, "POST only");
    if (!URL_ || !KEY) throw new HttpError(500, "Supabase 的环境变量没配好（SB_URL / SB_SERVICE_ROLE_KEY）");
    const me = await requireCaller(req);
    let p: any = {};
    try { p = await req.json(); } catch { throw new HttpError(400, "请求体不是 JSON"); }
    switch (p?.action) {
      case "load":
        return json(await actionLoad(me));
      case "versions": {
        const scope = String(p.scope ?? "shared");
        return json({ scope, versions: await get(`field_prompt_scope_versions?scope=eq.${encodeURIComponent(scope)}&select=version,kind,note,published_by,published_at&order=version.desc&limit=50`) });
      }
      case "publish": {
        if (me.role !== "admin") throw new HttpError(403, "只有 admin 账号可以发布（你的账号只能查看）。", "NOT_ADMIN");
        const scopes = Array.isArray(p.scopes) ? p.scopes.map(String) : [];
        if (!scopes.length) throw new HttpError(400, "请选择要发布的范围");
        const by = me.email || me.display_name || me.user_id;
        const published = await rpc("field_prompts_publish", { p_scopes: scopes, p_by: by, p_note: String(p.note ?? "").slice(0, 300) });
        return json({ published, ...(await actionLoad(me)) });
      }
      case "rollback": {
        if (me.role !== "admin") throw new HttpError(403, "只有 admin 账号可以回滚（你的账号只能查看）。", "NOT_ADMIN");
        const v = Number(p.version);
        if (!Number.isInteger(v) || v < 1) throw new HttpError(400, "version 不对");
        const by = me.email || me.display_name || me.user_id;
        const rolled = await rpc("field_prompts_rollback", { p_scope: String(p.scope ?? ""), p_version: v, p_by: by });
        return json({ rolled, ...(await actionLoad(me)) });
      }
      case "discard": {
        if (me.role !== "admin") throw new HttpError(403, "只有 admin 账号可以放弃草稿（你的账号只能查看）。", "NOT_ADMIN");
        const scope = p.scope ? String(p.scope) : null;
        await rpc("field_prompts_discard_draft", { p_scope: scope, p_by: me.email || me.display_name || me.user_id });
        return json(await actionLoad(me));
      }
      case "save": {
        if (me.role !== "admin") throw new HttpError(403, "只有 admin 账号可以修改（你的账号只能查看）。", "NOT_ADMIN");
        const changes = p.changes ?? {};
        if (typeof changes !== "object") throw new HttpError(400, "changes 不对");
        const by = me.email || me.display_name || me.user_id;
        const result = await rpc("field_prompts_save", { p_changes: changes, p_by: by });
        return json({ saved: result, ...(await actionLoad(me)) });
      }
      default:
        throw new HttpError(400, `不认识的 action：${String(p?.action)}`);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
