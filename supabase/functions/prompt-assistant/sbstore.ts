// =============================================================
// prompt-assistant/sbstore.ts · the Prompt Manager rows kept in Supabase (sql/121, switch in sql/122).
//
// When prompt_settings says 'supabase', the Prompt Assistant reads and writes prompt_rows instead of Airtable's
// Prompt Manager. To leave the page untouched this module answers in the SHAPE Airtable answered in:
//   - a row is { id, fields } with Airtable's field names; linked fields (Scope, Fact for AI...) hold ids, and
//     here an id is simply the NAME (a Scope label, a fact name), so the page resolves them like before;
//   - a row's id is its Airtable record id when it came from Airtable, else "recSb" + its Prompt Code padded
//     (a prompt document in the page keeps pointing at the same id after the switch);
//   - Live Status / Live Summary / Synced At are worked out from what is live (prompt_active_scopes).
// No I/O of its own: the handler passes in a small REST client, so the tests run it against a fake.
// =============================================================
import { PROMPT_MARKETPLACES } from "../_shared/marketplaces.ts";
import { RETIRE_MARKER, bareCode, buildPromptWrite, compactRecord } from "./fields.ts";
import type { AirtableRecord, Lookups } from "./fields.ts";

export interface Rest {
  get(path: string): Promise<any>;
  send(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown, prefer?: string): Promise<any>;
  rpc(fn: string, args: Record<string, unknown>): Promise<any>;
}

// Airtable field name -> prompt_rows column
const TEXT: Record<string, string> = {
  "Call 1 System Prompt": "call1_system_prompt", "Call 1 Optimization Preferences": "call1_optimization_preferences",
  "Call 1 User Template": "call1_user_template", "Call 1 Output Schema": "call1_output_schema",
  "Call 2 System Prompt": "call2_system_prompt", "Call 2 User Template": "call2_user_template",
  "Call 2 Output Schema": "call2_output_schema", "Call 2 Validation Rules": "call2_validation_rules",
  "Call 1 Photo": "call1_photo", "Call 1 Model": "call1_model", "Call 2 Model": "call2_model",
};
const LISTS: Record<string, string> = {
  "Call 1 Fact for AI": "call1_fact_for_ai", "Call 1 Attributes for AI": "call1_attributes_for_ai",
  "Call 1 Required Any Of": "call1_required_any_of", "Scope": "scopes",
};
const PHOTO_CHOICES = ["Always attach", "First attempt only", "Never attach"];
const KNOWN_MODELS = ["gpt-6.1-terra", "gpt-6-luna"];

export const SB_PREFIX = "recSb";
export const recordIdOfRow = (row: Record<string, any>): string =>
  row.airtable_id || SB_PREFIX + String(row.prompt_code).padStart(11, "0");

// A record id -> the filter that finds its row
function rowFilter(id: string): string {
  if (id.startsWith(SB_PREFIX)) return `prompt_code=eq.${encodeURIComponent(String(parseInt(id.slice(SB_PREFIX.length), 10)))}`;
  return `airtable_id=eq.${encodeURIComponent(id)}`;
}

type Live = Map<string, { c1?: number; c2?: number }>;   // bare prompt code -> live versions
async function liveVersions(rest: Rest): Promise<Live> {
  const out: Live = new Map();
  const rows = (await rest.rpc("prompt_active_scopes", {})) as { prompt_code: string; version: number }[] | null;
  for (const r of rows ?? []) {
    const code = bareCode(r.prompt_code);
    const v = out.get(code) ?? {};
    if (r.prompt_code.endsWith("-select")) v.c1 = r.version; else v.c2 = r.version;
    out.set(code, v);
  }
  return out;
}

function toRecord(row: Record<string, any>, live: Live): AirtableRecord {
  const f: Record<string, unknown> = {
    "Prompt Code": Number(row.prompt_code) || row.prompt_code,
    "Prompt Name": row.name, "Marketplace": row.marketplace, "Publish": row.publish === true,
    "Synced At": row.last_published_at ?? null, "Row Updated At": row.updated_at ?? null, "Last Publish Result": row.last_publish_result ?? "",
  };
  for (const [k, c] of Object.entries(TEXT)) f[k] = row[c] ?? "";
  for (const [k, c] of Object.entries(LISTS)) f[k] = row[c] ?? [];
  const v = live.get(String(row.prompt_code));
  if (v && (v.c1 || v.c2)) {
    f["Live Status"] = "Active";
    f["Live Info"] = v.c1 && v.c2 ? `Call 1 v${v.c1} / Call 2 v${v.c2}` : `single call v${v.c2 ?? v.c1}`;
  } else {
    f["Live Status"] = "Not Published";
    f["Live Info"] = "";
  }
  if (row.last_publish_result && /^Publish failed/.test(row.last_publish_result)) { f["Live Status"] = "Failed"; f["Live Info"] = row.last_publish_result; }
  return { id: recordIdOfRow(row), fields: f };
}

async function listRows(rest: Rest): Promise<Record<string, any>[]> {
  const rows = (await rest.get("prompt_rows?select=*&order=prompt_code")) as Record<string, any>[];
  // rows of a retired test marketplace stay in the table but are not shown
  return rows.filter((r) => PROMPT_MARKETPLACES.includes(String(r.marketplace || "")));
}

async function refs(rest: Rest) {
  const [tax, facts, attrs, counts] = await Promise.all([
    rest.get("prompt_ref_taxonomy?select=*") as Promise<any[]>,
    rest.get("prompt_ref_fact_fields?select=name&order=name") as Promise<any[]>,
    rest.get("prompt_ref_attribute_fields?select=name&order=name") as Promise<any[]>,
    rest.rpc("prompt_taxonomy_products", {}).catch(() => []) as Promise<{ scope: string; products: number }[]>,
  ]);
  const n = new Map((counts ?? []).map((c) => [c.scope, Number(c.products) || 0]));
  return {
    taxonomy: tax.map((t) => ({ id: t.scope, scope: t.scope, level: t.level ?? "", category: t.category ?? "", itemType: t.item_type ?? "", products: n.get(t.scope) ?? 0 })),
    facts: facts.map((r) => ({ id: r.name, name: r.name })),
    attrs: attrs.map((r) => ({ id: r.name, name: r.name })),
  };
}

function optionsOf(rows: Record<string, any>[], gi?: string[] | null) {
  const mp = new Set<string>(PROMPT_MARKETPLACES);
  const models = new Set<string>(KNOWN_MODELS);
  for (const r of rows) for (const k of ["call1_model", "call2_model"]) if (r[k]) models.add(String(r[k]));
  const sorted = (s: Set<string>) => [...s].sort();
  // gi: the Marketplace options of Airtable's Generation Items (still Airtable), read by the handler; when Airtable cannot be
  // reached the known marketplaces stand in, and listing-api tells a person clearly when a batch starts for one it does not know
  return { pm: sorted(mp), gi: gi ?? sorted(mp), c1model: sorted(models), c2model: sorted(models), photo: PHOTO_CHOICES };
}

// what the page loads (same shape as airtablePayload in handler.ts)
export async function sbPayload(rest: Rest, gi?: string[] | null) {
  const [rows, live, r] = await Promise.all([listRows(rest), liveVersions(rest), refs(rest)]);
  return {
    prompts: rows.map((row) => compactRecord(toRecord(row, live))),
    facts: r.facts, attrs: r.attrs, taxonomy: r.taxonomy, options: optionsOf(rows, gi),
  };
}

export async function sbGetRow(rest: Rest, id: string): Promise<AirtableRecord | null> {
  const rows = (await rest.get(`prompt_rows?select=*&${rowFilter(id)}`)) as Record<string, any>[];
  return rows[0] ? toRecord(rows[0], await liveVersions(rest)) : null;
}

export interface SbPushResult { record: AirtableRecord; created: boolean }

export class SbError extends Error {
  status: number; code: string | null; extra: Record<string, unknown>;
  constructor(status: number, message: string, code: string | null = null, extra: Record<string, unknown> = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

// Validate with the same rules as for Airtable (names must exist in the reference lists), then save the row.
export async function sbPush(rest: Rest, recordId: string | null, input: Record<string, unknown>, by: string): Promise<SbPushResult> {
  const [rows, r] = await Promise.all([listRows(rest), refs(rest)]);
  const o = optionsOf(rows);
  const mpIn = String(input["Marketplace"] ?? "").trim();
  if (!PROMPT_MARKETPLACES.includes(mpIn)) {
    throw new SbError(422, `Marketplace 只能是这六个之一：${PROMPT_MARKETPLACES.join("、")}（「${mpIn}」不行，已经没有测试 marketplace 了）。`, "INVALID");
  }
  const lk: Lookups = {
    facts: new Map(r.facts.map((x) => [x.name, x.name])), attrs: new Map(r.attrs.map((x) => [x.name, x.name])),
    taxonomy: new Map(r.taxonomy.map((x) => [x.scope, x.scope])),
    // a model the list does not have yet is simply added; the marketplace is one of the six (checked above)
    options: { marketplace: new Set(o.pm), photo: new Set(o.photo), c1model: new Set([...o.c1model, String(input["Call 1 Model"] ?? "").trim()]), c2model: new Set([...o.c2model, String(input["Call 2 Model"] ?? "").trim()]) },
  };
  if (!lk.taxonomy.has(RETIRE_MARKER)) lk.taxonomy.set(RETIRE_MARKER, RETIRE_MARKER);
  const w = buildPromptWrite(input, lk);
  if (w.errors.length) throw new SbError(422, w.errors[0], "INVALID", { details: w.errors });

  const cols: Record<string, unknown> = { name: w.fields["Prompt Name"], marketplace: w.fields["Marketplace"], updated_by: by };
  for (const [k, c] of Object.entries(TEXT)) cols[c] = w.fields[k] == null ? "" : w.fields[k];
  for (const [k, c] of Object.entries(LISTS)) cols[c] = w.fields[k] ?? [];

  let row: Record<string, any>;
  if (recordId) {
    const hit = rows.find((x) => recordIdOfRow(x) === recordId);
    if (!hit) throw new SbError(404, "找不到这一行（可能已经被删掉了）。", "RECORD_GONE");
    const upd = (await rest.send("PATCH", `prompt_rows?${rowFilter(recordId)}`, cols, "return=representation")) as Record<string, any>[];
    row = upd[0];
  } else {
    const next = Math.max(0, ...rows.map((x) => Number(x.prompt_code) || 0)) + 1;
    const ins = (await rest.send("POST", "prompt_rows", { ...cols, prompt_code: String(next) }, "return=representation")) as Record<string, any>[];
    row = ins[0];
  }
  return { record: toRecord(row, await liveVersions(rest)), created: !recordId };
}

// the other rows of this marketplace that are ticked to publish (sync-prompts would publish them as well)
export async function sbOtherTicked(rest: Rest, row: AirtableRecord) {
  const mp = String(row.fields["Marketplace"] ?? "");
  const rows = (await rest.get(`prompt_rows?select=*&publish=eq.true&marketplace=eq.${encodeURIComponent(mp)}`)) as Record<string, any>[];
  return rows.filter((x) => recordIdOfRow(x) !== row.id).map((x) => ({ id: recordIdOfRow(x), name: String(x.name ?? "") }));
}

export async function sbTick(rest: Rest, id: string, retire: boolean): Promise<void> {
  const cols: Record<string, unknown> = { publish: true };
  if (retire) cols.scopes = [RETIRE_MARKER];
  await rest.send("PATCH", `prompt_rows?${rowFilter(id)}`, cols);
}

export async function sbDelete(rest: Rest, id: string): Promise<void> {
  await rest.send("DELETE", `prompt_rows?${rowFilter(id)}`);
}
