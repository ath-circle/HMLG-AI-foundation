// node scripts/test_content_import.mjs
// Parsers of the Content Import tab (web/listing-generator/content-parse.js) on small
// hand-made sheets shaped like the real New Arrival / New Template files, plus checks
// that the page, module, function and SQL are wired together. Touches nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { parseNewArrival, parseTemplate, monthFromFileName, detectKind, ParseError } =
  await import(pathToFileURL(path.join(ROOT, "web/listing-generator/content-parse.js")).href);

let passed = 0;
const ok = (cond, name) => { assert.ok(cond, name); passed++; console.log("  ok:", name); };
const eq = (a, b, name) => { assert.deepEqual(a, b, name); passed++; console.log("  ok:", name); };
const section = (s) => console.log("\n" + s);

// ---------------------------------------------------------------
section("New Arrival");
const NA_HEAD = ["Item No.", "Description", "Unit Price", "Promotional Price", "Setup Size", "Features", null, "Collection Name", "Collection Marketing Copy", "Product Marketing Copy", "Selling Features & Benefits", "Style#1"];
const row = (o) => NA_HEAD.map((h, i) => (o[i] === undefined ? null : o[i]));
const na = [
  NA_HEAD,
  row({ 6: "*封面左上方小图" }),                                        // only the note: a separator
  row({ 0: "4222BEG-1", 1: "Dining Chair", 7: "Kubo", 9: "Chair copy", 10: "Easy – one\nSoft – two\n\n", 11: "Modern" }),
  row({ 0: "4223BEG-1", 7: "Calma", 9: "Chair two", 10: "Only – one" }),   // a new name, no blank line before it
  row({ 1: "Dining Chair", 2: "99" }),                                    // a continuation row
  row({}),
  row({ 0: "2501K-1CK*", 7: "Solas", 8: "Warm bedroom copy", 9: "Bed copy", 10: "LED – glow" }),
  row({ 0: "2501-4", 9: "Night stand copy", 10: "USB – ports" }),
  row({ 0: "2501-1*4", 1: "4pc Set" }),                                   // a set row: no copy
  row({ 0: "2501-4", 9: "Night stand copy" }),                            // the same model again
  row({}),
  row({ 0: "5000-1", 9: "Orphan copy" }),                                 // a block with no name
];
const r1 = parseNewArrival(na);
eq(r1.items.map((i) => i.model), ["4222BEG-1", "4223BEG-1", "2501K-1CK*", "2501-4", "5000-1"], "items are the models that carry copy; the set row is not one");
eq(r1.items[0].features, ["Easy – one", "Soft – two"], "Selling Features split on line breaks, empty lines dropped");
eq(r1.blocks.map((b) => b.collection_name), ["Kubo", "Calma", "Solas", null], "a different Collection Name starts a new block with no blank line");
eq(r1.blocks[2].members, ["2501K-1CK*", "2501-4", "2501-1*4"], "set rows count as members of their block");
eq(r1.blocks[2].copy, "Warm bedroom copy", "collection copy is the block's first non-empty one");
eq(r1.blocks[0].members, ["4222BEG-1"], "the first collection holds only its own model");
ok(r1.warnings.length === 0 && r1.stats.withoutCopy === 1, "the same model twice is not a conflict; one model has no copy");
ok(r1.items.filter((i) => i.model === "2501-4").length === 1, "a repeated model is one item");
const conflict = parseNewArrival([NA_HEAD, row({ 0: "A-1", 9: "one" }), row({ 0: "A-1", 9: "two" })]);
eq(conflict.warnings.map((w) => w.code), ["na.conflict"], "two different copies for one model warn, the first wins");
eq(conflict.items[0].copy, "one", "...and the first is kept");
try { parseNewArrival([["Item No.", "Description"], []]); ok(false, "missing columns throw"); }
catch (e) { ok(e instanceof ParseError && e.code === "na.missingCols", "a sheet without Product Marketing Copy is refused with a coded error"); }

// ---------------------------------------------------------------
section("New Template");
const pad = (a, n) => { const r = a.slice(); while (r.length < n) r.push(null); return r; };
const W = 10;
const casegood = [
  pad(["Category", "Bedroom/Youth", null, null, null, null, null, null, "DINING", null], W),
  pad(["Filter", "Style", null, "Color", "Bed Size", "Other Features", null, null, "Style", "Seating Capacity"], W),
  pad(["Model#", "Style_1", "Style_2", "Color_1", null, "Other 1", "Other 2", null, "Style_1", null], W),
  pad(["1603GY-1*", "Traditional", "Transitional", "gray", "Eastern King", "Nailhead Trim", null, null, null, null], W),
  pad(["6022WH-36", null, null, null, null, null, null, null, "Rustic", 4], W),
  pad(["9999-1", null, null, null, null, null, null, null, null, null], W),
];
const seating = [
  pad(["Category", "Seating"], 6),
  pad(["Filters", "Style", null, "Upholstery Material", "Type", "Other Features"], 6),
  pad(["Model #", "Style_1", "Style_2", "Fabric Type", "Reclining Type", "Other_1"], 6),
  pad(["8504-F385", "Mid-Century Modern", "Nonsense Style", "boucle", "Manual Reclining", "Floor Glides"], 6),
];
const values = [
  pad(["Dining", null, null, "Bedroom/Youth", null, null, null, "Seating", null, null, null], 11),
  pad(["Style", "Seating Capacity", null, "Style", "Bed Size", "Other", "Color", "Style", "Upholstery Material", "Type", "Design"], 11),
  pad(["Rustic", 2, null, "Traditional", "California King", "Nailhead Trim", "Beige", "Mid-Century Modern", "Boucle", "Manual Reclining", "Power"], 11),
  pad(["Glam", 4, null, "Transitional", "Eastern King", null, null, "Coastal", null, "Stationary", null], 11),
];
const t1 = parseTemplate({ Casegood: casegood, Seating: seating, Values: values });
const byModel = Object.fromEntries(t1.rows.map((r) => [r.model, r]));
eq(t1.rows.map((r) => r.model), ["1603GY-1*", "6022WH-36", "8504-F385"], "products with at least one value; the empty row is skipped");
eq(t1.stats.emptyRows, 1, "...and counted");
eq(byModel["1603GY-1*"].values.map((v) => [v.attr, v.slot, v.value]),
  [["Style", "Style_1", "Traditional"], ["Style", "Style_2", "Transitional"], ["Color", "Color_1", "gray"], ["Bed Size", "Bed Size", "Eastern King"], ["Other Features", "Other 1", "Nailhead Trim"]],
  "group names carry across their slots; the number of slots is the template's");
ok(byModel["1603GY-1*"].category === "Bedroom/Youth" && byModel["6022WH-36"].category === "Dining", "the category comes from the block the values are in (DINING -> Dining)");
ok(byModel["1603GY-1*"].values.find((v) => v.attr === "Color").off === true, "a value with no option in a list that exists is flagged off");
ok(!byModel["1603GY-1*"].values.find((v) => v.attr === "Bed Size").off, "a non-breaking space in a value matches the option");
ok(byModel["8504-F385"].values.find((v) => v.slot === "Fabric Type").value === "Boucle", "a value is written with the option's spelling (case-insensitive match)");
ok(byModel["8504-F385"].values.find((v) => v.value === "Nonsense Style").off === true, "an off-list Seating style is flagged");
ok(!byModel["8504-F385"].values.find((v) => v.slot === "Other_1").off, "an attribute with no Values list is never flagged");
ok(byModel["6022WH-36"].values.find((v) => v.attr === "Seating Capacity").value === "4", "numbers become text");
const opt = (c, a, v) => t1.options.find((o) => o.category === c && o.attribute === a && o.value === v);
ok(opt("Bedroom/Youth", "Bed Size", "Eastern King")?.raw === "Eastern King", "an option keeps its exact dropdown spelling (non-breaking space) for export");
ok(opt("Bedroom/Youth", "Other Features", "Nailhead Trim"), "\"Other\" in Values is the template's Other Features");
ok(opt("Dining", "Seating Capacity", "2") && opt("Bedroom/Youth", "Bed Size", "California King"), "\"Bed Size\" / \"Seating Capacity\" are not mistaken for category prefixes");
ok(t1.warnings.some((w) => w.code === "tpl.optionsUnused" && /Seating \/ Design/.test(w.list)), "an options list with no column is reported, not dropped");
try { parseTemplate({ Values: values }); ok(false, "no sheets throws"); }
catch (e) { ok(e instanceof ParseError && e.code === "tpl.noSheets", "a workbook with neither Casegood nor Seating is refused"); }

// ---------------------------------------------------------------
section("File names and kinds");
eq(monthFromFileName("2026_8 New Arrival.xlsx"), "2026-08", "2026_8 -> 2026-08");
eq(monthFromFileName("2026-10_new template_(2).xlsx"), "2026-10", "2026-10_ -> 2026-10");
eq(monthFromFileName("2026_9 New Arrival - Carol - approved V2.xlsx"), "2026-09", "a long name still gives its month");
eq(monthFromFileName("notes.xlsx"), "", "no month in the name -> empty");
eq(detectKind(["new arrival", "Sheet1"]), "NEW_ARRIVAL", "a new arrival sheet");
eq(detectKind(["Casegood", "Seating", "Values"]), "NEW_TEMPLATE", "Casegood / Seating");
eq(detectKind(["new arrival", "Values", "Sheet1"]), "NEW_ARRIVAL", "a New Arrival that also carries a Values sheet is still a New Arrival");
eq(detectKind(["Sheet1"]), null, "anything else is not recognised");

// ---------------------------------------------------------------
section("Wiring");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const page = read("web/listing-generator.html");
ok(/<button class="tab-btn hidden" id="tabContent"/.test(page) && page.includes('id="contentCard"'), "the page has a Content Import tab that starts hidden, and its card");
ok(/\$\("tabContent"\)\.classList\.toggle\("hidden", !isEditorUp\)/.test(page), "the tab is shown to editors and admins only");
ok(page.includes("import { initContentImport } from '/listing-generator/content-import.js'") && page.includes("/functions/v1/import-content"), "the page imports the module and points it at import-content");
const fn = read("supabase/functions/import-content/index.ts");
ok(/EDITOR_ROLES = \["editor", "admin"\]/.test(fn) && /status\)?\s*:?\s*403|, 403\)/.test(fn), "import-content refuses anyone but editor / admin");
for (const a of ["stage", "list", "preview", "apply", "discard"]) ok(fn.includes(`action === "${a}"`), `import-content handles "${a}"`);
const sql = read("sql/95_content_import.sql");
ok(/function ci_preview\(/.test(sql) && /ci_preview\(v_id\)/.test(sql), "ci_stage computes and stores the preview that the function's preview action returns");
for (const f of ["ci_stage", "ci_apply", "ci_discard"]) {
  ok(fn.includes(f) && new RegExp(`function ${f}\\(`).test(sql), `${f} exists in the SQL and is called by the function`);
}
ok(/revoke all on function[^;]*ci_apply[^;]*from public, anon, authenticated/.test(sql) && /grant execute on function[^;]*ci_apply[^;]*to service_role/.test(sql), "the SQL functions are for service_role only");
ok(!/drop table (?!if exists _ci_)|drop (column|view|function)/i.test(sql) && !/alter table product_info_master\s+drop/i.test(sql), "the migration drops nothing that exists (only its own temp tables inside ci_apply)");
ok(/DRAFT:/.test(sql) && /DRAFT:/.test(fn), "a draft batch is refused in SQL and the function reports it");

console.log(`\nContent import: ${passed} passed`);
