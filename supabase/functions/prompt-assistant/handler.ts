// =============================================================
// prompt-assistant/handler.ts · the request handler of the Prompt Assistant
// Edge Function. index.ts wraps it in Deno.serve; the tests and the local dev
// server call it directly with fakes for Airtable and Supabase.
//
// What this function is, and is not:
//   - the page's only door to Airtable (the Airtable token must never reach a
//     browser) and to the one table that holds the tool's own source
//     (sql/92_prompt_assistant_docs.sql);
//   - thin on purpose. The cells, variables, shared blocks, checks and diffs
//     all live in the page. Here: look the caller up, validate, move bytes.
//   - editors and admins may READ: load / docs / airtable / record. Reviewers get nothing (403 NOT_ALLOWED).
//     Everything that writes or publishes is admin only (same bar as editing a prompt anywhere else in this repo).
//
// Actions (POST JSON { action, ... }):
//   load          everything the page needs to start: caller, docs, Airtable
//   docs          just the docs (cheap refresh)
//   airtable      just the Airtable side (refresh)
//   record        one Prompt Manager row, fresh (drift check before a push)
//   save          save documents (optimistic concurrency, per document)
//   delete_doc    delete one document
//   push          write one prompt (create or update) to Prompt Manager
//   publish       tick Publish on one row and run sync-prompts for its marketplace
//   retire        Scope = REMOVE + Publish -> sync-prompts retires the live versions
//   delete_check  what is live for a row (is it safe to delete?)
//   delete_prompt delete the Airtable row, only if nothing of it is live
//
// Secrets: AIRTABLE_API_KEY / AIRTABLE_BASE_ID (already set, same as
// sync-prompts and listing-api). Optional AIRTABLE_SCHEMA_TOKEN: a token with
// schema.bases:write, used only to let Airtable create a new Marketplace select
// option. Without it a new marketplace is reported as "add the option once in
// Airtable" instead of being created.
// =============================================================
import { Airtable, AirtableError, choicesOf } from "./airtable.ts";
import type { FetchFn, MetaTable } from "./airtable.ts";
import {
  RETIRE_MARKER, T_ATTRIBUTE_FIELDS, T_FACT_FIELDS, T_ITEMS, T_PROMPTS, T_TAXONOMY,
  bareCode, blockedField, buildPromptWrite, compactRecord, isDocKind, nameMap, summarizeLive,
} from "./fields.ts";
import type { AirtableRecord, Lookups } from "./fields.ts";
import { PROMPT_MARKETPLACES } from "../_shared/marketplaces.ts";
import { SbError, sbDelete, sbGetRow, sbOtherTicked, sbPayload, sbPush, sbTick } from "./sbstore.ts";
import type { Rest } from "./sbstore.ts";

export interface Deps {
  env: (key: string) => string | undefined;
  fetch: FetchFn;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

export class HttpError extends Error {
  status: number;
  code: string | null;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, code: string | null = null, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

interface Admin { user_id: string; display_name: string; email: string | null; role: string }

// -------------------------------------------------------------
// Supabase
// -------------------------------------------------------------
function sbEnv(d: Deps) {
  const url = d.env("SB_URL") ?? d.env("SUPABASE_URL");
  const key = d.env("SB_SERVICE_ROLE_KEY") ?? d.env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new HttpError(500, "Supabase 的环境变量没配好（SB_URL / SB_SERVICE_ROLE_KEY）");
  return { url, key };
}

// The caller's own access token -> app_users row (same lookup as listing-api's
// callerRole). A token is not enough: the account must be active and an editor or admin.
async function requireCaller(req: Request, d: Deps): Promise<Admin> {
  const { url, key } = sbEnv(d);
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new HttpError(401, "请先登录。", "NOT_SIGNED_IN");
  const userResp = await d.fetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${token}` } });
  const user = userResp.ok ? await userResp.json().catch(() => null) : null;
  if (!user?.id) throw new HttpError(401, "请先登录。", "NOT_SIGNED_IN");
  const roleResp = await d.fetch(
    `${url}/rest/v1/app_users?user_id=eq.${encodeURIComponent(user.id)}&select=user_id,display_name,role,active`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } },
  );
  const rows = roleResp.ok ? await roleResp.json().catch(() => []) : [];
  const row = rows?.[0];
  if (!row?.active || (row.role !== "admin" && row.role !== "editor")) {
    throw new HttpError(403, "这个账号没有使用 Prompt Assistant 的权限（需要 editor 或 admin）。", "NOT_ALLOWED");
  }
  return { user_id: row.user_id, display_name: row.display_name ?? "", email: user.email ?? null, role: row.role };
}

async function rpc(d: Deps, fn: string, args: Record<string, unknown>): Promise<any> {
  const { url, key } = sbEnv(d);
  const resp = await d.fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await resp.text();
  if (!resp.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch { /* keep raw */ }
    throw new HttpError(500, `${fn}: ${msg}`);
  }
  return text ? JSON.parse(text) : null;
}

// Where the prompt rows live (sql/122): 'airtable' (default) or 'supabase' (prompt_rows). Any trouble reading the
// switch (table missing, request failed) means Airtable, the way it always worked.
async function usesSupabase(d: Deps): Promise<boolean> {
  try {
    const { url, key } = sbEnv(d);
    const resp = await d.fetch(`${url}/rest/v1/prompt_settings?key=eq.prompt_source&select=value`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!resp.ok) return false;
    const rows = await resp.json().catch(() => []);
    return rows?.[0]?.value === "supabase";
  } catch { return false; }
}

function restFor(d: Deps): Rest {
  const { url, key } = sbEnv(d);
  const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const read = async (resp: Response, what: string) => {
    const text = await resp.text();
    if (!resp.ok) throw new HttpError(500, `${what}: ${text.slice(0, 300)}（sql/121、sql/122 执行了吗？）`);
    return text ? JSON.parse(text) : null;
  };
  return {
    get: async (path) => read(await d.fetch(`${url}/rest/v1/${path}`, { headers }), path.split("?")[0]),
    send: async (method, path, body, prefer) => read(await d.fetch(`${url}/rest/v1/${path}`, {
      method, headers: { ...headers, ...(prefer ? { Prefer: prefer } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
    }), path.split("?")[0]),
    rpc: (fn, args) => rpc(d, fn, args),
  };
}

async function loadDocs(d: Deps) {
  const { url, key } = sbEnv(d);
  const resp = await d.fetch(
    `${url}/rest/v1/prompt_assistant_docs?select=kind,key,rev,body,updated_at,app_users(display_name)&order=kind.asc,key.asc`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } },
  );
  const text = await resp.text();
  if (!resp.ok) throw new HttpError(500, `读取 prompt_assistant_docs 失败：${text.slice(0, 300)}（sql/92 执行了吗？）`);
  return (JSON.parse(text) as any[]).map((r) => ({
    kind: r.kind, key: r.key, rev: r.rev, body: r.body, updatedAt: r.updated_at, updatedBy: r.app_users?.display_name ?? null,
  }));
}

// -------------------------------------------------------------
// Airtable
// -------------------------------------------------------------
function airtableFor(d: Deps): Airtable {
  const token = d.env("AIRTABLE_API_KEY");
  const base = d.env("AIRTABLE_BASE_ID");
  if (!token || !base) throw new HttpError(500, "Airtable 的环境变量没配好（AIRTABLE_API_KEY / AIRTABLE_BASE_ID）");
  return new Airtable(d.fetch, token, base);
}

const RECORD_ID_RE = /^rec[A-Za-z0-9]{10,}$/;
// document keys end up in HTML attributes on the page: keep them plain
const DOC_KEY_RE = /^[A-Za-z0-9._-]{1,120}$/;
function recordIdOf(v: unknown): string {
  if (typeof v !== "string" || !RECORD_ID_RE.test(v)) throw new HttpError(400, "recordId 不对");
  return v;
}

function choiceSets(tables: MetaTable[]) {
  const pm = { id: T_PROMPTS };
  return {
    pm: choicesOf(tables, pm, "Marketplace"),
    gi: choicesOf(tables, { name: T_ITEMS }, "Marketplace"),
    c1model: choicesOf(tables, pm, "Call 1 Model"),
    c2model: choicesOf(tables, pm, "Call 2 Model"),
    photo: choicesOf(tables, pm, "Call 1 Photo"),
  };
}

// Generation Items still lives in Airtable, and a batch cannot start under a Marketplace that has no option there. With the
// prompt rows in Supabase this is the one thing the Prompt Assistant still asks Airtable: the options of that field (null
// when Airtable cannot be reached).
async function giOptions(d: Deps): Promise<string[] | null> {
  try { return choiceSets(await airtableFor(d).metaTables()).gi; } catch { return null; }
}

// The Marketplace option in Generation Items: created (only when asked, and only with the schema token) by writing a blank
// record that uses it and deleting that record again, else reported as missing.
async function ensureGiOption(d: Deps, mp: string, wanted: string[], have: string[]) {
  const optionsCreated: { table: string; value: string }[] = [];
  const missing: { table: string; value: string }[] = [];
  const warnings: string[] = [];
  if (have.includes(mp)) return { optionsCreated, missing, warnings };
  const schemaToken = d.env("AIRTABLE_SCHEMA_TOKEN") ?? null;
  if (!wanted.includes("gi") || !schemaToken) { missing.push({ table: T_ITEMS, value: mp }); return { optionsCreated, missing, warnings }; }
  const sat = airtableFor(d).withToken(schemaToken);
  let tmp: AirtableRecord | null = null;
  try {
    tmp = await sat.create(T_ITEMS, { Marketplace: mp }, true);
    optionsCreated.push({ table: T_ITEMS, value: mp });
  } catch (e) {
    warnings.push(`没能在「${T_ITEMS}」里创建 Marketplace 选项「${mp}」：${e instanceof Error ? e.message : String(e)}`);
    missing.push({ table: T_ITEMS, value: mp });
  } finally {
    if (tmp) { try { await sat.remove(T_ITEMS, tmp.id); } catch (e) { warnings.push(`临时记录 ${tmp.id}（${T_ITEMS}）没删掉，请手动删除：${e instanceof Error ? e.message : String(e)}`); } }
  }
  return { optionsCreated, missing, warnings };
}

// Everything the page needs from Airtable in one go. Linked fields come back as
// record ids; the page resolves them against facts / attrs / taxonomy.
async function airtablePayload(at: Airtable) {
  const [prompts, taxonomy, facts, attrs, tables] = await Promise.all([
    at.listAll(T_PROMPTS), at.listAll(T_TAXONOMY), at.listAll(T_FACT_FIELDS), at.listAll(T_ATTRIBUTE_FIELDS), at.metaTables(),
  ]);
  const named = (rs: AirtableRecord[]) => rs.map((r) => ({ id: r.id, name: String(r.fields["Field Name"] ?? "").trim() })).filter((x) => x.name);
  return {
    prompts: prompts.map(compactRecord),
    facts: named(facts),
    attrs: named(attrs),
    taxonomy: taxonomy
      .filter((r) => String(r.fields["Scope"] ?? "").trim())
      .map((r) => ({
        id: r.id, scope: String(r.fields["Scope"]), level: String(r.fields["Level"] ?? ""), category: String(r.fields["Category"] ?? ""),
        itemType: String(r.fields["Item Type"] ?? ""), products: Number(r.fields["Products"] ?? 0) || 0,
      })),
    options: choiceSets(tables),
  };
}

async function loadLookups(at: Airtable): Promise<{ lk: Lookups; tables: MetaTable[]; taxonomy: AirtableRecord[] }> {
  const [taxonomy, facts, attrs, tables] = await Promise.all([
    at.listAll(T_TAXONOMY), at.listAll(T_FACT_FIELDS), at.listAll(T_ATTRIBUTE_FIELDS), at.metaTables(),
  ]);
  const o = choiceSets(tables);
  return {
    lk: {
      facts: nameMap(facts, "Field Name"), attrs: nameMap(attrs, "Field Name"), taxonomy: nameMap(taxonomy, "Scope"),
      options: { marketplace: new Set(o.pm), photo: new Set(o.photo), c1model: new Set(o.c1model), c2model: new Set(o.c2model) },
    },
    tables,
    taxonomy,
  };
}

async function getPromptRow(at: Airtable, id: string): Promise<AirtableRecord> {
  try {
    return await at.get(T_PROMPTS, id);
  } catch (e) {
    if (e instanceof AirtableError && (e.status === 404 || /NOT_FOUND/.test(e.body))) {
      throw new HttpError(404, "Airtable 里找不到这一行（可能已经被删掉了）。", "RECORD_GONE");
    }
    throw e;
  }
}

// An Airtable write that failed: say which field is locked, or that an option is missing
function writeError(e: unknown): Error {
  if (!(e instanceof AirtableError)) return e as Error;
  const field = blockedField(e.message);
  if (field) {
    return new HttpError(422, `Airtable 不让这个 token 写「${field}」（字段权限）：到 Airtable 里把这个字段的编辑权限放开，或换一个有权限的 token。`, "FIELD_NOT_WRITABLE", { field });
  }
  if (/INVALID_MULTIPLE_CHOICE_OPTIONS|select option/i.test(e.message)) {
    return new HttpError(409, `Airtable 里没有这个选项，而且这个 token 没有新建选项的权限：${e.message}`, "OPTION_MISSING");
  }
  if (e.status === 404) return new HttpError(404, "Airtable 里找不到这一行（可能已经被删掉了）。", "RECORD_GONE");
  return new HttpError(502, e.message);
}

// -------------------------------------------------------------
// Actions
// -------------------------------------------------------------
async function actionLoad(d: Deps, admin: Admin) {
  const sb = await usesSupabase(d);
  const [docs, airtable] = await Promise.all([loadDocs(d), sb ? sbPayload(restFor(d), await giOptions(d)) : airtablePayload(airtableFor(d))]);
  return {
    me: { userId: admin.user_id, displayName: admin.display_name, email: admin.email, role: admin.role },
    docs,
    airtable,
    marketplaces: PROMPT_MARKETPLACES,   // the six marketplaces
    capabilities: { createOptions: !!d.env("AIRTABLE_SCHEMA_TOKEN") },
    source: sb ? "supabase" : "airtable",
  };
}

async function actionSave(d: Deps, admin: Admin, p: any) {
  if (!Array.isArray(p.docs) || p.docs.length === 0 || p.docs.length > 100) throw new HttpError(400, "docs 要是 1–100 个文档");
  const docs = p.docs.map((x: any) => {
    if (!isDocKind(x?.kind) || typeof x.key !== "string" || !DOC_KEY_RE.test(x.key)) throw new HttpError(400, "文档的 kind / key 不对");
    if (!x.body || typeof x.body !== "object" || Array.isArray(x.body)) throw new HttpError(400, "文档的 body 要是一个对象");
    const baseRev = Number(x.baseRev ?? 0);
    if (!Number.isInteger(baseRev) || baseRev < 0) throw new HttpError(400, "baseRev 不对");
    if (JSON.stringify(x.body).length > 800_000) throw new HttpError(413, `文档「${x.key}」太大了（超过 800 KB）`);
    return { kind: x.kind, key: x.key, baseRev, body: x.body };
  });
  return await rpc(d, "assistant_save_docs", { p_docs: docs, p_user: admin.user_id });
}

async function actionDeleteDoc(d: Deps, p: any) {
  if (!isDocKind(p?.kind) || typeof p.key !== "string" || !DOC_KEY_RE.test(p.key)) throw new HttpError(400, "kind / key 不对");
  return await rpc(d, "assistant_delete_doc", { p_kind: p.kind, p_key: p.key, p_base_rev: Number(p.baseRev ?? 0) });
}

async function actionPush(d: Deps, p: any, admin: Admin) {
  if (!p?.fields || typeof p.fields !== "object") throw new HttpError(400, "fields 缺失");
  const mpIn = String((p.fields as Record<string, unknown>)["Marketplace"] ?? "").trim();
  if (!PROMPT_MARKETPLACES.includes(mpIn)) {
    throw new HttpError(422, `Marketplace 只能是这六个之一：${PROMPT_MARKETPLACES.join("、")}（「${mpIn}」不行，已经没有测试 marketplace 了）。`, "INVALID");
  }
  const recordId = p.recordId == null ? null : recordIdOf(p.recordId);
  if (await usesSupabase(d)) {
    try {
      const r = await sbPush(restFor(d), recordId, p.fields, admin.display_name || admin.user_id);
      // the row is saved; the only Airtable thing left is the option a batch needs in Generation Items
      const gi = await giOptions(d);
      const g = gi ? await ensureGiOption(d, String(r.record.fields["Marketplace"] ?? ""), Array.isArray(p.createOptions) ? p.createOptions : [], gi)
        : { optionsCreated: [], missing: [], warnings: [] };
      return { record: compactRecord(r.record), optionsCreated: g.optionsCreated, missingOptions: g.missing, warnings: g.warnings };
    } catch (e) {
      if (e instanceof SbError) throw new HttpError(e.status, e.message, e.code, e.extra);
      throw e;
    }
  }
  const at = airtableFor(d);
  const { lk, tables } = await loadLookups(at);
  const w = buildPromptWrite(p.fields, lk);
  if (w.errors.length) throw new HttpError(422, w.errors[0], "INVALID", { details: w.errors });

  const schemaToken = d.env("AIRTABLE_SCHEMA_TOKEN") ?? null;
  const optionsCreated: { table: string; value: string }[] = [];
  const warnings: string[] = [];
  let writer = at;
  let typecast = false;
  if (w.newMarketplace) {
    if (!schemaToken) {
      throw new HttpError(
        409,
        `Airtable 的 Prompt Manager 里还没有 Marketplace 选项「${w.newMarketplace}」。Airtable 的 API 不能给下拉字段加选项（现在的 token 没有这个权限）：请先在 Airtable 里手动加一次，或让管理员配置 AIRTABLE_SCHEMA_TOKEN。`,
        "OPTION_MISSING",
        { missing: [{ table: "Prompt Manager", value: w.newMarketplace }] },
      );
    }
    writer = at.withToken(schemaToken);
    typecast = true;                 // lets Airtable create the option while writing this row
    optionsCreated.push({ table: "Prompt Manager", value: w.newMarketplace });
  }

  let rec: AirtableRecord;
  try {
    rec = recordId ? await writer.patch(T_PROMPTS, recordId, w.fields, typecast) : await writer.create(T_PROMPTS, w.fields, typecast);
  } catch (e) {
    throw writeError(e);
  }

  // Generation Items also needs the option before a batch can start for this marketplace (listing-api checks).
  // (Batches is not checked: its Marketplace column is plain text.)
  const g = await ensureGiOption(d, String(w.fields["Marketplace"]), Array.isArray(p.createOptions) ? p.createOptions : [], choiceSets(tables).gi);
  optionsCreated.push(...g.optionsCreated);
  warnings.push(...g.warnings);
  const missing = g.missing;
  return { record: compactRecord(rec), optionsCreated, missingOptions: missing, warnings };
}

// sync-prompts publishes EVERY row of a marketplace that has Publish ticked, so
// a row someone else ticked (and has not published yet) would go out too.
async function otherTicked(at: Airtable, rec: AirtableRecord) {
  const mp = String(rec.fields["Marketplace"] ?? "");
  const all = await at.listAll(T_PROMPTS);
  return all.filter((r) => r.id !== rec.id && r.fields["Publish"] === true && String(r.fields["Marketplace"] ?? "") === mp);
}

async function runSync(d: Deps, admin: Admin, marketplace: string, source: "airtable" | "supabase" = "airtable") {
  const { url, key } = sbEnv(d);
  const resp = await d.fetch(`${url}/functions/v1/sync-prompts`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ marketplace, ...(source === "supabase" ? { source } : {}), published_by_user_id: admin.user_id, published_by_name: admin.display_name }),
  });
  const text = await resp.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 500) }; }
  return { ok: resp.ok, status: resp.status, data };
}

// Publishing a row kept in Supabase: tick it, run sync-prompts on this marketplace with the Supabase source, read the result back.
async function publishFromSupabase(d: Deps, admin: Admin, id: string, retire: boolean) {
  const rest = restFor(d);
  const rec = await sbGetRow(rest, id);
  if (!rec) throw new HttpError(404, "找不到这一行（可能已经被删掉了）。", "RECORD_GONE");
  const mp = String(rec.fields["Marketplace"] ?? "");
  if (!mp) throw new HttpError(422, "这一行没有 Marketplace，没法发布。");
  const others = await sbOtherTicked(rest, rec);
  if (others.length) {
    throw new HttpError(
      409,
      `同一个 marketplace（${mp}）里还有别的行勾着发布（${others.map((r) => r.name || r.id).join("、")}），同步会把它们一起发布。先让那一行的人处理。`,
      "OTHERS_PENDING", { rows: others },
    );
  }
  await sbTick(rest, id, retire);
  const sync = await runSync(d, admin, mp, "supabase");
  const after = (await sbGetRow(rest, id)) ?? rec;
  const info = String(after.fields["Last Publish Result"] ?? "");
  const status = String(after.fields["Live Status"] ?? "");
  const ok = sync.ok && (retire ? info.startsWith("Retired.") : info.startsWith("Published"));
  return { ok, status, summary: String(after.fields["Live Info"] ?? ""), liveInfoHead: info.slice(0, 1500), record: compactRecord(after), sync: { status: sync.status } };
}

async function actionPublish(d: Deps, admin: Admin, p: any, retire: boolean) {
  const id = recordIdOf(p?.recordId);
  if (await usesSupabase(d)) return await publishFromSupabase(d, admin, id, retire);
  const at = airtableFor(d);
  const rec = await getPromptRow(at, id);
  const mp = String(rec.fields["Marketplace"] ?? "");
  if (!mp) throw new HttpError(422, "这一行没有 Marketplace，没法发布。");
  const others = await otherTicked(at, rec);
  if (others.length) {
    throw new HttpError(
      409,
      `同一个 marketplace（${mp}）里还有别的行勾着 Publish（${others.map((r) => String(r.fields["Prompt Name"] ?? r.id)).join("、")}），sync-prompts 会把它们一起发布。先让那一行的人处理，或在 Airtable 里取消勾选。`,
      "OTHERS_PENDING",
      { rows: others.map((r) => ({ id: r.id, name: String(r.fields["Prompt Name"] ?? "") })) },
    );
  }

  const patch: Record<string, unknown> = { Publish: true };
  if (retire) {
    const tax = await at.listAll(T_TAXONOMY);
    const removeRow = tax.find((r) => String(r.fields["Scope"] ?? "").trim() === RETIRE_MARKER);
    if (!removeRow) throw new HttpError(500, `Taxonomy Fields 里找不到「${RETIRE_MARKER}」这一行。`);
    patch["Scope"] = [removeRow.id];
  }
  try { await at.patch(T_PROMPTS, id, patch); } catch (e) { throw writeError(e); }

  const sync = await runSync(d, admin, mp);
  const after = await at.get(T_PROMPTS, id);
  const info = String(after.fields["Live Info"] ?? "");
  const status = String(after.fields["Live Status"] ?? "");
  const ok = sync.ok && (retire ? info.startsWith("Retired.") : status === "Active" && !info.startsWith("Publish failed"));
  return { ok, status, summary: summarizeLive(info), liveInfoHead: info.slice(0, 1500), record: compactRecord(after), sync: { status: sync.status } };
}

// What is live in Supabase for one Prompt Manager row. prompt_active_scopes()
// (sql/46) is the authority - not the "Live Info" text in Airtable.
async function activeVersions(d: Deps, rec: AirtableRecord) {
  const code = String(rec.fields["Prompt Code"] ?? "").trim();
  if (!code) return { code, active: [] as any[] };
  const rows = (await rpc(d, "prompt_active_scopes", {})) as { prompt_code: string; marketplace_code: string; version: number; scope: string }[];
  return { code, active: (rows ?? []).filter((r) => bareCode(r.prompt_code) === code) };
}

async function rowFor(d: Deps, id: string): Promise<AirtableRecord> {
  if (await usesSupabase(d)) {
    const rec = await sbGetRow(restFor(d), id);
    if (!rec) throw new HttpError(404, "找不到这一行（可能已经被删掉了）。", "RECORD_GONE");
    return rec;
  }
  return await getPromptRow(airtableFor(d), id);
}

async function actionDeleteCheck(d: Deps, p: any) {
  const rec = await rowFor(d, recordIdOf(p?.recordId));
  const { code, active } = await activeVersions(d, rec);
  return { record: compactRecord(rec), code, active };
}

async function actionDeletePrompt(d: Deps, p: any) {
  const id = recordIdOf(p?.recordId);
  const rec = await rowFor(d, id);
  // the caller has to name the row it means to delete (the page makes the person type it)
  if (typeof p.confirmName !== "string" || p.confirmName !== String(rec.fields["Prompt Name"] ?? "")) {
    throw new HttpError(400, "确认用的名字和这一行的 Prompt Name 对不上。", "CONFIRM_MISMATCH");
  }
  const { code, active } = await activeVersions(d, rec);
  if (active.length) {
    throw new HttpError(
      409,
      `「${p.confirmName}」在 Supabase 里还有线上版本（${active.map((a: any) => `${a.prompt_code} v${a.version}`).join("、")}）。直接删行会留下一个没人管、还占着 Scope 的版本。先停用（retire）。`,
      "STILL_LIVE",
      { active },
    );
  }
  if (await usesSupabase(d)) await sbDelete(restFor(d), id); else await airtableFor(d).remove(T_PROMPTS, id);
  let doc: unknown = null;
  if (isDocKind(p.docKind) && typeof p.docKey === "string" && p.docKey) {
    doc = await rpc(d, "assistant_delete_doc", { p_kind: p.docKind, p_key: p.docKey, p_base_rev: Number(p.docBaseRev ?? 0) });
  }
  return { deleted: true, code, doc };
}

// -------------------------------------------------------------
const READ_ACTIONS = new Set(["load", "docs", "airtable", "record"]);

export async function handle(req: Request, d: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (req.method !== "POST") throw new HttpError(405, "POST only");
    const admin = await requireCaller(req, d);
    let p: any = {};
    try { p = await req.json(); } catch { throw new HttpError(400, "请求体不是 JSON"); }
    // editors can look, not touch
    if (!READ_ACTIONS.has(String(p?.action)) && admin.role !== "admin") {
      throw new HttpError(403, "只有 admin 账号可以修改 Prompt Assistant 里的内容（你的账号只能查看）。", "NOT_ADMIN");
    }
    switch (p?.action) {
      case "load": return json(await actionLoad(d, admin));
      case "docs": return json({ docs: await loadDocs(d) });
      case "airtable": return json({ airtable: (await usesSupabase(d)) ? await sbPayload(restFor(d), await giOptions(d)) : await airtablePayload(airtableFor(d)) });
      case "record": return json({ record: compactRecord(await rowFor(d, recordIdOf(p.recordId))) });
      case "save": return json(await actionSave(d, admin, p));
      case "delete_doc": return json(await actionDeleteDoc(d, p));
      case "push": return json(await actionPush(d, p, admin));
      case "publish": return json(await actionPublish(d, admin, p, false));
      case "retire": return json(await actionPublish(d, admin, p, true));
      case "delete_check": return json(await actionDeleteCheck(d, p));
      case "delete_prompt": return json(await actionDeletePrompt(d, p));
      default: throw new HttpError(400, `不认识的 action：${String(p?.action)}`);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code, ...e.extra }, e.status);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
}
