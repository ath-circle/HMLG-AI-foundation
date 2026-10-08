// node scripts/test_content_import.mjs
// Parsers of the Content Import tab (web/wholesale-generator/content-parse.js) on small
// hand-made sheets shaped like the real New Arrival / New Template files, plus checks
// that the page, module, function and SQL are wired together. Touches nothing.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { parseNewArrival, parseTemplate, monthFromFileName, detectKind, ParseError } =
  await import(pathToFileURL(path.join(ROOT, "web/wholesale-generator/content-parse.js")).href);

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
section("Export: New Arrival sheet");
const { buildNewArrivalAoA, headerRows, readSharedStrings, placeProducts, fillSheetXml, fillTemplate, ExportError } =
  await import(pathToFileURL(path.join(ROOT, "web/wholesale-generator/content-export.js")).href);
const exData = {
  products: [
    { model: "4222BEG-1", found: true, description: "Dining Chair", unit_price: 99, promo_price: null, setup_size: "24 x 25", collection_copy: "Kubo copy", product_copy: "Chair copy", selling_features: ["Easy – one", "Soft – two"], style: [{ slot: "Style_1", value: "Modern" }, { slot: "Style_2", value: "Transitional" }], color: [{ slot: "Color_1", value: "Beige" }] },
    { model: "4222BEG-2", found: true, description: "Dining Chair", unit_price: 99, product_copy: "Chair copy two", selling_features: [], style: null, color: null, collection_copy: "Kubo copy" },
    { model: "2501-1*4", found: true, description: "4pc Set", unit_price: 999, product_copy: null, selling_features: [], collection_copy: null },
    { model: "NOPE-1", found: false },
  ],
  blocks: [{ name: "Kubo", models: ["4222BEG-1", "4222BEG-2"] }, { name: "Solas", models: ["2501-1*4", "NOPE-1"] }],
};
const na2 = buildNewArrivalAoA(exData);
eq(na2.aoa[0][9], "Product Marketing Copy", "the header is the New Arrival's own, 17 columns");
eq(na2.aoa[1].slice(7, 11), ["Kubo", "Kubo copy", "Chair copy", "Easy – one\nSoft – two"], "Collection Name and copy sit on the block's first row, features joined by line breaks");
eq(na2.aoa[1].slice(11, 15), ["Modern", "Transitional", null, "Beige"], "Style#1-3 and Color#1-3 come from the stored slots");
eq(na2.aoa[2].slice(7, 9), [null, null], "later rows of a block carry no name or copy");
eq(na2.aoa[3], [], "blocks are separated by a blank row");
eq(na2.aoa[4].slice(7, 10), ["Solas", null, null], "a block with no copy keeps its name; a set has no product copy");
eq(na2.stats.notFound, ["NOPE-1"], "a model that is not in the catalog is reported");

section("Export: filling a New Template");
const sstXml = '<sst>' + ["Bedroom/Youth", "Style", "Color", "Model#", "Style_1", "Stale", "Style_2", "Color_1", "Color_2", "OLD-1"].map((x) => `<si><t>${x}</t></si>`).join("") + '</sst>';
const S = (i) => `t="s"><v>${i}</v>`;
const sheet = '<?xml version="1.0"?><worksheet xmlns="x"><dimension ref="A1:E5"/><sheetViews><sheetView/></sheetViews><cols><col min="1" max="1" style="24"/><col min="2" max="5" style="25"/></cols><sheetData>' +
  `<row r="1"><c r="B1" ${S(0)}</c></row>` +
  `<row r="2"><c r="B2" ${S(1)}</c><c r="D2" ${S(2)}</c><c r="E2" ${S(5)}</c></row>` +
  `<row r="3"><c r="A3" ${S(3)}</c><c r="B3" ${S(4)}</c><c r="C3" ${S(6)}</c><c r="D3" ${S(7)}</c><c r="E3" ${S(8)}</c></row>` +
  `<row r="4"><c r="A4" s="9" ${S(9)}</c><c r="B4" s="7" ${S(1)}</c></row>` +
  `<row r="5"><c r="A5" s="9" ${S(9)}</c></row>` +
  '</sheetData><mergeCells count="1"><mergeCell ref="D2:E2"/></mergeCells><dataValidations count="1"><dataValidation sqref="B4:B9"/></dataValidations></worksheet>';
const sst = readSharedStrings(sstXml);
const head = headerRows(sheet, sst, 3);
eq(head[2].slice(0, 5), ["Model#", "Style_1", "Style_2", "Color_1", "Color_2"], "header rows are read through the shared strings");
ok(!head[1][4], "a merged range's hidden cells are not read (a stale 'Stale' under Color)");
const products = [
  { model: "1603GY-1*", found: true, sheet: "Casegood", category: "Bedroom/Youth", values: [
    { attr: "Color", slot: "Color_2", value: "Gray" }, { attr: "Style", slot: "Style_1", value: "Traditional" }, { attr: "Style", slot: "Style_2", value: "Transitional" }] },
  { model: "X-1", found: true, sheet: "Casegood", category: "Bedroom/Youth", values: [{ attr: "Bed Size", slot: "Bed Size", value: "Queen" }, { attr: "Style", slot: "Style_1", value: "4" }] },
  { model: "NOPE", found: false },
];
const exportsList = [{ category: "Bedroom/Youth", attribute: "Color", value: "Gray", export_value: "Gr ay" }];
const files = {
  "xl/workbook.xml": '<workbook><sheets><sheet name="Casegood" sheetId="5" r:id="rId1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/sharedStrings.xml": sstXml, "xl/worksheets/sheet1.xml": sheet, "xl/styles.xml": "<styleSheet/>",
};
const FakeZip = (store) => ({
  file: (p, c) => (c === undefined ? (store.has(p) ? { async: async () => store.get(p) } : null) : (store.set(p, c), undefined)),
  generateAsync: async () => store,
});
const FakeJSZip = { loadAsync: async (f) => FakeZip(new Map(Object.entries(f))) };
const filled = await fillTemplate(FakeJSZip, files, { products, exports: exportsList });
const out = filled.bytes.get("xl/worksheets/sheet1.xml");
ok(/<row r="4"><c r="A4"/.test(out), "the first data row is the first product, in column A");
ok(/<c r="A4" s="9" t="inlineStr"><is><t xml:space="preserve">1603GY-1\*<\/t>/.test(out), "a cell takes the style the template already used in that column's data rows");
ok(!out.includes("OLD-1") && !/<c r="A5" s="9" t="s">/.test(out), "the old data rows are gone");
ok(/<c r="B4" s="7" t="inlineStr"><is><t xml:space="preserve">Traditional<\/t>/.test(out) && /<c r="C4" s="25" t="inlineStr"><is><t xml:space="preserve">Transitional<\/t>/.test(out), "Style_1 / Style_2 land in B and C; a column with no data style falls back to its column style");
ok(/<c r="E4" s="25" t="inlineStr"><is><t xml:space="preserve">Gr ay<\/t>/.test(out), "Color_2 lands in E and is written with the dropdown's own spelling (non-breaking space)");
ok(/<c r="B5" s="7"><v>4<\/v><\/c>/.test(out), "a number is written as a number");
ok(out.includes('<mergeCell ref="D2:E2"/>') && out.includes('<dataValidation sqref="B4:B9"/>') && out.includes('<cols>') && out.includes('<row r="2">'), "merged cells, validations, column definitions and the header rows are untouched");
ok(out.includes('<dimension ref="A1:E5"/>'), "the dimension covers the new rows");
eq(filled.stats.notFound, ["NOPE"], "a model not in the catalog is reported, not written");
eq(filled.stats.unplaced.map((u) => `${u.model}/${u.attr}`), ["X-1/Bed Size"], "a value with no column in this template is reported, not dropped silently");
eq(filled.stats.products, 2, "two products written");
try { await fillTemplate(FakeJSZip, { ...files, "xl/worksheets/sheet1.xml": sheet.replace(`<c r="A3" ${S(3)}</c>`, "") }, { products }); ok(false, "no header throws"); }
catch (e) { ok(e instanceof ExportError && e.code === "tplx.noHeader", "a sheet whose A3 is not Model# is refused"); }
const two = fillSheetXml(sheet, [new Map([[0, "A"]]), new Map([[0, "B"]]), new Map([[0, "C"]])], 4);
ok(/<row r="6">/.test(two) && two.includes('<dimension ref="A1:E6"/>'), "more rows than the template had extend it");
const none = fillSheetXml(sheet, [], 4);
ok(!/<row r="4"/.test(none) && none.includes('<dimension ref="A1:E3"/>'), "no products leaves only the header rows");

// ---------------------------------------------------------------
section("Wiring");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
// The Content Import tab belongs to the Wholesale Generator (editor / admin only), not the Listing Generator.
const page = read("web/wholesale-generator.html");
ok(/<button class="tab-btn" id="tabContent"/.test(page) && page.includes('id="contentCard"'), "the Wholesale Generator has a Content Import tab and its card");
ok(/\$\("tabContent"\)\.classList\.toggle\("hidden", !allowed\)/.test(page) && /const allowed = isAdmin \|\| currentRole === "editor"/.test(page), "the tab is shown to editors and admins only (the page itself already refuses everyone else)");
ok(page.includes("import { initContentImport } from '/wholesale-generator/content-import.js'") && page.includes("/functions/v1/import-content"), "the page imports the module and points it at import-content");
ok(/const want = new URLSearchParams\(location\.search\)\.get\("tab"\)/.test(page) && /name === "content" && \(isAdmin \|\| currentRole === "editor"\)/.test(page), "?tab=content opens the Content Import tab, and only loads it for an editor / admin");
ok(page.includes("cdn.sheetjs.com") && page.includes("cdnjs.cloudflare.com/ajax/libs/jszip/"), "the page loads SheetJS and JSZip, which reading and exporting a workbook need");
const listing = read("web/listing-generator.html"), home = read("web/index.html");
ok(!/contentImport|tabContent|content-import/.test(listing) && !/ciCard|tab=content/.test(home), "the Listing Generator and the home page carry no Content Import");
ok(fs.existsSync(path.join(ROOT, "web/wholesale-generator/content-import.js")) && !fs.existsSync(path.join(ROOT, "web/listing-generator/content-import.js")), "the modules live under web/wholesale-generator/");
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
const sqlExport = read("sql/96_content_export.sql");
ok(fn.includes('action === "export"') && fn.includes('rpc("ci_export"') && /function ci_export\(/.test(sqlExport), "import-content's export calls ci_export");
ok(/stable as \$\$/.test(sqlExport) && /revoke all on function ci_export[^;]*from public, anon, authenticated/.test(sqlExport) && /grant execute on function ci_export[^;]*to service_role/.test(sqlExport), "ci_export is read-only and for service_role only");
ok(page.includes("cdnjs.cloudflare.com/ajax/libs/jszip/") && read("web/wholesale-generator/content-import.js").includes("window.JSZip"), "the page loads JSZip, which the template export needs");

console.log(`\nContent import: ${passed} passed`);
