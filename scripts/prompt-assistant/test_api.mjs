// Tests of the prompt-assistant Edge Function's handler against a fake Airtable + Supabase.
//   node scripts/prompt-assistant/test_api.mjs
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../../supabase/functions/prompt-assistant/handler.ts";
import { FakeWorld, RETIRE, readBackup } from "./fakes.mjs";
import { makeKit } from "./testkit.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const backup = readBackup(ROOT);
const T = makeKit("prompt-assistant API");

function setup(extraEnv = {}) {
  const world = new FakeWorld({ backup });
  const env = { ...world.env, ...extraEnv };
  const call = async (action, payload = {}, token = "tok-admin") => {
    const req = new Request("https://x.test/functions/v1/prompt-assistant", {
      method: "POST", headers: { Authorization: token ? `Bearer ${token}` : "", "content-type": "application/json" },
      body: JSON.stringify({ action, ...payload }),
    });
    const res = await handle(req, { env: (k) => env[k], fetch: world.fetch });
    return { status: res.status, body: await res.json() };
  };
  return { world, call, env };
}
const pmRow = (world, code) => world.table("Prompt Manager").records.find((r) => r.fields["Prompt Code"] === code);
// the names the page would send for one row
function fieldsOf(world, rec, over = {}) {
  const name = (tableId, id) => world.table(tableId).records.find((r) => r.id === id)?.fields;
  const f = rec.fields;
  return {
    "Prompt Name": f["Prompt Name"], "Marketplace": f["Marketplace"],
    "Scope": (f["Scope"] ?? []).map((id) => name("tblGVQDlNrOY72evt", id)["Scope"]),
    "Call 1 System Prompt": f["Call 1 System Prompt"] ?? "", "Call 1 Optimization Preferences": f["Call 1 Optimization Preferences"] ?? "",
    "Call 1 User Template": f["Call 1 User Template"] ?? "", "Call 1 Output Schema": f["Call 1 Output Schema"] ?? "",
    "Call 1 Fact for AI": (f["Call 1 Fact for AI"] ?? []).map((id) => name("tblDgRj7l4FfFh31G", id)["Field Name"]),
    "Call 1 Attributes for AI": (f["Call 1 Attributes for AI"] ?? []).map((id) => name("tblA5TS4WcnDQZsi1", id)["Field Name"]),
    "Call 1 Required Any Of": (f["Call 1 Required Any Of"] ?? []).map((id) => name("tblDgRj7l4FfFh31G", id)["Field Name"]),
    "Call 1 Photo": f["Call 1 Photo"] ?? "", "Call 1 Model": f["Call 1 Model"] ?? "",
    "Call 2 System Prompt": f["Call 2 System Prompt"] ?? "", "Call 2 User Template": f["Call 2 User Template"] ?? "",
    "Call 2 Output Schema": f["Call 2 Output Schema"] ?? "", "Call 2 Validation Rules": f["Call 2 Validation Rules"] ?? "", "Call 2 Model": f["Call 2 Model"] ?? "",
    ...over,
  };
}

/* ---------------------------------------------------------------- auth */
{
  T.section("auth");
  const { call } = setup();
  T.eq((await call("load", {}, "")).status, 401, "no token -> 401");
  T.eq((await call("load", {}, "nope")).status, 401, "unknown token -> 401");
  const ed = await call("load", {}, "tok-editor");
  T.ok(ed.status === 200 && ed.body.me.role === "editor", "an editor may read (load)");
  T.eq((await call("docs", {}, "tok-editor")).status, 200, "...and refresh the docs");
  T.eq((await call("airtable", {}, "tok-editor")).status, 200, "...and the Airtable side");
  const off = await call("load", {}, "tok-off");
  T.ok(off.status === 403 && off.body.code === "NOT_ALLOWED", "a disabled account is refused");
  const rv = await call("load", {}, "tok-reviewer");
  T.ok(rv.status === 403 && rv.body.code === "NOT_ALLOWED", "a reviewer is refused, even for reading");
  T.eq((await call("docs", {}, "tok-reviewer")).status, 403, "...docs too");
  for (const a of ["save", "delete_doc", "push", "publish", "retire", "delete_check", "delete_prompt"]) {
    const w = await call(a, { docs: [] }, "tok-editor");
    T.ok(w.status === 403 && w.body.code === "NOT_ADMIN", "an editor cannot " + a + " (admin only)");
  }
  const bad = await call("nonsense");
  T.ok(bad.status === 400 && /不认识/.test(bad.body.error), "unknown action -> 400");
  const w = setup();
  const res = await handle(new Request("https://x.test/", { method: "OPTIONS" }), { env: (k) => w.env[k], fetch: w.world.fetch });
  T.ok(res.status === 200 && res.headers.get("Access-Control-Allow-Origin") === "*", "CORS preflight answered without auth");
}

/* ---------------------------------------------------------------- load */
{
  T.section("load");
  const { world, call } = setup();
  const r = await call("load");
  T.eq(r.status, 200, "load ok");
  T.eq(r.body.me.role, "admin", "caller is reported");
  T.eq(r.body.docs, [], "no docs yet");
  const a = r.body.airtable;
  T.eq(a.prompts.length, backup.pm.length, "every Prompt Manager row is returned");
  T.ok(a.prompts.every((p) => !("Live Info" in p.fields) && "Live Summary" in p.fields), "the huge Live Info is replaced by a short summary");
  T.ok(JSON.stringify(a.prompts).length < 120_000, "payload is small: " + JSON.stringify(a.prompts).length + " bytes");
  T.eq(a.facts.length, backup.facts.length, "fact fields");
  T.eq(a.attrs.length, backup.attrs.length, "attribute fields");
  T.ok(a.taxonomy.some((t) => t.scope === RETIRE), "the REMOVE (retire) taxonomy row is included");
  T.eq(a.options.pm, backup.schema.find((t) => t.name === "Prompt Manager").fields.find((f) => f.name === "Marketplace").options.choices.map((c) => c.name), "Marketplace options of Prompt Manager");
  T.ok(a.options.gi.length > 0 && a.options.bt === undefined && a.options.c1model.length > 0 && a.options.photo.length === 3, "other option lists (Batches is not one of them)");
  T.ok(r.body.marketplaces.includes("Wayfair") && r.body.marketplaces.includes("Home Depot"), "production marketplaces listed");
  T.ok(r.body.marketplaces.includes("website-wholesale"), "the permanent custom marketplace (Wholesale) is a production marketplace too");
  T.eq(r.body.capabilities.createOptions, false, "no schema token -> options cannot be created");
  world.pageSize = 3;
  const paged = await call("airtable");
  T.eq(paged.body.airtable.prompts.length, backup.pm.length, "pagination: every page is read");
  const w2 = setup({ AIRTABLE_SCHEMA_TOKEN: "at-schema" });
  T.eq((await w2.call("load")).body.capabilities.createOptions, true, "schema token configured -> createOptions true");
}

/* ---------------------------------------------------------------- docs */
{
  T.section("save / docs / delete_doc");
  const { call } = setup();
  const doc = (key, body, baseRev = 0, kind = "prompt") => ({ kind, key, baseRev, body });
  let r = await call("save", { docs: [doc("p1", { name: "A", airtableId: "recAAAAAAAAAAAA" }), doc("b1", { text: "x" }, 0, "block")] });
  T.eq(r.body.saved.map((s) => s.rev), [1, 1], "new documents are saved at rev 1");
  r = await call("save", { docs: [doc("p1", { name: "A2", airtableId: "recAAAAAAAAAAAA" }, 1)] });
  T.eq(r.body.saved, [{ kind: "prompt", key: "p1", rev: 2 }], "a save from the current rev bumps it");
  r = await call("save", { docs: [doc("p1", { name: "mine" }, 1), doc("b1", { text: "y" }, 1, "block")] });
  T.eq(r.body.conflicts.map((c) => c.reason + c.rev), ["rev2"], "a stale save is a conflict carrying the current rev");
  T.eq(r.body.conflicts[0].body.name, "A2", "...and the current copy");
  T.eq(r.body.saved.map((s) => s.key), ["b1"], "the other document in the batch still saved");
  r = await call("save", { docs: [doc("p1", { name: "again" }, 0)] });
  T.eq(r.body.conflicts[0].reason, "exists", "creating something that already exists is reported");
  r = await call("save", { docs: [doc("ghost", { name: "x" }, 3)] });
  T.eq(r.body.conflicts[0].reason, "deleted", "saving over a document that no longer exists is reported");
  r = await call("save", { docs: [doc("p9", { name: "dup", airtableId: "recAAAAAAAAAAAA" })] });
  T.eq(r.body.conflicts[0].reason, "duplicate", "a second document for the same Airtable row is refused");
  T.eq((await call("save", { docs: [{ kind: "nope", key: "x", body: {} }] })).status, 400, "unknown kind -> 400");
  T.eq((await call("save", { docs: [{ kind: "prompt", key: "x", body: "str" }] })).status, 400, "body must be an object -> 400");
  T.eq((await call("save", { docs: [] })).status, 400, "empty batch -> 400");
  T.eq((await call("save", { docs: [{ kind: "prompt", key: "a\"onclick=x", baseRev: 0, body: {} }] })).status, 400, "a document key with odd characters -> 400");
  const big = await call("save", { docs: [doc("big", { t: "x".repeat(900_000) })] });
  T.eq(big.status, 413, "an oversized document is refused");
  r = await call("docs");
  T.eq(r.body.docs.map((d) => d.key + "@" + d.rev), ["b1@2", "p1@2"], "docs lists what is stored (with revs)");
  T.ok(r.body.docs.every((d) => d.updatedBy === "Admin Tester"), "...and who saved it");
  r = await call("delete_doc", { kind: "prompt", key: "p1", baseRev: 1 });
  T.eq(r.body, { deleted: false, reason: "rev", rev: 2 }, "delete with a stale rev is refused");
  r = await call("delete_doc", { kind: "prompt", key: "p1", baseRev: 2 });
  T.eq(r.body, { deleted: true }, "delete with the current rev works");
}

/* ---------------------------------------------------------------- push */
{
  T.section("push: validation");
  const { world, call } = setup();
  const wf = pmRow(world, 10);
  const n0 = world.table("Prompt Manager").records.length;
  let r = await call("push", { recordId: wf.id, fields: fieldsOf(world, wf, { "Call 1 Fact for AI": ["no_such_fact"] }) });
  T.ok(r.status === 422 && /no_such_fact/.test(r.body.error), "an unknown fact name is refused with its name");
  r = await call("push", { recordId: wf.id, fields: fieldsOf(world, wf, { "Call 1 Model": "gpt-99" }) });
  T.ok(r.status === 422 && /Call 1 Model/.test(r.body.error), "a model that is not an Airtable option is refused");
  r = await call("push", { recordId: wf.id, fields: fieldsOf(world, wf, { "Prompt Name": "  " }) });
  T.eq(r.status, 422, "empty Prompt Name -> 422");
  r = await call("push", { recordId: wf.id, fields: fieldsOf(world, wf, { "Marketplace": "bad/name" }) });
  T.eq(r.status, 422, "odd Marketplace characters -> 422");
  r = await call("push", { recordId: wf.id, fields: fieldsOf(world, wf, { "Scope": [RETIRE, "All"] }) });
  T.eq(r.status, 422, "REMOVE cannot be combined with another scope");
  r = await call("push", { recordId: "nope", fields: fieldsOf(world, wf) });
  T.eq(r.status, 400, "malformed recordId -> 400");
  T.eq(world.table("Prompt Manager").records.length, n0, "nothing was written by any of the refused pushes");
  T.ok(!world.calls.some((c) => ["POST", "PATCH"].includes(c.method) && c.url.includes("api.airtable.com")), "...no Airtable write was even attempted");
}
{
  T.section("push: update an existing row");
  const { world, call } = setup();
  const wf = pmRow(world, 10);
  const before = JSON.parse(JSON.stringify(wf.fields));
  const fields = fieldsOf(world, wf, { "Call 1 System Prompt": "NEW TEXT", "Call 1 Model": "" });
  const r = await call("push", { recordId: wf.id, fields });
  T.eq(r.status, 200, "update ok");
  T.eq(pmRow(world, 10).fields["Call 1 System Prompt"], "NEW TEXT", "the text was written");
  T.ok(!("Call 1 Model" in pmRow(world, 10).fields), "a blank select clears the cell");
  T.eq(pmRow(world, 10).fields["Scope"], before["Scope"], "linked Scope is written back as the same record ids");
  T.eq(pmRow(world, 10).fields["Call 1 Fact for AI"].slice().sort(), before["Call 1 Fact for AI"].slice().sort(), "facts map name -> id");
  for (const k of ["Live Status", "Live Info", "Synced At", "Publish", "Prompt Code"]) T.eq(pmRow(world, 10).fields[k], before[k], `${k} is untouched`);
  T.ok(!("Live Info" in r.body.record.fields) && "Live Summary" in r.body.record.fields, "the response record is compact");
  const patch = world.calls.find((c) => c.method === "PATCH");
  T.ok(!("typecast" in patch.body), "no typecast when no new option is needed");
  T.ok(Object.keys(patch.body.fields).every((k) => k !== "Publish" && !k.startsWith("Live") && k !== "Synced At"), "only input fields are sent");
}
{
  T.section("push: new row and a new Marketplace option");
  const { world, call } = setup();
  const wf = pmRow(world, 10);
  const fields = fieldsOf(world, wf, { "Prompt Name": "Wayfair-zz1", "Marketplace": "Wayfair-zz1" });
  let r = await call("push", { recordId: null, fields });
  T.ok(r.status === 409 && r.body.code === "OPTION_MISSING", "a new marketplace without the schema token is refused with a clear reason");
  T.eq(r.body.missing, [{ table: "Prompt Manager", value: "Wayfair-zz1" }], "...naming what to add");
  T.ok(!world.calls.some((c) => c.method === "POST" && c.url.includes("/Prompt%20Manager") ), "...and nothing was written");

  const s = setup({ AIRTABLE_SCHEMA_TOKEN: "at-schema" });
  const f2 = fieldsOf(s.world, pmRow(s.world, 10), { "Prompt Name": "Wayfair-zz1", "Marketplace": "Wayfair-zz1" });
  const before = s.world.table("Prompt Manager").records.length;
  r = await s.call("push", { recordId: null, fields: f2 });
  T.eq(r.status, 200, "with the schema token the row is created");
  T.eq(s.world.table("Prompt Manager").records.length, before + 1, "one new row");
  T.ok(Number.isInteger(r.body.record.fields["Prompt Code"]), "Airtable assigned a Prompt Code: " + r.body.record.fields["Prompt Code"]);
  T.ok(s.world.table("Prompt Manager").meta.fields.find((f) => f.name === "Marketplace").options.choices.some((c) => c.name === "Wayfair-zz1"), "the Marketplace option now exists in Prompt Manager");
  T.eq(r.body.optionsCreated, [{ table: "Prompt Manager", value: "Wayfair-zz1" }], "reported as created");
  T.eq(r.body.missingOptions.map((m) => m.table), ["Generation Items"], "Generation Items still lacks it (not requested); Batches is not checked");
  const auth = s.world.calls.filter((c) => c.method === "POST" && c.url.includes("Prompt%20Manager") ).map((c) => c.headers.authorization);
  T.ok(!s.world.calls.some((c) => c.method === "POST" && c.headers.authorization === "Bearer at-main" && c.body?.typecast), "the main token never sends typecast");
  r = await s.call("push", { recordId: r.body.record.id, fields: f2, createOptions: ["gi", "bt"] });   // "bt" is ignored: Batches is not touched
  T.eq(r.status, 200, "second push (update) with createOptions");
  T.eq(r.body.missingOptions, [], "no options missing any more");
  T.ok(s.world.table("Generation Items").meta.fields.find((f) => f.name === "Marketplace").options.choices.some((c) => c.name === "Wayfair-zz1"), "option created in Generation Items");
  T.ok(!s.world.table("Batches").meta.fields.find((f) => f.name === "Marketplace").options.choices.some((c) => c.name === "Wayfair-zz1"), "nothing is created in Batches");
  T.eq([s.world.table("Generation Items").records.length, s.world.table("Batches").records.length], [0, 0], "the throwaway records were deleted again");
  // creation refused by Airtable: reported as a warning, push still succeeded
  const s2 = setup({ AIRTABLE_SCHEMA_TOKEN: "at-schema" });
  s2.world.schemaTokenCanCreate = false;
  const f3 = fieldsOf(s2.world, pmRow(s2.world, 10), { "Prompt Name": "Wayfair-zz2", "Marketplace": "Wayfair-zz2" });
  r = await s2.call("push", { recordId: null, fields: f3 });
  T.eq(r.status, 409, "if Airtable will not create the option for the schema token either: 409 (nothing half-done)");
}
{
  T.section("push: locked field / vanished row");
  const { world, call } = setup();
  const wf = pmRow(world, 10);
  world.lockedFields.add("Call 1 Photo");
  let r = await call("push", { recordId: wf.id, fields: fieldsOf(world, wf, { "Call 1 Photo": "Never attach" }) });
  T.ok(r.status === 422 && r.body.code === "FIELD_NOT_WRITABLE" && r.body.field === "Call 1 Photo", "a field the token may not write is named");
  world.lockedFields.clear();
  r = await call("push", { recordId: "recDOESNOTEXIST00", fields: fieldsOf(world, wf) });
  T.ok(r.status === 404 && r.body.code === "RECORD_GONE", "a row deleted in Airtable meanwhile -> RECORD_GONE");
}

/* ---------------------------------------------------------------- publish / retire / delete */
{
  T.section("publish");
  const { world, call } = setup({ AIRTABLE_SCHEMA_TOKEN: "at-schema" });
  const wf = pmRow(world, 10);
  const mk = await call("push", { recordId: null, fields: fieldsOf(world, wf, { "Prompt Name": "Wayfair-pub1", "Marketplace": "Wayfair-xingyuan" }) });
  const id = mk.body.record.id, code = mk.body.record.fields["Prompt Code"];
  let r = await call("publish", { recordId: id });
  T.ok(r.status === 200 && r.body.ok && r.body.status === "Active", "publish -> Live Status Active");
  T.ok(/Call 1 v\d+ \/ Call 2 v\d+/.test(r.body.summary), "the summary carries the versions: " + r.body.summary.split("\n")[0]);
  T.ok(world.active.some((a) => a.prompt_code === `${code}-select`), "the versions are live in the fake Supabase");
  T.eq(world.table("Prompt Manager").records.find((x) => x.id === id).fields["Publish"], false, "Publish is reset by sync-prompts");
  const sync = world.calls.find((c) => c.url.endsWith("/functions/v1/sync-prompts"));
  T.eq([sync.body.marketplace, sync.body.published_by_name], ["Wayfair-xingyuan", "Admin Tester"], "sync-prompts is called for that marketplace, naming the admin");
  // somebody else's tick in the same marketplace blocks it
  const other = world.table("Prompt Manager").records.find((x) => x.id !== id && x.fields["Marketplace"] === "Wayfair-xingyuan");
  other.fields["Publish"] = true;
  r = await call("publish", { recordId: id });
  T.ok(r.status === 409 && r.body.code === "OTHERS_PENDING" && r.body.rows.length === 1, "another row ticked in the same marketplace -> refused, nothing published");
  other.fields["Publish"] = false;
  // a publish that fails in sync-prompts is reported, not hidden
  await call("push", { recordId: id, fields: fieldsOf(world, wf, { "Prompt Name": "Wayfair-pub1", "Marketplace": "Wayfair-xingyuan", "Call 1 System Prompt": "" }) });
  r = await call("publish", { recordId: id });
  T.ok(r.status === 200 && r.body.ok === false && /Publish failed/.test(r.body.liveInfoHead), "a failed publish comes back as ok:false with the reason");
}
{
  T.section("retire, delete_check, delete_prompt");
  const { world, call } = setup();
  const am = pmRow(world, 12);                   // a live production prompt in the backup
  let r = await call("delete_check", { recordId: am.id });
  T.ok(r.body.active.length === 2 && r.body.code === "12", "delete_check: Amazon-all has live versions " + JSON.stringify(r.body.active.map((a) => a.prompt_code)));
  r = await call("delete_prompt", { recordId: am.id, confirmName: "wrong" });
  T.eq(r.body.code, "CONFIRM_MISMATCH", "delete needs the exact Prompt Name");
  r = await call("delete_prompt", { recordId: am.id, confirmName: am.fields["Prompt Name"] });
  T.ok(r.status === 409 && r.body.code === "STILL_LIVE", "a live prompt cannot be deleted");
  T.ok(world.table("Prompt Manager").records.some((x) => x.id === am.id), "...and the row is still there");
  r = await call("retire", { recordId: am.id });
  T.ok(r.status === 200 && r.body.ok && /^Retired\./.test(r.body.summary), "retire -> Retired");
  T.eq(pmRow(world, 12).fields["Scope"].length, 1, "the row's Scope is now just the REMOVE row");
  T.ok(!world.active.some((a) => a.prompt_code.startsWith("12-")), "its versions are no longer active");
  r = await call("delete_check", { recordId: am.id });
  T.eq(r.body.active, [], "delete_check: nothing live after retire");
  // the page deletes its source doc in the same call
  await call("save", { docs: [{ kind: "prompt", key: "p-am", baseRev: 0, body: { airtableId: am.id, name: "Amazon-all" } }] });
  r = await call("delete_prompt", { recordId: am.id, confirmName: am.fields["Prompt Name"], docKind: "prompt", docKey: "p-am", docBaseRev: 1 });
  T.ok(r.status === 200 && r.body.deleted === true && r.body.doc.deleted === true, "retired prompt deleted, together with its source document");
  T.ok(!world.table("Prompt Manager").records.some((x) => x.id === am.id), "the Airtable row is gone");
  r = await call("delete_prompt", { recordId: am.id, confirmName: "x" });
  T.eq(r.body.code, "RECORD_GONE", "deleting it again reports RECORD_GONE");
  // a block of rows that never went live can be deleted straight away
  const never = pmRow(world, 22);
  r = await call("delete_check", { recordId: never.id });
  T.eq(r.body.active, [], "a row that was never published has nothing live");
  r = await call("retire", { recordId: pmRow(world, 24).id });
  T.ok(r.body.ok, "retire another row (a test copy)");
}

process.exitCode = T.done() ? 1 : 0;
