// =============================================================
// content-parse.js · parsers for the Content Import tab (no DOM, no imports)
//
// Both take plain arrays of rows (what SheetJS gives back from
// sheet_to_json(sheet, { header: 1, defval: null })), so they run the same in
// the browser and in node (scripts/test_content_import.mjs).
//
// New Arrival  -> { items, blocks, warnings, stats }
//   One block = the rows between blank lines. Collection Name (H) and
//   Collection Marketing Copy (I) are written on a block's first row only, so
//   they are the first non-empty value in the block. Product Marketing Copy (J)
//   and Selling Features (K) are per item. Set rows (9646DV*3, 2501-1*4...) have
//   no J, so they get no item entry but still count as members of their block.
//   Column G has no header (a Chinese cover note) and is ignored everywhere.
//
// New Template -> { rows, options, warnings, stats }
//   Casegood and Seating carry three header rows: category (Casegood only has
//   several), attribute group, slot (Style_1, Style_2...). A group name appears
//   once at its first column and covers the columns after it until the next
//   one. Values has the allowed options per (category, attribute); values in a
//   data cell are matched to them ignoring case and non-breaking spaces and
//   written with the option's spelling; a value with no matching option is
//   kept and flagged `off`.
// =============================================================

export class ParseError extends Error {
  constructor(code, vars = {}) { super(code); this.code = code; this.vars = vars; }
}

const clean = (v) => (v === null || v === undefined ? "" : String(v)).replace(/ /g, " ").replace(/\s+/g, " ").trim();
const text = (v) => (v === null || v === undefined ? "" : String(v)).replace(/\r\n?/g, "\n").trim();
const cellValue = (v) => (typeof v === "number" ? String(v) : clean(v));
const titleCase = (s) => s.replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
const norm = (s) => clean(s).toLowerCase();

// ---------------------------------------------------------------
// New Arrival
// ---------------------------------------------------------------
export function parseNewArrival(aoa) {
  const warnings = [];
  const header = (aoa[0] || []).map((h) => norm(h));
  const find = (...names) => header.findIndex((h) => names.includes(h));
  const cItem = find("item no.", "item no", "item #");
  const cName = find("collection name");
  const cColl = find("collection marketing copy");
  const cProd = find("product marketing copy");
  const cSell = find("selling features & benefits", "selling features and benefits");
  // Style#1-3 / Color#1-3 (optional: a file without them imports as before)
  const cStyle = [1, 2, 3].map((n) => find(`style#${n}`, `style ${n}`, `style_${n}`)).filter((c) => c >= 0);
  const cColor = [1, 2, 3].map((n) => find(`color#${n}`, `color ${n}`, `color_${n}`)).filter((c) => c >= 0);
  const missing = [];
  if (cItem < 0) missing.push("Item No.");
  if (cProd < 0) missing.push("Product Marketing Copy");
  if (missing.length) throw new ParseError("na.missingCols", { cols: missing.join(", "), headers: header.filter(Boolean).join(", ") });

  // A row is blank when every column that has a header is empty (column G has
  // none: it holds cover notes that can sit on an otherwise empty row).
  const headed = header.map((h, i) => (h ? i : -1)).filter((i) => i >= 0);
  const isBlank = (row) => headed.every((i) => clean(row[i]) === "");

  const items = new Map();
  const attrs = new Map();   // model -> { model, style: [...], color: [...] }; only models with a Style or Color cell filled
  const blocks = [];
  let cur = null;
  const flush = () => { if (cur && (cur.members.length || cur.name || cur.copy)) blocks.push(cur); cur = null; };
  const newBlock = () => ({ name: "", copy: "", members: [] });

  for (let r = 1; r < aoa.length; r++) {
    const row = aoa[r] || [];
    if (isBlank(row)) { flush(); continue; }
    // A different collection name on a later row starts a new block even with no
    // blank line between (Kubo / Calma in the 2026-09 file).
    const rowName = cName >= 0 ? clean(row[cName]) : "";
    if (cur && cur.name && rowName && norm(rowName) !== norm(cur.name)) flush();
    if (!cur) cur = newBlock();
    if (cName >= 0 && !cur.name) cur.name = rowName;
    if (cColl >= 0 && !cur.copy) cur.copy = text(row[cColl]);
    const model = clean(row[cItem]);
    if (!model) continue;
    if (!cur.members.includes(model)) cur.members.push(model);
    // The slots are kept in order and de-duplicated; the row that has them wins when a model is repeated.
    const slots = (cols) => [...new Set(cols.map((c) => clean(row[c])).filter(Boolean))];
    const style = slots(cStyle), color = slots(cColor);
    if (style.length || color.length) {
      const had = attrs.get(model) || { model, style: [], color: [] };
      if (!had.style.length && style.length) had.style = style;
      if (!had.color.length && color.length) had.color = color;
      attrs.set(model, had);
    }
    const copy = text(row[cProd]);
    const features = cSell >= 0 ? text(row[cSell]).split("\n").map((s) => s.trim()).filter(Boolean) : [];
    if (!copy && !features.length) continue;
    const prev = items.get(model);
    if (!prev) {
      items.set(model, { model, copy, features, block: blocks.length });
    } else {
      // The same model on two rows (a cover repeat): the row that has the copy wins.
      if (prev.copy && copy && norm(prev.copy) !== norm(copy)) warnings.push({ code: "na.conflict", model });
      if (!prev.copy && copy) prev.copy = copy;
      if (!prev.features.length && features.length) prev.features = features;
    }
  }
  flush();

  const blockOut = blocks.map((b) => ({
    collection_name: b.name || null, copy: b.copy || "", members: b.members, anchor: b.members[0] || null,
  }));
  for (const b of blockOut) {
    if (b.copy && !b.collection_name) warnings.push({ code: "na.copyNoName", model: b.anchor || "" });
  }
  const itemList = [...items.values()].map(({ model, copy, features }) => ({ model, copy, features }));
  const withoutCopy = [...new Set(blocks.flatMap((b) => b.members))].filter((m) => !items.has(m));
  const attrList = [...attrs.values()];
  return {
    items: itemList,
    blocks: blockOut,
    attrs: attrList,
    warnings,
    stats: {
      items: itemList.length,
      styles: attrList.filter((a) => a.style.length).length,
      colors: attrList.filter((a) => a.color.length).length,
      blocks: blockOut.length,
      blocksWithCopy: blockOut.filter((b) => b.copy).length,
      withoutCopy: withoutCopy.length,
      withoutCopyList: withoutCopy.slice(0, 12),
    },
  };
}

// ---------------------------------------------------------------
// New Template
// ---------------------------------------------------------------
// A header may carry a note in 【】: "Bed Size【for item_type=Beds】", "Bed Type_1 【for item_type=Beds,
// Bedroom Set】". The note says when the column is required; it is not part of the name.
const headerName = (v) => clean(String(v ?? "").replace(/【[^】]*】/g, ""));

// Reads the three header rows of Casegood / Seating into one entry per column.
export function readTemplateColumns(aoa) {
  const catRow = aoa[0] || [], grpRow = aoa[1] || [], slotRow = aoa[2] || [];
  const width = Math.max(catRow.length, grpRow.length, slotRow.length);
  const cols = [];
  let cat = "", grp = "";
  for (let c = 1; c < width; c++) {
    const catCell = headerName(catRow[c]);
    if (catCell && catCell !== cat) { cat = catCell; grp = ""; }
    const grpCell = headerName(grpRow[c]);
    if (grpCell) grp = grpCell;
    if (!cat || !grp) continue;
    cols[c] = { category: cat, attr: grp, slot: headerName(slotRow[c]) || grp };
  }
  return cols;
}

// Values headers carry a category prefix in some blocks ("Occ Style",
// "Lighting Color", "Accent Style"); "Other" is the template's "Other Features".
export function valuesAttribute(header, category, known) {
  const catLower = category.toLowerCase();
  const full = clean(header);
  // The whole header first ("Bed Size", "Seating Capacity" are real attribute names that
  // merely start with the category's own word), the prefix-stripped one second.
  if (full.toLowerCase() === "other") return known.get(catLower + "|other features") || "Other Features";
  const direct = known.get(catLower + "|" + full.toLowerCase());
  if (direct) return direct;
  const words = full.split(" ");
  const first = words[0].toLowerCase();
  if (words.length > 1 && (first === catLower || (first.length >= 3 && catLower.startsWith(first)))) {
    const rest = words.slice(1).join(" ");
    return known.get(catLower + "|" + rest.toLowerCase()) || titleCase(rest);
  }
  return titleCase(full);
}

export function parseTemplate(sheets) {
  const warnings = [];
  const { Casegood, Seating, Values } = sheets;
  if (!Casegood && !Seating) throw new ParseError("tpl.noSheets");

  // 1) the attribute group names the template itself uses -> canonical spelling
  const catCanon = new Map();      // lower category -> display
  const known = new Map();         // "cat|attr" lower -> display attr
  const colsBySheet = {};
  for (const [name, aoa] of [["Casegood", Casegood], ["Seating", Seating]]) {
    if (!aoa) continue;
    colsBySheet[name] = readTemplateColumns(aoa);
  }
  const valuesRows = Values || [];
  const valuesCatRow = valuesRows[0] || [];
  for (let c = 0; c < valuesCatRow.length; c++) {
    const v = clean(valuesCatRow[c]);
    if (v) catCanon.set(v.toLowerCase(), v);
  }
  const canonCat = (c) => catCanon.get(c.toLowerCase()) || (c === c.toUpperCase() ? titleCase(c) : c);
  for (const cols of Object.values(colsBySheet)) {
    for (const m of cols) {
      if (!m) continue;
      m.category = canonCat(m.category);
      const key = m.category.toLowerCase() + "|" + m.attr.toLowerCase();
      if (!known.has(key)) known.set(key, m.attr);
      m.attr = known.get(key);
    }
  }

  // 2) the options
  const options = [];
  const optIndex = new Map();      // "cat|attr" -> Map(norm value -> display value)
  let cat = "";
  const vHead = valuesRows[1] || [];
  for (let c = 0; c < Math.max(vHead.length, valuesCatRow.length); c++) {
    const catCell = clean(valuesCatRow[c]);
    if (catCell) cat = canonCat(catCell);
    const headCell = clean(vHead[c]);
    if (!cat || !headCell) continue;
    const attr = valuesAttribute(headCell, cat, known);
    const key = cat.toLowerCase() + "|" + attr.toLowerCase();
    const map = optIndex.get(key) || new Map();
    let sort = map.size;
    for (let r = 2; r < valuesRows.length; r++) {
      const raw = valuesRows[r]?.[c];
      const value = cellValue(raw);
      if (!value) continue;
      const k = value.toLowerCase();
      if (map.has(k)) continue;
      map.set(k, value);
      options.push({ category: cat, attribute: attr, value, raw: typeof raw === "string" ? raw.replace(/\s+/g, (m) => (m === " " ? m : " ")).trim() : value, sort: sort++ });
    }
    optIndex.set(key, map);
  }

  // 3) the products
  const byModel = new Map();
  let valueCount = 0, offCount = 0, emptyRows = 0;
  for (const [sheetName, aoa] of [["Casegood", Casegood], ["Seating", Seating]]) {
    if (!aoa) continue;
    const cols = colsBySheet[sheetName];
    for (let r = 3; r < aoa.length; r++) {
      const row = aoa[r] || [];
      const model = clean(row[0]);
      if (!model) continue;
      const values = [];
      for (let c = 1; c < row.length; c++) {
        const value = cellValue(row[c]);
        const meta = cols[c];
        if (!value || !meta) continue;
        const opts = optIndex.get(meta.category.toLowerCase() + "|" + meta.attr.toLowerCase());
        const item = { attr: meta.attr, slot: meta.slot, value, ord: c, cat: meta.category };
        if (opts) {
          const hit = opts.get(value.toLowerCase());
          if (hit) item.value = hit; else { item.off = true; offCount++; }
        }
        values.push(item);
      }
      if (!values.length) { emptyRows++; continue; }
      const counts = new Map();
      for (const v of values) counts.set(v.cat, (counts.get(v.cat) || 0) + 1);
      const category = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      valueCount += values.length;
      if (byModel.has(model)) warnings.push({ code: "tpl.dupModel", model });
      byModel.set(model, { model, sheet: sheetName, category, values: values.map(({ cat: _c, ...v }) => v) });
    }
  }
  const rows = [...byModel.values()];
  // Option lists with no matching column in either sheet (kept, just unused).
  const unused = [...new Set(options.filter((o) => !known.has(o.category.toLowerCase() + "|" + o.attribute.toLowerCase())).map((o) => `${o.category} / ${o.attribute}`))];
  if (unused.length) warnings.push({ code: "tpl.optionsUnused", list: unused.join(", ") });
  if (!options.length) warnings.push({ code: "tpl.noValues" });
  return {
    rows, options, warnings,
    stats: { products: rows.length, values: valueCount, off: offCount, emptyRows, optionLists: optIndex.size, options: options.length },
  };
}

// Release month from a file name: "2026_8 New Arrival.xlsx" -> "2026-08".
export function monthFromFileName(name) {
  const m = /(20\d{2})[-_ .]?(0?[1-9]|1[0-2])(?!\d)/.exec(String(name || ""));
  return m ? `${m[1]}-${m[2].padStart(2, "0")}` : "";
}

// Which kind of file a workbook is, from its sheet names.
export function detectKind(sheetNames) {
  const names = sheetNames.map((s) => s.toLowerCase());
  const arrival = names.includes("new arrival");
  const template = names.includes("casegood") || names.includes("seating");
  if (arrival && !template) return "NEW_ARRIVAL";
  if (template && !arrival) return "NEW_TEMPLATE";
  return null;
}
