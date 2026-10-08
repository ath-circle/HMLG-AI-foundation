/* ============================================================
   Limits: one length / count rule is written in up to three places —
   prose in the System Prompt, the Output Schema, and Validation Rules.
   This reads all three (for either call), shows where they disagree,
   and turns the numbers into shared variables  ⟦limit:product_description.chars.max⟧
   that can sit in any of the three texts. Bullet lists of field names / enum
   values in the prose can follow the schema too (⟦fields:title⟧, ⟦enum:…⟧).
   ============================================================ */

const METRICS = {
  text: ['chars', 'target', 'words', 'twords'],
  list: ['items', 'ichars', 'itarget', 'tchars', 'iwords', 'totwords', 'itwords'],
  listobj: ['items'],
  object: [],
  other: [],
};
const M_LABEL = {
  get chars() { return tr('字符数', 'characters'); }, get target() { return tr('偏好字符数', 'preferred characters'); }, get words() { return tr('词数', 'words'); }, get twords() { return tr('偏好词数', 'preferred words'); },
  get items() { return tr('条数', 'items'); }, get ichars() { return tr('每条字符数', 'characters per item'); }, get itarget() { return tr('每条偏好字符数', 'preferred characters per item'); }, get tchars() { return tr('总字符数', 'total characters'); },
  get iwords() { return tr('每条词数', 'words per item'); }, get itwords() { return tr('每条偏好词数', 'preferred words per item'); }, get totwords() { return tr('总词数', 'total words'); },
};
const METRIC_ORDER = ['chars', 'target', 'words', 'twords', 'items', 'ichars', 'itarget', 'tchars', 'iwords', 'totwords', 'itwords'];
// the keys listing-api's validateListingOutput() + targetedRetry() actually read; anything else is ignored
const VAL_SUPPORTED = new Set([
  'min_chars', 'max_chars', 'min_words', 'max_words', 'target_min_words', 'target_max_words',
  'exact_items', 'item_min_words', 'item_max_words', 'target_item_min_words', 'target_item_max_words',
  'total_min_words', 'total_max_words', 'item_min_chars', 'item_max_chars', 'total_min_chars', 'total_max_chars',
]);
const VKEYS = {
  chars: ['min_chars', 'max_chars'], words: ['min_words', 'max_words'], twords: ['target_min_words', 'target_max_words'],
  target: ['target_min_chars', 'target_max_chars'],
  items: ['exact_items', 'exact_items'], iwords: ['item_min_words', 'item_max_words'],
  itwords: ['target_item_min_words', 'target_item_max_words'], totwords: ['total_min_words', 'total_max_words'],
  ichars: ['item_min_chars', 'item_max_chars'], itarget: ['target_item_min_chars', 'target_item_max_chars'],
  tchars: ['total_min_chars', 'total_max_chars'],
};
const VKEY_INV = {};
for (const [metric, pair] of Object.entries(VKEYS)) {
  if (pair[0] === pair[1]) VKEY_INV[pair[0]] = { metric, bound: 'val' };
  else { VKEY_INV[pair[0]] = { metric, bound: 'min' }; VKEY_INV[pair[1]] = { metric, bound: 'max' }; }
}

function limitText(T, stage, path) {
  const L = T.L && T.L[stage];
  if (!L) return null;
  const i = path.lastIndexOf('.');
  if (i < 0) return null;
  const o = L[path.slice(0, i)];
  const part = path.slice(i + 1);
  if (!o) return null;
  const f = n => (n == null ? '?' : String(n));
  if (part === 'min') return f(o.min);
  if (part === 'max') return f(o.max);
  if (part === 'val') return f(o.min != null ? o.min : o.max);
  if (part === 'range') return o.min != null && o.max != null && o.min !== o.max ? o.min + '–' + o.max : f(o.min != null ? o.min : o.max);
  return null;
}
function parseLimitToken(name) {
  const m = /^limit:(.+)\.(min|max|val|range)$/.exec(name);
  if (!m) return null;
  const key = m[1], i = key.lastIndexOf('.');
  if (i < 0) return null;
  return { key, path: key.slice(0, i), metric: key.slice(i + 1), part: m[2] };
}
const limitRange = o => {
  if (!o) return '—';
  const a = o.min, b = o.max;
  if (a == null && b == null) return '—';
  if (a != null && b != null) return a === b ? String(a) : a + '–' + b;
  return a != null ? '≥ ' + a : '≤ ' + b;
};

/* ---------- which field does a System Prompt cell describe? ---------- */
const topNodes = nodes => nodes.filter(n => !n.parent);
function autoBind(title, nodes) {
  const top = topNodes(nodes);
  const head = String(title).split(/\s+[—–-]\s+/)[0].trim();
  const snake = head.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const exact = top.find(n => n.name === snake);
  if (exact) return exact;
  const t = String(title).toUpperCase();
  const find = re => top.find(n => re.test(n.name)) || null;
  if (/HIGHLIGHT/.test(t)) return find(/highlight/i);
  if (/TITLE/.test(t)) return find(/name|title/i);
  if (/BULLET|FEATURE/.test(t)) return find(/bullet|feature/i);
  if (/ROMANCE|DESCRIPTION/.test(t)) return find(/romance|description/i);
  return null;
}
function boundNode(cell, nodes) {
  if (cell.field === '-') return null;
  if (cell.field) return nodes.find(n => n.path === cell.field) || null;
  return autoBind(cell.title, nodes);
}
const stageCellsAll = (T, stage) => ['system', 'optim', 'user'].flatMap(pos => T[stage][pos] || []);

/* ---------- numbers written in prose ---------- */
const RE_CHARS = /\b(Hard range|Minimum|Maximum|Preferred target)\s*:\s*(\d[\d,]*)(?:\s*[–-]\s*(\d[\d,]*))?\s*characters?\b/di;
const RE_EXACT = /\bexactly\s+(\d+)\b/di;
const RE_WRITE_RANGE = /\bwrite\s+(\d+)\s*[–-]\s*(\d+)\b/di;
const countNameRe = name => new RegExp('(?<![\\w.])(\\d+)\\s+(?:[\\w-]+,?\\s+){0,3}' + name.replace(/_/g, '[_ ]') + 's?(?![\\w])', 'di');

function proseRefs(T, stage, nodes) {
  const refs = [];
  const num = s => Number(String(s).replace(/,/g, ''));
  for (const cell of T[stage].system) {
    const node = boundNode(cell, nodes);
    if (!node) continue;
    const kids = node.kind === 'object' ? nodes.filter(n => n.parent === node.path && (n.kind === 'list' || n.kind === 'listobj') && fixedCount(n.def) != null) : [];
    let scope = 'item', off = 0;
    for (const line of cell.text.split('\n')) {
      const lo = off;
      off += line.length + 1;
      if (node.kind === 'list') {
        if (/^\s*each\b/i.test(line) && /:\s*$/.test(line)) scope = 'item';
        else if (/^\s*all\b/i.test(line) && /(combined|total)/i.test(line) && /:\s*$/.test(line)) scope = 'total';
      }
      if (node.kind === 'text' || node.kind === 'list') {
        const m = RE_CHARS.exec(line);
        if (m) {
          const label = m[1].toLowerCase();
          const g2 = m.indices[2], g3 = m.indices[3];
          let metric;
          if (label === 'preferred target') metric = node.kind === 'list' ? 'itarget' : 'target';
          else metric = node.kind === 'list' ? (scope === 'total' ? 'tchars' : 'ichars') : 'chars';
          const base = { cell, path: node.path, metric };
          if ((label === 'hard range' || label === 'preferred target') && g3) refs.push(Object.assign({ part: 'range', a: lo + g2[0], b: lo + g3[1], min: num(m[2]), max: num(m[3]) }, base));
          else if (label === 'minimum') refs.push(Object.assign({ part: 'min', a: lo + g2[0], b: lo + g2[1], min: num(m[2]) }, base));
          else if (label === 'maximum') refs.push(Object.assign({ part: 'max', a: lo + g2[0], b: lo + g2[1], max: num(m[2]) }, base));
        }
      }
      if (node.kind === 'list' || node.kind === 'listobj') {
        let k = RE_EXACT.exec(line);
        if (k) refs.push({ cell, path: node.path, metric: 'items', part: 'val', a: lo + k.indices[1][0], b: lo + k.indices[1][1], min: num(k[1]), max: num(k[1]) });
        else if ((k = RE_WRITE_RANGE.exec(line))) refs.push({ cell, path: node.path, metric: 'items', part: 'range', a: lo + k.indices[1][0], b: lo + k.indices[2][1], min: num(k[1]), max: num(k[2]) });
      }
      for (const ch of kids) {
        const k = countNameRe(ch.name).exec(line);
        if (k) refs.push({ cell, path: ch.path, metric: 'items', part: 'val', a: lo + k.indices[1][0], b: lo + k.indices[1][1], min: num(k[1]), max: num(k[1]) });
      }
    }
  }
  return refs;
}

/* ---------- reading all three texts ---------- */
function schemaOccMeta(path) {
  const loc = schemaLoc(path);
  if (loc.rest !== 1 || !loc.fields.length) return null;
  const k = loc.key, fp = loc.fields.join('.');
  if (k === 'minLength' || k === 'maxLength') return { path: fp, metric: loc.inItems ? 'ichars' : 'chars', part: k === 'minLength' ? 'min' : 'max' };
  if (k === 'minItems' || k === 'maxItems') return { path: fp, metric: 'items', part: k === 'minItems' ? 'min' : 'max' };
  return null;
}
function valOccMeta(path) {
  if (path.length !== 2) return null;
  const inv = VKEY_INV[path[1]];
  if (!inv) return null;
  return { path: path[0], metric: inv.metric, part: inv.bound, sup: VAL_SUPPORTED.has(path[1]), key: path[1] };
}

function validationInfo(T, stage) {
  const raw = String(T.validation || '');
  const info = { empty: !raw.trim(), bad: false, err: '', schemaLike: false, unknownTop: [], ignored: [], unknownInner: [] };
  if (stage !== ownerStage(T) || info.empty) return info;
  const sc = scanJSON(raw);
  if (!sc.ok) { info.bad = true; info.err = sc.err; return info; }
  const names = new Set(topNodes(nodesOf(T, stage)).map(n => n.name));
  const top = sc.items.filter(x => x.kind === 'key' && x.path.length === 1).map(x => x.key);
  info.schemaLike = top.includes('type') && top.includes('properties');
  for (const k of top) if (!names.has(k)) info.unknownTop.push(k);
  for (const it of sc.items) {
    if (it.kind !== 'key' || it.path.length !== 2 || !names.has(it.path[0])) continue;
    if (!VKEY_INV[it.key]) info.unknownInner.push(it.path[0] + '.' + it.key);
    else if (!VAL_SUPPORTED.has(it.key)) info.ignored.push(it.path[0] + '.' + it.key);
  }
  return info;
}

// Every place a length / count appears, grouped by (field, metric).
function analyzeStage(T, stage) {
  const nodes = nodesOf(T, stage);
  const L = (T.L && T.L[stage]) || {};
  const occs = [];

  for (const r of proseRefs(T, stage, nodes)) occs.push({ where: 'p', kind: 'lit', path: r.path, metric: r.metric, part: r.part, a: r.a, b: r.b, cell: r.cell, min: r.min, max: r.max });
  for (const cell of stageCellsAll(T, stage)) {
    for (const t of tokensIn(cell.text)) {
      const lm = parseLimitToken(t.name);
      if (lm) occs.push({ where: 'p', kind: 'tok', path: lm.path, metric: lm.metric, part: lm.part, a: t.a, b: t.b, cell });
    }
  }
  const sc = scanJSON(schemaRaw(T, stage));
  if (sc.ok) {
    for (const it of sc.items) {
      if (it.kind === 'num') {
        const m = schemaOccMeta(it.path);
        if (m) occs.push({ where: 's', kind: 'lit', path: m.path, metric: m.metric, part: m.part, a: it.a, b: it.b, min: m.part === 'max' ? undefined : it.value, max: m.part === 'min' ? undefined : it.value });
      } else if (it.kind === 'tok') {
        const lm = parseLimitToken(it.text.slice(1, -1));
        if (lm) occs.push({ where: 's', kind: 'tok', path: lm.path, metric: lm.metric, part: lm.part, a: it.a, b: it.b });
      }
    }
  }
  if (stage === ownerStage(T) && String(T.validation || '').trim()) {
    const vc = scanJSON(T.validation);
    if (vc.ok) {
      for (const it of vc.items) {
        if (it.kind === 'num') {
          const m = valOccMeta(it.path);
          if (m) occs.push({ where: 'v', kind: 'lit', path: m.path, metric: m.metric, part: m.part, a: it.a, b: it.b, sup: m.sup, min: m.part === 'max' ? undefined : it.value, max: m.part === 'min' ? undefined : it.value });
        } else if (it.kind === 'tok') {
          const lm = parseLimitToken(it.text.slice(1, -1));
          if (lm) occs.push({ where: 'v', kind: 'tok', path: lm.path, metric: lm.metric, part: lm.part, a: it.a, b: it.b });
        }
      }
    }
  }

  const byKey = new Map();
  for (const o of occs) {
    const key = o.path + '.' + o.metric;
    let g = byKey.get(key);
    if (!g) {
      const node = nodes.find(n => n.path === o.path) || null;
      g = { key, field: o.path, metric: o.metric, node, p: null, s: null, v: null, tok: { p: 0, s: 0, v: 0 }, L: L[key] || null };
      byKey.set(key, g);
    }
    if (o.kind === 'tok') { g.tok[o.where]++; continue; }
    const e = g[o.where] || (g[o.where] = { min: undefined, max: undefined, occ: [] });
    if (o.min != null) e.min = o.min;
    if (o.max != null) e.max = o.max;
    e.occ.push(o);
  }
  for (const k of Object.keys(L)) {   // limits that exist but no longer appear anywhere
    if (!byKey.has(k)) {
      const i = k.lastIndexOf('.');
      byKey.set(k, { key: k, field: k.slice(0, i), metric: k.slice(i + 1), node: nodes.find(n => n.path === k.slice(0, i)) || null, p: null, s: null, v: null, tok: { p: 0, s: 0, v: 0 }, L: L[k] });
    }
  }
  const groups = Array.from(byKey.values());
  for (const g of groups) {
    const lit = ['p', 's', 'v'].filter(w => g[w]);
    g.places = lit.length;
    g.nTok = g.tok.p + g.tok.s + g.tok.v;
    g.nLit = lit.reduce((n, w) => n + g[w].occ.length, 0);
    g.conf = { min: false, max: false };
    for (const b of ['min', 'max']) {
      const vals = lit.map(w => g[w][b]).filter(x => x != null);
      if (g.L && g.L[b] != null) vals.push(g.L[b]);
      g.conf[b] = new Set(vals).size > 1;
    }
    g.mismatch = g.conf.min || g.conf.max;
    g.status = g.L ? (g.nLit ? 'partial' : 'linked') : g.nTok ? 'broken' : g.places >= 2 ? 'candidate' : 'single';
  }
  const ni = g => { const i = nodes.findIndex(n => n.path === g.field); return i < 0 ? 999 : i; };
  groups.sort((x, y) => ni(x) - ni(y) || METRIC_ORDER.indexOf(x.metric) - METRIC_ORDER.indexOf(y.metric));

  // a "preferred" range that sticks out of its own hard range
  const beyond = [];
  for (const n of nodes) {
    const pair = n.kind === 'list' ? ['ichars', 'itarget'] : n.kind === 'text' ? ['chars', 'target'] : null;
    if (!pair) continue;
    const h = groups.find(g => g.field === n.path && g.metric === pair[0]);
    const t = groups.find(g => g.field === n.path && g.metric === pair[1]);
    if (!h || !t) continue;
    const val = (g, b, order) => { if (g.L && g.L[b] != null) return g.L[b]; for (const w of order) if (g[w] && g[w][b] != null) return g[w][b]; return undefined; };
    const hOrder = h.p && t.p ? ['p'] : ['p', 's', 'v'];
    const hmax = val(h, 'max', hOrder), hmin = val(h, 'min', hOrder), tmax = val(t, 'max', ['p', 'v']), tmin = val(t, 'min', ['p', 'v']);
    if ((tmax != null && hmax != null && tmax > hmax) || (tmin != null && hmin != null && tmin < hmin)) beyond.push({ field: n.path, metric: pair[1], hard: [hmin, hmax], target: [tmin, tmax] });
  }
  return { nodes, occs, groups, beyond, validation: validationInfo(T, stage) };
}

const eligibleOccs = g => ['p', 's', 'v'].flatMap(w => (g[w] ? g[w].occ : []).filter(o => w !== 'v' || o.sup));

/* ---------- prose lists that mirror the schema ---------- */
function listCandidates(nodes) {
  const out = [];
  for (const n of nodes) {
    if (n.kind === 'object' || n.kind === 'listobj') out.push({ type: 'fields', path: n.path, names: Object.keys(childProps(n)), text: childLines(n) });
    if (n.enum) out.push({ type: 'enum', path: n.path, names: n.enum.map(String), text: enumLines(n) });
  }
  return out;
}
const sameSet = (a, b) => a.length === b.length && new Set(a).size === a.length && a.every(x => b.includes(x));

function listProposals(T, stage) {
  const nodes = nodesOf(T, stage);
  const cands = listCandidates(nodes);
  const out = [];
  for (const pos of ['system', 'optim']) {
    for (const cell of T[stage][pos] || []) {
      const bound = boundNode(cell, nodes);
      for (const blk of listBlocks(cell.text)) {
        const names = blk.items.map(x => x.name);
        const ms = cands.filter(c => sameSet(c.names, names) && (!bound || c.path === bound.path || c.path.startsWith(bound.path + '.')));
        if (ms.length !== 1) continue;
        const c = ms[0];
        out.push({ cell, pos, blk, cand: c, token: '⟦' + (c.type === 'fields' ? 'fields' : 'enum') + ':' + c.path + '⟧', same: blk.text === c.text });
      }
    }
  }
  return out;
}

// near-miss lists: same idea as a candidate but a name is missing / extra  (for the checks)
function listMismatches(T, stage) {
  const nodes = nodesOf(T, stage);
  const cands = listCandidates(nodes);
  const out = [];
  for (const pos of ['system', 'optim']) {
    for (const cell of T[stage][pos] || []) {
      if (!cell.enabled) continue;
      const bound = boundNode(cell, nodes);
      for (const blk of listBlocks(cell.text)) {
        const names = blk.items.map(x => x.name);
        let best = null, bestScore = 0;
        for (const c of cands) {
          if (bound && !(c.path === bound.path || c.path.startsWith(bound.path + '.'))) continue;
          const inter = names.filter(x => c.names.includes(x)).length;
          const score = inter / (new Set(names.concat(c.names)).size);
          if (score > bestScore) { best = c; bestScore = score; }
        }
        if (best && bestScore >= 0.5 && bestScore < 1) {
          out.push({ cell, pos, cand: best, blk, missing: best.names.filter(x => !names.includes(x)), extra: names.filter(x => !best.names.includes(x)) });
        }
      }
    }
  }
  return out;
}

/* ---------- turning numbers / lists into variables ---------- */
function planLink(T, stage, onlyKey) {
  const A = analyzeStage(T, stage);
  const groups = [];
  for (const g of A.groups) {
    if (g.status === 'linked' || g.status === 'broken') continue;
    const elig = eligibleOccs(g);
    if (!elig.length) continue;
    const vals = { min: {}, max: {} };
    for (const b of ['min', 'max']) {
      for (const w of ['p', 's', 'v']) if (g[w] && g[w][b] != null) vals[b][w] = g[w][b];
      if (g.L && g.L[b] != null) vals[b].L = g.L[b];
    }
    const choices = {};
    for (const b of ['min', 'max']) choices[b] = (g.L ? ['L', 's', 'p', 'v'] : ['s', 'p', 'v']).find(w => vals[b][w] != null) || null;
    const places = new Set(elig.map(o => o.where));
    groups.push({
      key: g.key, field: g.field, metric: g.metric, vals, choices, conf: g.conf, partial: !!g.L,
      places: Array.from(places), nElig: elig.length, hasUnsup: !!(g.v && g.v.occ.some(o => !o.sup)),
      on: onlyKey ? g.key === onlyKey : places.size >= 2 || !!g.L,
    });
  }
  const lists = listProposals(T, stage).map(p => Object.assign(p, { on: !onlyKey }));
  return { stage, groups, lists };
}

function applyPlan(T, stage, plan) {
  T.L = T.L || newLimits();
  const Ls = T.L[stage];
  // 1) lists first: they can contain numbers ("- 3 key_features") that would otherwise overlap
  const byCell = new Map();
  for (const p of plan.lists.filter(x => x.on)) {
    if (!byCell.has(p.cell)) byCell.set(p.cell, []);
    byCell.get(p.cell).push({ a: p.blk.a, b: p.blk.b, text: p.token });
  }
  for (const [cell, edits] of byCell) cell.text = replaceSpans(cell.text, edits);

  // 2) numbers
  const A = analyzeStage(T, stage);
  const proseEdits = new Map(), sEdits = [], vEdits = [];
  let nOcc = 0;
  for (const pg of plan.groups.filter(x => x.on)) {
    const g = A.groups.find(x => x.key === pg.key);
    if (!g) continue;
    const elig = eligibleOccs(g);
    if (!elig.length) continue;
    const pick = b => (pg.choices[b] ? pg.vals[b][pg.choices[b]] : undefined);
    Ls[g.key] = { min: pick('min'), max: pick('max') };
    for (const o of elig) {
      const e = { a: o.a, b: o.b, text: '⟦limit:' + g.key + '.' + o.part + '⟧' };
      nOcc++;
      if (o.where === 'p') { if (!proseEdits.has(o.cell)) proseEdits.set(o.cell, []); proseEdits.get(o.cell).push(e); }
      else if (o.where === 's') sEdits.push(e);
      else vEdits.push(e);
    }
  }
  for (const [cell, edits] of proseEdits) cell.text = replaceSpans(cell.text, edits);
  if (sEdits.length && !schemaBlock(T, stage)) T[stage].schema = replaceSpans(T[stage].schema, sEdits);   // a shared schema is changed in the block, not from here
  if (vEdits.length) T.validation = replaceSpans(T.validation, vEdits);
  return { numbers: nOcc, lists: plan.lists.filter(x => x.on).length };
}

// replace variables by their current values (all kinds, or only some limit keys)
function unlinkKeys(T, stage, keys) {
  const L = T.L[stage];
  const set = keys ? new Set(keys) : null;
  const rep = text => String(text).replace(/⟦limit:([^⟧\n]+)⟧/g, (m, p) => {
    const t = parseLimitToken('limit:' + p);
    if (!t || (set && !set.has(t.key))) return m;
    const v = limitText(T, stage, p);
    return v == null ? m : v;
  });
  stageCellsAll(T, stage).forEach(c => { c.text = rep(c.text); });
  if (!schemaBlock(T, stage)) T[stage].schema = rep(T[stage].schema);   // (a shared schema keeps its variables, like a shared cell)
  if (stage === ownerStage(T)) T.validation = rep(T.validation);
  for (const k of Object.keys(L)) if (!set || set.has(k)) delete L[k];
}
// everything back to plain text: numbers, field lists, enum lists, field names
function flattenStage(T, stage) {
  stageCellsAll(T, stage).forEach(c => { c.text = resolveVars(c.text, T, stage); });
  const schema = schemaRaw(T, stage), val = T.validation;
  T[stage].schema = resolveLimitTokens(schema, T, stage);   // (this also makes a shared schema local to this prompt)
  if (stage === ownerStage(T)) T.validation = resolveLimitTokens(val, T, stage);
  T.L[stage] = {};
}

/* ---------- what can be inserted from the "插入变量" menus ---------- */
function variableOptions(T, stage) {
  const L = (T.L && T.L[stage]) || {};
  const nodes = nodesOf(T, stage);
  const lim = [];
  for (const key of Object.keys(L)) {
    const i = key.lastIndexOf('.');
    const lab = key.slice(0, i) + ' · ' + (M_LABEL[key.slice(i + 1)] || key.slice(i + 1));
    const parts = key.endsWith('.items') ? [['val', ''], ['min', tr(' 最小', ' min')], ['max', tr(' 最大', ' max')]] : [['range', tr(' 范围', ' range')], ['min', tr(' 最小', ' min')], ['max', tr(' 最大', ' max')]];
    for (const [p, l] of parts) lim.push({ v: 'limit:' + key + '.' + p, label: lab + l + '  = ' + (limitText(T, stage, key + '.' + p) || '?') });
  }
  const groups = [
    { label: tr('长度 / 条数', 'Lengths / counts'), opts: lim },
    { label: tr('字段清单（一行一个）', 'Field list (one per line)'), opts: nodes.filter(n => n.kind === 'object' || n.kind === 'listobj').map(n => ({ v: 'fields:' + n.path, label: n.path + tr(' 的字段', ': fields') })) },
    { label: tr('枚举清单（一行一个）', 'Enum list (one per line)'), opts: nodes.filter(n => n.enum).map(n => ({ v: 'enum:' + n.path, label: n.path + tr(' 的可选值', ': allowed values') })) },
    { label: tr('字段名', 'Field name'), opts: nodes.map(n => ({ v: 'field:' + n.path, label: n.path })) },
    { label: tr('Call 1 输出的字段名（引用）', 'Field name from Call 1\'s output (reference)'), opts: stage === 'c2' && T.calls === 2 ? nodesOf(T, 'c1').map(n => ({ v: 'in:' + n.path, label: '← ' + n.path })) : [] },
  ];
  return groups.filter(g => g.opts.length);
}
