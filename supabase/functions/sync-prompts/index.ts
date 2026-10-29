// =============================================================
// sync-prompts  ·  Airtable Prompt Manager → Supabase prompt_versions
//
// 契约：Airtable 是编辑界面，Supabase 是版本真相。
//
// ★ 字段分成泾渭分明的两组，这是本文件最重要的约束：
//
//   【你编辑】INPUT_FIELDS —— 本程序永远不写
//     Call 1 System Prompt / Call 1 Optimization Preferences /
//     Call 1 User Template / Call 1 Fact for AI / Call 1 Attributes for AI /
//     Call 1 Required Any Of / Call 1 Output Schema / Call 1 Photo /
//     Call 1 Model / Marketplace / Scope / Prompt Code /
//     Call 2 System Prompt / Call 2 User Template / Call 2 Output Schema /
//     Call 2 Validation Rules / Call 2 Model
//
//   "Call 1 Fact for AI" / "Call 1 Attributes for AI" / "Call 1 Required Any
//   Of" are linked records into the Fact Fields / Attribute Fields reference
//   tables now, not free text - pick from what's there instead of typing a
//   name that may or may not match a real column. Blank Required Any Of
//   defaults to whatever Fact for AI has (see prompt_publish, sql/46); blank
//   User Template defaults to one paragraph per fact, same place.
//
//   ★ One row is one PAIR of LLM calls (sql/54), not one prompt:
//     Call 1 (SELECT, content planning) is the "Call 1 *" fields (renamed
//     2026-09-09 from the pre-existing System Prompt/Optimization
//     Preferences/User Template/Fact for AI/Attributes for AI/Required Any
//     Of/Output Schema, to make the pairing explicit in the UI). Call 2
//     (WRITE, copywriting) is the "Call 2 *" fields - it has no fact/attribute whitelist of its own, because it's
//     driven by the Content Plan Call 1 produces, not by raw Product Truth
//     (see {content_plan} in docs/SCHEMA.md). One Publish tick calls
//     prompt_publish_pair(), which publishes both halves in one Postgres
//     function - either both go live together or (on any failure) neither
//     does, so it's structurally impossible to end up with a SELECT prompt
//     live for a scope whose paired WRITE prompt hasn't caught up, or vice
//     versa. The two underlying prompt_versions rows get derived codes
//     (`<code>-select` / `<code>-write`, sql/54) that never surface here -
//     that split is exactly the kind of internal wiring meant to stay
//     invisible to whoever is editing this table.
//
//   ★ "Call 2 Validation Rules" (sql/55) is Call 2 / WRITE only - deterministic
//     content rules (word-count ranges etc.) checked against the parsed
//     WRITE output after the call, separate from Output Schema (which only
//     checks the JSON is shaped right). Passed through as JSON, unparsed
//     validation here - same parseJsonOr() used for both Output Schema
//     fields, defaulting to {} (no validation) on blank or invalid JSON.
//
//   【系统写入】OUTPUT_FIELDS —— 只读镜像，反映 Supabase 当前状态
//     Live Version / Live Status / Live Info / Last Synced
//
//   为什么必须分开：早先的版本在每次轮询回显时把编辑区一起覆盖，
//   结果是你改了内容但还没勾 Publish，下一轮轮询就把改动冲掉。
//   现在回显只碰 OUTPUT_FIELDS，编辑区的内容只由你自己决定。
//
// 只有一个动作：Publish。回滚不在 Airtable 做——
// 历史版本都在 Supabase，真要回退用 prompt_rollback() 函数。
//
// 触发方式：定时轮询（Airtable 原生 Automation 不支持任意出站 HTTP）。
// 环境变量：AIRTABLE_API_KEY / AIRTABLE_BASE_ID（SB_* 由平台注入）
// =============================================================

import { MARKETPLACE_CODE, resolveMarketplaceCode } from "../_shared/marketplaces.ts";

const AIRTABLE_API_KEY = Deno.env.get("AIRTABLE_API_KEY")!;
const AIRTABLE_BASE_ID = Deno.env.get("AIRTABLE_BASE_ID")!;
const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_KEY =
  Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

// Table IDs, not names: names get a " (view only)" suffix appended by
// whoever manages the base from time to time (already happened once to all
// three reference tables below), and the Airtable REST API takes a table
// name as a literal string match — a renamed table 404s as
// INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND, indistinguishable from an actual
// permission problem. IDs don't change on rename.
const T_PROMPTS = "tbl4mFSMBApAyUI5x";          // Prompt Manager
const T_TAXONOMY = "tblGVQDlNrOY72evt";         // Taxonomy Fields
const T_FACT_FIELDS = "tblDgRj7l4FfFh31G";      // Fact Fields
const T_ATTRIBUTE_FIELDS = "tblA5TS4WcnDQZsi1"; // Attribute Fields

// Linking this Taxonomy row as Scope and ticking Publish retires the prompt
// instead of publishing a new version - see sql/47_prompt_retire.sql.
const RETIRE_MARKER = "REMOVE — retire this prompt (no new version)";

// Per-model completion-token budget — shared between a reasoning model's
// hidden thinking tokens and its visible output (docs/SCHEMA.md's Known
// Drift entry has the full story: gpt-5.5 spent its entire 2000-token
// budget on reasoning and wrote zero visible characters). gpt-5.4-mini's
// reasoning use is near-zero, so it doesn't need as much headroom as a
// higher-reasoning model; anything not listed here defaults to the larger
// budget rather than risking a repeat of that failure.
const DEFAULT_MAX_COMPLETION_TOKENS = 8000;
const MAX_COMPLETION_TOKENS_BY_MODEL: Record<string, number> = {
  "gpt-5.4-mini": 5000,
  "gpt-6-sol": 10000,
  "gpt-6.1-sol": 10000,
  "gpt-6-luna": 10000,
};

// "Call 1 Photo" (Airtable) -> callLLMWithRetries()'s imageAttempts
// (listing-api) - how many of the SELECT stage's (up to 2) attempts still
// carry the product photo before it's dropped. Stored in Call 1's own
// model_config (not shared with Call 2, which never receives a photo at
// all) so listing-api can read it back per prompt. Blank/unrecognized
// defaults to 1 (first attempt only) - today's behavior before this field
// existed, so existing rows that haven't set it don't change behavior.
const CALL1_PHOTO_ATTEMPTS: Record<string, number> = {
  "Always attach": 2,
  "First attempt only": 1,
  "Never attach": 0,
};
const DEFAULT_CALL1_PHOTO_ATTEMPTS = 1;

// -------------------------------------------------------------
async function atFetch(path: string, init: RequestInit = {}) {
  const resp = await fetch(`https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${AIRTABLE_API_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  if (resp.status === 429) {
    await new Promise((r) => setTimeout(r, 1500));
    return atFetch(path, init);
  }
  if (!resp.ok) throw new Error(`Airtable ${init.method ?? "GET"} ${path}: ${await resp.text()}`);
  return resp.json();
}

// 只允许写这三个字段 + Publish 复选框的复位。
// 白名单式实现——就算将来有人往 patch 里塞别的键也写不进去。
// "Version Live" 曾经也在这里，2026-09-01 这个字段被删掉了（版本号已经在
// Live Info 的文字里出现，不缺这个字段）；如果又想加回一个专门放版本号
// 的字段，在这里加回来就行，不用改别的地方。
const WRITABLE = new Set(["Live Status", "Live Info", "Synced At", "Publish"]);

// Some fields in this base reject every API write with INVALID_PERMISSIONS
// even though their type and config match fields that work — four of the
// five WRITABLE fields, as of 2026-09-01, and there is nothing in the schema
// that distinguishes them (this is an Airtable-side field permission, not
// something this code controls - see docs/SCHEMA.md or ask the base owner
// to check each field's "who can edit" setting). Rather than discovering
// each one by having a sync fail, drop the offending field and retry with
// the rest: a status that is missing several columns is still far better
// than a sync that silently writes nothing at all.
//
// The retry budget must exceed WRITABLE.size: each blocked field costs one
// attempt to discover and strip, and the (now-clean) set still needs one
// more attempt to actually be sent. A fixed budget smaller than that always
// undercounts once enough fields break - which is exactly what happened
// here: four blocked fields left no attempt free to send the one that
// wasn't (Publish), so nothing was written at all, including on that field.
async function atPatch(id: string, fields: Record<string, unknown>) {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (WRITABLE.has(k)) safe[k] = v;
  }

  const maxAttempts = WRITABLE.size + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await atFetch(`${encodeURIComponent(T_PROMPTS)}/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ fields: safe, typecast: true }),
      });
    } catch (err) {
      // Two distinct Airtable errors name a field this way: permission-
      // denied ("...write cell values in field X (fldXXX)") and the field
      // no longer existing at all ("Unknown field name: \"X\"") - the
      // second one is exactly what happens right after a field gets
      // renamed or deleted in the base, which the WRITABLE list here
      // cannot know about until it happens. Both are handled the same way:
      // drop that field, keep the rest.
      const msg = err instanceof Error ? err.message : String(err);
      const blocked = msg.match(/write cell values in field ([^(]+)\(/)
        ?? msg.match(/Unknown field name: "([^"]+)"/);
      if (!blocked) throw err;
      const name = blocked[1].trim();
      if (!(name in safe)) throw err;
      console.warn(`[airtable] field "${name}" is not writable, skipping it`);
      delete safe[name];
      if (Object.keys(safe).length === 0) return null;
    }
  }
  return null;
}

// Rows that are only being refreshed (no Publish ticked) used to be written on every run, changed
// or not: ~40 Airtable calls per sync, against a free plan of 1,000 calls a month. A refresh is
// now skipped when the row already shows exactly what would be written. Airtable may hand back
// line endings or edge whitespace differently from what was sent, so both sides are normalised.
function sameLive(current: Record<string, unknown>, next: Record<string, unknown>): boolean {
  const norm = (v: unknown) => String(v ?? "").replace(/\r\n/g, "\n").trim();
  return Object.entries(next).every(([k, v]) => norm(current[k]) === norm(v));
}

async function rpc(fn: string, args: Record<string, unknown>) {
  const resp = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: {
      apikey: SB_KEY,
      Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  const text = await resp.text();
  if (!resp.ok) {
    // Postgres 的 raise exception 消息是给人看的（例如卡槽不在白名单里），
    // 原样带到 Live Info，用户能直接看懂哪写错了
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch { /* 保持原文 */ }
    throw new Error(msg);
  }
  return text ? JSON.parse(text) : null;
}

// "Call 1 Fact for AI" / "Call 1 Attributes for AI" / "Call 1 Required Any
// Of" are linked-record fields now (pick from a fixed reference table instead of typing a field
// name and hoping it matches something real) - Airtable's REST API returns
// a linked field's value as just an array of record IDs, not names, so
// those need resolving against the reference table's own rows. Fetched
// once per run rather than once per prompt row: a handful of API calls
// instead of one per (row × linked record).
async function loadFieldNames(table: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  let offset: string | undefined;
  do {
    const page = await atFetch(`${encodeURIComponent(table)}${offset ? `?offset=${offset}` : ""}`);
    for (const r of page.records ?? []) {
      const name = String(r.fields?.["Field Name"] ?? "").trim();
      if (name) map.set(r.id, name);
    }
    offset = page.offset;
  } while (offset);
  return map;
}

const resolveLinks = (ids: unknown, names: Map<string, string>): string[] =>
  ((ids as string[]) ?? []).map((id) => names.get(id)).filter((x): x is string => Boolean(x));

function parseJsonOr(value: unknown, fallback: unknown) {
  const s = String(value ?? "").trim();
  if (!s) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

// Supabase 当前状态 → 只读镜像字段
//
// Live Info 放的是【最终发给 AI 的完整内容】，不是摘要。
// assembled_preview 由 SQL 侧生成，和 wf2_next_items 真正发出的
// system message 走同一个 assemble_system_message()——
// 只有一份拼装实现，预览才不会说谎。
// 卡槽保持 {slot_name} 未填充：每个型号填进去的值不同，
// 卡槽名本身才是这一版 prompt 的稳定内容。
//
// Deliberately doesn't touch "Synced At" - that field means "last time a
// publish from this row actually succeeded", not "last time this function
// looked at this row". A passive refresh (no Publish ticked) calls this too,
// and would otherwise move Synced At on every sync run whether or not
// anything happened, making it useless for telling "did my last Publish
// actually land" apart from "someone clicked Sync". Only the publish-success
// call site below sets it.
function liveFieldsPair(
  pair: { call1: PromptCurrent | null; call2: PromptCurrent | null },
  extraNote?: string,
): Record<string, unknown> {
  const { call1: c1, call2: c2 } = pair;
  const header = [
    extraNote,
    c1
      ? `Call 1 · SELECT: v${c1.version} · model: ${c1.model_config?.model ?? "?"} · Applies to: ${c1.scope ?? "nothing"} · ${c1.rules_using} mapping rule(s)`
      : "Call 1 · SELECT: not published yet",
    c2
      ? `Call 2 · WRITE: v${c2.version} · model: ${c2.model_config?.model ?? "?"} · Applies to: ${c2.scope ?? "nothing"}`
      : "Call 2 · WRITE: not published yet",
  ].filter(Boolean).join("\n");

  const body = [
    "========== CALL 1 · SELECT (content planning) ==========",
    c1?.assembled_preview ?? "(not published)",
    "",
    "========== CALL 2 · WRITE (copywriting) ==========",
    c2?.assembled_preview ?? "(not published)",
  ].join("\n");

  return {
    "Live Status": (c1 || c2) ? "Active" : "Not Published",
    "Live Info": `${header}\n\n${body}`.slice(0, 90_000),
  };
}

async function currentPair(promptCode: string): Promise<{ call1: PromptCurrent | null; call2: PromptCurrent | null }> {
  const pair = await rpc("prompt_current_pair", { p_prompt_code: promptCode });
  return { call1: pair?.call1 ?? null, call2: pair?.call2 ?? null };
}

// -------------------------------------------------------------
// {"source": "supabase"}: publish from the prompt_rows table (sql/121) instead of Airtable.
//
// Same publish call (prompt_publish_pair / prompt_retire_pair) with the same arguments the Airtable path builds;
// the row just comes from Supabase, so no Airtable request is made. A row is published when its `publish` flag is
// set (the flag is cleared afterwards, the result is kept in last_publish_result). Optional body fields:
//   marketplace  only that marketplace's rows (as in the Airtable path)
//   dry_run      publish nothing: return the arguments each row WOULD be published with
// -------------------------------------------------------------
async function sbRest(path: string, init: RequestInit = {}) {
  const resp = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

type PromptRow = Record<string, any>;

function publishArgs(row: PromptRow, mpCode: string, scopes: { category: string | null; item_type: string | null }[], by: string | null) {
  const buildModelConfig = (modelName: string) => ({
    provider: "openai",
    model: modelName,
    max_completion_tokens: MAX_COMPLETION_TOKENS_BY_MODEL[modelName] ?? DEFAULT_MAX_COMPLETION_TOKENS,
    response_format: "json_schema",
    schema_name: "listing_content",
    image_attempts: CALL1_PHOTO_ATTEMPTS[String(row.call1_photo ?? "")] ?? DEFAULT_CALL1_PHOTO_ATTEMPTS,
  });
  const call2Model = String(row.call2_model ?? "").trim();
  return {
    p_prompt_code: String(row.prompt_code),
    p_marketplace_code: mpCode,
    p_scopes: scopes,
    p_call1_system_prompt: String(row.call1_system_prompt ?? ""),
    p_call1_optimization_preferences: String(row.call1_optimization_preferences ?? ""),
    p_call1_user_template: String(row.call1_user_template ?? ""),
    p_call1_fact_whitelist: row.call1_fact_for_ai ?? [],
    p_call1_attribute_whitelist: row.call1_attributes_for_ai ?? [],
    p_call1_required_any_of: row.call1_required_any_of ?? [],
    p_call1_output_schema: parseJsonOr(row.call1_output_schema, {}),
    p_call2_system_prompt: String(row.call2_system_prompt ?? ""),
    p_call2_user_template: String(row.call2_user_template ?? ""),
    p_call2_output_schema: parseJsonOr(row.call2_output_schema, {}),
    p_model_config: buildModelConfig(String(row.call1_model || "gpt-5.4-mini")),
    p_call2_model_config: call2Model ? buildModelConfig(call2Model) : null,
    p_notes: "Published from Supabase",
    p_call2_validation_config: parseJsonOr(row.call2_validation_rules, {}),
    p_created_by: by,
  };
}

async function promptSource(): Promise<"airtable" | "supabase"> {
  try {
    const rows = await sbRest("prompt_settings?key=eq.prompt_source&select=value") as { value: string }[];
    return rows?.[0]?.value === "supabase" ? "supabase" : "airtable";
  } catch { return "airtable"; }
}

async function syncFromSupabase(payload: Record<string, unknown>): Promise<Response> {
  const onlyMarketplace = typeof payload.marketplace === "string" && payload.marketplace ? payload.marketplace : null;
  const dryRun = payload.dry_run === true;
  const by = typeof payload.published_by_user_id === "string" && payload.published_by_user_id ? payload.published_by_user_id : null;
  const byName = typeof payload.published_by_name === "string" && payload.published_by_name.trim() ? payload.published_by_name.trim() : null;

  const rows = await sbRest("prompt_rows?select=*&order=prompt_code") as PromptRow[];
  const tax = new Map((await sbRest("prompt_ref_taxonomy?select=*") as PromptRow[]).map((t) => [String(t.scope), t]));
  const seenCodes = new Set<string>(rows.map((r) => String(r.prompt_code)));
  const report: Record<string, unknown>[] = [];

  const record = (code: string, fields: Record<string, unknown>) =>
    sbRest(`prompt_rows?prompt_code=eq.${encodeURIComponent(code)}`, { method: "PATCH", body: JSON.stringify(fields) });

  for (const row of rows) {
    const promptCode = String(row.prompt_code);
    const marketplace = String(row.marketplace || "Wayfair");
    if (onlyMarketplace && marketplace !== onlyMarketplace) continue;
    if (!dryRun && row.publish !== true) continue;
    try {
      const mpCode = resolveMarketplaceCode(marketplace);
      if (!dryRun && !(marketplace in MARKETPLACE_CODE)) {
        await rpc("wf0_ensure_marketplace", { p_marketplace_code: mpCode, p_marketplace_name: marketplace });
      }
      const scopes: { category: string | null; item_type: string | null }[] = [];
      let retire = false;
      for (const name of row.scopes ?? []) {
        if (name === RETIRE_MARKER) { retire = true; break; }
        const t = tax.get(name);
        if (!t) throw new Error(`Unknown scope "${name}" (not in prompt_ref_taxonomy)`);
        scopes.push(String(t.level ?? "").trim() === "All"
          ? { category: null, item_type: null }
          : { category: t.category || null, item_type: t.item_type || null });
      }
      if (retire) {
        if (dryRun) { report.push({ promptCode, action: "retire" }); continue; }
        const ret = await rpc("prompt_retire_pair", { p_prompt_code: promptCode });
        await record(promptCode, { publish: false, last_published_at: new Date().toISOString(),
          last_publish_result: `Retired. Call 1: ${ret.call1?.error ?? `v${ret.call1?.version}`} · Call 2: ${ret.call2?.error ?? `v${ret.call2?.version}`}` });
        report.push({ promptCode, action: "retire" });
        continue;
      }
      const args = publishArgs(row, mpCode, scopes, by);
      if (dryRun) { report.push({ promptCode, action: "dry_run", args }); continue; }
      const res = await rpc("prompt_publish_pair", args);
      const summary = res.single_call
        ? `Published · single call v${res.call2?.version} · ${res.call2?.scope_count ?? 0} scope(s)`
        : `Published · Call 1 v${res.call1?.version} / Call 2 v${res.call2?.version} · ${res.call1?.scope_count ?? 0} scope(s)`;
      await record(promptCode, { publish: false, last_published_at: new Date().toISOString(),
        last_publish_result: summary + (byName ? ` · by ${byName}` : "") });
      report.push({ promptCode, action: "publish", call1_version: res.call1?.version, call2_version: res.call2?.version, single_call: !!res.single_call });
    } catch (err) {
      const message = String(err instanceof Error ? err.message : err);
      if (!dryRun) await record(promptCode, { publish: false, last_publish_result: `Publish failed. The live version is unchanged. ${message}`.slice(0, 5000) }).catch(() => {});
      report.push({ promptCode, action: "error", error: message });
    }
  }

  const activeMpCode = onlyMarketplace ? resolveMarketplaceCode(onlyMarketplace) : null;
  const active = await rpc("prompt_active_scopes", { p_marketplace_code: activeMpCode }) as
    { prompt_code: string; marketplace_code: string; version: number; scope: string }[];
  const orphans = (active ?? [])
    .filter((a) => !seenCodes.has(a.prompt_code.replace(/-(select|write)$/, "")))
    .map((a) => ({ prompt_code: a.prompt_code, marketplace_code: a.marketplace_code, version: a.version, scope: a.scope }));
  return new Response(JSON.stringify({ source: "supabase", dry_run: dryRun, prompts: report, orphans }, null, 2), {
    headers: { "content-type": "application/json" },
  });
}

// -------------------------------------------------------------
Deno.serve(async (req) => {
 try {
  // Optional filter: only touch rows for one marketplace (the web form's
  // Generate tab passes whichever one is selected there, so "Sync now" next
  // to Generate only syncs what that button run is actually about). No body,
  // or an unrecognised value, falls back to every row - the original
  // behaviour, still used when this is called with nothing.
  let payload: Record<string, unknown> = {};
  try { payload = await req.json(); } catch { /* no body */ }
  // Where the prompt rows live (prompt_settings, sql/122) unless the caller says: every caller (Generate tab, Prompt Assistant,
  // curl) follows the switch. Trouble reading it means Airtable, as before.
  const source = payload.source === "airtable" || payload.source === "supabase" ? payload.source : await promptSource();
  if (source === "supabase") return await syncFromSupabase(payload);
  const onlyMarketplace = typeof payload.marketplace === "string" && payload.marketplace
    ? payload.marketplace
    : null;
  // Who clicked Sync Prompts — resolved server-side by listing-api from
  // their own auth token before it ever reaches here (this function runs
  // under the service role key, with no identity of its own). Both null
  // for a call with no caller attached (e.g. hit directly with curl), which
  // just means this run's publishes go out with created_by NULL and no
  // "by ..." in Live Info, same as before this existed.
  const publishedByUserId = typeof payload.published_by_user_id === "string" && payload.published_by_user_id
    ? payload.published_by_user_id
    : null;
  const publishedByName = typeof payload.published_by_name === "string" && payload.published_by_name.trim()
    ? payload.published_by_name.trim()
    : null;

  const report: Record<string, unknown>[] = [];
  const [list, factFieldNames, attributeFieldNames] = await Promise.all([
    atFetch(encodeURIComponent(T_PROMPTS)),
    loadFieldNames(T_FACT_FIELDS),
    loadFieldNames(T_ATTRIBUTE_FIELDS),
  ]);

  // Every Prompt Code actually seen in the table, across every marketplace -
  // gathered regardless of the onlyMarketplace filter below, since a code
  // seen under any row is not an orphan no matter which marketplace this
  // particular run is scoped to.
  const seenCodes = new Set<string>();

  for (const rec of list.records ?? []) {
    const f = rec.fields as Record<string, unknown>;
    const promptCode = String(f["Prompt Code"] ?? "").trim();
    if (!promptCode) continue;
    seenCodes.add(promptCode);

    const marketplace = String(f["Marketplace"] ?? "Wayfair");
    if (onlyMarketplace && marketplace !== onlyMarketplace) continue;

    try {
      if (f["Publish"] === true) {
        // A name missing from MARKETPLACE_CODE used to fail this row loudly
        // rather than fall back to some other marketplace's code - a silent
        // "?? WFAIR" once made a Walmart prompt publish as if it were
        // Wayfair, and only failed because it happened to collide with
        // Wayfair's own live scope. That safety net still applies to typos
        // of a *known* name; a genuinely new one (the web form's "Other"
        // option, or a test value typed straight into this row's Marketplace
        // cell) is now registered instead of rejected - the Airtable cell
        // itself is already the "does this exist" check, since Airtable
        // required picking or creating that choice to get this far.
        const mpCode = resolveMarketplaceCode(marketplace);
        if (!(marketplace in MARKETPLACE_CODE)) {
          await rpc("wf0_ensure_marketplace", { p_marketplace_code: mpCode, p_marketplace_name: marketplace });
        }

        await atPatch(rec.id, { "Live Status": "Publishing" });

        // Scope is a linked-record field, so Airtable lets you attach as many
        // taxonomy rows as the prompt should cover. Every one of them is sent;
        // an earlier version read scopeIds[0] and dropped the rest silently,
        // which meant a prompt tagged for five categories served one - and not
        // reliably the one you clicked first, since link order is Airtable's.
        //
        // Each row says its own level, so the levels cannot contradict: an
        // Item Type row narrows to that type, a Category row covers the whole
        // category, and the ALL row is the catch-all. Reading Level rather
        // than the blank cells means a stray value typed into the ALL row
        // cannot silently narrow the fallback.
        const scopeIds = (f["Scope"] as string[]) ?? [];
        const scopes: { category: string | null; item_type: string | null }[] = [];
        let retireRequested = false;

        for (const id of scopeIds) {
          const t = await atFetch(`${encodeURIComponent(T_TAXONOMY)}/${id}`);
          // Not a real scope - the designated "take this prompt down" row.
          // Its own Level is left blank rather than added as a fourth choice
          // (the update_field tool this base is managed through can only
          // rename/describe a select field, not touch its choice list), so
          // detection is by the row's own name instead.
          if (String(t.fields["Scope"] ?? "").trim() === RETIRE_MARKER) {
            retireRequested = true;
            break;
          }
          if (String(t.fields["Level"] ?? "").trim() === "All") {
            scopes.push({ category: null, item_type: null });
          } else {
            scopes.push({
              category:  String(t.fields["Category"] ?? "") || null,
              item_type: String(t.fields["Item Type"] ?? "") || null,
            });
          }
        }

        if (retireRequested) {
          const ret = await rpc("prompt_retire_pair", { p_prompt_code: promptCode });
          await atPatch(rec.id, {
            "Live Status": "Not Published",
            "Live Info": `Retired. No version of ${promptCode} (either call) is live now - this prompt applies to nothing until something new is published for it.\n\n` +
              `Call 1 · SELECT: ${ret.call1?.error ?? `retired v${ret.call1?.version} (was scoped to ${ret.call1?.scope})`}\n` +
              `Call 2 · WRITE: ${ret.call2?.error ?? `retired v${ret.call2?.version} (was scoped to ${ret.call2?.scope})`}`,
            "Synced At": new Date().toISOString(),
            "Publish": false,
          });
          report.push({ promptCode, action: "retire" });
          continue;
        }

        // "Call 1 Model" drives Call 1, or the whole prompt when Call 2 is
        // blank (single call). "Call 2 Model" only matters for a two-call
        // pair; blank means "same as Call 1 Model".
        const buildModelConfig = (modelName: string) => ({
          provider: "openai",
          model: modelName,
          max_completion_tokens: MAX_COMPLETION_TOKENS_BY_MODEL[modelName] ?? DEFAULT_MAX_COMPLETION_TOKENS,
          response_format: "json_schema",
          schema_name: "listing_content",
          // Read by listing-api's SELECT-stage call only (Call 2 never gets a
          // photo, so it just ignores this) - see CALL1_PHOTO_ATTEMPTS above.
          image_attempts: CALL1_PHOTO_ATTEMPTS[String(f["Call 1 Photo"] ?? "")] ?? DEFAULT_CALL1_PHOTO_ATTEMPTS,
        });
        const call1Model = String(f["Call 1 Model"] ?? "gpt-5.4-mini");
        const call2Model = String(f["Call 2 Model"] ?? "").trim();
        const modelConfig = buildModelConfig(call1Model);
        const call2ModelConfig = call2Model ? buildModelConfig(call2Model) : null;

        const res = await rpc("prompt_publish_pair", {
          p_prompt_code:      promptCode,
          p_marketplace_code: mpCode,
          p_scopes:           scopes,
          // Call 1 · SELECT — same fields this table always had.
          p_call1_system_prompt:            String(f["Call 1 System Prompt"] ?? ""),
          p_call1_optimization_preferences: String(f["Call 1 Optimization Preferences"] ?? ""),
          p_call1_user_template:            String(f["Call 1 User Template"] ?? ""),
          p_call1_fact_whitelist:      resolveLinks(f["Call 1 Fact for AI"], factFieldNames),
          p_call1_attribute_whitelist: resolveLinks(f["Call 1 Attributes for AI"], attributeFieldNames),
          p_call1_required_any_of:     resolveLinks(f["Call 1 Required Any Of"], factFieldNames),
          p_call1_output_schema:       parseJsonOr(f["Call 1 Output Schema"], {}),
          // Call 2 · WRITE — the three new fields.
          p_call2_system_prompt: String(f["Call 2 System Prompt"] ?? ""),
          p_call2_user_template: String(f["Call 2 User Template"] ?? ""),
          p_call2_output_schema: parseJsonOr(f["Call 2 Output Schema"], {}),
          p_model_config: modelConfig,
          p_call2_model_config: call2ModelConfig,
          p_notes: "Published from Airtable",
          p_call2_validation_config: parseJsonOr(f["Call 2 Validation Rules"], {}),
          p_created_by: publishedByUserId,
        });

        const cur = await currentPair(promptCode);
        // Single-call (Call 2 System Prompt left blank): prompt_publish_pair
        // published only one row, under call2, built from Call 1's fields —
        // that's where its unused_whitelist and scope_count live too.
        const unused = (res.single_call ? res.call2?.unused_whitelist : res.call1?.unused_whitelist) ?? [];
        const summary = res.single_call
          ? `Published and made live · single call (Call 1 fields, no content-planning step) v${res.call2?.version} · ${res.call2?.scope_count ?? 0} scope(s)`
          : `Published and made live · Call 1 v${res.call1?.version} / Call 2 v${res.call2?.version} · ${res.call1?.scope_count ?? 0} scope(s)`;
        await atPatch(rec.id, {
          ...liveFieldsPair(
            cur,
            summary +
            (publishedByName ? ` · by ${publishedByName}` : "") +
            (unused.length
              ? `\nNote: these are whitelisted on Call 1 but never used in its template — ${unused.join(", ")}`
              : ""),
          ),
          // The one place Synced At moves: a publish that actually succeeded.
          "Synced At": new Date().toISOString(),
          "Publish": false,
        });
        report.push({
          promptCode, action: "publish",
          call1_version: res.call1?.version, call2_version: res.call2?.version,
          single_call: !!res.single_call,
        });
        continue;
      }

      // 只回显。绝不触碰编辑区。
      const cur = await currentPair(promptCode);
      if (cur.call1 || cur.call2) {
        const live = liveFieldsPair(cur);
        const unchanged = sameLive(f, live);
        if (!unchanged) await atPatch(rec.id, live);
        report.push({
          promptCode, action: unchanged ? "unchanged" : "refresh",
          call1_version: cur.call1?.version, call2_version: cur.call2?.version,
          single_call: !cur.call1 && !!cur.call2,
        });
      } else {
        const none = {
          "Live Status": "Not Published",
          "Live Info": `No live version of ${promptCode} in Supabase yet. Fill in the fields above, then tick Publish.`,
        };
        if (!sameLive(f, none)) await atPatch(rec.id, none);
      }
    } catch (err) {
      await atPatch(rec.id, {
        "Live Status": "Failed",
        "Live Info": `Publish failed. The live version in Supabase is unchanged.\n\n${
          String(err instanceof Error ? err.message : err)
        }`.slice(0, 5000),
        "Publish": false,
      });
      report.push({ promptCode, action: "error", error: String(err) });
    }
  }

  // Anything ACTIVE in Supabase whose prompt_code no one in Airtable is
  // holding any more - orphaned by a Prompt Code rename or a deleted row,
  // still live, still occupying whatever scope it was last published with,
  // and otherwise invisible until it silently blocks some other prompt's
  // publish. Scoped to onlyMarketplace when the caller passed one, same as
  // everything else in this run, so a per-marketplace sync doesn't report
  // on marketplaces it wasn't asked about.
  const activeMpCode = onlyMarketplace ? resolveMarketplaceCode(onlyMarketplace) : null;
  const active = await rpc("prompt_active_scopes", { p_marketplace_code: activeMpCode }) as
    { prompt_code: string; marketplace_code: string; version: number; scope: string }[];
  // Active prompt_codes are the derived `<code>-select` / `<code>-write`
  // (sql/54) - strip that suffix before checking against seenCodes, which
  // only ever holds the bare Airtable-visible codes.
  const orphans = (active ?? [])
    .filter((a) => !seenCodes.has(a.prompt_code.replace(/-(select|write)$/, "")))
    .map((a) => ({
      prompt_code: a.prompt_code, marketplace_code: a.marketplace_code,
      version: a.version, scope: a.scope,
    }));

  return new Response(JSON.stringify({ prompts: report, orphans }, null, 2), {
    headers: { "content-type": "application/json" },
  });
 } catch (err) {
  // Anything that escapes the per-record handler used to surface as a bare
  // 500 with no body, which says nothing about what actually broke. The
  // most common cause is the handler in the catch block failing on its own
  // Airtable write, so the original error would be lost twice over.
  return new Response(
    JSON.stringify({
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack?.split("\n").slice(0, 6) : undefined,
    }, null, 2),
    { status: 500, headers: { "content-type": "application/json" } },
  );
 }
});

// -------------------------------------------------------------
interface PromptCurrent {
  prompt_version_id: string;
  prompt_code: string;
  version: number;
  marketplace_code: string;
  category_code: string | null;
  system_prompt: string;
  user_template: string;
  input_schema: { fact_whitelist?: string[]; attribute_whitelist?: string[]; required_any_of?: string[] };
  output_schema: unknown;
  model_config: { provider?: string; model?: string };
  validation_config: unknown;
  status: string;
  activated_at: string | null;
  available_versions: number[];
  rules_using: number;
  assembled_preview: string;
  scope: string;
  scopes: { category: string | null; item_type: string | null }[];
}
