// Point the Prompt Assistant documents at the rows of the NEW Airtable base (appMOLYk1wSEpox1n).
//
// A prompt document remembers the Airtable row it belongs to (airtableId) and its Prompt Code. The base was rebuilt, so
// every row got a new record id and a new code, and the tool no longer finds "its" row: it would call the old ones
// "gone from Airtable" and import the seven new rows as new prompts next to them.
//
// This matches each document to its new row BY NAME (Prompt Name), then sets
//     airtableId = the new record id      code = the new Prompt Code      last = null
// (last = null makes the tool take what the new row holds today as its "last seen in Airtable" baseline, so it does
// not cry "someone changed Airtable". The text of the documents is never touched.)
//
// Documents whose name has no row in the new base (old test prompts) are left exactly as they are.
//
//   node scripts/relink_prompt_assistant_docs.mjs                      dry run: prints what would change, writes nothing
//   node scripts/relink_prompt_assistant_docs.mjs --apply              saves a snapshot of every document it touches, then writes
//   node scripts/relink_prompt_assistant_docs.mjs --restore <snapshot> puts the snapshot's documents back
//
// Reads the new rows from airtable-backup/prompt-manager.json (refresh it first with scripts/export_airtable_config.ps1).
// Writes go through assistant_save_docs with the revision it just read, so it cannot overwrite an edit made meanwhile.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/).filter((l) => l.includes("=") && !/^\s*#/.test(l)).map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
const USER_ID = "050c2345-bdca-4c2a-a0dd-7cae3b6f34cd";   // the account the documents are saved as (an admin)
const sql = async (query) => {
  const r = await fetch(`https://api.supabase.com/v1/projects/${env.PROJECT_REF}/database/query`, { method: "POST", headers: { Authorization: "Bearer " + env.ACCESS_TOKEN, "content-type": "application/json" }, body: JSON.stringify({ query }) });
  const j = await r.json();
  if (!r.ok) throw new Error(r.status + " " + JSON.stringify(j).slice(0, 300));
  return j;
};
const save = async (docs) => {
  const q = `select assistant_save_docs($j$${JSON.stringify(docs)}$j$::jsonb, '${USER_ID}'::uuid) as r`;
  if (q.split("$j$").length !== 3) throw new Error("dollar tag clash");
  return (await sql(q))[0].r;
};
const liveDocs = async () => (await sql("select key, rev, body from prompt_assistant_docs where kind = 'prompt' order by key"));

async function main() {
const args = process.argv.slice(2);
const restoreFrom = args.includes("--restore") ? args[args.indexOf("--restore") + 1] : null;

if (restoreFrom) {
  const snap = JSON.parse(fs.readFileSync(restoreFrom, "utf8"));
  const now = new Map((await liveDocs()).map((d) => [d.key, d.rev]));
  const docs = snap.docs.map((d) => ({ kind: "prompt", key: d.key, baseRev: now.get(d.key) ?? 0, body: d.body }));
  const res = await save(docs);
  console.log("restored", docs.length, "document(s):", JSON.stringify(res));
  return void (process.exitCode = res.conflicts && res.conflicts.length ? 1 : 0);
}

const rowsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "airtable-backup", "prompt-manager.json"), "utf8").replace(/^﻿/, ""));
const rows = (rowsRaw.records || rowsRaw).map((r) => ({ id: r.id, ...(r.fields || r) }));
const byName = new Map();
for (const r of rows) { const n = r["Prompt Name"]; if (byName.has(n)) throw new Error("two rows are called " + n + " in the new base - match by hand"); byName.set(n, r); }

const docs = await liveDocs();
const plan = [], untouched = [];
for (const d of docs) {
  const row = byName.get(d.body.name);
  if (!row) { untouched.push(d); continue; }
  const next = { ...d.body, airtableId: row.id, code: Number(row["Prompt Code"]), last: null };
  const same = d.body.airtableId === next.airtableId && d.body.code === next.code && d.body.last == null;
  plan.push({ d, row, next, same });
}

// two documents of one name = the tool already imported the new row as a copy of its own; relinking the old one
// would be rejected as a duplicate. Delete the imported copy first (it is only what the new row holds; the tool re-imports on demand).
const seen = new Map();
for (const p of plan) { if (seen.has(p.row.id)) { console.log("!! two documents are called " + p.d.body.name + ": " + seen.get(p.row.id) + " and " + p.d.key + ". Delete the imported copy (the one whose key is the NEW record id) first, then run this again."); return void (process.exitCode = 1); } seen.set(p.row.id, p.d.key); }

console.log("name".padEnd(18), "record id (old -> new)".padEnd(44), "code (old -> new)");
for (const p of plan) console.log(String(p.d.body.name).padEnd(18), (p.d.body.airtableId + " -> " + p.row.id).padEnd(44), p.d.body.code + " -> " + p.next.code, p.same ? "(already done)" : "");
console.log("\nleft as they are (no row of that name in the new base):", untouched.map((d) => d.body.name + " [code " + d.body.code + "]").join(", ") || "none");
for (const r of rows) if (![...plan].some((p) => p.row === r)) console.log("new row with no document (the tool will import it as a new prompt):", r["Prompt Name"]);

// the codes must be what prompt_code_remap.sql moved Supabase to, or the relink would just move the mismatch
const expectCode = { "Wayfair-all": 7, "THD-all": 2, "Amazon-all": 1, "Overstock-all": 5, "Walmart-all": 3, "Walmart-SET": 6, "Wholesale-all": 8 };
for (const p of plan) if (expectCode[p.d.body.name] !== undefined && expectCode[p.d.body.name] !== p.next.code) console.log("!! " + p.d.body.name + ": the new row has code " + p.next.code + " but prompt_code_remap.sql moves Supabase to " + expectCode[p.d.body.name]);

if (!args.includes("--apply")) { console.log("\n(dry run - nothing written; add --apply)"); return void (process.exitCode = 0); }

const todo = plan.filter((p) => !p.same);
if (!todo.length) { console.log("nothing to do"); return void (process.exitCode = 0); }
const snapFile = path.join(os.tmpdir(), "prompt-assistant-docs-before-relink-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json");
fs.writeFileSync(snapFile, JSON.stringify({ takenAt: new Date().toISOString(), docs: todo.map((p) => ({ key: p.d.key, rev: p.d.rev, body: p.d.body })) }));
console.log("\nsnapshot of the", todo.length, "document(s) before the change:", snapFile);
const res = await save(todo.map((p) => ({ kind: "prompt", key: p.d.key, baseRev: p.d.rev, body: p.next })));
console.log("saved:", JSON.stringify(res));
console.log("undo:  node scripts/relink_prompt_assistant_docs.mjs --restore \"" + snapFile + "\"");
return void (process.exitCode = res.conflicts && res.conflicts.length ? 1 : 0);
}
main().catch((e) => { console.error(e.message || e); process.exitCode = 1; });
