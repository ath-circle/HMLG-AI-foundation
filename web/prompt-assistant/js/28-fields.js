/* ============================================================
   Field linking, the other direction.

   1. A field is usually born in a System Prompt: a new line in a field list, or a new
      cell that lists some fields. This notices it and puts it into the Output Schema
      (and the reverse: a field the Schema has but the prompt's list lacks).
   2. Call 1's output  →  Call 2's System Prompt. Call 2 talks about Call 1's fields by
      name (primary_angle, story_beats …). ⟦in:description.primary_angle⟧ names one so it
      cannot drift; this lists which Call 1 fields Call 2 uses, which it ignores,
      and which names it mentions that Call 1 does not produce.
   ============================================================ */

function mentionSpans(text, name) {
  const toks = tokensIn(text);
  const re = new RegExp('(?<![\\w.])' + escRe(name) + '(?![\\w])', 'g');
  const out = [];
  let m;
  while ((m = re.exec(text))) {
    if (toks.some(t => m.index >= t.a && m.index < t.b)) continue;
    out.push({ a: m.index, b: m.index + name.length });
  }
  return out;
}

/* ---------- 1. prompt lists <-> Output Schema ---------- */
// near-miss lists: a name only in the prose (→ add to Schema) or only in the Schema (→ add to the prose)
function fieldSync(T, stage) {
  const adds = [], fills = [];
  for (const mm of listMismatches(T, stage)) {
    for (const name of mm.extra) adds.push({ cell: mm.cell, cand: mm.cand, name, valid: validName(name) });
    for (const name of mm.missing) fills.push({ cell: mm.cell, cand: mm.cand, blk: mm.blk, name });
  }
  return { adds, fills };
}

// a cell that was written / edited and lists several names, but describes no field yet
function proposeFields(T, stage) {
  const nodes = nodesOf(T, stage);
  const out = [];
  if (!schemaObj(T, stage)) return out;
  for (const cell of T[stage].system) {
    if (!cell.enabled || cell.field === '-' || cell.text === cell.orig || !cell.title.trim()) continue;
    if (boundNode(cell, nodes)) continue;
    const name = slugOf(cell.title.split(/\s+[—–-]\s+/)[0]);
    if (!name || !validName(name) || nodes.some(n => !n.parent && n.name === name)) continue;
    for (const blk of listBlocks(cell.text)) {
      const names = blk.items.map(x => x.name);
      if (names.length >= 2 && names.every(validName) && new Set(names).size === names.length) { out.push({ cell, name, children: names, blk }); break; }
    }
  }
  return out;
}

function defAt(root, path) {
  let cur = root;
  for (const seg of path.split('.')) {
    const h = holderOf(cur);
    if (!h || !h.properties[seg]) return null;
    cur = h.properties[seg];
  }
  return cur;
}

// put new names under an object field (or add values to an enum) in the Output Schema
function addToSchemaNode(T, stage, cand, names) {
  setSchemaRaw(T, stage, editJSONRaw(schemaRaw(T, stage), root => {
    if (cand.type === 'fields') {
      const h = holderAt(root, cand.path);
      if (!h || !h.properties) return;
      const keys = Object.keys(h.properties);
      const allReq = Array.isArray(h.required) && keys.length > 0 && keys.every(k => h.required.includes(k));
      for (const nm of names) {
        if (!h.properties[nm]) h.properties[nm] = { type: 'string' };
        if (allReq && !h.required.includes(nm)) h.required.push(nm);
      }
    } else {
      const def = defAt(root, cand.path);
      const arr = def && (Array.isArray(def.enum) ? def.enum : def.items && Array.isArray(def.items.enum) ? def.items.enum : null);
      if (arr) for (const nm of names) if (!arr.includes(nm)) arr.push(nm);
    }
  }).text);
}

// plan: { adds: [...], fills: [...] } as returned by fieldSync (any subset)
function applySync(T, stage, plan) {
  const groups = new Map();
  for (const a of plan.adds || []) {
    if (!a.valid) continue;
    const k = a.cand.type + ':' + a.cand.path;
    if (!groups.has(k)) groups.set(k, { cand: a.cand, names: [] });
    if (!groups.get(k).names.includes(a.name)) groups.get(k).names.push(a.name);
  }
  let nAdd = 0, nFill = 0;
  for (const g of groups.values()) { addToSchemaNode(T, stage, g.cand, g.names); nAdd += g.names.length; }
  const byCell = new Map();
  for (const f of plan.fills || []) {
    if (!byCell.has(f.cell)) byCell.set(f.cell, new Map());
    const m = byCell.get(f.cell);
    if (!m.has(f.blk.b)) m.set(f.blk.b, []);
    if (!m.get(f.blk.b).includes(f.name)) m.get(f.blk.b).push(f.name);
  }
  for (const [cell, m] of byCell) {
    const edits = [];
    for (const [at, names] of m) { edits.push({ a: at, b: at, text: names.map(n => '\n- ' + n).join('') }); nFill += names.length; }
    cell.text = replaceSpans(cell.text, edits);
  }
  return { added: nAdd, filled: nFill };
}

// a typed list line becomes a Schema field right away (when "auto" is on); returns the names so the caller can offer undo
function autoSync(T, stage) {
  if (!S.autoField) return null;
  const adds = fieldSync(T, stage).adds.filter(a => a.valid);
  if (!adds.length) return null;
  const names = Array.from(new Set(adds.map(a => a.name)));
  applySync(T, stage, { adds, fills: [] });
  return { names };
}

// a new cell that lists fields → a new object field with those children, bound to the cell, list kept in step
function applyProposal(T, stage, p) {
  addField(T, stage, { name: p.name, kind: 'object', children: p.children, required: true, validation: false, scaffold: false });
  p.cell.field = p.name;
  const blk = listBlocks(p.cell.text).find(b => sameSet(b.items.map(x => x.name), p.children));
  if (blk) p.cell.text = replaceSpans(p.cell.text, [{ a: blk.a, b: blk.b, text: '⟦fields:' + p.name + '⟧' }]);
}

/* ---------- 2. Call 1 output -> Call 2 System Prompt ---------- */
// which Call 2 cell talks about the final field that Call 1's field feeds
function c2MapFor(T, node) {
  const n2 = nodesOf(T, 'c2');
  const top = node.path.split('.')[0];
  const t = autoBind(top.replace(/_/g, ' ').toUpperCase(), n2);
  if (!t) return null;
  return { node: t, cell: T.c2.system.find(c => boundNode(c, n2) === t) || null };
}

function crossInfo(T) {
  if (T.calls !== 2) return null;
  const n1 = nodesOf(T, 'c1'), n2 = nodesOf(T, 'c2');
  if (!n1.length) return null;
  const own = new Set(n2.map(n => n.name));
  const dup = {};
  n1.forEach(n => { dup[n.name] = (dup[n.name] || 0) + 1; });
  const cells = T.c2.system.filter(c => c.enabled);
  const rows = n1.map(n => {
    const ambiguous = own.has(n.name) || dup[n.name] > 1;
    const plain = [];
    let toks = 0, amb = 0;
    // "Product Style" in a title structure is the same field as product_style, just not written by name
    const parts = n.name.split('_');
    const lastW = parts.pop().replace(/s$/, '');
    const wordRe = n.name.includes('_') ? new RegExp('\\b' + parts.concat(lastW).join('[ _]') + 's?\\b', 'i') : null;
    for (const c of cells) {
      toks += tokensIn(c.text).filter(t => t.name === 'in:' + n.path).length;
      if (!n.name.includes('_')) continue;
      const exp = expandBlocksRaw(c.text);
      if (hasBlockTokens(c.text)) { amb += mentionSpans(exp, n.name).length; continue; }
      const spans = mentionSpans(c.text, n.name);
      for (const sp of spans) { if (ambiguous) amb++; else plain.push({ cell: c, a: sp.a, b: sp.b }); }
      if (!spans.length && wordRe.test(exp.replace(/⟦[^⟧\n]*⟧/g, ''))) amb++;
    }
    return { node: n, ambiguous, plain, toks, amb, map: n.parent ? null : c2MapFor(T, n) };
  });
  for (const r of rows) r.mentioned = r.toks + r.plain.length + r.amb;
  for (const r of rows) {
    const p = r.node.path;
    r.viaKids = !r.node.parent && rows.some(k => k.node.path.startsWith(p + '.') && k.mentioned > 0);
    r.viaParent = rows.some(a => a !== r && p.startsWith(a.node.path + '.') && a.mentioned > 0);
    r.used = r.mentioned > 0 || r.viaKids || r.viaParent || !!(r.map && r.map.cell);
    r.linkable = r.plain.length > 0;
    // single-word names ("width", "fact") are ordinary English: a prompt can use them without ever writing the field name
    r.state = r.toks && !r.plain.length ? 'linked' : r.toks ? 'partial' : r.plain.length ? 'plain' : r.amb ? 'amb' : r.used ? 'via'
      : r.node.parent && !r.node.name.includes('_') ? 'word' : 'unused';
  }
  const keys1 = schemaKeySet(T, 'c1'), keys2 = schemaKeySet(T, 'c2');
  const dangling = new Map();
  for (const cell of cells) {
    const text = expandBlocksRaw(cell.text), toks = tokensIn(text);
    const re = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;
    let m;
    while ((m = re.exec(text))) {
      if (toks.some(t => m.index >= t.a && m.index < t.b)) continue;
      const w = m[0];
      if (keys1.has(w) || keys2.has(w) || DATA.facts.includes(w) || DATA.attrs.includes(w)) continue;
      if (!dangling.has(w)) dangling.set(w, cell);
    }
  }
  return { rows, dangling: Array.from(dangling, ([name, cell]) => ({ name, cell })), unused: rows.filter(r => r.state === 'unused'), nPlain: rows.reduce((n, r) => n + r.plain.length, 0) };
}

// plain mentions of Call 1 field names in Call 2's System Prompt → ⟦in:path⟧
function linkCrossMentions(T, onlyPath) {
  const info = crossInfo(T);
  if (!info) return 0;
  const byCell = new Map();
  let n = 0;
  for (const r of info.rows) {
    if (onlyPath && r.node.path !== onlyPath) continue;
    for (const sp of r.plain) {
      if (!byCell.has(sp.cell)) byCell.set(sp.cell, []);
      byCell.get(sp.cell).push({ a: sp.a, b: sp.b, text: '⟦in:' + r.node.path + '⟧' });
      n++;
    }
  }
  for (const [cell, edits] of byCell) cell.text = replaceSpans(cell.text, edits);
  return n;
}

// give Call 2 a sentence that names a Call 1 field it does not use yet
function insertCrossRef(T, path, cellId) {
  const node = nodeAt(T, 'c1', path);
  if (!node) throw new Error(tr('Call 1 里没有字段 ', 'Call 1 has no field ') + path);
  let cell = cellId ? T.c2.system.find(c => c.id === cellId) : null;
  if (!cell) { const m = c2MapFor(T, node); cell = (m && m.cell) || T.c2.system[T.c2.system.length - 1]; }
  if (!cell) throw new Error(tr('Call 2 还没有 System Prompt 的格子', 'Call 2 has no System Prompt cell yet'));
  const line = 'Use the approved ⟦in:' + path + '⟧ from the content plan.';
  cell.text = (cell.text.trim() ? cell.text.replace(/\s+$/, '') + '\n\n' : '') + line;
  return cell;
}
