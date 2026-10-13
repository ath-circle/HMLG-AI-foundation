// =============================================================
// prompt-assistant/fields.ts · what the Prompt Assistant may read and write
// on an Airtable "Prompt Manager" row, and the pure checks around it.
//
// No I/O in this file (so it can be tested without Deno, Airtable or
// Supabase) and no Deno globals.
//
// The contract with sync-prompts is the same one that file's header states:
// Airtable's INPUT fields (the prompt text, schemas, models, whitelists,
// Marketplace, Scope) are what a person edits - and what this tool writes.
// The OUTPUT fields (Live Status / Live Info / Synced At) are sync-prompts'
// and are never written here. Publish is only ever ticked by publish/retire.
// =============================================================

// Table ids, not names: the reference tables get a " (view only)" suffix
// appended now and then, and a renamed table 404s like a permission error.
// Same constants as sync-prompts.
export const T_PROMPTS = "tbl4mFSMBApAyUI5x";          // Prompt Manager
export const T_TAXONOMY = "tblGVQDlNrOY72evt";         // Taxonomy Fields
export const T_FACT_FIELDS = "tblDgRj7l4FfFh31G";      // Fact Fields
export const T_ATTRIBUTE_FIELDS = "tblA5TS4WcnDQZsi1"; // Attribute Fields
// listing-api addresses these two by name
export const T_ITEMS = "Generation Items";
export const T_BATCHES = "Batches";

// Linking this Taxonomy row as Scope and ticking Publish retires the prompt
// (sql/47_prompt_retire.sql, sync-prompts' RETIRE_MARKER).
export const RETIRE_MARKER = "REMOVE — retire this prompt (no new version)";

export const TEXT_FIELDS = [
  "Call 1 System Prompt", "Call 1 Optimization Preferences", "Call 1 User Template", "Call 1 Output Schema",
  "Call 2 System Prompt", "Call 2 User Template", "Call 2 Output Schema", "Call 2 Validation Rules",
] as const;
// single selects other than Marketplace: blank = clear the cell
export const SELECT_FIELDS = ["Call 1 Photo", "Call 1 Model", "Call 2 Model"] as const;

const MAX_LONG_TEXT = 100_000;   // Airtable's long text limit
// A Marketplace value is a select option shared by three tables and the
// string sync-prompts turns into a marketplace code: keep it plain.
const MARKETPLACE_RE = /^[A-Za-z0-9][A-Za-z0-9 ._&'()-]{0,59}$/;

export interface AirtableRecord { id: string; fields: Record<string, unknown> }

export interface Lookups {
  facts: Map<string, string>;       // Field Name -> record id
  attrs: Map<string, string>;
  taxonomy: Map<string, string>;    // Scope label -> record id (includes the REMOVE row)
  options: {
    marketplace: Set<string>;       // choices that already exist on Prompt Manager's Marketplace
    photo: Set<string>;
    c1model: Set<string>;
    c2model: Set<string>;
  };
}

export interface WriteResult {
  fields: Record<string, unknown>;  // ready for Airtable (links are record ids)
  errors: string[];
  newMarketplace: string | null;    // set when Marketplace is not an existing choice yet
}

const asStrings = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : [];

// The page sends names; Airtable wants record ids for linked fields. Nothing
// here ever relies on Airtable's own typecast to turn a name into a link: with
// typecast on, a name that matches nothing would CREATE a new row in the
// reference table instead of failing.
export function buildPromptWrite(input: Record<string, unknown>, lk: Lookups): WriteResult {
  const errors: string[] = [];
  const fields: Record<string, unknown> = {};

  const name = String(input["Prompt Name"] ?? "").trim();
  if (!name) errors.push("Prompt Name 不能为空");
  else if (name.length > 200) errors.push("Prompt Name 太长（最多 200 个字符）");
  else fields["Prompt Name"] = name;

  const mp = String(input["Marketplace"] ?? "").trim();
  let newMarketplace: string | null = null;
  if (!MARKETPLACE_RE.test(mp)) errors.push("Marketplace 只能用字母、数字、空格和 . _ & ' ( ) -，最多 60 个字符");
  else {
    fields["Marketplace"] = mp;
    if (!lk.options.marketplace.has(mp)) newMarketplace = mp;
  }

  for (const k of TEXT_FIELDS) {
    const v = input[k];
    const s = typeof v === "string" ? v : v == null ? "" : String(v);
    if (s.length > MAX_LONG_TEXT) errors.push(`${k} 超过 Airtable 长文本的上限（${MAX_LONG_TEXT} 个字符）`);
    else fields[k] = s;
  }

  const optionSets: Record<string, Set<string>> = {
    "Call 1 Photo": lk.options.photo, "Call 1 Model": lk.options.c1model, "Call 2 Model": lk.options.c2model,
  };
  for (const k of SELECT_FIELDS) {
    const s = String(input[k] ?? "").trim();
    if (!s) fields[k] = null;
    else if (!optionSets[k].has(s)) errors.push(`${k}「${s}」不是 Airtable 里已有的选项`);
    else fields[k] = s;
  }

  const link = (key: string, names: string[], map: Map<string, string>, what: string) => {
    const ids: string[] = [];
    const unknown: string[] = [];
    for (const n of names) {
      const id = map.get(n);
      if (!id) unknown.push(n);
      else if (!ids.includes(id)) ids.push(id);
    }
    if (unknown.length) errors.push(`${key} 里有 Airtable 的「${what}」表里没有的名字：${unknown.join("、")}`);
    else fields[key] = ids;
  };
  link("Call 1 Fact for AI", asStrings(input["Call 1 Fact for AI"]), lk.facts, "Fact Fields");
  link("Call 1 Attributes for AI", asStrings(input["Call 1 Attributes for AI"]), lk.attrs, "Attribute Fields");
  link("Call 1 Required Any Of", asStrings(input["Call 1 Required Any Of"]), lk.facts, "Fact Fields");

  const scopes = asStrings(input["Scope"]);
  if (scopes.includes(RETIRE_MARKER) && scopes.length > 1) errors.push("停用（REMOVE）不能和别的 Scope 一起选");
  else link("Scope", scopes, lk.taxonomy, "Taxonomy Fields");

  return { fields, errors, newMarketplace };
}

// Live Info holds the whole assembled prompt (up to ~90 KB per row). The page
// only needs the header ("Call 1 · SELECT: v33 · model ... "), so that is all
// that is sent to it.
export function summarizeLive(liveInfo: unknown): string {
  const s = String(liveInfo ?? "");
  const cut = s.indexOf("\n\n==========");
  return (cut >= 0 ? s.slice(0, cut) : s).slice(0, 1200);
}

export function compactRecord(rec: AirtableRecord): AirtableRecord {
  const f: Record<string, unknown> = { ...rec.fields };
  f["Live Summary"] = summarizeLive(f["Live Info"]);
  delete f["Live Info"];
  return { id: rec.id, fields: f };
}

export function nameMap(records: AirtableRecord[], field: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of records) {
    const n = String(r.fields?.[field] ?? "").trim();
    if (n) m.set(n, r.id);
  }
  return m;
}

// prompt_versions rows are `<Prompt Code>-select` / `<Prompt Code>-write`
export const bareCode = (promptCode: string): string => promptCode.replace(/-(select|write)$/, "");

// Airtable names the field when it refuses a write:
//   "... write cell values in field Call 1 Photo (fldXXXX) ..." / Unknown field name: "X"
export function blockedField(message: string): string | null {
  const m = message.match(/write cell values in field ([^(]+)\(/) ?? message.match(/Unknown field name: "([^"]+)"/);
  return m ? m[1].trim() : null;
}

export const isDocKind = (k: unknown): k is "prompt" | "block" | "group" => k === "prompt" || k === "block" || k === "group";
