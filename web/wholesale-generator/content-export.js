// =============================================================
// content-export.js · lays the database out into a New Arrival sheet or a New Template
//
// No DOM and no globals: JSZip is passed in, so this runs in the browser and in node
// (scripts/test_content_import.mjs). The data comes from ci_export() (sql/96).
//
// New Arrival -> buildNewArrivalAoA(data): a new sheet, same 17 columns as the files
//   (Item No. ... Selling Features & Benefits, Style#1-3, Color#1-3). Collection Name
//   and Collection Marketing Copy sit on a block's first row, blocks are separated by
//   a blank row, sets (no copy) stay as rows with empty J / K.
//
// New Template -> fillTemplate(JSZip, bytes, data): fills the template the person
//   picked IN PLACE. Only the data rows (row 4 down) of Casegood and Seating are
//   replaced; the header rows, merged cells, column widths, frozen panes, the Values
//   sheet and every dropdown definition are the template's own, untouched. Which
//   column a value goes to is read from that template's three header rows, so a
//   template whose columns moved still works. A value that finds no column is
//   reported, not dropped silently.
// =============================================================
import { readTemplateColumns, valuesAttribute } from "./content-parse.js";

const clean = (v) => String(v ?? "").replace(/ /g, " ").replace(/\s+/g, " ").trim().toLowerCase();
const colIndex = (letters) => letters.split("").reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
function colLetters(i) {
  let n = i + 1, s = "";
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
const xmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const xmlUnesc = (s) => String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const isNumeric = (v) => /^-?\d+(\.\d+)?$/.test(String(v));

export class ExportError extends Error {
  constructor(code, vars = {}) { super(code); this.code = code; this.vars = vars; }
}

// ---------------------------------------------------------------
// New Arrival
// ---------------------------------------------------------------
export const NEW_ARRIVAL_HEADER = [
  "Item No.", "Description", "Unit Price", "Promotional Price", "Setup Size", "Features", null,
  "Collection Name", "Collection Marketing Copy", "Product Marketing Copy", "Selling Features & Benefits",
  "Style#1", "Style#2", "Style#3", "Color#1", "Color#2", "Color#3",
];
const slotValues = (j) => (Array.isArray(j) ? j.map((x) => x?.value).filter(Boolean) : []);

export function buildNewArrivalAoA(data) {
  const byModel = new Map((data.products || []).map((p) => [p.model, p]));
  const aoa = [NEW_ARRIVAL_HEADER.slice()];
  const notFound = [];
  let items = 0, withCopy = 0, blocksWithCopy = 0;
  for (const block of data.blocks || []) {
    let first = true;
    const blockRows = [];
    for (const model of block.models || []) {
      const p = byModel.get(model);
      if (!p) continue;
      const row = new Array(17).fill(null);
      row[0] = model;
      if (!p.found) { notFound.push(model); blockRows.push(row); continue; }
      items++;
      row[1] = p.description ?? null; row[2] = p.unit_price ?? null; row[3] = p.promo_price ?? null; row[4] = p.setup_size ?? null;
      if (p.product_copy) { row[9] = p.product_copy; withCopy++; }
      if (p.selling_features?.length) row[10] = p.selling_features.join("\n");
      slotValues(p.style).slice(0, 3).forEach((v, i) => { row[11 + i] = v; });
      slotValues(p.color).slice(0, 3).forEach((v, i) => { row[14 + i] = v; });
      blockRows.push(row);
    }
    if (!blockRows.length) continue;
    const copy = (block.models || []).map((m) => byModel.get(m)?.collection_copy).find(Boolean) || null;
    blockRows[0][7] = block.name ?? null;
    blockRows[0][8] = copy;
    if (copy) blocksWithCopy++;
    if (aoa.length > 1) aoa.push([]);
    aoa.push(...blockRows);
  }
  return { aoa, stats: { items, withCopy, blocks: (data.blocks || []).length, blocksWithCopy, notFound } };
}

// ---------------------------------------------------------------
// New Template: reading the template's xml
// ---------------------------------------------------------------
export function readSharedStrings(xml) {
  const out = [];
  for (const m of String(xml || "").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const body = m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
    out.push(xmlUnesc([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  }
  return out;
}

const CELL_RE = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const ROW_RE = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
const attr = (attrs, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];

function cellText(attrs, inner, sst) {
  const t = attr(attrs, "t");
  const v = /<v>([\s\S]*?)<\/v>/.exec(inner || "")?.[1];
  if (t === "s") return v === undefined ? null : sst[Number(v)] ?? null;
  if (t === "inlineStr") return xmlUnesc([...(inner || "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(""));
  if (v === undefined) return null;
  return t === "str" ? xmlUnesc(v) : v;
}

// The first `count` rows as arrays of cell text (the shape parseTemplate reads).
// A merged range shows only its top-left cell in Excel, but the file keeps whatever text
// the other cells held before they were merged (a stale "Bed Type" under a Color header),
// so those hidden cells are read as empty.
export function headerRows(sheetXml, sst, count = 3) {
  const aoa = Array.from({ length: count }, () => []);
  const hidden = new Set();
  for (const m of sheetXml.matchAll(/<mergeCell\b[^>]*?\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    for (let r = Number(m[2]); r <= Number(m[4]); r++) {
      for (let c = colIndex(m[1]); c <= colIndex(m[3]); c++) if (r !== Number(m[2]) || c !== colIndex(m[1])) hidden.add(`${r}:${c}`);
    }
  }
  for (const r of sheetXml.matchAll(ROW_RE)) {
    const n = Number(attr(r[1], "r"));
    if (!n || n > count) continue;
    for (const c of (r[2] || "").matchAll(CELL_RE)) {
      const ref = /^([A-Z]+)\d+$/.exec(attr(c[1], "r") || "");
      if (!ref || hidden.has(`${n}:${colIndex(ref[1])}`)) continue;
      aoa[n - 1][colIndex(ref[1])] = cellText(c[1], c[2], sst);
    }
  }
  return aoa.map((row) => Array.from(row, (x) => (x === undefined ? null : x)));
}

// ---------------------------------------------------------------
// New Template: which cell each value goes to
// ---------------------------------------------------------------
export function placeProducts(layout, products, exportSpelling, rules) {
  const bySlot = new Map(), byGroup = new Map(), others = new Map();
  layout.forEach((m, c) => {
    if (!m) return;
    const g = `${clean(m.category)}|${clean(m.attr)}`;
    bySlot.set(`${g}|${slotKey(m.slot)}`, c);
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(c);
    if (OTHER_SLOT.test(slotKey(m.slot))) { if (!others.has(g)) others.set(g, []); others.get(g).push(c); }
  });
  const spelling = new Map((exportSpelling || []).map((o) => [`${clean(o.category)}|${clean(o.attribute)}|${clean(o.value)}`, o.export_value]));
  const placed = [], unplaced = [], notFound = [], missing = [];
  for (const p of products) {
    if (!p.found) { notFound.push(p.model); continue; }
    const cells = new Map([[0, p.model]]);   // column A is the model number
    const cat = clean(p.category);
    for (const v of p.values || []) {
      const g = `${cat}|${clean(v.attr)}`;
      let col;
      if (clean(v.attr) === "other features") {
        // Other Features: a feature that has a column of its own goes there (Swivel under "Swivel");
        // every other value takes the next free "Other" column in order, whatever number the AI list gave it
        const s = slotKey(v.slot);
        if (!OTHER_SLOT.test(s)) col = bySlot.get(`${g}|${s}`);
        if (col === undefined) col = bySlot.get(`${g}|${slotKey(v.value)}`);
        if (col !== undefined && cells.has(col)) col = undefined;
        if (col === undefined) col = (others.get(g) || []).find((c) => !cells.has(c));
      } else {
        col = bySlot.get(`${g}|${slotKey(v.slot)}`);
        if (col === undefined || cells.has(col)) col = (byGroup.get(g) || []).find((c) => !cells.has(c));
      }
      if (col === undefined) { unplaced.push({ model: p.model, attr: v.attr, slot: v.slot, value: v.value }); continue; }
      cells.set(col, spelling.get(`${g}|${clean(v.value)}`) ?? v.value);
    }
    // the template's required columns (black header); a note limits one to certain item types
    for (const r of rules?.required || []) {
      if (r.sheet !== p.sheet || r.category !== cat || cells.has(r.col)) continue;
      if (r.itemTypes && !r.itemTypes.includes(clean(p.item_type))) continue;
      missing.push({ model: p.model, attr: r.attr, slot: r.slot });
    }
    placed.push({ model: p.model, sheet: p.sheet, cells });
  }
  return { placed, unplaced, notFound, missing };
}

// ---------------------------------------------------------------
// New Template: the rules the template file itself carries
//
//   * a column whose header cell has a black fill is required (Style_1, Color_1, Fabric Type...);
//     a note in 【】 narrows it: "Bed Type_1 【for item_type=Beds, Bedroom Set】" is required for
//     those item types only;
//   * on the Values sheet, options boxed together with a border are alternatives: at most one of
//     a box may be filled ("Faux Marble Top, Glass Top, Marble Top, Sintered Stone Top").
//
// Neither shows up in the cell text, only in the file's styles, so they are read from the xml.
// ---------------------------------------------------------------
const OTHER_SLOT = /^other\s*\d*$/;
const slotKey = (v) => clean(v).replace(/_/g, " ");

function readStyles(xml) {
  const fills = [...(/<fills\b[^>]*>([\s\S]*?)<\/fills>/.exec(xml || "")?.[1] || "").matchAll(/<fill>([\s\S]*?)<\/fill>/g)].map((m) => m[1]);
  const black = fills.map((f) => /patternType="solid"/.test(f)
    && (/<fgColor\b(?=[^>]*\btheme="1")(?![^>]*\btint=)[^>]*>/.test(f) || /<fgColor\b[^>]*\brgb="(?:FF)?000000"/i.test(f)));
  const borders = [...(/<borders\b[^>]*>([\s\S]*?)<\/borders>/.exec(xml || "")?.[1] || "").matchAll(/<border\b[^>]*?(?:\/>|>([\s\S]*?)<\/border>)/g)].map((m) => {
    const side = (n) => new RegExp(`<${n}\\b[^>]*\\bstyle="[^"]+"`).test(m[1] || "");
    return { l: side("left"), r: side("right"), t: side("top"), b: side("bottom") };
  });
  const xfs = [...(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml || "")?.[1] || "").matchAll(/<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g)].map((m) => ({
    fill: Number(attr(m[1], "fillId") || 0), border: Number(attr(m[1], "borderId") || 0),
  }));
  const none = { l: false, r: false, t: false, b: false };
  return {
    black: (s) => !!black[xfs[Number(s)]?.fill],
    border: (s) => borders[xfs[Number(s)]?.border] || none,
  };
}

// every cell of a sheet: Map "row:col" -> { s: style index, text }
function sheetGrid(xml, sst) {
  const grid = new Map();
  for (const r of xml.matchAll(ROW_RE)) {
    const n = Number(attr(r[1], "r"));
    if (!n) continue;
    for (const c of (r[2] || "").matchAll(CELL_RE)) {
      const ref = /^([A-Z]+)\d+$/.exec(attr(c[1], "r") || "");
      if (!ref) continue;
      grid.set(`${n}:${colIndex(ref[1])}`, { s: attr(c[1], "s"), text: cellText(c[1], c[2], sst) });
    }
  }
  return grid;
}

// { required: [{ sheet, col, category, attr, slot, itemTypes }], exclusive: [{ category, attr, values }] }
// (category / attr / slot / values are lower case, the way placeProducts compares them)
export async function readTemplateRules(JSZip, bytes) {
  const out = { required: [], exclusive: [] };
  let zip;
  try { zip = await JSZip.loadAsync(bytes); } catch { return out; }
  const read = async (p) => { const f = zip.file(p); return f ? await f.async("string") : null; };
  const workbook = await read("xl/workbook.xml");
  const rels = await read("xl/_rels/workbook.xml.rels");
  if (!workbook || !rels) return out;
  const sst = readSharedStrings((await read("xl/sharedStrings.xml")) || "");
  const styles = readStyles(await read("xl/styles.xml"));
  const pathOf = (name) => {
    const sheet = [...workbook.matchAll(/<sheet\b([^>]*?)\/>/g)].find((s) => attr(s[1], "name") === name);
    const rid = sheet && attr(sheet[1], "r:id");
    const rel = rid && [...rels.matchAll(/<Relationship\b([^>]*?)\/>/g)].find((r) => attr(r[1], "Id") === rid);
    const t = rel && attr(rel[1], "Target");
    return t ? "xl/" + t.replace(/^\/?(xl\/)?/, "") : null;
  };

  const known = new Map();
  for (const name of ["Casegood", "Seating"]) {
    const path = pathOf(name);
    const xml = path && await read(path);
    if (!xml) continue;
    const head = headerRows(xml, sst, 3);
    const layout = readTemplateColumns(head);
    const grid = sheetGrid(xml, sst);
    const raw = (r, c) => String(grid.get(`${r}:${c}`)?.text ?? "");
    layout.forEach((m, c) => {
      if (!m) return;
      known.set(`${clean(m.category)}|${clean(m.attr)}`, m.attr);
      const c2 = grid.get(`2:${c}`), c3 = grid.get(`3:${c}`);
      const slotText = clean(raw(3, c).replace(/【[^】]*】/g, ""));
      const required = (c3 && styles.black(c3.s) && slotText) || (c2 && styles.black(c2.s) && !slotText);
      if (!required) return;
      const note = /for\s+item_type\s*=\s*([^】]+)/i.exec(raw(3, c) + "】" + raw(2, c) + "】");
      out.required.push({
        sheet: name, col: c, category: clean(m.category), attr: clean(m.attr), slot: slotKey(m.slot),
        itemTypes: note ? note[1].split(",").map((x) => clean(x).toLowerCase()).filter(Boolean) : null,
      });
    });
  }

  const vpath = pathOf("Values");
  const vxml = vpath && await read(vpath);
  if (vxml) {
    const grid = sheetGrid(vxml, sst);
    let maxRow = 0, maxCol = 0;
    for (const k of grid.keys()) { const [r, c] = k.split(":").map(Number); maxRow = Math.max(maxRow, r); maxCol = Math.max(maxCol, c); }
    let cat = "";
    for (let c = 0; c <= maxCol; c++) {
      const catCell = clean(grid.get(`1:${c}`)?.text);
      if (catCell) cat = catCell;
      const head = clean(grid.get(`2:${c}`)?.text);
      if (!cat || !head) continue;
      const attrName = valuesAttribute(head, cat, known);
      let run = null;
      const close = () => {
        if (run && run.length > 1) out.exclusive.push({ category: clean(cat), attr: clean(attrName), values: run.map((v) => clean(v).toLowerCase()) });
        run = null;
      };
      for (let r = 3; r <= maxRow; r++) {
        const cell = grid.get(`${r}:${c}`);
        const b = cell ? styles.border(cell.s) : null;
        if (!cell || !b || !(b.l && b.r)) { close(); continue; }
        if (b.t && run) close();
        if (!run) run = [];
        const text = clean(cell.text);
        if (text) run.push(text);
        if (b.b) close();
      }
      close();
    }
  }
  return out;
}

// Keeps one value of each exclusive box (the first the AI listed) and reports the rest.
export function applyExclusive(products, rules) {
  const dropped = [];
  const boxes = new Map();
  for (const e of rules?.exclusive || []) {
    const k = `${e.category}|${e.attr}`;
    if (!boxes.has(k)) boxes.set(k, []);
    boxes.get(k).push(new Set(e.values));
  }
  const next = (products || []).map((p) => {
    const values = [];
    const kept = new Map();   // box -> the value that stayed
    for (const v of p.values || []) {
      const bs = boxes.get(`${clean(p.category)}|${clean(v.attr)}`) || [];
      const box = bs.find((b) => b.has(clean(v.value)));
      if (!box) { values.push(v); continue; }
      if (!kept.has(box)) { kept.set(box, v.value); values.push(v); continue; }
      dropped.push({ model: p.model, attr: v.attr, kept: kept.get(box), dropped: v.value });
    }
    return { ...p, values };
  });
  return { products: next, dropped };
}

// ---------------------------------------------------------------
// New Template: rewriting a sheet's data rows
// ---------------------------------------------------------------
function cellXml(ref, style, value) {
  const s = style === undefined ? "" : ` s="${style}"`;
  if (value === null || value === undefined || value === "") return `<c r="${ref}"${s}/>`;
  if (isNumeric(value)) return `<c r="${ref}"${s}><v>${value}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(value)}</t></is></c>`;
}

// Replaces every row from startRow down with `rows` (arrays of {col -> value} maps).
// Each cell keeps the style the template already used for that column in its data rows
// (or the column's own style), so the new rows look like the ones they replace.
export function fillSheetXml(xml, rows, startRow = 4) {
  const m = /<sheetData\s*\/>|<sheetData>([\s\S]*?)<\/sheetData>/.exec(xml);
  if (!m) throw new ExportError("tplx.noSheetData");
  const colStyle = new Map();
  for (const c of (/<cols>([\s\S]*?)<\/cols>/.exec(xml)?.[1] || "").matchAll(/<col\b([^>]*?)\/>/g)) {
    const min = Number(attr(c[1], "min")), max = Number(attr(c[1], "max")), s = attr(c[1], "style");
    if (s !== undefined) for (let i = min; i <= max; i++) colStyle.set(i - 1, s);
  }
  const keep = [];
  const dataStyle = new Map();
  let maxCol = 0;
  for (const r of (m[1] || "").matchAll(ROW_RE)) {
    const n = Number(attr(r[1], "r"));
    if (n < startRow) { keep.push(r[0]); continue; }
    for (const c of (r[2] || "").matchAll(CELL_RE)) {
      const ref = /^([A-Z]+)\d+$/.exec(attr(c[1], "r") || "");
      const s = attr(c[1], "s");
      if (ref && s !== undefined && !dataStyle.has(colIndex(ref[1]))) dataStyle.set(colIndex(ref[1]), s);
    }
  }
  const styleOf = (c) => dataStyle.get(c) ?? colStyle.get(c);
  const out = rows.map((cells, i) => {
    const n = startRow + i;
    const cols = [...cells.keys()].sort((a, b) => a - b);
    if (cols.length) maxCol = Math.max(maxCol, cols[cols.length - 1]);
    return `<row r="${n}">${cols.map((c) => cellXml(colLetters(c) + n, styleOf(c), cells.get(c))).join("")}</row>`;
  });
  const sheetData = `<sheetData>${keep.join("")}${out.join("")}</sheetData>`;
  let next = xml.slice(0, m.index) + sheetData + xml.slice(m.index + m[0].length);
  const dim = /<dimension ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"\/>/.exec(next);
  if (dim) {
    const lastRow = Math.max(startRow - 1, startRow - 1 + rows.length);
    const lastCol = Math.max(colIndex(dim[3]), maxCol);
    next = next.replace(dim[0], `<dimension ref="${dim[1]}${dim[2]}:${colLetters(lastCol)}${Math.max(lastRow, 1)}"/>`);
  }
  return next;
}

// ---------------------------------------------------------------
// New Template: the whole workbook
// ---------------------------------------------------------------
export async function fillTemplate(JSZip, bytes, data) {
  let zip;
  try { zip = await JSZip.loadAsync(bytes); } catch { throw new ExportError("tplx.notXlsx"); }
  const read = async (p) => { const f = zip.file(p); return f ? await f.async("string") : null; };
  const workbook = await read("xl/workbook.xml");
  const rels = await read("xl/_rels/workbook.xml.rels");
  if (!workbook || !rels) throw new ExportError("tplx.notXlsx");
  const sst = readSharedStrings((await read("xl/sharedStrings.xml")) || "");
  const target = (name) => {
    const sheet = [...workbook.matchAll(/<sheet\b([^>]*?)\/>/g)].find((s) => attr(s[1], "name") === name);
    const rid = sheet && attr(sheet[1], "r:id");
    const rel = rid && [...rels.matchAll(/<Relationship\b([^>]*?)\/>/g)].find((r) => attr(r[1], "Id") === rid);
    const t = rel && attr(rel[1], "Target");
    return t ? "xl/" + t.replace(/^\/?(xl\/)?/, "") : null;
  };

  const sheets = {};
  for (const name of ["Casegood", "Seating"]) {
    const path = target(name);
    if (!path) continue;
    const xml = await read(path);
    const head = headerRows(xml, sst, 3);
    if (!/^model/i.test(String(head[2][0] || "").trim())) throw new ExportError("tplx.noHeader", { sheet: name });
    sheets[name] = { path, xml, layout: readTemplateColumns(head) };
  }
  if (!Object.keys(sheets).length) throw new ExportError("tplx.noSheets");

  // required columns and "only one of these" boxes, read from the template file itself
  let rules = { required: [], exclusive: [] };
  try { rules = await readTemplateRules(JSZip, bytes); } catch { /* without them the file is filled as before */ }
  const kept = applyExclusive((data.products || []).map((p) => ({ ...p, sheet: p.sheet || "Casegood" })), rules);

  const stats = { products: 0, unplaced: [], notFound: [], missing: [], dropped: kept.dropped, sheets: {} };
  for (const [name, sh] of Object.entries(sheets)) {
    const mine = kept.products.filter((p) => p.sheet === name);
    const { placed, unplaced, notFound, missing } = placeProducts(sh.layout, mine, data.exports, rules);
    stats.unplaced.push(...unplaced); stats.notFound.push(...notFound); stats.missing.push(...missing);
    stats.sheets[name] = placed.length; stats.products += placed.length;
    zip.file(sh.path, fillSheetXml(sh.xml, placed.map((p) => p.cells), 4));
  }
  const missing = [...new Set((data.products || []).filter((p) => p.found && !sheets[p.sheet || "Casegood"]).map((p) => p.sheet || "Casegood"))];
  if (missing.length) stats.missingSheets = missing;
  const out = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return { bytes: out, stats };
}
