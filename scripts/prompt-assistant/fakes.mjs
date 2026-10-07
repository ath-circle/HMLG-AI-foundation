// =============================================================
// scripts/prompt-assistant/fakes.mjs · a fake Airtable + Supabase.
//
// Used by the tests and by the local dev server (dev_server.mjs): the real
// request handler of the prompt-assistant Edge Function runs against this
// instead of the real services, so the whole page can be exercised end to end
// without touching Airtable, Supabase or anything shared.
//
// It is seeded from airtable-backup/ (the real Prompt Manager rows, the
// reference tables and the base schema) and behaves like the real thing where
// it matters for this tool:
//   - field-level write locks   (Airtable answers INVALID_PERMISSIONS naming the field)
//   - single-select options     (a new option is created only with typecast and the schema token)
//   - linked records            (ids must exist; names are not accepted)
//   - sync-prompts              (Publish -> Live Status / Live Info, versions; REMOVE scope -> retired)
//   - assistant_save_docs       (mirrors sql/92: per-document rev check, conflicts)
// Nothing here is shared with the deployed code except the handler under test.
// =============================================================
import fs from "node:fs";
import path from "node:path";

export const RETIRE = "REMOVE — retire this prompt (no new version)";

// The seed is a FROZEN copy of the backup (fixtures/airtable-backup/, taken 2026-10-06), not the live
// airtable-backup/ folder. That folder is the disaster-recovery snapshot and follows Airtable, so it
// changes whenever someone adds or deletes a Prompt Manager row (deleting two test rows once turned eight
// test files red). The tests need the same rows every time; refresh the fixture on purpose, not by accident.
export function readBackup(root) {
  const rd = (f) => JSON.parse(fs.readFileSync(path.join(root, "scripts", "prompt-assistant", "fixtures", "airtable-backup", f), "utf8").replace(/^﻿/, ""));
  return { schema: rd("schema.json"), pm: rd("prompt-manager.json"), facts: rd("fact-fields.json"), attrs: rd("attribute-fields.json"), tax: rd("taxonomy-fields.json") };
}

const clone = (o) => JSON.parse(JSON.stringify(o));
// Postgres jsonb does not keep key order: shorter keys first, then bytewise. The page must not depend on order.
const jsonb = (v) => {
  if (Array.isArray(v)) return v.map(jsonb);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)).map((k) => [k, jsonb(v[k])]));
  return v;
};
const resp = (body, status = 200) => new Response(body == null ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const atError = (status, type, message) => resp({ error: { type, message } }, status);

export class FakeWorld {
  constructor({ backup, sbUrl = "https://sb.test", baseId = "appFAKEBASE00001", tokens } = {}) {
    this.sbUrl = sbUrl;
    this.baseId = baseId;
    this.pageSize = 100;                 // small values exercise pagination
    this.lockedFields = new Set();       // Airtable fields the API token may not write
    this.schemaTokenCanCreate = true;
    this.calls = [];                     // every request, for assertions
    this.tokens = tokens ?? {
      "tok-admin": { id: "11111111-1111-4111-8111-111111111111", email: "admin@example.com", role: "admin", active: true, name: "Admin Tester" },
      "tok-editor": { id: "22222222-2222-4222-8222-222222222222", email: "editor@example.com", role: "editor", active: true, name: "Editor Tester" },
      "tok-off": { id: "33333333-3333-4333-8333-333333333333", email: "off@example.com", role: "admin", active: false, name: "Disabled Admin" },
      "tok-reviewer": { id: "44444444-4444-4444-8444-444444444444", email: "reviewer@example.com", role: "reviewer", active: true, name: "Reviewer Tester" },
    };
    this.env = { AIRTABLE_API_KEY: "at-main", AIRTABLE_BASE_ID: baseId, SB_URL: sbUrl, SB_SERVICE_ROLE_KEY: "sb-service" };

    this.tables = backup.schema.map((t) => ({ meta: clone(t), records: [], auto: 0 }));
    const put = (name, recs) => { const t = this.tables.find((x) => x.meta.name === name); t.records = clone(recs); };
    put("Prompt Manager", backup.pm);
    this.tables.find((x) => x.meta.id === "tblSPlmguMuf86EHa").records = clone(backup.tax);
    this.tables.find((x) => x.meta.id === "tblHX9i8TwnZniS7n").records = clone(backup.facts);
    this.tables.find((x) => x.meta.id === "tbl42Byx18eheyC0N").records = clone(backup.attrs);
    const pm = this.table("Prompt Manager");
    pm.auto = Math.max(0, ...pm.records.map((r) => Number(r.fields["Prompt Code"] ?? 0)));
    this.nextRec = 1000;

    this.docs = new Map();               // "kind|key" -> { kind, key, rev, body, updatedBy, updatedAt }
    this.active = [];                    // what prompt_active_scopes() returns
    this.versions = 100;
    for (const r of pm.records) this.#seedLive(r);
  }

  table(idOrName) { return this.tables.find((t) => t.meta.id === idOrName || t.meta.name === idOrName); }
  #id() { return "rec" + String(++this.nextRec).padStart(14, "X"); }

  // live versions for rows whose backup says they are live ("Live Info" starts with the pair header)
  #seedLive(rec) {
    const m = String(rec.fields["Live Info"] ?? "").match(/Call 1 v(\d+) \/ Call 2 v(\d+)/);
    const code = rec.fields["Prompt Code"];
    if (!m || code == null) return;
    this.active.push({ prompt_code: `${code}-select`, marketplace_code: String(rec.fields["Marketplace"] ?? ""), version: +m[1], scope: "seed" });
    this.active.push({ prompt_code: `${code}-write`, marketplace_code: String(rec.fields["Marketplace"] ?? ""), version: +m[2], scope: "seed" });
  }

  // ---- the fetch the handler is given ----
  fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body ? JSON.parse(init.body) : undefined;
    this.calls.push({ method, url: url.href, body, headers });
    if (url.origin === "https://api.airtable.com") return this.#airtable(url, method, headers, body);
    if (url.origin === this.sbUrl) return this.#supabase(url, method, headers, body);
    return resp({ error: "unknown host " + url.origin }, 599);
  };

  // ------------------------------------------------------------ Airtable
  #airtable(url, method, headers, body) {
    const token = (headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    if (token !== "at-main" && token !== "at-schema") return atError(401, "AUTHENTICATION_REQUIRED", "Authentication required");
    const schemaToken = token === "at-schema";
    const parts = url.pathname.split("/").filter(Boolean);           // v0, base, table[, rec]
    if (parts[1] === "meta") return resp({ tables: this.tables.map((t) => clone(t.meta)) });
    const t = this.table(decodeURIComponent(parts[2] ?? ""));
    if (!t) return atError(404, "TABLE_NOT_FOUND", "Could not find table " + parts[2]);
    const recId = parts[3];

    if (method === "GET" && !recId) {
      const start = Number(url.searchParams.get("offset") ?? 0);
      const slice = t.records.slice(start, start + this.pageSize);
      const next = start + this.pageSize < t.records.length ? String(start + this.pageSize) : undefined;
      return resp({ records: clone(slice), ...(next ? { offset: next } : {}) });
    }
    if (method === "GET") {
      const r = t.records.find((x) => x.id === recId);
      return r ? resp(clone(r)) : atError(404, "NOT_FOUND", "Record not found");
    }
    if (method === "DELETE") {
      const i = t.records.findIndex((x) => x.id === recId);
      if (i < 0) return atError(404, "NOT_FOUND", "Record not found");
      const [gone] = t.records.splice(i, 1);
      return resp({ id: gone.id, deleted: true });
    }
    if (method === "POST" || method === "PATCH") {
      const typecast = !!body?.typecast;
      let rec;
      if (method === "PATCH") {
        rec = t.records.find((x) => x.id === recId);
        if (!rec) return atError(404, "NOT_FOUND", "Record not found");
      }
      const check = this.#validate(t, body?.fields ?? {}, typecast, schemaToken);
      if (check.error) return check.error;
      if (method === "POST") {
        rec = { id: this.#id(), createdTime: new Date().toISOString(), fields: {} };
        const auto = t.meta.fields.find((f) => f.type === "autoNumber");
        if (auto) rec.fields[auto.name] = ++t.auto;
        t.records.push(rec);
      }
      Object.assign(rec.fields, check.fields);
      // Airtable drops a cleared cell (null, '' for a select, an empty list of links) instead of storing it
      for (const k of Object.keys(rec.fields)) if (rec.fields[k] === null || (Array.isArray(rec.fields[k]) && rec.fields[k].length === 0)) delete rec.fields[k];
      return resp(clone(rec));
    }
    return atError(405, "METHOD_NOT_ALLOWED", method);
  }

  #validate(t, input, typecast, schemaToken) {
    const out = {};
    for (const [name, value] of Object.entries(input)) {
      const f = t.meta.fields.find((x) => x.name === name);
      if (!f) return { error: atError(422, "UNKNOWN_FIELD_NAME", `Unknown field name: "${name}"`) };
      if (this.lockedFields.has(name) || ["autoNumber", "formula", "count", "createdTime"].includes(f.type)) {
        return { error: atError(403, "INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND", `Insufficient permissions to write cell values in field ${name} (${f.id})`) };
      }
      if (f.type === "singleSelect" && value != null) {
        const choices = f.options.choices;
        if (!choices.some((c) => c.name === value)) {
          if (typecast && schemaToken && this.schemaTokenCanCreate) choices.push({ id: "sel" + choices.length, name: value });
          else return { error: atError(422, "INVALID_MULTIPLE_CHOICE_OPTIONS", `Insufficient permissions to create new select option "${value}"`) };
        }
      }
      if (f.type === "multipleRecordLinks" && Array.isArray(value)) {
        const target = this.table(f.options.linkedTableId);
        const bad = value.filter((id) => !target.records.some((r) => r.id === id));
        if (bad.length) return { error: atError(422, "INVALID_RECORDS", "Invalid record id(s) " + bad.join(",")) };
      }
      if ((f.type === "singleLineText" || f.type === "multilineText") && value != null && typeof value !== "string") {
        return { error: atError(422, "INVALID_VALUE_FOR_COLUMN", `Field ${name} cannot accept ${typeof value}`) };
      }
      out[name] = value;
    }
    return { fields: out };
  }

  // ------------------------------------------------------------ Supabase
  #user(headers) {
    const token = (headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    return this.tokens[token] ?? null;
  }
  #supabase(url, method, headers, body) {
    const p = url.pathname;
    if (p === "/auth/v1/user") {
      const u = this.#user(headers);
      return u ? resp({ id: u.id, email: u.email }) : resp({ msg: "invalid JWT" }, 401);
    }
    if (p === "/rest/v1/app_users") {
      const id = (url.searchParams.get("user_id") ?? "").replace(/^eq\./, "");
      const u = Object.values(this.tokens).find((x) => x.id === id);
      return resp(u ? [{ user_id: u.id, display_name: u.name, role: u.role, active: u.active }] : []);
    }
    if (p === "/rest/v1/prompt_assistant_docs") {
      const rows = [...this.docs.values()].sort((a, b) => (a.kind + a.key).localeCompare(b.kind + b.key))
        .map((d) => ({ kind: d.kind, key: d.key, rev: d.rev, body: clone(d.body), updated_at: d.updatedAt, app_users: d.updatedBy ? { display_name: d.updatedBy } : null }));
      return resp(rows);
    }
    if (p === "/rest/v1/rpc/assistant_save_docs") return resp(this.#saveDocs(body.p_docs, body.p_user));
    if (p === "/rest/v1/rpc/assistant_delete_doc") {
      const k = body.p_kind + "|" + body.p_key;
      const d = this.docs.get(k);
      if (!d) return resp({ deleted: false, reason: "missing" });
      if (d.rev !== body.p_base_rev) return resp({ deleted: false, reason: "rev", rev: d.rev });
      this.docs.delete(k);
      return resp({ deleted: true });
    }
    if (p === "/rest/v1/rpc/prompt_active_scopes") return resp(clone(this.active));
    if (p === "/functions/v1/sync-prompts") return this.#syncPrompts(headers, body ?? {});
    return resp({ message: "no such route " + p }, 404);
  }

  // mirrors sql/92 assistant_save_docs()
  #saveDocs(docs, userId) {
    const saved = [], conflicts = [];
    const who = (id) => Object.values(this.tokens).find((x) => x.id === id)?.name ?? null;
    for (const d of docs) {
      const k = d.kind + "|" + d.key;
      const cur = this.docs.get(k);
      const base = Number(d.baseRev ?? 0);
      if (!cur) {
        if (base !== 0) { conflicts.push({ kind: d.kind, key: d.key, reason: "deleted" }); continue; }
        const at = d.body?.airtableId;
        if (d.kind === "prompt" && at && [...this.docs.values()].some((x) => x.kind === "prompt" && x.body.airtableId === at)) {
          conflicts.push({ kind: d.kind, key: d.key, reason: "duplicate" }); continue;
        }
        this.docs.set(k, { kind: d.kind, key: d.key, rev: 1, body: jsonb(clone(d.body)), updatedBy: who(userId), updatedAt: new Date().toISOString() });
        saved.push({ kind: d.kind, key: d.key, rev: 1 });
      } else if (cur.rev !== base) {
        conflicts.push({ kind: d.kind, key: d.key, reason: base === 0 ? "exists" : "rev", rev: cur.rev, body: clone(cur.body), updatedBy: cur.updatedBy, updatedAt: cur.updatedAt });
      } else {
        cur.rev += 1; cur.body = jsonb(clone(d.body)); cur.updatedBy = who(userId); cur.updatedAt = new Date().toISOString();
        saved.push({ kind: d.kind, key: d.key, rev: cur.rev });
      }
    }
    return { saved, conflicts };
  }

  // what sync-prompts does for rows with Publish ticked (publish, or retire for the REMOVE scope)
  #syncPrompts(headers, body) {
    if ((headers.authorization ?? "") !== "Bearer sb-service") return resp({ error: "bad key" }, 401);
    const pm = this.table("Prompt Manager");
    const tax = this.table("tblSPlmguMuf86EHa");
    const report = [];
    for (const rec of pm.records) {
      const f = rec.fields;
      if (f["Publish"] !== true) continue;
      if (body.marketplace && f["Marketplace"] !== body.marketplace) continue;
      const code = String(f["Prompt Code"]);
      const retire = (f["Scope"] ?? []).some((id) => tax.records.find((r) => r.id === id)?.fields["Scope"] === RETIRE);
      if (retire) {
        const gone = this.active.filter((a) => a.prompt_code.replace(/-(select|write)$/, "") === code);
        this.active = this.active.filter((a) => !gone.includes(a));
        f["Live Status"] = "Not Published";
        f["Live Info"] = `Retired. No version of ${code} (either call) is live now - this prompt applies to nothing until something new is published for it.\n\nCall 1 · SELECT: ${gone.length ? "retired" : "nothing live"}`;
        f["Synced At"] = new Date().toISOString();
        f["Publish"] = false;
        report.push({ promptCode: code, action: "retire" });
        continue;
      }
      if (!String(f["Call 1 System Prompt"] ?? "").trim()) {
        f["Live Status"] = "Failed";
        f["Live Info"] = "Publish failed. The live version in Supabase is unchanged.\n\nSystem Prompt cannot be empty.";
        f["Publish"] = false;
        report.push({ promptCode: code, action: "failed" });
        continue;
      }
      const v1 = ++this.versions, v2 = ++this.versions;
      this.active = this.active.filter((a) => a.prompt_code.replace(/-(select|write)$/, "") !== code);
      this.active.push({ prompt_code: `${code}-select`, marketplace_code: f["Marketplace"], version: v1, scope: "fake" });
      this.active.push({ prompt_code: `${code}-write`, marketplace_code: f["Marketplace"], version: v2, scope: "fake" });
      f["Live Status"] = "Active";
      f["Live Info"] = `Published and made live · Call 1 v${v1} / Call 2 v${v2} · 1 scope(s)${body.published_by_name ? ` · by ${body.published_by_name}` : ""}\nCall 1 · SELECT: v${v1}\nCall 2 · WRITE: v${v2}\n\n========== CALL 1 · SELECT (content planning) ==========\n${f["Call 1 System Prompt"]}`;
      f["Synced At"] = new Date().toISOString();
      f["Publish"] = false;
      report.push({ promptCode: code, action: "publish" });
    }
    return resp({ prompts: report, orphans: [] });
  }
}
