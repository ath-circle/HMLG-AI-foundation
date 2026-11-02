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
ok(/const want = new URLSearchParams\(location\.search\)\.get\("tab"\)/.test(page) && /\(name === "content" \|\| name === "export"\) && \(isAdmin \|\| currentRole === "editor"\)/.test(page), "?tab=content opens the Content Import tab, and only loads it for an editor / admin");
const tabOrder = [...page.matchAll(/<button class="tab-btn[^"]*" id="(tab\w+)"/g)].map((m) => m[1]);
eq(tabOrder, ["tabGenerate", "tabExport", "tabContent", "tabAdmin"], "the tabs run Generate, Export Generated Content, Content Import, Payload Viewer");
ok(page.includes('id="exportCard"') && /\$\("tabExport"\)\.classList\.toggle\("hidden", !allowed\)/.test(page) && /exportRoot: \$\("exportCard"\)/.test(page), "the Export tab and its card are for editors and admins, and the module renders the export box and the batch list into it");
ok(/onViewBatch: \(\) => selectTab\("content"\)/.test(page), "View in the batch list (Export tab) switches to the Content Import tab where the preview is shown");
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

// ---------------------------------------------------------------
section("Export Generated Content");
const sqlGen = read("sql/109_content_export_generated.sql");
const ui = read("web/wholesale-generator/content-import.js");
ok(fn.includes('action === "generated_batches"') && fn.includes('action === "export_generated"') && fn.includes('rpc("ci_export_generated"') && fn.includes('rpc("ci_generated_batches"'), "import-content offers the Wholesale batches and one batch's AI copy");
ok(/language plpgsql stable as \$\$/.test(sqlGen) && /language sql stable as \$\$/.test(sqlGen) && !/\b(insert into|update |delete from|drop )/i.test(sqlGen.replace(/--[^\n]*/g, "")), "both functions are read-only");
ok(/revoke all on function ci_export_generated\(uuid\) from public, anon, authenticated/.test(sqlGen) && /grant execute on function ci_export_generated\(uuid\) to service_role/.test(sqlGen), "ci_export_generated is for service_role only");
ok(/marketplace_code = 'website-wholesale'/.test(sqlGen) && /is not a Wholesale batch/.test(sqlGen), "only a website-wholesale batch can be exported this way");
ok(/<> 'review_required'/.test(sqlGen) && /workflow2_status = 'GENERATED'/.test(sqlGen), "a review_required item (placeholder text, not copy) is never exported as copy");
ok(/'product_copy', g -> 'descr'/.test(sqlGen) && /'selling_features', g -> 'bullets'/.test(sqlGen), "the AI description lands in J and the bullets in K, over the catalog's values");
ok(/<option value="GENERATED">/.test(ui) && ui.includes('api("export_generated"') && ui.includes('api("generated_batches")'), "the Export tab has the AI-generated source and calls it");
{
  // what the sheet looks like for an AI item: J = description, K = one bullet per line, catalog columns kept
  const gen = {
    products: [{ model: "8548*6SCACCLA4", found: true, description: "5pc Set", unit_price: 1, promo_price: 2, setup_size: null, collection_name: "Isla", collection_copy: "Isla copy", product_copy: "AI description", selling_features: ["Title A: body a.", "Title B: body b."], style: null, color: null }],
    blocks: [{ name: "Isla", models: ["8548*6SCACCLA4"] }],
  };
  const { aoa, stats } = buildNewArrivalAoA(gen);
  eq(aoa[1][9], "AI description", "column J holds the AI description");
  eq(aoa[1][10], "Title A: body a.\nTitle B: body b.", "column K holds the AI bullets, one per line");
  eq([aoa[1][0], aoa[1][7], aoa[1][8]], ["8548*6SCACCLA4", "Isla", "Isla copy"], "model, collection name and collection copy still come from the catalog");
  eq(stats.items, 1, "one item counted");
  // and that sheet reads back through the New Arrival parser: what a person edits is what Content Import takes
  const back = parseNewArrival(aoa);
  eq(back.items[0].model, "8548*6SCACCLA4", "the exported sheet is a valid New Arrival file for Content Import");
  eq(back.items[0].copy, "AI description", "its J reads back as the product copy");
  eq(back.items[0].features, ["Title A: body a.", "Title B: body b."], "its K reads back as the same two bullets");
}

// ---------------------------------------------------------------
section("Call 0: collection name + copy (Wholesale)");
const sql110 = read("sql/110_collection_stage.sql");
const api = read("supabase/functions/listing-api/index.ts");
const sql110code = sql110.replace(/--[^\n]*/g, "");
ok(/create table if not exists batch_collections/.test(sql110) && /create table if not exists collection_stage_prompt/.test(sql110), "the groups and the shared prompt each have a table");
ok(!/insert into collection_copy|update product_info_master|insert into product_info_master|delete from/i.test(sql110code), "the stage never writes collection_copy or the products (copy only reaches them through Content Import)");
ok(/'#' \|\| bi\.model_number/.test(sql110) && /lower\(btrim\(p\.collection_name\)\)/.test(sql110), "a model with no catalog collection name is a group of its own; the others group by the catalog name, ignoring case");
ok(/marketplace_code = 'website-wholesale'/.test(sql110), "only a website-wholesale batch gets groups");
ok(/attempts \+ 1 >= 3 then 'FAILED'/.test(sql110) && /c\.attempts < 3/.test(sql110), "a group is tried three times, then left FAILED instead of looping");
for (const f of ["wf2_prepare_collections(uuid)", "wf2_next_collections(uuid, int)", "wf2_collection_progress(uuid)", "wf2_batch_collections(uuid)", "ci_export_generated(uuid)"]) {
  ok(sql110.includes(`revoke all on function ${f}`) && sql110.includes(`grant execute on function ${f}`), `${f} is for service_role only`);
}
ok(/revoke all on collection_stage_prompt/.test(sql110) && /revoke all on batch_collections/.test(sql110), "both tables are closed to anon / authenticated");
ok(/coalesce\(c\.catalog_name, c\.generated_name\)/.test(sql110), "the exported block name is the catalog's, or the AI's when the catalog has none");
ok(/'collection_copy', \(/.test(sql110) && /c\.status = 'GENERATED'/.test(sql110), "each exported product carries its group's generated copy, only when it was written");
ok(/runCollectionStage\(batchId, startedAt\)/.test(api) && /marketplace === WHOLESALE_MARKETPLACE \? await runCollectionStage/.test(api), "Call 0 runs before the models, for Wholesale only");
ok(/while \(stageDone && Date\.now\(\) - startedAt < ROUND_BUDGET_MS\)/.test(api), "the models wait while groups are still pending");
{
  const body = api.slice(api.indexOf("async function runCollectionStage"), api.indexOf("async function handleGetCollectionStagePrompt"));
  ok(/catch \(err\) \{[\s\S]*return true;[\s\S]*\}\s*$/.test(body.trim()), "an error in the stage is swallowed (returns true), so it can never block Call 1 / Call 2");
}
ok(/if \(g\.catalog_name\) return \{ name: g\.catalog_name, copy \}/.test(api), "the catalog's own name always wins over the AI's");
ok(/bannedWordReason\(name\)/.test(api) && /takenNames\?\.has\(name\.toLowerCase\(\)\)/.test(api), "an AI-chosen name cannot contain \"Collection\" or equal a name already in use");
const sql115 = read("sql/115_collection_stage_taken_names.sql");
ok(/from product_info_master/.test(sql115) && /from collection_marketplace_names/.test(sql115) && /from collection_copy/.test(sql115) && /from batch_collections/.test(sql115), "the names to avoid: catalog, marketplace, imported New Arrival and earlier AI names");
ok(/rpc\("collection_stage_taken_names"/.test(api) && /takenNames\?\.add\(verdict\.name\.toLowerCase\(\)\)/.test(api), "a name chosen for one group is avoided by the next group of the same round");
ok(/STAGE_MIN_WORDS = 50/.test(api) && /STAGE_MAX_WORDS = 130/.test(api) && /exclamation mark/.test(api), "the copy is checked for length and exclamation marks, and a rejected answer is fed back on the next try");
{
  const gated = (action) => { const i = api.indexOf(`action === "${action}"`); return i > 0 && api.slice(i, i + 260).includes("await requireAdminRole(req)"); };
  ok(gated("get_collection_stage_prompt") && gated("save_collection_stage_prompt") && gated("batch_collections"), "the prompt and the groups' payloads are admin only");
}
ok(/\{products\}/.test(api) && /User Template must include \{products\}/.test(api), "a saved template must keep {products}");
ok(/wf2_collection_progress/.test(api) && /collections: col/.test(api), "status reports the stage's progress");
ok(ui.includes("collections_missing") && ui.includes("ci.exCollMissing"), "the export lists a collection that has no copy");
ok(/st\.collections/.test(page) && /wg\.progressColl/.test(page), "the progress line shows the collection stage first");
ok(/action: "batch_collections"/.test(page) && /action: "save_collection_stage_prompt"/.test(page) && /action: "get_collection_stage_prompt"/.test(page), "the Payload Viewer shows each batch's groups and edits the shared prompt");
ok(/let batchColls = null;/.test(page) && page.indexOf("let batchColls = null;") < page.indexOf("repaintLang();"), "batchColls is declared before repaintLang() first reads it");
{
  // the shared prompt: what it must keep telling the AI (the rules a reviewer rejects copy for)
  const sys = sql110.slice(sql110.indexOf("$sys$") + 5, sql110.lastIndexOf("$sys$"));
  for (const [re, what] of [
    [/70 to 100 words/, "70 to 100 words"], [/Never refer to the data itself/, "never refer to the data itself"],
    [/scratch \/ stain/, "claims that need explicit evidence"], [/Do not name bed sizes/, "no bed sizes"],
    [/If a catalog collection name is given, return it exactly/, "use the catalog name"], [/not the word "Collection"/, "no \"Collection\" in a new name"],
  ]) ok(re.test(sys), `the default prompt says: ${what}`);
}

// ---------------------------------------------------------------
section("AI-picked attributes (category prompts)");
const sql111 = read("sql/111_export_generated_attributes.sql");
const gen = read("scripts/build_wholesale_attribute_prompts.py");
const code111 = sql111.replace(/--[^\n]*/g, "");
ok(!/insert into|update [a-z_]+ set|delete from/i.test(code111), "the attribute export is read-only");
for (const f of ["ci_attr_key(text)", "ci_attr_category(text[])", "ci_attr_values(jsonb, text)", "ci_export_generated_template(uuid)", "ci_export_generated(uuid)", "ci_norm(text)"]) {
  ok(sql111.includes(`revoke all on function ${f}`) && sql111.includes(`grant execute on function ${f}`), `${f} is for service_role only`);
}
ok(/last_selection_parsed' -> 'attributes'/.test(sql111), "the attributes are read from Call 1's parsed response");
ok(/<> 'review_required'/.test(sql111), "the copy / New Arrival export still leaves a review_required item out (its copy is placeholder text)");
{
  const tpl = sql111.slice(sql111.indexOf("function ci_export_generated_template"));
  ok(!/<> 'review_required'/.test(tpl.slice(0, tpl.indexOf("revoke all"))) && /'flagged', flagged/.test(tpl) && /'NO_ATTRIBUTES'/.test(tpl), "the attribute export keeps a review_required item that has attributes and lists it as flagged; an item with no attributes is skipped");
  ok(/coalesce\(jsonb_typeof\(i\.ai_responses -> 'last_selection_parsed' -> 'attributes'\), ''\) = 'object'/.test(tpl), "an item with no attributes key is reported as skipped (SQL null logic does not drop it)");
}
ok(/sm\.attr = 'Other Features'/.test(sql111) && /distinct on \(cat, attr, val\)/.test(sql111), "an Other Features value goes to the column people put it in before (the Seating sheet has a column per feature)");
ok(/'style', \(select/.test(sql111) && /'color', \(select/.test(sql111), "the New Arrival export fills Style / Color from the AI's attributes");
ok(fn.includes('action === "export_generated_template"') && fn.includes('rpc("ci_export_generated_template"'), "import-content offers the attributes export");
ok(/<option value="GENERATED_TEMPLATE">/.test(ui) && ui.includes('api("export_generated_template"') && /kind === "GENERATED_TEMPLATE"/.test(ui), "the Export tab has the AI-picked attributes → New Template source");
ok(/const needsTpl = kind === "NEW_TEMPLATE" \|\| kind === "GENERATED_TEMPLATE"/.test(ui) && /needsTpl && !tplPick && !tplFile/.test(ui), "a template (a stored one or an uploaded file) is required for it");
// the generator: derived rows, never published, enums from attribute_options
ok(!/"Publish"\s*:/.test(gen), "the generator never sets Publish, so a pushed row is not live");
ok(/"enum": vals/.test(gen), "each attribute is an enum of the allowed options");
ok(/"Wholesale-SET-Seating", 13/.test(gen) && /"Wholesale-Seating", 8/.test(gen), "single products derive from Wholesale-all (8), sets from Wholesale-SET (13)");
ok(/schema\["required"\] = list\(schema\.get\("required", \[\]\)\) \+ \["attributes"\]/.test(gen), "the Call 1 schema keeps its fields and adds a required `attributes`");

// ---------------------------------------------------------------
section("New Template files kept on the server");
const sql112 = read("sql/112_content_templates.sql");
ok(/create table if not exists content_templates/.test(sql112) && /sha256\s+text not null unique/.test(sql112), "one row per distinct file (sha256 is unique, so the same file is stored once)");
ok(/revoke all on content_templates from public, anon, authenticated/.test(sql112), "the table is closed to anon / authenticated");
ok(/'content-templates', 'content-templates', false/.test(sql112) && !/create policy/i.test(sql112), "the bucket is private and no storage policy opens it: only the service role can read it");
for (const a of ["save_template", "templates", "get_template"]) ok(fn.includes(`action === "${a}"`), `import-content handles "${a}"`);
ok(/bytes\[0\] !== 0x50 \|\| bytes\[1\] !== 0x4b/.test(fn) && /MAX_TEMPLATE_BYTES/.test(fn), "only a zip-format file under 5 MB is stored");
ok(/const path = `templates\/\$\{sha\}\.xlsx`/.test(fn), "the stored path comes from the file's own hash, never from the client");
ok(/order=release_month\.desc,created_at\.desc/.test(fn), "the newest month is the default");
ok(/saveTemplate\(s\.fileBytes, s\.fileName, s\.month\)/.test(ui) && /s\.kind === "NEW_TEMPLATE"/.test(ui), "a New Template is stored when it is staged");
ok(/catch \(e\) \{ s\.stageNote = t\("ci\.tplSaveFail"/.test(ui), "a failed store never undoes the staging");
ok(/api\("get_template", \{ id: tplPick \}\)/.test(ui) && /s\.tplUserPicked/.test(ui), "an export uses the stored template; the newest is the default until the person chooses");
ok(/const KEEP_TEMPLATES = 5/.test(fn) && /offset=\$\{KEEP_TEMPLATES\}/.test(fn) && /method: "DELETE"/.test(fn), "only the newest 5 templates stay on the server; the older rows and their files are deleted");
ok(/extra\.some\(\(o: \{ id: string \}\) => o\.id === row\.id\)/.test(fn), "a file older than the newest 5 is refused instead of being stored and deleted silently");
const sql111b = read("sql/111_export_generated_attributes.sql");
ok(/with slotmap as materialized/.test(sql111b) && /cat as materialized/.test(sql111b), "the attributes export computes each item's category once (it timed out at ~11 s before)");
ok(/id="ciExTplKeep" checked/.test(ui) && /monthFromFileName\(tplName\)/.test(ui), "an uploaded template can be kept, when its file name carries the month");

// ---------------------------------------------------------------
section("Payload Viewer: Export batch CSV");
const { payloadCsv, payloadTable, csvCell } = await import(pathToFileURL(path.join(ROOT, "web/wholesale-generator/payload-csv.js")).href);
const fnListing = read("supabase/functions/listing-api/index.ts");
const uiWg = read("web/wholesale-generator.html");
const csvRows = [
  { model_number: "4522*3", status: "GENERATED", category: "Seating", item_type: "Sectional", select_prompt: "Wholesale-Seating v2", write_prompt: "Wholesale-Seating v2", called_at: "2026-10-14T08:30:00Z",
    plan: { status: "ready", review_flags: [], description_plan: { primary_focus: "Sleeper sectional", selected_points: [{ point: "Pull-out bed" }, "Storage chaise"] },
            feature_plan: [{ label: "Storage", fact: "Concealed chaise storage", practical_value: "x" }], attributes: { style: ["Modern & Contemporary", "Transitional"], color: ["Gray"] } },
    copy: { product_description: "A \"sleeper\" sectional,\nwith storage.", feature_bullets: ["one", "two", "three", "four", "five"] },
    collection: { name: "Kubo", catalog_name: "Kubo", generated_name: null, copy: "Kubo copy", status: "GENERATED" } },
  { model_number: "MT-G10ET*2", status: "GENERATED", category: "Mattress", item_type: "Mattress Set", plan: { status: "review_required", review_flags: ["Confirm comfort level", "second"], attributes: { color: ["White"], bed_type: ["Twin"] } },
    copy: { product_description: "Copy not generated: ...", feature_bullets: [] }, collection: { name: "Oasis", catalog_name: "", generated_name: "Oasis", copy: "c", status: "GENERATED" } },
  { model_number: "NOPLAN-1", status: "FAILED", plan: null, copy: null, collection: null },
];
const csvT = payloadTable(csvRows);
const col = (name) => csvT.header.indexOf(name);
eq(csvT.header.slice(0, 5), ["Model Number", "Needs attention", "Status", "Call 1 status", "Review flags"], "the first columns say which models need a look");
ok(csvT.header.includes("Attr: style") && csvT.header.includes("Attr: color") && csvT.header.includes("Attr: bed_type"), "one column per attribute any model picked");
ok(col("Attr: style") < col("Product description"), "the attribute columns come before the copy");
eq(csvT.body.map((r) => r[1]), ["", "YES", "YES"], "needs attention: review_required, failed or no copy; a ready model with copy is blank");
eq(csvT.body[1][col("Review flags")], "Confirm comfort level | second", "review flags are joined");
eq(csvT.body[0][col("Attr: style")], "Modern & Contemporary; Transitional", "a multi-value attribute is joined with a semicolon");
eq(csvT.body[2][col("Attr: style")], "", "a model that did not pick an attribute leaves the cell empty");
eq(csvT.body[0][col("Collection name source")], "catalog", "a catalog collection name is marked as such");
eq(csvT.body[1][col("Collection name source")], "AI", "an AI collection name is marked as such");
eq([csvT.body[0][col("Bullet 1")], csvT.body[0][col("Bullet 5")], csvT.body[1][col("Bullet 1")]], ["one", "five", ""], "five bullet columns, empty when there are none");
eq(csvT.body[0][col("Selected points")], "Pull-out bed\nStorage chaise", "selected points are one per line");
eq(csvCell('a,"b"\nc'), '"a,""b""\nc"', "a cell with a comma, quote or line break is quoted and its quotes doubled");
const csvOut = payloadCsv(csvRows);
ok(csvOut.startsWith("﻿") && csvOut.includes("\r\n") && csvOut.endsWith("\r\n"), "a BOM and CRLF, so Excel opens it correctly");
eq(payloadCsv([]).split("\r\n").length, 2, "an empty batch is just the header row");
const fullRow = { model_number: "X-1", status: "GENERATED", plan: { status: "ready" }, copy: { product_description: "d", feature_bullets: [] },
  select_config: { model: "gpt-6-sol" }, select_system: "SYS1", select_user: "USR1", select_raw: "RAW1",
  write_config: { model: "gpt-6-luna" }, write_system: "SYS2", write_user: "USR2", write_raw: "RAW2", fields: [{ field_key: "title", instance: 1, value: "T", edited: true }] };
const fullT = payloadTable([fullRow]);
const fc = (n) => fullT.body[0][fullT.header.indexOf(n)];
eq([fc("Call 1 System Prompt"), fc("Call 1 User Message"), fc("Call 1 Raw Response"), fc("Call 2 System Prompt"), fc("Call 2 User Message"), fc("Call 2 Raw Response")], ["SYS1", "USR1", "RAW1", "SYS2", "USR2", "RAW2"], "the CSV carries every prompt, message and response the Payload Viewer shows");
ok(fc("Call 1 Content Plan").includes('"status": "ready"') && fc("Call 1 Config").includes("gpt-6-sol") && fc("Call 2 Config").includes("gpt-6-luna"), "the content plan and both configs are written as JSON");
eq(fc("Fields Written"), "title: T (edited)", "fields written are listed, with an edited mark");
ok(!payloadTable([{ model_number: "Y" }]).header.includes("Fields Written"), "no Fields Written column when no model has any");
eq(payloadTable([{ model_number: "Z", select_system: "a".repeat(40000) }]).body[0][payloadTable([{ model_number: "Z" }]).header.indexOf("Call 1 System Prompt")].length < 32100, true, "a cell longer than Excel allows is cut");
ok(/requireAdminRole\(req\);\s*return json\(await rpc\("wf2_batch_payload_rows"/.test(fnListing), "the rows endpoint is admin-only");
ok(/\$\("exportBatchCsv"\)/.test(uiWg) && /type: "text\/csv;charset=utf-8"/.test(uiWg), "the Payload Viewer has an Export batch CSV button");
ok((() => { const m = uiWg.match(/<script type="module">([\s\S]*?)<\/script>/); try { new Function(m[1].replace(/^\s*import .*$/gm, "")); return true; } catch (e) { console.log(e.message); return false; } })(), "the page's module script parses (a stray quote in a tour string blanks the whole page)");

// A batch whose chain died must not sit forever (WS-20261016023824-wbnw stopped at 58 of 71).
const sql116 = read("sql/116_batch_chain_lease.sql");
ok(/function wf2_acquire_lease/.test(sql116) && /function wf2_release_lease/.test(sql116) && /function wf2_note_chain_error/.test(sql116), "sql/116: lease and error-note functions");
ok(/async function guardedProcess/.test(fnListing) && /guardedProcess\(payload as unknown as ProcessPayload\)/.test(fnListing), "every process round goes through the guard");
ok(/MAX_ROUND_ERRORS = 5/.test(fnListing) && /errs: streak/.test(fnListing) && /wf2_note_chain_error/.test(fnListing), "a failed round records its error and starts the next one, up to 5 in a row");
ok(/another chain is already working this batch/.test(fnListing), "a round that finds another live chain stops quietly");
ok(/sql\/116 not applied: no lease/.test(fnListing), "without sql/116 a round runs as before");
ok(/action === "resume_chain"[\s\S]{0,200}requireAnyRole/.test(fnListing) && /lease: payload\.lease/.test(fnListing), "resume_chain needs a signed-in account and the lease is handed to the next round");
const { stallWatch } = await import(pathToFileURL(path.join(ROOT, "web/stall-watch.js")).href);
{
  let clock = 0;
  const calls = [];
  const check = stallWatch({ call: async (b) => { calls.push(b); return { resumed: true }; }, batchId: "B1", airtableBatchId: "rec1", createdBy: "me", stallMs: 1000, now: () => clock });
  const st = (g) => ({ generated: g, failed: 0, pending: 5 });
  await check(st(1)); clock = 900; await check(st(1));
  eq(calls.length, 0, "a quiet batch is left alone until the stall time has passed");
  clock = 1500; await check(st(2)); clock = 2400; await check(st(2));
  eq(calls.length, 0, "progress restarts the clock");
  clock = 2600;
  const r = await check(st(2));
  eq([calls.length, r, calls[0]?.action, calls[0]?.batch_id, calls[0]?.airtable_batch_id], [1, true, "resume_chain", "B1", "rec1"], "after the stall time it asks the server to restart the chain");
  clock = 3000; await check(st(2));
  eq(calls.length, 1, "it waits a full stall period before asking again");
  clock = 9000; await check({ generated: 5, failed: 0, pending: 0 });
  eq(calls.length, 1, "a finished batch is never nudged");
  const bad = stallWatch({ call: async () => { throw new Error("offline"); }, batchId: "B", stallMs: 10, now: () => ++clock });
  await bad(st(7)); clock += 100;
  eq(await bad(st(7)), false, "a failed nudge never breaks the progress view");
}
ok(/stall-watch\.js/.test(uiWg) && /await watch\(st\)/.test(uiWg), "the Wholesale page checks for a stalled batch while it polls");
const uiLg = read("web/listing-generator.html");
ok(/stall-watch\.js/.test(uiLg) && (uiLg.match(/await watch\(/g) || []).length === 2, "so does the Listing page, single and multi");

const sql117 = read("sql/117_next_items_pick_only_facts.sql");
ok(/pf as materialized[\s\S]{0,200}any\(array\(select product_id from picked\)\)/.test(sql117) && !/left join v_product_facts/.test(sql117) && (sql117.match(/left join pf vf/g) || []).length === 2, "wf2_next_items reads the facts view for the picked products only (it re-aggregated the whole catalog per row: 2-5 s, past the 8 s limit under load)");

{
  const cur = payloadTable([{ model_number: "N-1", plan: { status: "ready", review_flags: [], description: { primary_angle: "Pull-out bed", story_beats: [{ role: "core_function", selected_content: "Pull-out bed", evidence_type: "verified_fact", benefit_or_effect: "Sleeps a guest" }] },
    feature_bullets: [{ fact: "USB ports", benefit: "Charge in place", use_case: null }] }, copy: { product_description: "d", feature_bullets: [] } }]);
  const cc = (n) => cur.body[0][cur.header.indexOf(n)];
  eq([cc("Primary focus"), cc("Selected points"), cc("Planned features")], ["Pull-out bed", "Pull-out bed -> Sleeps a guest", "USB ports -> Charge in place"], "the CSV reads the current content plan shape (description.story_beats, feature_bullets)");
}

// Call 0 in batches: 14 collections took ~2 minutes one by one (9 s each) before the first model started.
ok(/STAGE_COPY_PER_CALL = 4/.test(api) && /STAGE_CALLS_AT_ONCE = 3/.test(api) && /STAGE_FETCH = STAGE_COPY_PER_CALL \* STAGE_CALLS_AT_ONCE/.test(api), "copy is written four collections per call, three calls at once");
ok(/p_limit: STAGE_FETCH/.test(api) && /ready\.slice\(i, i \+ STAGE_COPY_PER_CALL\)/.test(api) && /await Promise\.all\(calls\)/.test(api), "a round takes 12 groups and runs their calls together");
ok(/nameStageGroups\(prompt, unnamed, takenNames\)/.test(api) && /Every name in your answer must be different from all the others/.test(api), "every unnamed group is named in one call, asked to differ from each other");
ok(/stageNameProblem\(name, takenNames\) \|\| used\.has\(name\.toLowerCase\(\)\)/.test(api), "a batched name is still checked: not 'Collection', not taken, not a repeat within the call");
ok(/writeStageSingle\(prompt, g, takenNames\)/.test(api) && /if \(g\.catalog_name \|\| settled\.has\(g\.id\)\) continue/.test(api), "a group whose name could not be settled falls back to the one-at-a-time path");
ok(/checkStageOutput\(\{ collection_name: c\.name, collection_copy: item\.collection_copy \}, \{ \.\.\.c\.g, catalog_name: c\.name \}, null\)/.test(api), "each collection in a batched answer is checked on its own (length, '!', name kept)");
ok(/had no entry for this collection/.test(api) && /String\(a\?\.key\) === String\(i \+ 1\)/.test(api), "a collection missing from the batched answer fails alone, with a reason");
ok(/prompt\.system_prompt \+ STAGE_COPY_BATCH_ADDENDUM/.test(api) && /a fact about one collection must never appear in another/.test(api), "the saved one-collection prompt is kept; the code adds the several-collections rules");

// Airtable API calls: the base's free plan is 1,000 a month and was at 6,164.
{
  const { ItemQueue } = await import(pathToFileURL(path.join(ROOT, "supabase/functions/_shared/item-queue.ts")).href);
  const sent = [];
  const errors = [];
  const q = new ItemQueue(async (rows) => { sent.push(rows.map((r) => r.id)); if (rows.some((r) => r.bad)) throw new Error("INVALID"); }, 6, (what, err) => errors.push(what));
  for (let i = 1; i <= 13; i++) await q.add("B1", "row " + i, { id: i });
  eq(sent, [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12]], "rows go six to a call as soon as six are queued");
  eq(q.pending("B1"), 1, "the rest wait for the end of the round");
  await q.flush("B1");
  eq(sent[2], [13], "flush sends what is left");
  await q.add("B2", "x", { id: "a" }); await q.add("B1", "y", { id: "b" });
  eq([q.pending("B1"), q.pending("B2")], [1, 1], "each batch has its own queue");
  sent.length = 0;
  await q.add("B3", "good 1", { id: 1 }); await q.add("B3", "bad", { id: 2, bad: true }); await q.add("B3", "good 2", { id: 3 });
  await q.flush("B3");
  eq([sent, errors], [[[1, 2, 3], [1], [2], [3]], ["bad"]], "a group Airtable rejects is retried row by row, so one bad row costs only itself");
  eq(new ItemQueue(async () => {}, 99, () => {}).size, 10, "never more than Airtable's 10 rows per call");
  ok(!/atCreate\(T_ITEMS, \[\{/.test(api) && (api.match(/await queueItem\(/g) || []).length >= 10, "every Generation Items write goes through the queue");
  ok(/await itemQueue\.flush\(airtableBatchId\);/.test(api) && /AT_ITEMS_PER_CALL = 6/.test(api), "the queue is flushed at the end of every round, six rows per call");
  const { stripTypeScriptTypes } = await import("node:module");
  const syncSrc = read("supabase/functions/sync-prompts/index.ts");
  const fnSrc = syncSrc.slice(syncSrc.indexOf("function sameLive"), syncSrc.indexOf("async function rpc"));
  const sameLive = new Function(stripTypeScriptTypes(fnSrc) + "\nreturn sameLive;")();
  ok(sameLive({ "Live Status": "Active", "Live Info": "a\nb " }, { "Live Status": "Active", "Live Info": "a\r\nb" }), "a row that already shows the live text is left alone (line endings and edge spaces ignored)");
  ok(!sameLive({ "Live Status": "Active", "Live Info": "v1" }, { "Live Status": "Active", "Live Info": "v2" }), "a row whose live text changed is written");
  ok(!sameLive({}, { "Live Status": "Active" }), "an empty cell is written");
  ok(/if \(!unchanged\) await atPatch\(rec\.id, live\)/.test(syncSrc) && /if \(!sameLive\(f, none\)\) await atPatch\(rec\.id, none\)/.test(syncSrc), "sync-prompts only writes the refresh of rows that changed");
}

// Models of a round run three at a time; OpenAI rate limits are waited out.
{
  const { stripTypeScriptTypes } = await import("node:module");
  const src = (from, to) => stripTypeScriptTypes(api.slice(api.indexOf(from), api.indexOf(to)));
  const runPool = new Function(src("async function runPool", "async function callLLMWithRetries") + "\nreturn runPool;")();
  let running = 0, peak = 0;
  const done = [];
  await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 10)); running--; done.push(n); });
  eq([peak, done.length], [3, 7], "at most three models at once, and every model is processed");
  const finished = [];
  let thrown = null;
  try {
    await runPool([1, 2, 3, 4], 2, async (n) => { await new Promise((r) => setTimeout(r, n === 1 ? 1 : 30)); if (n === 1) throw new Error("boom"); finished.push(n); });
  } catch (e) { thrown = e.message; }
  eq([thrown, finished.sort()], ["boom", [2, 3, 4]], "a failure is reported only after the other models in flight have finished (they must not be picked up twice by the next round)");

  const fetchSrc = src("const OPENAI_RETRIES", "async function callLLM(");
  const calls = [];
  const build = (statuses) => new Function("fetch", "OPENAI_FETCH_TIMEOUT_MS", "AbortSignal", "console", fetchSrc + "\nreturn openAiFetch;")(
    async () => { const st = statuses[calls.length]; calls.push(st); return new Response(st === 200 ? "{}" : "x", { status: st, headers: { "retry-after-ms": "10" } }); },
    1000, AbortSignal, { warn() {} });
  const r1 = await build([429, 200])({ method: "POST" });
  eq([r1.status, calls.length], [200, 2], "a rate-limited call (429) is waited out and tried again");
  calls.length = 0;
  const r2 = await build([400, 200])({ method: "POST" });
  eq([r2.status, calls.length], [400, 1], "an ordinary error (400) is not retried");
  ok(/ITEM_CONCURRENCY = 3/.test(api) && /await runPool\(items, ITEM_CONCURRENCY, handleItem\)/.test(api) && /OPENAI_RETRIES = 3/.test(api), "three models at once, up to three retries on 429/5xx");
}

// New Template: the rules the file carries, and the placement bugs of WS-20261020073418-d2dx
{
  const { readTemplateRules, applyExclusive, placeProducts, fillTemplate: fillTpl } = await import(pathToFileURL(path.join(ROOT, "web/wholesale-generator/content-export.js")).href);
  const { readTemplateColumns } = await import(pathToFileURL(path.join(ROOT, "web/wholesale-generator/content-parse.js")).href);
  const tplFiles = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/fixtures/new_template_2026-10.json"), "utf8"));
  const Zip = { loadAsync: async () => ({ file: (p) => (tplFiles[p] !== undefined ? { async: async () => tplFiles[p] } : null), generateAsync: async () => new Uint8Array(), }) };
  const rules = await readTemplateRules(Zip, {});
  const req = (sheet, category, slot) => rules.required.find((r) => r.sheet === sheet && r.category === category && r.slot === slot);
  ok(req("Seating", "seating", "style 1") && req("Seating", "seating", "color 1") && req("Seating", "seating", "fabric type") && req("Seating", "seating", "reclining type"), "black header cells are required (Seating: Style_1, Color_1, Fabric Type, Reclining Type)");
  ok(!req("Seating", "seating", "style 2") && !req("Seating", "seating", "number of seats"), "a column without the black fill is not required");
  eq(req("Casegood", "bedroom/youth", "bed type 1")?.itemTypes, ["beds", "bedroom set"], "a 【for item_type=...】 note limits a required column to those item types");
  eq(req("Casegood", "bedroom/youth", "bed size")?.itemTypes, ["beds"], "...also when the note sits on the group header (Bed Size)");
  ok(req("Casegood", "dining", "seating capacity") && req("Casegood", "dining", "style 1"), "Dining: Seating Capacity and Style_1 are required");
  const box = (cat, v) => rules.exclusive.find((e) => e.category === cat && e.attr === "other features" && e.values.includes(v));
  eq(box("dining", "glass top")?.values, ["faux marble top", "glass top", "marble top", "sintered stone top"], "options boxed together on the Values sheet are one 'only one of these' group");
  eq(box("dining", "armless")?.values, ["armless", "with arms"], "...Armless / With Arms");
  ok(!box("dining", "bar height")?.values.includes("armless"), "boxes are kept apart");

  // placement: Other Features
  const head = [["Category", "Seating"], ["Filters", "Style", null, null, "Other Features"], ["Model #", "Style_1", "Style_2", "Style_3", "USB Charging", "Swivel", "Other_1", "Other_2"]];
  const layout = readTemplateColumns(head);
  const prod = { model: "9050GRN-1SL", found: true, category: "Seating", sheet: "Seating", values: [
    { attr: "Other Features", slot: "Other 1", value: "Pull-out Ottoman" }, { attr: "Other Features", slot: "Other 2", value: "USB Charging" },
    { attr: "Other Features", slot: "Other 3", value: "Storage Arm" }, { attr: "Other Features", slot: "Swivel", value: "Swivel" } ] };
  const { placed, unplaced } = placeProducts(layout, [prod], []);
  const cells = placed[0].cells;
  eq([cells.get(4), cells.get(5), cells.get(6), cells.get(7)], ["USB Charging", "Swivel", "Pull-out Ottoman", "Storage Arm"], "Other Features: a feature with its own column goes there, the rest fill Other_1, Other_2 in order (no gap, no feature into another feature's column)");
  eq(unplaced.length, 0, "...and nothing is lost");
  const third = placeProducts(layout, [{ ...prod, values: [1, 2, 3].map((i) => ({ attr: "Other Features", slot: "Other " + i, value: "X" + i })) }], []);
  eq([third.placed[0].cells.has(4), third.placed[0].cells.has(5), third.unplaced.length], [false, false, 1], "a third unknown feature with no Other column left is reported, not written into a feature's column");

  // exclusive
  const ex = applyExclusive([{ model: "M", category: "Dining", values: [
    { attr: "Other Features", slot: "Other 1", value: "Glass Top" }, { attr: "Other Features", slot: "Other 2", value: "Marble Top" },
    { attr: "Other Features", slot: "Other 3", value: "Armless" }, { attr: "Other Features", slot: "Other 4", value: "Bar Height" } ] }], rules);
  eq(ex.products[0].values.map((v) => v.value), ["Glass Top", "Armless", "Bar Height"], "of a boxed group only the first value the AI listed stays");
  eq(ex.dropped, [{ model: "M", attr: "Other Features", kept: "Glass Top", dropped: "Marble Top" }], "...and the dropped one is reported");

  // required, with the real template's headers
  const Zip2 = { loadAsync: async () => ({ file: (p) => (tplFiles[p] !== undefined ? { async: async () => tplFiles[p] } : null), async generateAsync() { return new Uint8Array(); }, }) };
  Zip2.loadAsync = async () => { const z = { written: {}, file(p, c) { if (c !== undefined) { this.written[p] = c; return z; } return tplFiles[p] !== undefined ? { async: async () => tplFiles[p] } : null; }, async generateAsync() { return new Uint8Array(); } }; return z; };
  const out = await fillTpl(Zip2, {}, { products: [
    { model: "S-1", found: true, sheet: "Seating", category: "Seating", item_type: "Sofas", values: [{ attr: "Style", slot: "Style_1", value: "Modern & Contemporary" }] },
    { model: "B-1", found: true, sheet: "Casegood", category: "Bedroom/Youth", item_type: "Beds", values: [{ attr: "Style", slot: "Style_1", value: "Traditional" }, { attr: "Color", slot: "Color_1", value: "Black" }] },
    { model: "B-2", found: true, sheet: "Casegood", category: "Bedroom/Youth", item_type: "Dressers", values: [{ attr: "Style", slot: "Style_1", value: "Traditional" }, { attr: "Color", slot: "Color_1", value: "Black" }] },
  ], exports: [] });
  const miss = (m) => out.stats.missing.filter((x) => x.model === m).map((x) => x.slot).sort();
  eq(miss("S-1"), ["color 1", "fabric type", "reclining type"], "required cells left empty are reported (Seating needs Color_1, Fabric Type, Reclining Type)");
  eq(miss("B-1"), ["bed size", "bed type 1"], "item_type=Beds also needs Bed Size and Bed Type_1");
  eq(miss("B-2"), [], "...a Dresser does not (the note limits them to Beds / Bedroom Set)");
  const nameCols = readTemplateColumns([["Category", "Bedroom/Youth"], ["Filter", "Bed Size【for item_type=Beds】"], ["Model#", null]]);
  eq(nameCols[1]?.attr, "Bed Size", "a 【】 note is not part of a header's name");
}

// Meeting changes: collection groups by model prefix, review_required kept, Dining seating capacity, prompt rules
{
  const sql118 = read("sql/118_collection_groups_by_model_prefix.sql");
  ok(/substring\(bi\.model_number from '\^\[0-9\]\{4\}'\)/.test(sql118) && /'#' \|\| m\.prefix/.test(sql118), "an unnamed model joins its first-four-digits family: 8548GY-2ACCLA4* -> 8548, 23500N-68T -> 2350");
  ok(/coalesce\(m\.own_name, pn\.family_name\)/.test(sql118) && /order by f\.n desc/.test(sql118), "...taking the family's catalog name first (2510WH-4 is Olson, so 2510WHF-1* joins Olson)");
  ok(/'#' \|\| m\.model_number/.test(sql118) && /if exists \(select 1 from batch_collections where batch_id = p_batch_id\)/.test(sql118), "a model number without four leading digits is its own group, and a batch's groups are made once");
  const sql119 = read("sql/119_export_generated_keeps_flagged.sql");
  ok(!/<> 'review_required'/.test(sql119) && /'flagged', flagged/.test(sql119), "the AI-copy export keeps a review_required model and lists it as flagged");
  ok(/generated && \(data\.flagged \|\| \[\]\)\.length/.test(read("web/wholesale-generator/content-import.js")), "the page lists the flagged models after a copy export too");
  const sql120 = read("sql/120_template_export_seating_capacity.sql");
  ok(/p_category = 'Dining'/.test(sql120) && /- 1\)::text/.test(sql120) && /ci_seating_capacity_from_description\(c\.attrs, c\.category, c\.description\)/.test(sql120) && /'item_type', c\.internal_item_type/.test(sql120), "Dining seating capacity is the description's piece count minus one, and each product carries its item type");
  const rulesJson = JSON.parse(read("scripts/wholesale_template_rules.json"));
  ok(rulesJson.required.length > 10 && rulesJson.exclusive.length > 5, "the template's rules were extracted (scripts/extract_template_rules.mjs)");
  const builder = read("scripts/build_wholesale_attribute_prompts.py");
  ok(/def required_bullet/.test(builder) && !/def exclusive_bullet/.test(builder) && !/## Required attributes/.test(builder) && /RULES_HEAD\.format\(cat=cat\) \+ required_bullet\(cat, options\)/.test(builder), "the category prompts get the required attributes as one short bullet in General; the 'only one' boxes are enforced at export, not in the prompt");
}

// Phase 1 of moving prompt editing off Airtable: prompt_rows in Supabase, sync-prompts can publish from them
{
  const sql121 = read("sql/121_prompt_rows.sql");
  for (const t of ["prompt_rows", "prompt_ref_taxonomy", "prompt_ref_fact_fields", "prompt_ref_attribute_fields"]) {
    ok(new RegExp(`create table if not exists ${t}\\b`).test(sql121) && new RegExp(`alter table ${t}\\s+enable row level security`).test(sql121), `${t} exists and is closed to anon / authenticated`);
  }
  ok(/call1_fact_for_ai\s+text\[\]/.test(sql121) && /call2_validation_rules/.test(sql121) && /publish\s+boolean/.test(sql121), "a row holds every Prompt Manager field, linked records as names");
  const syncSrc2 = read("supabase/functions/sync-prompts/index.ts");
  ok(/source === "supabase"\) return await syncFromSupabase\(payload\)/.test(syncSrc2), "sync-prompts publishes from Supabase when asked ({\"source\": \"supabase\"})");
  const fnBody = syncSrc2.slice(syncSrc2.indexOf("async function syncFromSupabase"), syncSrc2.indexOf("Deno.serve("));
  ok(!/atFetch|atPatch/.test(fnBody), "the Supabase path makes no Airtable request");
  ok(/prompt_publish_pair/.test(fnBody) && /prompt_retire_pair/.test(fnBody) && /dry_run/.test(fnBody), "it uses the same publish / retire functions and has a dry run");
  ok(/if \(!dryRun && row\.publish !== true\) continue/.test(fnBody) && /publish: false/.test(fnBody), "only rows with the publish flag are published, and the flag is cleared");
  const imp = read("scripts/import_prompt_rows.py");
  ok(/on conflict \(prompt_code\) do update/.test(imp) && !/"publish"/.test(imp), "the import overwrites rows by Prompt Code and never ticks publish");
}

// Phase 3: everything follows the prompt_settings switch
{
  const syncSrc3 = read("supabase/functions/sync-prompts/index.ts");
  ok(/async function promptSource\(\)/.test(syncSrc3) && /payload\.source === "airtable" \|\| payload\.source === "supabase" \? payload\.source : await promptSource\(\)/.test(syncSrc3), "sync-prompts follows the switch unless the caller names a source (the Generate tab, curl and the Assistant all end up in the right place)");
  const builder3 = read("scripts/build_wholesale_attribute_prompts.py");
  ok(/class SupabaseRows/.test(builder3) && /class AirtableRows/.test(builder3) && /def prompt_source\(\)/.test(builder3) && /store = row_store\(\)/.test(builder3) && !/at_all\(T_PROMPTS\)/.test(builder3.slice(builder3.indexOf("def main()"))), "the prompt builder reads and writes whichever store the switch names");
  const exp = read("scripts/export_prompt_rows.py");
  ok(/airtable-backup", "prompt-rows\.json"/.test(exp) && /--restore/.test(exp) && /publish=False/.test(exp), "the prompt rows have a backup and a restore that publishes nothing");
  ok(/export_prompt_rows\.py/.test(read("scripts/export_airtable_config.ps1")), "'update backup' includes the prompt rows");
}

// Generation Items / Batches are also written to Supabase (generation_items / generation_batches)
{
  const { itemRow, itemRows, batchRow, airtableIds } = await import(pathToFileURL(path.join(ROOT, "supabase/functions/_shared/gen-mirror.ts")).href);
  const id1 = "11111111-1111-4111-8111-111111111111", id2 = "22222222-2222-4222-8222-222222222222";
  const row = itemRow({ "Model Number": "A-1", Batch: ["recX"], Marketplace: "Wayfair", "Created By": "me", Status: "Needs Review", "Product Description": "d", "Feature Bullets": "b", "Supabase Item ID": id1, Notes: "" });
  eq([row.batch_item_id, row.model_number, row.status, row.product_description, row.notes, row.raw_ai_output], [id1, "A-1", "Needs Review", "d", null, null], "an Airtable item becomes a generation_items row; empty cells are null, every column is present");
  eq(Object.keys(itemRow({ "Supabase Item ID": id1 })).length, Object.keys(row).length, "a record with few fields still has every column (a bulk upsert must not null the others by leaving them out)");
  eq(itemRow({ "Model Number": "A-1" }), null, "a record with no Supabase item is not mirrored");
  eq(itemRows([{ "Supabase Item ID": id1, Status: "Error" }, { "Supabase Item ID": id1, Status: "Needs Review" }, { "Supabase Item ID": id2 }]).map((r) => [r.batch_item_id, r.status]), [[id1, "Needs Review"], [id2, null]], "two writes for one item in a group: the last wins");
  eq(batchRow("B", { Status: "Completed", "Progress Log": "x" }), { batch_id: "B", status: "Completed", progress_log: "x" }, "a later batch write carries only what changed");
  eq(batchRow("B", { "Batch Code": "WS-1", "Item Count": 3 }), { batch_id: "B", batch_code: "WS-1", item_count: 3 }, "the batch row at start");
  eq(airtableIds([{ "Supabase Item ID": id1 }, { "Model Number": "x" }, { "Supabase Item ID": id2 }], [{ id: "rec1" }, { id: "rec2" }, { id: "rec3" }]), [{ batch_item_id: id1, airtable_record_id: "rec1" }, { batch_item_id: id2, airtable_record_id: "rec3" }], "Airtable's new record ids are paired with the Supabase items");
  ok(/async function sendItems/.test(api) && /await mirrorItems\(rows\);\s*const created = await atCreate\(T_ITEMS, rows\)/.test(api), "an item group goes to Supabase first, then to Airtable");
  ok((api.match(/await mirrorBatch\(/g) || []).length >= 5, "the batch row is mirrored at start, when finished (both paths) and when cancelled");
  ok(/generation_items\?batch_item_id=in\./.test(api), "'Exported' is mirrored too");
  ok(/catch \(err\) \{ console\.error\(`\[mirror\]/.test(api), "a failed Supabase mirror is logged and never stops the batch");
  const sql123 = read("sql/123_generation_mirror.sql");
  ok(/batch_item_id\s+uuid primary key references batch_items\(id\)/.test(sql123) && /batch_id\s+uuid primary key references batches\(id\)/.test(sql123) && /revoke all on generation_items, generation_batches/.test(sql123), "sql/123: the two tables are keyed by the Supabase ids and closed to anon / authenticated");
}

// The whole collection gets the same Style 1-3 (sql/124)
{
  const sql124 = read("sql/124_collection_same_style.sql");
  ok(/function ci_collection_styles\(p_batch_id uuid\)/.test(sql124) && /sum\(4 - t\.ord\)/.test(sql124) && /least\(3, greatest\(1, max\(jsonb_array_length\(st\)\)\)\)/.test(sql124), "sql/124: styles are scored first=3 / second=2 / third=1, and the collection keeps as many as its models listed (1-3)");
  ok(/'Bedroom', 'Youth'\) then 'Bedroom\/Youth'/.test(sql124) && /group by 1, 2, 3/.test(sql124), "models of different template categories in one collection are voted apart (Bedroom and Youth count as one list)");
  ok(/ci_export_generated\(p_batch_id uuid, p_same_style boolean default true\)/.test(sql124) && /ci_export_generated_template\(p_batch_id uuid, p_same_style boolean default true\)/.test(sql124) && (sql124.match(/left join ci_collection_styles\(p_batch_id\) cs on cs\.model_number = i\.model_number/g) || []).length === 2, "both AI exports take p_same_style (on by default) and read the collection's styles");
  ok(/p_same_style: payload\.same_style !== false/.test(read("supabase/functions/import-content/index.ts")), "the function passes the page's choice");
  const ci = read("web/wholesale-generator/content-import.js");
  ok(/id="ciExSameStyle" checked/.test(ci) && /same_style: \$\("ciExSameStyle"\)\.checked/.test(ci) && /ciExSameStyleRow"\)\.classList\.toggle\("hidden", !gen\)/.test(ci), "the Export tab has the checkbox (on) for the AI exports only");
}

// A New Arrival file also imports Style#1-3 and Color#1-3 (sql/125)
{
  const { parseNewArrival } = await import(pathToFileURL(path.join(ROOT, "web/wholesale-generator/content-parse.js")).href);
  const head = ["Item No.", "Description", "Unit Price", "Promotional Price", "Setup Size", "Features", null, "Collection Name", "Collection Marketing Copy", "Product Marketing Copy", "Selling Features & Benefits", "Style#1", "Style#2", "Style#3", "Color#1", "Color#2", "Color#3"];
  const row = (m, over = {}) => { const r = new Array(17).fill(null); r[0] = m; Object.entries(over).forEach(([k, v]) => { r[Number(k)] = v; }); return r; };
  const out = parseNewArrival([head,
    row("A-1", { 7: "Coll", 9: "copy a", 11: "Modern & Contemporary", 12: " Transitional ", 14: "White", 15: "Gray" }),
    row("A-2", { 9: "copy b", 11: "Coastal" }),
    row("S-1", { 11: "Traditional", 14: "Brown" }),            // a set row: no copy, still has Style / Color
    row("N-1", { 9: "copy c" }),                                  // no Style / Color at all
    row("A-1", { 11: "Glam", 14: "Black" })]);                    // a repeat: the first row's values win
  eq(out.attrs, [{ model: "A-1", style: ["Modern & Contemporary", "Transitional"], color: ["White", "Gray"] }, { model: "A-2", style: ["Coastal"], color: [] }, { model: "S-1", style: ["Traditional"], color: ["Brown"] }],
    "Style and Color cells are read per model, in order; a set row with no copy is included; a model with none is not");
  eq([out.stats.styles, out.stats.colors], [3, 2], "the stats count the models with a Style / a Color");
  const old = parseNewArrival([head.slice(0, 11), row("A-1", { 9: "copy a" })]);
  eq(old.attrs, [], "a file without those columns reads as before");
  ok(/attrs: p\.attrs/.test(read("web/wholesale-generator/content-import.js")) && /ci\.pv\.style/.test(read("web/wholesale-generator/content-import.js")), "the page sends them and shows them in the preview");
  const sql125 = read("sql/125_new_arrival_style_color.sql");
  ok(/b\.payload -> 'attrs'/.test(sql125) && /filter_style/.test(sql125) && /on conflict \(product_id, canonical_field_id\) do update/.test(sql125) && /content_import_changes/.test(sql125), "sql/125: written like a New Template's, replacing the stored value, with the change log");
}

// Applying a file rebuilds the component snapshot of the sets it touches (sql/126)
{
  const sql126 = read("sql/126_apply_refreshes_bundles.sql");
  ok(/function ci_apply\(p_batch_id uuid/.test(sql126) && /perform wf0_refresh_bundle_components\(array\(/.test(sql126), "sql/126: ci_apply ends by refreshing the bundle snapshots of the sets that contain a model of the file");
  ok(/payload -> 'items'/.test(sql126) && /payload -> 'attrs'/.test(sql126) && /payload -> 'rows'/.test(sql126) && /relation_type = 'COMPONENT'/.test(sql126), "...for a New Arrival's items and Style / Color rows and a New Template's rows");
  ok(sql126.indexOf("wf0_refresh_bundle_components") > sql126.indexOf("on conflict (product_id, canonical_field_id) do update") && sql126.indexOf("wf0_refresh_bundle_components") < sql126.indexOf("set status = 'APPLIED'"), "...after the values are written, before the batch is closed");
}

// Component snapshot: selling features and filter style (sql/127), and what the Wholesale SET prompts are shown
{
  const { stripTypeScriptTypes } = await import("node:module");
  const cut = (a, b) => stripTypeScriptTypes(api.slice(api.indexOf(a), api.indexOf(b)));
  const fns = new Function(cut("function formatBundleComponents", "function renderTemplate") + "\n" + cut("const WHOLESALE_PIECE_KEYS", "async function nextItems") + "\nreturn { formatBundleComponents, trimBundleForWholesale };")();
  const piece = { model_number: "T-1", description: "Dining Table", long_description: "A table. It is round.", features: ["Brown finish"], selling_features: ["Round: seats six"], fabric_type: "Textured", fabric_content: "100% polyester", fabric_color: "Gray", setup_size_raw: "60 Dia", quantity: 1, filter_style: "Rustic, Transitional", attributes: { rail_to_floor: { v: "26" } } };
  const item = { facts: { bundle_components: [piece] }, select_facts: { bundle_components: [piece] } };
  fns.trimBundleForWholesale(item);
  eq(Object.keys(item.select_facts.bundle_components[0]).sort(), ["description", "fabric_type", "features", "filter_style", "long_description", "model_number", "quantity", "selling_features", "setup_size_raw"], "the Wholesale SET prompts get: model, description, long description, selling features, features, fabric type, size, quantity, style (no color, fabric content or measured attributes)");
  const text = fns.formatBundleComponents(item.select_facts.bundle_components);
  ok(text.includes("style Rustic, Transitional") && text.includes("selling features: Round: seats six") && text.includes("fabric Textured") && !/Gray|polyester|rail_to_floor/.test(text), "...and they are written into the prompt, without the color or the fabric content");
  const other = fns.formatBundleComponents([piece]);
  ok(other.includes("color Gray") && other.includes("style Rustic, Transitional") && other.includes("selling features: Round: seats six"), "every marketplace's SET prompt prints what the snapshot holds (color, style, selling features), nothing is switched per marketplace");
  ok(/marketplace === WHOLESALE_MARKETPLACE \? withPhotos\.map\(trimBundleForWholesale\)/.test(api) && (api.match(/\}, marketplace\) as ItemCtx\[\]/g) || []).length === 2, "only a Wholesale batch trims, on both passes");
  const sql127 = read("sql/127_bundle_components_selling_features_style.sql");
  ok(/'selling_features',\s+to_jsonb\(selling_features\)/.test(sql127) && /'filter_style',\s+attributes -> 'filter_style' ->> 'v'/.test(sql127) && /'fabric_color',\s+fabric_color/.test(sql127), "sql/127: the snapshot gains selling_features and filter_style and loses nothing");
  ok(/wf0_refresh_bundle_components/.test(read("sql/126_apply_refreshes_bundles.sql")), "a Content Import apply rebuilds the snapshots (sql/126), so an import made after the set was made reaches it");
}

// Catalog upload and content import in any order (sql/128)
{
  const sql128 = read("sql/128_import_order_independent.sql");
  ok(/add column if not exists long_description_imported boolean not null default false/.test(sql128), "sql/128: product_info_master.long_description_imported marks copy written by an import");
  ok(/case when product_info_master\.long_description_imported then product_info_master\.long_description/.test(sql128), "...the catalog upload keeps an imported long_description, and still takes its own text for the rest");
  ok(/update product_info_master p set long_description_imported = true\s+from _ci_items i/.test(sql128), "...ci_apply sets the flag for every model it wrote copy for");
  const catPart = sql128.slice(sql128.indexOf("function wf0_import_website_export"), sql128.indexOf("function ci_apply"));
  ok(/perform wf0_refresh_bundle_components\(array\(/.test(catPart) && /join tmp_import_rows t/.test(catPart), "...the catalog upload rebuilds the snapshot of every set that contains a model of the file");
}

console.log(`\nContent import: ${passed} passed`);
