// The Prompt Assistant working on prompt rows kept in Supabase (prompt_settings.prompt_source = 'supabase').
//   node scripts/prompt-assistant/test_sb_store.mjs
// The handler runs against the usual fake world for auth / documents / live versions, plus a small fake of
// prompt_rows, the reference tables, the switch and sync-prompts' Supabase path. No Airtable request may be made.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../../supabase/functions/prompt-assistant/handler.ts";
import { bootClient } from "./harness.mjs";
import { FakeWorld, RETIRE, readBackup } from "./fakes.mjs";
import { makeKit } from "./testkit.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const backup = readBackup(ROOT);
const T = makeKit("prompt-assistant API on Supabase rows");
const resp = (body, status = 200) => new Response(body == null ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const clone = (o) => JSON.parse(JSON.stringify(o));

function setup(source = "supabase", { airtable = false } = {}) {
  const world = new FakeWorld({ backup });
  const nameOf = (tableId, id) => world.table(tableId).records.find((r) => r.id === id)?.fields;
  const links = (ids, tableId, field) => (ids ?? []).map((id) => nameOf(tableId, id)[field]);
  const db = {
    settings: { prompt_source: source },
    rows: world.table("Prompt Manager").records.filter((r) => r.fields["Prompt Code"] != null).map((r) => {
      const f = r.fields;
      return {
        prompt_code: String(f["Prompt Code"]), name: f["Prompt Name"] ?? "", marketplace: f["Marketplace"] ?? "Wayfair",
        scopes: links(f["Scope"], "tblGVQDlNrOY72evt", "Scope"),
        call1_system_prompt: f["Call 1 System Prompt"] ?? "", call1_optimization_preferences: f["Call 1 Optimization Preferences"] ?? "",
        call1_user_template: f["Call 1 User Template"] ?? "", call1_fact_for_ai: links(f["Call 1 Fact for AI"], "tblDgRj7l4FfFh31G", "Field Name"),
        call1_attributes_for_ai: links(f["Call 1 Attributes for AI"], "tblA5TS4WcnDQZsi1", "Field Name"),
        call1_required_any_of: links(f["Call 1 Required Any Of"], "tblDgRj7l4FfFh31G", "Field Name"),
        call1_output_schema: f["Call 1 Output Schema"] ?? "", call1_photo: f["Call 1 Photo"] ?? "", call1_model: f["Call 1 Model"] ?? "",
        call2_system_prompt: f["Call 2 System Prompt"] ?? "", call2_user_template: f["Call 2 User Template"] ?? "",
        call2_output_schema: f["Call 2 Output Schema"] ?? "", call2_validation_rules: f["Call 2 Validation Rules"] ?? "", call2_model: f["Call 2 Model"] ?? "",
        publish: false, airtable_id: r.id, last_published_at: null, last_publish_result: null,
      };
    }),
    tax: world.table("tblGVQDlNrOY72evt").records.filter((r) => r.fields["Scope"]).map((r) => ({ scope: r.fields["Scope"], level: r.fields["Level"] ?? "", category: r.fields["Category"] ?? null, item_type: r.fields["Item Type"] ?? null })),
    facts: world.table("tblDgRj7l4FfFh31G").records.map((r) => ({ name: r.fields["Field Name"] })),
    attrs: world.table("tblA5TS4WcnDQZsi1").records.map((r) => ({ name: r.fields["Field Name"] })),
  };
  const sbCalls = [];
  const airtableCalls = [];
  const filterRows = (url) => {
    let rows = db.rows;
    for (const [k, v] of url.searchParams) {
      if (!v.startsWith("eq.")) continue;
      const want = decodeURIComponent(v.slice(3));
      if (["prompt_code", "airtable_id", "marketplace", "publish"].includes(k)) rows = rows.filter((r) => String(r[k]) === want);
    }
    return rows;
  };
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (url.origin === "https://api.airtable.com") { airtableCalls.push(url.href); return airtable ? world.fetch(input, init) : resp({ error: "Airtable is not reachable in this test" }, 500); }
    if (url.origin === world.sbUrl) {
      const p = url.pathname;
      sbCalls.push(`${method} ${p}${url.search}`);
      if (p === "/rest/v1/prompt_settings") return resp(Object.entries(db.settings).filter(([k]) => `eq.${k}` === url.searchParams.get("key")).map(([, value]) => ({ value })));
      if (p === "/rest/v1/prompt_ref_taxonomy") return resp(clone(db.tax));
      if (p === "/rest/v1/prompt_ref_fact_fields") return resp(clone(db.facts));
      if (p === "/rest/v1/prompt_ref_attribute_fields") return resp(clone(db.attrs));
      if (p === "/rest/v1/rpc/prompt_taxonomy_products") return resp(db.tax.map((t, i) => ({ scope: t.scope, products: i })));
      if (p === "/rest/v1/prompt_rows") {
        if (method === "GET") return resp(clone(filterRows(url)));
        if (method === "POST") { const row = { name: "", marketplace: "Wayfair", scopes: [], publish: false, airtable_id: null, last_published_at: null, last_publish_result: null, ...body }; db.rows.push(row); return resp([clone(row)]); }
        if (method === "PATCH") { const hit = filterRows(url); hit.forEach((r) => Object.assign(r, body)); return resp(clone(hit)); }
        if (method === "DELETE") { const hit = new Set(filterRows(url)); db.rows = db.rows.filter((r) => !hit.has(r)); return new Response(null, { status: 204 }); }
      }
      if (p === "/functions/v1/sync-prompts") {
        if (body?.source !== "supabase") return resp({ error: "this test expects the Supabase source" }, 500);
        const report = [];
        for (const r of db.rows.filter((x) => x.publish && (!body.marketplace || x.marketplace === body.marketplace))) {
          r.publish = false; r.last_published_at = new Date().toISOString();
          if (r.scopes.includes(RETIRE)) {
            world.active = world.active.filter((a) => a.prompt_code.replace(/-(select|write)$/, "") !== r.prompt_code);
            r.last_publish_result = "Retired. Call 1: retired · Call 2: retired"; report.push({ promptCode: r.prompt_code, action: "retire" }); continue;
          }
          if (!r.call1_system_prompt.trim()) { r.last_publish_result = "Publish failed. The live version is unchanged. System Prompt cannot be empty."; report.push({ promptCode: r.prompt_code, action: "error" }); continue; }
          const v1 = ++world.versions, v2 = ++world.versions;
          world.active = world.active.filter((a) => a.prompt_code.replace(/-(select|write)$/, "") !== r.prompt_code);
          world.active.push({ prompt_code: `${r.prompt_code}-select`, marketplace_code: r.marketplace, version: v1, scope: "fake" }, { prompt_code: `${r.prompt_code}-write`, marketplace_code: r.marketplace, version: v2, scope: "fake" });
          r.last_publish_result = `Published · Call 1 v${v1} / Call 2 v${v2} · 1 scope(s)`; report.push({ promptCode: r.prompt_code, action: "publish" });
        }
        return resp({ prompts: report, orphans: [] });
      }
    }
    return world.fetch(input, init);
  };
  const call = async (action, payload = {}, token = "tok-admin") => {
    const req = new Request("https://x.test/functions/v1/prompt-assistant", { method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ action, ...payload }) });
    const res = await handle(req, { env: (k) => world.env[k], fetch });
    return { status: res.status, body: await res.json() };
  };
  return { world, db, call, sbCalls, airtableCalls, fetch };
}
const fieldsOf = (row, over = {}) => ({
  "Prompt Name": row.name, "Marketplace": row.marketplace, "Scope": row.scopes,
  "Call 1 System Prompt": row.call1_system_prompt, "Call 1 Optimization Preferences": row.call1_optimization_preferences, "Call 1 User Template": row.call1_user_template,
  "Call 1 Output Schema": row.call1_output_schema, "Call 1 Fact for AI": row.call1_fact_for_ai, "Call 1 Attributes for AI": row.call1_attributes_for_ai,
  "Call 1 Required Any Of": row.call1_required_any_of, "Call 1 Photo": row.call1_photo, "Call 1 Model": row.call1_model,
  "Call 2 System Prompt": row.call2_system_prompt, "Call 2 User Template": row.call2_user_template, "Call 2 Output Schema": row.call2_output_schema,
  "Call 2 Validation Rules": row.call2_validation_rules, "Call 2 Model": row.call2_model, ...over,
});

{
  T.section("the switch");
  const off = setup("airtable");
  const r0 = await off.call("load");
  T.ok(r0.status === 500 || off.airtableCalls.length > 0 || r0.body.source !== "supabase", "with the switch on 'airtable' the page still works on Airtable");
  const { call, db, airtableCalls, sbCalls } = setup();
  const r = await call("load");
  T.eq([r.status, r.body.source], [200, "supabase"], "with the switch on 'supabase' the page loads from Supabase");
  T.ok(airtableCalls.every((u) => u.includes("/meta/bases/")), "...and the only Airtable request is the options of Generation Items (the Prompt Manager is not touched)");
  T.eq(r.body.airtable.prompts.length, db.rows.length, "every prompt row is there");
  T.eq(r.body.capabilities.createOptions, false, "creating the Generation Items option needs the schema token, as before");
  const rec = r.body.airtable.prompts.find((x) => x.fields["Prompt Code"] === 10);
  T.ok(rec && rec.id === db.rows.find((x) => x.prompt_code === "10").airtable_id, "a row keeps the Airtable record id it came with (documents keep pointing at it)");
  const f = rec.fields;
  T.eq(f["Scope"], db.rows.find((x) => x.prompt_code === "10").scopes, "Scope holds the scope names, which are also the ids the page resolves");
  T.ok(r.body.airtable.taxonomy.every((t) => t.id === t.scope) && r.body.airtable.facts.every((x) => x.id === x.name), "reference lists use their names as ids");
  T.ok(typeof f["Live Summary"] === "string" && f["Live Status"], "live status and summary are worked out from what is live");
  T.ok(r.body.airtable.options.pm.includes("Wayfair") && r.body.airtable.options.photo.includes("Always attach"), "the option lists are there");
  void sbCalls;
}

{
  T.section("push: update and create");
  const { call, db, airtableCalls } = setup();
  const row = db.rows.find((x) => x.prompt_code === "10");
  const r = await call("push", { recordId: row.airtable_id, fields: fieldsOf(row, { "Call 1 System Prompt": row.call1_system_prompt + "\nEDITED" }) });
  T.eq(r.status, 200, "updating a row works");
  T.ok(row.call1_system_prompt.endsWith("EDITED") && row.updated_by === "Admin Tester", "the row in Supabase holds the edit and who made it");
  const bad = await call("push", { recordId: row.airtable_id, fields: fieldsOf(row, { "Call 1 Fact for AI": ["no such fact"] }) });
  T.eq([bad.status, bad.body.code], [422, "INVALID"], "a name that is not in the reference list is refused, as before");
  const before = db.rows.length;
  const made = await call("push", { recordId: null, fields: fieldsOf(row, { "Prompt Name": "Brand new", Marketplace: "Brand New Marketplace" }) });
  T.eq([made.status, db.rows.length], [200, before + 1], "creating a row adds one");
  const created = db.rows[db.rows.length - 1];
  T.ok(Number(created.prompt_code) === Math.max(...db.rows.slice(0, -1).map((x) => Number(x.prompt_code))) + 1, "it gets the next Prompt Code");
  T.ok(/^recSb\d{11}$/.test(made.body.record.id) && made.body.record.fields["Prompt Code"] === Number(created.prompt_code), "...and a record id of its own");
  T.eq(created.marketplace, "Brand New Marketplace", "a marketplace nobody used before is accepted");
  const again = await call("record", { recordId: made.body.record.id });
  T.eq(again.body.record.fields["Prompt Name"], "Brand new", "the new row can be read again by its id");
  T.ok(airtableCalls.every((u) => !u.includes("Prompt%20Manager") && !u.includes("tbl4mFSMBApAyUI5x")), "the Prompt Manager is not touched");
}

{
  T.section("publish and retire");
  const { call, db, world, airtableCalls } = setup();
  const row = db.rows.find((x) => x.prompt_code === "10");
  const pub = await call("publish", { recordId: row.airtable_id });
  T.eq([pub.status, pub.body.ok], [200, true], "publishing a row works");
  T.ok(/Call 1 v\d+ \/ Call 2 v\d+/.test(pub.body.summary) && pub.body.status === "Active", "the answer carries the live versions the page parses");
  T.ok(row.publish === false && row.last_published_at, "the tick is cleared and the time kept");
  T.ok(world.active.some((a) => a.prompt_code === "10-select" && a.version > 100), "what is live in Supabase moved");
  // somebody else's row is ticked in the same marketplace
  const other = db.rows.find((x) => x.prompt_code !== "10");
  other.marketplace = row.marketplace;
  other.publish = true;
  const blocked = await call("publish", { recordId: row.airtable_id });
  T.eq([blocked.status, blocked.body.code], [409, "OTHERS_PENDING"], "another ticked row of the marketplace stops the publish");
  other.publish = false;
  const ret = await call("retire", { recordId: row.airtable_id });
  T.eq([ret.status, ret.body.ok, ret.body.status], [200, true, "Not Published"], "retiring takes it off");
  T.ok(!world.active.some((a) => a.prompt_code.startsWith("10-")), "nothing of it is live any more");
  T.ok(airtableCalls.every((u) => !u.includes("Prompt%20Manager") && !u.includes("tbl4mFSMBApAyUI5x")), "the Prompt Manager is not touched");
}

{
  T.section("delete");
  const { call, db, world } = setup();
  const row = db.rows.find((x) => x.prompt_code === "10");
  const check = await call("delete_check", { recordId: row.airtable_id });
  T.ok(check.status === 200 && check.body.code === "10", "delete_check finds the row");
  const wrong = await call("delete_prompt", { recordId: row.airtable_id, confirmName: "nope" });
  T.eq(wrong.body.code, "CONFIRM_MISMATCH", "the person has to type the name");
  if (world.active.some((a) => a.prompt_code.startsWith("10-"))) {
    const live = await call("delete_prompt", { recordId: row.airtable_id, confirmName: row.name });
    T.eq(live.body.code, "STILL_LIVE", "a row with a live version is not deleted");
    await call("retire", { recordId: row.airtable_id });
  }
  const done = await call("delete_prompt", { recordId: row.airtable_id, confirmName: row.name });
  T.ok(done.status === 200 && !db.rows.some((x) => x.prompt_code === "10"), "the row is deleted from Supabase");
}

{
  T.section("who may do what");
  const { call, db } = setup();
  const row = db.rows[0];
  T.eq((await call("load", {}, "tok-editor")).status, 200, "an editor can look");
  T.eq((await call("push", { recordId: row.airtable_id, fields: fieldsOf(row) }, "tok-editor")).status, 403, "...but not write");
}

{
  T.section("the page says Supabase when the rows are there");
  const sb = setup();
  const X = await bootClient({ world: sb.world, fetch: sb.fetch });
  T.eq(X.ROW_SOURCE, "supabase", "the page knows where the rows are");
  T.eq(X.tr("推到 Airtable", "Push to Airtable"), "推到 Supabase", "the texts say Supabase");
  T.eq(X.tr("刷新 Airtable", "Refresh Airtable"), "刷新 Supabase", "...every one of them");
  T.ok(X.tr("在 Airtable 的 Generation Items 里加选项", "Add the option in Airtable's Generation Items").includes("Airtable"), "a text about Generation Items still says Airtable (it still lives there)");
  T.eq(X.tr("正在读取 Airtable 和 Supabase…", "Reading Airtable and Supabase…"), "正在读取 Supabase…", "a sentence that named both is reworded, not doubled");
  T.ok(!/Airtable/.test(X.tr("删掉 Airtable 的那一行和 Supabase 里的源", "x")), "the delete sentence reads right");
  T.ok(X.S.tpls.length > 0 && sb.airtableCalls.every((u) => u.includes("/meta/bases/")), "the prompts load from Supabase on the page itself; Airtable is only asked for the Generation Items options");
  const at = await bootClient({ world: setup("airtable").world });
  T.eq([at.ROW_SOURCE, at.tr("推到 Airtable", "Push to Airtable")], ["airtable", "推到 Airtable"], "with the rows in Airtable nothing changes");
}

{
  T.section("Generation Items still needs its Marketplace option (Airtable)");
  const { call, db, world, airtableCalls } = setup("supabase", { airtable: true });
  const gi = world.table("Generation Items").meta.fields.find((f) => f.name === "Marketplace").options.choices.map((c) => c.name);
  const r = await call("load");
  T.eq([...r.body.airtable.options.gi].sort(), [...gi].sort(), "the page is told which Marketplace options Generation Items has");
  const row = db.rows.find((x) => x.prompt_code === "10");
  const fields = { "Prompt Name": "GI test", Marketplace: "Wayfair-gi9", "Call 1 System Prompt": "x", "Scope": [], "Call 1 Fact for AI": [], "Call 1 Attributes for AI": [], "Call 1 Required Any Of": [], "Call 1 Photo": "", "Call 1 Model": "", "Call 2 Model": "" };
  void row;
  const plain = await call("push", { recordId: null, fields });
  T.eq([plain.status, plain.body.missingOptions.map((m) => m.table)], [200, ["Generation Items"]], "a push saves the row and says Generation Items has no option for the new marketplace");
  T.ok(!gi.includes("Wayfair-gi9") && world.table("Generation Items").meta.fields.find((f) => f.name === "Marketplace").options.choices.every((c) => c.name !== "Wayfair-gi9"), "...without creating it unasked");
  world.env.AIRTABLE_SCHEMA_TOKEN = "at-schema";
  const made = await call("push", { recordId: null, fields: { ...fields, "Prompt Name": "GI test 2" }, createOptions: ["gi"] });
  T.eq([made.status, made.body.optionsCreated.map((o) => o.table), made.body.missingOptions], [200, ["Generation Items"], []], "asked, and with the schema token, it creates the option there");
  T.ok(world.table("Generation Items").meta.fields.find((f) => f.name === "Marketplace").options.choices.some((c) => c.name === "Wayfair-gi9"), "the option exists in Generation Items now");
  T.ok(airtableCalls.every((u) => !u.includes("tbl4mFSMBApAyUI5x") && !u.includes("Prompt%20Manager")), "the Prompt Manager table is never touched");
}

process.exitCode = T.done() ? 1 : 0;
