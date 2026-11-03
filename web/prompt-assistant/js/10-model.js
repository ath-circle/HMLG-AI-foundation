/* ============================================================
   Model: data, state, importing an Airtable row into cells,
   assembling cells back into the Airtable fields.
   ============================================================ */
// DATA is built from what the server sends (05-data.js buildData) once the page has loaded:
// Airtable rows + reference tables + select options. See setData().
let DATA = null, PROD = [], ALL_SCOPE = '';
function setData(d) {
  DATA = d;
  PROD = d.prodMarketplaces;
  ALL_SCOPE = (d.taxonomy.find(t => t.level === 'All') || { scope: '' }).scope;
}
const RETIRE = 'REMOVE — retire this prompt (no new version)';
const baseOf = mp => PROD.find(p => mp === p || mp.startsWith(p + '-')) || mp;
const isProd = mp => PROD.includes(mp);
const dispName = base => (DATA.display && DATA.display[base]) || base;

const AT_FIELDS = [
  'Prompt Name', 'Marketplace', 'Scope',
  'Call 1 System Prompt', 'Call 1 Optimization Preferences', 'Call 1 User Template',
  'Call 1 Fact for AI', 'Call 1 Attributes for AI', 'Call 1 Required Any Of',
  'Call 1 Output Schema', 'Call 1 Photo', 'Call 1 Model',
  'Call 2 System Prompt', 'Call 2 User Template', 'Call 2 Output Schema',
  'Call 2 Validation Rules', 'Call 2 Model',
];
const JSON_FIELDS = new Set(['Call 1 Output Schema', 'Call 2 Output Schema', 'Call 2 Validation Rules']);

/* ---------- app state ---------- */
const S = {
  theme: 'light',
  readOnly: false,     // editors: look, do not change (js/85-readonly.js)
  tpls: [],            // templates
  at: {},              // template id -> what Airtable currently holds (the fields as plain text) | null
  sel: null,           // selected template id
  stage: 'c1',         // 'c1' | 'c2'
  atStamp: '',         // when Airtable was last read
  open: new Set(),     // expanded cell ids
  closed: new Set(),   // collapsed section keys
  jsonOpen: new Set(), // sections whose raw JSON editor is open
  rail: { q: '', mp: '', env: '', calls: '' },
  side: 'preview',     // 'preview' | 'checks' | 'diff'
  pvStage: null,
  pvBounds: false,
  diffVs: 'airtable',
  opts: null,          // Airtable Marketplace options per table (pm / gi / bt)
  modal: null,
  railOpen: false,
  flash: null,
  me: null,            // the signed-in admin { userId, displayName, email }
  caps: { createOptions: false },
  status: 'loading',   // 'loading' | 'ready' | 'error' | 'denied' (signed in, but not an admin)
  fatal: '',
  who: '',             // the signed-in email, for the 'denied' screen
  drag: null,
  delArm: null,
  blocks: [],          // shared blocks (global links): { id, name, kind:'mp'|'group', key, stage, pos, title, text }
  groups: [],          // user-defined groups for group-scoped blocks: { id, name, slug, members:[template id] }
  autoField: true,     // a field typed into a System Prompt list is added to the Output Schema by itself
};
const cur = () => S.tpls.find(t => t.id === S.sel);
const byId = id => S.tpls.find(t => t.id === id);

/* ---------- cells ---------- */
// field: which output field this cell describes. '' = detect from the title, '-' = none, else a schema path.
function mkCell(o) {
  return Object.assign({ id: uid('c'), title: '', headSep: '\n\n', text: '', gap: '\n\n\n', enabled: true, orig: null, field: '' }, o);
}

// Split an Airtable text field on its "# HEADING" lines. Every cell remembers the
// whitespace around it, so joining the cells again reproduces the field byte for byte.
function splitCells(raw) {
  raw = String(raw || '');
  if (!raw.trim()) return [];
  const re = /^# [^\n]*$/gm;
  const heads = [];
  let m;
  while ((m = re.exec(raw))) heads.push({ idx: m.index, end: m.index + m[0].length, title: m[0].slice(2) });

  const body = (region, titled) => {
    if (titled) {
      const lead = region.match(/^\s*/)[0];
      const trail = region.length > lead.length ? region.match(/\s*$/)[0] : '';
      return { headSep: lead, text: region.slice(lead.length, region.length - trail.length), gap: trail };
    }
    const trail = region.match(/\s*$/)[0];
    return { headSep: '', text: region.slice(0, region.length - trail.length), gap: trail };
  };

  const cells = [];
  if (!heads.length) {
    cells.push(mkCell(Object.assign({ title: '' }, body(raw, false))));
    return cells;
  }
  if (heads[0].idx > 0 && raw.slice(0, heads[0].idx).trim()) {
    cells.push(mkCell(Object.assign({ title: '' }, body(raw.slice(0, heads[0].idx), false))));
  }
  heads.forEach((h, i) => {
    const next = heads[i + 1] ? heads[i + 1].idx : raw.length;
    cells.push(mkCell(Object.assign({ title: h.title }, body(raw.slice(h.end, next), true))));
  });
  return cells;
}

/* ---------- variables ---------- */
// Tool variables look like ⟦limit:…⟧ ⟦fields:…⟧ ⟦enum:…⟧ ⟦field:…⟧ and are resolved against the
// Output Schema / limits of the SAME stage. See 25-schema.js and 20-limits.js.
function resolveVars(text, T, stage) {
  return String(text).replace(/⟦([^⟧\n]+)⟧/g, (m, name) => {
    const v = resolveToken(name, T, stage || 'c1');
    return v == null ? m : v;
  });
}

// cells -> the exact text that lands in the Airtable field
function asm(T, cells, stage) {
  return (cells || []).filter(c => c.enabled)
    .map(c => (c.title ? '# ' + c.title : '') + c.headSep + resolveVars(c.text, T, stage) + c.gap).join('');
}

/* ---------- import ---------- */
const newLimits = () => ({ c1: {}, c2: {} });

// The Airtable row's id is the prompt's id in this tool (and in Supabase): importing the same
// row twice, from two browsers, can only ever produce the same document.
const tplIdForRow = row => 'p-' + row.id;

// Split a field into cells, but only when joining the cells gives back the exact same text.
// If it would not (odd whitespace, say), the whole text stays as ONE cell: the tool never alters
// what Airtable holds just by importing it.
function safeCells(raw, whole) {
  const text = String(raw || '');
  let cells = splitCells(text);
  const back = cells.map(c => (c.title ? '# ' + c.title : '') + c.headSep + c.text + c.gap).join('');
  if (back !== text) { cells = text ? [mkCell({ title: '', headSep: '', text, gap: '' })] : []; if (whole) whole.push(true); }
  cells.forEach(c => { c.orig = c.text; });
  return cells;
}

function importRow(row) {
  const f = row.f;
  const base = baseOf(row.marketplace);
  const whole = [];
  const mkc = raw => safeCells(raw, whole);
  const two = !!String(f['Call 2 System Prompt'] || '').trim();
  const T = {
    id: tplIdForRow(row), airtableId: row.id, code: row.code, name: row.name,
    marketplace: row.marketplace, base, retired: !!row.retired,
    scopes: row.retired ? [] : row.scope.slice(),
    calls: two ? 2 : 1, forkedFrom: null,
    c1: {
      system: mkc(f['Call 1 System Prompt']), optim: mkc(f['Call 1 Optimization Preferences']), user: mkc(f['Call 1 User Template']),
      facts: f['Call 1 Fact for AI'].slice(), attrs: f['Call 1 Attributes for AI'].slice(), reqAny: f['Call 1 Required Any Of'].slice(),
      schema: f['Call 1 Output Schema'], photo: f['Call 1 Photo'], model: f['Call 1 Model'],
    },
    c2: { system: mkc(f['Call 2 System Prompt']), user: mkc(f['Call 2 User Template']), schema: f['Call 2 Output Schema'], model: f['Call 2 Model'] },
    validation: f['Call 2 Validation Rules'],
    L: newLimits(),
    pushedAt: row.syncedAt ? stamp(new Date(row.syncedAt)) : null,
    live: row.live ? Object.assign({}, row.live) : null,
    last: null,
  };
  T.unsplit = whole.length;   // how many fields could not be split into cells without changing them
  return T;
}

// the same row as Airtable shows it (all text, links as comma lists)
function snapshotOf(row) {
  const f = row.f;
  return {
    'Prompt Name': row.name, 'Marketplace': row.marketplace, 'Scope': row.retired ? RETIRE : row.scope.join(' ; '),
    'Call 1 System Prompt': f['Call 1 System Prompt'], 'Call 1 Optimization Preferences': f['Call 1 Optimization Preferences'],
    'Call 1 User Template': f['Call 1 User Template'],
    'Call 1 Fact for AI': f['Call 1 Fact for AI'].join(', '), 'Call 1 Attributes for AI': f['Call 1 Attributes for AI'].join(', '),
    'Call 1 Required Any Of': f['Call 1 Required Any Of'].join(', '),
    'Call 1 Output Schema': f['Call 1 Output Schema'], 'Call 1 Photo': f['Call 1 Photo'], 'Call 1 Model': f['Call 1 Model'],
    'Call 2 System Prompt': f['Call 2 System Prompt'], 'Call 2 User Template': f['Call 2 User Template'],
    'Call 2 Output Schema': f['Call 2 Output Schema'], 'Call 2 Validation Rules': f['Call 2 Validation Rules'],
    'Call 2 Model': f['Call 2 Model'] || '',
  };
}

/* ---------- export (template -> Airtable fields) ---------- */
// stage whose Output Schema is the final output, i.e. the one Validation Rules apply to
function ownerStage(T) { return T.calls === 2 ? 'c2' : 'c1'; }
const schemaText = (T, stage) => resolveLimitTokens(schemaRaw(T, stage), T, stage);
const validationText = T => resolveLimitTokens(T.validation, T, ownerStage(T));

function toAirtable(T) {
  const two = T.calls === 2;
  return {
    'Prompt Name': T.name, 'Marketplace': T.marketplace, 'Scope': T.retired ? RETIRE : T.scopes.join(' ; '),
    'Call 1 System Prompt': asm(T, T.c1.system, 'c1'), 'Call 1 Optimization Preferences': asm(T, T.c1.optim, 'c1'),
    'Call 1 User Template': asm(T, T.c1.user, 'c1'),
    'Call 1 Fact for AI': T.c1.facts.join(', '), 'Call 1 Attributes for AI': T.c1.attrs.join(', '),
    'Call 1 Required Any Of': T.c1.reqAny.join(', '),
    'Call 1 Output Schema': schemaText(T, 'c1'), 'Call 1 Photo': T.c1.photo, 'Call 1 Model': T.c1.model,
    'Call 2 System Prompt': two ? asm(T, T.c2.system, 'c2') : '', 'Call 2 User Template': two ? asm(T, T.c2.user, 'c2') : '',
    'Call 2 Output Schema': two ? schemaText(T, 'c2') : '',
    'Call 2 Validation Rules': validationText(T),
    'Call 2 Model': T.c2.model || '',
  };
}

// what the server is asked to write: the same fields as toAirtable(), but linked fields as lists of names
// (the server maps them to Airtable record ids, and refuses a name it does not know)
function pushFields(T) {
  return Object.assign(toAirtable(T), {
    'Scope': T.retired ? [RETIRE] : T.scopes.slice(),
    'Call 1 Fact for AI': T.c1.facts.slice(), 'Call 1 Attributes for AI': T.c1.attrs.slice(), 'Call 1 Required Any Of': T.c1.reqAny.slice(),
  });
}

function normField(k, v) {
  v = String(v == null ? '' : v).replace(/\r\n/g, '\n');
  if (JSON_FIELDS.has(k) && v.trim()) { try { return JSON.stringify(JSON.parse(v), null, 2); } catch (e) { /* keep as text */ } }
  return v.replace(/\s+$/, '');
}
const changedKeys = (a, b) => AT_FIELDS.filter(k => normField(k, a[k]) !== normField(k, b[k]));

// 'new' | 'ok' | 'dirty' | 'drift'
function status(T) {
  if (T.orphan) return { k: 'drift', label: tr('Airtable 里已没有这一行', 'No longer in Airtable') };
  const snap = S.at[T.id];
  if (!snap) return { k: 'new', label: tr('未推送（新建）', 'Not pushed yet (new)') };
  const drift = T.last && changedKeys(snap, T.last).length > 0;
  if (drift) return { k: 'drift', label: tr('Airtable 里被改过', 'Changed in Airtable') };
  if (changedKeys(toAirtable(T), snap).length > 0) return { k: 'dirty', label: tr('有未推送的改动', 'Unpushed changes') };
  const pub = publishState(T);
  return pub ? { k: 'ok', label: pub.label, dot: pub.dot } : { k: 'ok', label: tr('已和 Airtable 同步', 'In sync with Airtable') };
}

// What the person cares about once a prompt is pushed: is it live, and is what is live the same as the draft?
// The row's last write is compared with its last publish (a publish writes the row too, a few tenths of a second apart).
// null = not known (no timestamps, e.g. the rows are still read from Airtable): the caller keeps its own wording.
function publishState(T) {
  if (T.retired) return { label: tr('已停用', 'Retired'), dot: 'ok' };
  const live = T.live && (T.live.c2 || T.live.c1);
  const ver = T.live ? (T.live.c1 && T.live.c2 && T.live.c1 !== T.live.c2 ? 'v' + T.live.c1 + '/v' + T.live.c2 : 'v' + (T.live.c2 || T.live.c1)) : '';
  if (!live) return T.rowUpdatedRaw !== undefined && T.rowUpdatedRaw !== null ? { label: tr('还没发布', 'Not published yet'), dot: 'new' } : null;
  const upd = Date.parse(T.rowUpdatedRaw || ''), pub = Date.parse(T.syncedRaw || '');
  if (upd && pub && upd - pub > 3000) return { label: tr('已推送 · 线上 ' + ver + ' 是旧的，还没发布', 'Pushed · live ' + ver + ' is older, not published'), dot: 'dirty' };
  if (upd && pub) return { label: tr('已发布 · 线上 ' + ver, 'Published · live ' + ver), dot: 'ok' };
  return null;
}

/* ---------- scopes ---------- */
const scopeIsAll = T => T.scopes.includes(ALL_SCOPE);
function scopeText(T) {
  if (T.retired) return tr('已停用', 'Retired');
  if (!T.scopes.length) return tr('未设置', 'Not set');
  if (scopeIsAll(T)) return 'All categories';
  return T.scopes.length === 1 ? T.scopes[0] : T.scopes.length + tr(' 个 scope', ' scopes');
}
function scopeConflicts(T) {
  const out = [];
  if (T.retired) return out;
  for (const U of S.tpls) {
    if (U === T || U.retired || U.marketplace !== T.marketplace) continue;
    const shared = U.scopes.filter(s => T.scopes.includes(s));
    if (shared.length) out.push({ U, shared });
  }
  return out;
}
const sameScopes = (a, b) => a.scopes.length === b.scopes.length && a.scopes.every(s => b.scopes.includes(s));

/* ---------- cells shared across marketplaces ---------- */
// "shared" = a production template of ANOTHER marketplace holds the same cell word for word
// (once the marketplace's own name is ignored: "You are a Wayfair…" == "You are a Walmart…").
// "The Home Depot" in prose, "Home Depot" in the Airtable Marketplace field: handle both spellings
const nameVariants = base => Array.from(new Set([dispName(base), base])).sort((a, b) => b.length - a.length);
function swapNames(text, fromBase, toBase) {
  let out = String(text);
  for (const v of nameVariants(fromBase)) {
    const to = v === dispName(fromBase) ? dispName(toBase) : toBase;
    const art = /^[aeiou]/i.test(to) ? 'an' : 'a';
    // "an Amazon" -> "a Wayfair"
    out = out.replace(new RegExp('\\b([Aa]n?)(\\s+)' + escRe(v) + '\\b', 'g'), (m, a, sp) => (a[0] === 'A' ? art[0].toUpperCase() + art.slice(1) : art) + sp + to);
    out = out.replace(new RegExp('\\b' + escRe(v) + '\\b', 'g'), () => to);
  }
  return out;
}
const nameNorm = (text, T) => nameVariants(T.base).reduce((t, v) => t.split(v).join('\u0001'), String(text));
function sharedPeers(T, stage, pos, cell) {
  if (!isProd(T.marketplace)) return [];
  const mine = nameNorm(resolveVars(cell.orig == null ? cell.text : cell.orig, T, stage), T);
  const out = [];
  for (const U of S.tpls) {
    if (U === T || !isProd(U.marketplace) || U.base === T.base || U.retired) continue;
    const list = (U[stage] || {})[pos];
    if (!list) continue;
    const m = list.find(c => c.title === cell.title && nameNorm(resolveVars(c.text, U, stage), U) === mine);
    if (m) out.push({ U, cell: m });
  }
  return out;
}

/* ---------- template factories ---------- */
function reidCells(T) {
  for (const st of ['c1', 'c2']) for (const pos of ['system', 'optim', 'user']) (T[st][pos] || []).forEach(c => { c.id = uid('c'); });
}
// swap one marketplace's display name for another inside every cell's text
function renameInCells(T, fromBase, toBase) {
  if (fromBase === toBase) return 0;
  let n = 0;
  for (const st of ['c1', 'c2']) for (const pos of ['system', 'optim', 'user']) (T[st][pos] || []).forEach(c => {
    const t = swapNames(c.text, fromBase, toBase);
    if (t !== c.text) n++;
    c.text = t; c.orig = t;
  });
  return n;
}
function copyTemplate(src, o) {
  const N = clone(src);
  N.id = docId('p'); N.code = null; N.airtableId = null; N.orphan = false; N.unsplit = 0;
  N.name = o.name; N.marketplace = o.marketplace; N.base = o.base;
  N.scopes = o.scopes.slice(); N.calls = o.calls;
  N.forkedFrom = o.forkedFrom || null;
  N.last = null; N.pushedAt = null; N.live = null; N.retired = false;
  reidCells(N);
  // a copy gets its own text for every shared block, so editing the copy never edits the original's
  // (unless the caller asks to stay linked: then the copy joins the same groups)
  if (o.keepShared) S.groups.forEach(g => { if (g.members.includes(src.id)) g.members.push(N.id); });
  else detachAllBlocks(N);
  if (o.renameText && src.base !== o.base) renameInCells(N, src.base, o.base);
  S.at[N.id] = null;
  return N;
}
function forkTemplate(src, suffix, keepShared) {
  const mp = src.base + '-' + suffix;
  return copyTemplate(src, { name: mp, marketplace: mp, base: src.base, scopes: src.scopes, calls: src.calls, forkedFrom: src.id, keepShared: !!keepShared });
}

const BLANK_SCHEMA = '{\n  "type": "object",\n  "properties": {\n    "product_name": { "type": "string" },\n    "product_description": { "type": "string" }\n  },\n  "required": ["product_name", "product_description"],\n  "additionalProperties": false\n}';
function blankTemplate(o) {
  const base = o.base, nm = dispName(base);
  const T = {
    id: docId('p'), airtableId: null, code: null, name: o.name, marketplace: o.marketplace, base, retired: false,
    scopes: o.scopes.slice(), calls: o.calls, forkedFrom: null, unsplit: 0,
    c1: {
      system: [mkCell({ title: 'ROLE', text: 'You are a ' + nm + ' ecommerce merchandising content planner.' })],
      optim: [],
      user: [mkCell({ title: '', headSep: '', gap: '', text: '## PRODUCT DATA\n\n{existing_long_description}\n\n{existing_features}\n\n{additional_verified_facts}\n\n{attributes}' })],
      facts: ['long_description', 'features'], attrs: [], reqAny: [],
      schema: BLANK_SCHEMA,
      photo: 'First attempt only', model: DATA.options.c1model[DATA.options.c1model.length - 1],
    },
    c2: {
      system: [mkCell({ title: 'ROLE', text: 'You are a ' + nm + ' ecommerce copywriter.\n\nUse the content plan as the content boundary.' })],
      user: [mkCell({ title: '', headSep: '', gap: '', text: 'Write the final ' + nm + ' listing from the approved content plan below.\n\n## CONTENT PLAN\n\n{content_plan}' })],
      schema: BLANK_SCHEMA,
      model: DATA.options.c2model[DATA.options.c2model.length - 1],
    },
    validation: '',
    L: newLimits(), pushedAt: null, live: null, last: null,
  };
  [T.c1.system, T.c1.user, T.c2.system, T.c2.user].forEach(l => l.forEach(c => { c.orig = c.text; }));
  S.at[T.id] = null;
  return T;
}
