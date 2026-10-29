/* ============================================================
   Shared blocks — the "global link".

   A cell (or a piece of one) can be a reference  ⟦@call1·system_prompt·role·wayfair⟧
   to text that lives ONCE in a library. Every prompt that references it gets the
   same words; edit the block and all of them change.

   Two scopes:
     mp     the whole marketplace  → every prompt whose marketplace is Wayfair (prod, tests, scope rows)
     group  a group you define      → the prompts you tick (e.g. "all production prompts")
   By default System Prompt cells are shared per marketplace and Optimization
   Preferences per group, but both scopes work for any cell.

   Names:  @<call1|call2>·<system_prompt|optimization_preferences|user_template>·<cell>·<marketplace|group>
   The Airtable fields only ever hold the expanded text.
   ============================================================ */

const BL_STAGE = { c1: 'call1', c2: 'call2' };
const BL_POS = { system: 'system_prompt', optim: 'optimization_preferences', user: 'user_template', schema: 'output_schema' };
const slugOf = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const BLOCK_TOKEN_RE = /⟦(@[^⟧\n]+)⟧/g;

const blockByName = name => S.blocks.find(b => b.name === name) || null;
const blockById = id => S.blocks.find(b => b.id === id) || null;
const groupById = id => S.groups.find(g => g.id === id) || null;
const blockToken = b => '⟦' + b.name + '⟧';
const scopeLabel = b => (b.kind === 'mp' ? tr('整个 marketplace「', 'the whole marketplace "') + dispName(b.key) + tr('」', '"') : tr('分组「', 'the group "') + ((groupById(b.key) || {}).name || tr('（已删除）', '(deleted)')) + tr('」', '"'));
const blockWhere = b => whereLabel(b.stage, b.pos);

function blockApplies(b, T) {
  if (b.kind === 'mp') return T.base === b.key;
  const g = groupById(b.key);
  return !!g && g.members.includes(T.id);
}

// the block's text for one prompt: its own ⟦limit:…⟧ / ⟦fields:…⟧ variables resolve against THAT prompt's schema and limits
function resolveBlock(name, T, stage) {
  const b = blockByName(name);
  if (!b || !blockApplies(b, T)) return null;
  return b.text.replace(/⟦([^⟧\n]+)⟧/g, (m, nm) => {
    if (nm.charAt(0) === '@') return m;      // blocks do not nest
    const v = resolveToken(nm, T, stage);
    return v == null ? m : v;
  });
}

const soleBlockName = cell => { const m = /^\s*⟦(@[^⟧\n]+)⟧\s*$/.exec(cell.text); return m ? m[1] : null; };
const soleBlock = cell => { const n = soleBlockName(cell); return n ? blockByName(n) : null; };
const blockTokensIn = text => tokensIn(text).filter(t => t.name.charAt(0) === '@');
const hasBlockTokens = text => /⟦@[^⟧\n]+⟧/.test(text);
function expandBlocksRaw(text) {
  return String(text).replace(BLOCK_TOKEN_RE, (m, n) => { const b = blockByName(n); return b ? b.text : m; });
}
// The Output Schema is one text per stage, not a list of cells. For sharing it is handled as a cell (position
// 'schema'): reading and writing .text reads and writes the stage's raw schema text, so blocks, detaching,
// renaming and the library treat it like any other cell.
function schemaCell(T, stage) {
  return {
    id: 'schema:' + stage, title: 'Output Schema', enabled: true,
    get text() { return T[stage].schema; },
    set text(v) { T[stage].schema = v; },
    get orig() { return T[stage].schema; },
    set orig(v) { /* a schema has no "as imported" copy */ },
  };
}
function eachCell(T, fn) {
  for (const stage of ['c1', 'c2']) for (const pos of ['system', 'optim', 'user']) for (const cell of (T[stage] && T[stage][pos]) || []) fn(cell, stage, pos);
  for (const stage of ['c1', 'c2']) if (T[stage] && typeof T[stage].schema === 'string') fn(schemaCell(T, stage), stage, 'schema');
}
function cellIn(T, stage, pos, id) {
  if (pos === 'schema') return id === 'schema:' + stage && T[stage] ? schemaCell(T, stage) : null;
  return ((T[stage] || {})[pos] || []).find(c => c.id === id) || null;
}

// The Output Schema text of a stage as the code works on it: when the whole schema is a reference to a shared
// block, that block's text (so every reader and writer of the schema edits the shared text); else the prompt's own.
function schemaBlock(T, stage) {
  const n = soleBlockName({ text: T[stage].schema });
  const b = n ? blockByName(n) : null;
  return b && b.pos === 'schema' && b.stage === stage && blockApplies(b, T) ? b : null;
}
function schemaRaw(T, stage) { const b = schemaBlock(T, stage); return b ? b.text : T[stage].schema; }
function setSchemaRaw(T, stage, text) { const b = schemaBlock(T, stage); if (b) b.text = text; else T[stage].schema = text; }

// every cell that uses a block, anywhere
function blockUsers(b) {
  const out = [];
  for (const T of S.tpls) eachCell(T, (cell, stage, pos) => {
    if (cell.text.includes('⟦' + b.name + '⟧')) out.push({ T, stage, pos, cell, sole: soleBlockName(cell) === b.name });
  });
  return out;
}
const usedTemplates = users => Array.from(new Set(users.map(u => u.T)));

function detachAllBlocks(T) { eachCell(T, c => { if (hasBlockTokens(c.text)) { c.text = expandBlocksRaw(c.text); c.orig = c.text; } }); }
function detachCell(cell) { cell.text = expandBlocksRaw(cell.text); cell.orig = cell.text; }

function deleteBlock(b) {
  for (const T of S.tpls) eachCell(T, c => {
    if (c.text.includes('⟦' + b.name + '⟧')) { c.text = c.text.split('⟦' + b.name + '⟧').join(b.text); c.orig = c.text; }
  });
  S.blocks = S.blocks.filter(x => x !== b);
}
function renameBlock(b, newName) {
  const a = '⟦' + b.name + '⟧', z = '⟦' + newName + '⟧';
  for (const T of S.tpls) eachCell(T, c => { if (c.text.includes(a)) { c.text = c.text.split(a).join(z); c.orig = c.text; } });
  b.name = newName;
}
const validBlockName = n => /^@[a-z0-9_]+(·[a-z0-9_]+){3}$/.test(n);

/* ---------- creating a shared block from a cell ---------- */
function blockNameFor(stage, pos, title, scopeSlug) {
  const base = '@' + BL_STAGE[stage] + '·' + BL_POS[pos] + '·' + (pos === 'schema' ? 'schema' : slugOf(title) || 'cell') + '·' + (scopeSlug || 'scope');
  let n = base, i = 2;
  while (blockByName(n)) n = base + '_' + i++;
  return n;
}
const groupSlugOf = name => slugOf(name) || 'group';

// the prompts that have a cell with the same title in the same place — the ones that could share this block
function shareCandidates(m) {
  const T = byId(m.tid);
  const src = cellIn(T, m.stage, m.pos, m.cellId);
  if (!src) return [];
  const mine = m.pos === 'schema' ? schemaText(T, m.stage) : resolveVars(src.text, T, m.stage);
  const want = src.title.trim().toLowerCase();
  const out = [];
  for (const U of S.tpls) {
    if (U === T) continue;
    if (m.kind === 'mp' && U.base !== T.base) continue;
    if (m.pos === 'schema' && m.stage === 'c2' && U.calls !== 2) continue;
    const c = m.pos === 'schema'
      ? (String(U[m.stage].schema || '').trim() ? schemaCell(U, m.stage) : null)
      : ((U[m.stage] || {})[m.pos] || []).find(x => x.title.trim().toLowerCase() === want);
    if (!c) continue;
    const already = soleBlock(c);
    out.push({ U, cell: c, already, same: !already && (m.pos === 'schema' ? schemaText(U, m.stage) : resolveVars(c.text, U, m.stage)) === mine });
  }
  return out;
}

// spec: { T, stage, pos, cell, kind, groupId?, groupName?, groupSlug?, name, members:[{U, cell}] }
function applyShare(spec) {
  const { T, stage, pos, cell } = spec;
  let key;
  if (spec.kind === 'mp') key = T.base;
  else {
    let g = spec.groupId && groupById(spec.groupId);
    if (!g) { g = { id: docId('g'), name: spec.groupName, slug: spec.groupSlug, members: [] }; S.groups.push(g); }
    key = g.id;
  }
  const b = { id: docId('b'), name: spec.name, kind: spec.kind, key, stage, pos, title: cell.title, text: cell.text };
  S.blocks.push(b);
  const tok = '⟦' + b.name + '⟧';
  const g = b.kind === 'group' ? groupById(key) : null;
  for (const { U, cell: c } of [{ U: T, cell }].concat(spec.members || [])) {
    c.text = tok; c.orig = tok;
    if (g && !g.members.includes(U.id)) g.members.push(U.id);
  }
  for (const { U } of spec.members || []) seedBlockLimits(U, b);
  return b;
}

// things a block should not contain, and prompts that cannot render it
function blockProblems(b) {
  const out = [];
  const users = blockUsers(b);
  const tpls = usedTemplates(users);
  if (/⟦@/.test(b.text)) out.push({ sev: 'error', text: tr('共享块里不能再引用别的共享块（不支持嵌套）。', 'A shared block cannot reference another shared block (no nesting).') });
  if (/\b(Hard range|Minimum|Maximum|Preferred target)\s*:\s*\d/i.test(b.text)) {
    out.push({ sev: 'warn', text: tr('里面写死了字数。各 prompt 的 Output Schema 不一样，写死的数字会和某些 prompt 对不上 —— 改成 ⟦limit:…⟧ 变量，每个 prompt 用自己的值。', 'It has a hard-coded length. Each prompt\'s Output Schema is different, so a fixed number will not match some prompts — use a ⟦limit:…⟧ variable so each prompt uses its own value.') });
  }
  if (b.kind === 'group') {
    const bases = Array.from(new Set(tpls.map(t => t.base)));
    if (bases.length > 1) {
      const hit = bases.filter(x => nameVariants(x).some(v => new RegExp('\\b' + escRe(v) + '\\b').test(b.text)));
      if (hit.length) out.push({ sev: 'warn', text: tr('文字里提到了「' + hit.map(dispName).join('」「') + '」，但这个块被 ' + bases.length + ' 个 marketplace 共用，别的 marketplace 也会看到这个名字。', 'The text mentions "' + hit.map(dispName).join('", "') + '", but this block is shared by ' + bases.length + ' marketplaces, so the others will see that name too.') });
    }
  }
  for (const T of tpls) {
    if (!blockApplies(b, T)) { out.push({ sev: 'error', text: tr('「' + T.name + '」不在这个共享块的范围里（' + scopeLabel(b) + '），它渲染出来会是字面的 ⟦@…⟧。', '"' + T.name + '" is outside this shared block\'s scope (' + scopeLabel(b) + '), so it would render as a literal ⟦@…⟧.') }); continue; }
    for (const u of users.filter(x => x.T === T)) {
      const bad = tokensIn(b.text).filter(t => t.name.charAt(0) !== '@' && resolveToken(t.name, T, u.stage) == null).map(t => '⟦' + t.name + '⟧');
      if (bad.length) { out.push({ sev: 'warn', text: tr('在「' + T.name + '」里，变量 ' + Array.from(new Set(bad)).join('、') + ' 没有定义（那个 prompt 的 Schema / 长度里没有这一项）。', 'In "' + T.name + '", the variable ' + Array.from(new Set(bad)).join(', ') + ' is not defined (that prompt\'s Schema / lengths have no such item).') }); break; }
    }
  }
  return out;
}

/* ---------- apply a block to everyone in its scope ---------- */
// The prompts in a block's scope (its marketplace, or its group) that do not use it yet, and what applying it would
// do to each: 'same' (their cell already reads exactly like the block), 'diff' (it reads differently: the block
// would replace it), 'none' (they have no such cell: one is added), 'other' (that cell is another shared block: left alone).
function applyCandidates(b, only) {
  const out = [];
  for (const U of S.tpls) {
    if (only && U !== only) continue;
    if (U.retired || !blockApplies(b, U)) continue;
    if (b.stage === 'c2' && U.calls !== 2) continue;
    let used = false;
    eachCell(U, c => { if (c.text.includes('⟦' + b.name + '⟧')) used = true; });
    if (used) continue;
    const V = viaDonors(U, b);   // U as it would be once it has the block's length values
    const mine = resolveBlock(b.name, V, b.stage);
    let cell, state;
    if (b.pos === 'schema') {
      cell = schemaCell(U, b.stage);
      state = !String(cell.text).trim() ? 'none' : soleBlock(cell) ? 'other' : schemaText(U, b.stage) === resolveLimitTokens(mine, V, b.stage) ? 'same' : 'diff';
    } else {
      const want = (b.title || '').trim().toLowerCase();
      cell = ((U[b.stage] || {})[b.pos] || []).find(x => x.title.trim().toLowerCase() === want) || null;
      state = !cell ? 'none' : soleBlock(cell) ? 'other' : resolveVars(cell.text, V, b.stage) === mine ? 'same' : 'diff';
    }
    out.push({ U, cell, state });
  }
  return out;
}
// put the reference into the given prompts (a list from applyCandidates); returns how many were changed
function applyBlockTo(b, list) {
  const tok = '⟦' + b.name + '⟧';
  let n = 0;
  for (const { U, cell, state } of list) {
    if (state === 'other') continue;
    if (cell) { cell.text = tok; cell.orig = tok; }
    else {
      const c = mkCell(b.title ? { title: b.title, text: tok } : { title: '', headSep: '', gap: '', text: tok });
      c.orig = tok;
      U[b.stage][b.pos].push(c);
    }
    seedBlockLimits(U, b);
    n++;
  }
  return n;
}

/* ---------- the length values a block needs ----------
   ⟦limit:a.b.items.min⟧ in a block's text is looked up in the length values (T.L) of the prompt that USES the block.
   A prompt that takes a block over without having those values would show the variable as undefined, and when the
   block is (or sits next to) the Output Schema everything built on the schema (⟦fields:…⟧, ⟦enum:…⟧, ⟦in:…⟧) breaks
   with it. The numbers are the same ones the block was made from, so a prompt that lacks a value takes it from a prompt
   that already uses the block. */
function blockLimitKeys(b) {
  const out = new Set();
  for (const m of b.text.matchAll(/⟦limit:([^⟧\n]+)⟧/g)) { const i = m[1].lastIndexOf('.'); if (i > 0) out.add(m[1].slice(0, i)); }
  return Array.from(out);
}
const hasLimit = (T, stage, key) => !!(T.L && T.L[stage] && T.L[stage][key]);
function limitDonor(b, T, key) {
  for (const U of usedTemplates(blockUsers(b))) if (U !== T && hasLimit(U, b.stage, key)) return U.L[b.stage][key];
  return null;
}
// what T lacks of b's length values: { add: [{ key, val }], none: [key] } (none = nobody to take it from)
function limitsToSeed(T, b) {
  const add = [], none = [];
  for (const key of blockLimitKeys(b)) {
    if (hasLimit(T, b.stage, key)) continue;
    const val = limitDonor(b, T, key);
    if (val) add.push({ key, val }); else none.push(key);
  }
  return { add, none };
}
function seedBlockLimits(T, b) {
  const { add } = limitsToSeed(T, b);
  if (!add.length) return [];
  T.L = T.L || newLimits();
  T.L[b.stage] = T.L[b.stage] || {};
  for (const { key, val } of add) T.L[b.stage][key] = clone(val);
  return add.map(x => x.key);
}
// every shared block T uses (in a cell or as its Output Schema)
function blocksOf(T) {
  const out = new Set();
  eachCell(T, c => { for (const t of blockTokensIn(c.text)) { const b = blockByName(t.name); if (b && blockApplies(b, T)) out.add(b); } });
  return Array.from(out);
}
// all of them: { added: [keys], none: [keys] }
function seedLimitsOf(T) {
  const added = [], none = [];
  for (const b of blocksOf(T)) {
    added.push(...seedBlockLimits(T, b));
    none.push(...limitsToSeed(T, b).none);
  }
  return { added, none };
}
// T as if it already had the values it could take from the block's other users (for deciding what applying would change)
function viaDonors(T, b) {
  const { add } = limitsToSeed(T, b);
  if (!add.length) return T;
  const L = clone(T.L || newLimits());
  L[b.stage] = L[b.stage] || {};
  for (const { key, val } of add) L[b.stage][key] = clone(val);
  return Object.assign({}, T, { L });
}
// After a pull from Airtable every cell is plain text again (the fields only hold expanded text). Put each shared
// block that applies to the prompt back where a cell of the same title holds exactly the block's text. Nothing a
// person wrote changes (a cell that differs stays as it is) and no cell is added. Returns how many cells were linked.
function relinkBlocks(T) {
  let n = 0;
  for (const b of S.blocks) {
    if (!blockApplies(b, T)) continue;
    n += applyBlockTo(b, applyCandidates(b, T).filter(c => c.state === 'same'));
  }
  return n;
}
// After a pull, make a shared block of every cell that a pulled prompt holds word for word with another prompt of the SAME
// marketplace and that no existing block covers (relinkBlocks has just put the existing blocks back). Same steps as the
// Share dialog with its defaults (name, the prompts whose text is identical); a cell that differs is never touched.
// Returns { made, linked }: new blocks, and prompts that now reference them.
function autoShareBlocks(pulled) {
  const ids = new Set((pulled || []).map(T => T.id));
  const done = new Set();
  let made = 0, linked = 0;
  for (let guard = 0; guard < 500; guard++) {
    // the next (cell text, pulled prompt) not looked at yet; the suggestions are worked out again each time, the cells change
    let step = null;
    for (const s of shareSuggestions()) {
      for (const u of s.users) {
        if (!ids.has(u.T.id)) continue;
        const k = JSON.stringify([s.stage, s.pos, s.title, s.text, u.T.base]);
        if (!done.has(k)) { step = { s, u, k }; break; }
      }
      if (step) break;
    }
    if (!step) break;
    done.add(step.k);
    const m = shareState(step.u.T, step.s.stage, step.s.pos, step.u.cell, { kind: 'mp' });   // sharing within the prompt's own marketplace
    if (shareProblem(m)) continue;
    if (!shareCandidates(m).some(c => c.same && !c.already)) continue;                       // nobody else of that marketplace says the same
    const r = applyShareFromModal(m);
    made++; linked += r.n;
  }
  return { made, linked };
}
// every block of a group into every member where that changes nothing a person wrote ('same' or 'none')
function applyGroupBlocks(g) {
  let applied = 0, skipped = 0;
  for (const b of S.blocks.filter(x => x.kind === 'group' && x.key === g.id)) {
    const all = applyCandidates(b);
    applied += applyBlockTo(b, all.filter(c => c.state === 'same' || c.state === 'none'));
    skipped += all.filter(c => c.state === 'diff' || c.state === 'other').length;
  }
  return { applied, skipped };
}

// blocks that apply to a prompt (for the "insert a shared block" menu), by stage + position
function blocksFor(T, stage, pos) {
  return S.blocks.filter(b => b.stage === stage && b.pos === pos && blockApplies(b, T));
}

/* ---------- cells that look the same in several prompts → suggestions ---------- */
function shareSuggestions() {
  const map = new Map();
  for (const T of S.tpls) {
    if (T.retired) continue;
    eachCell(T, (cell, stage, pos) => {
      if (!cell.title || !cell.text.trim() || hasBlockTokens(cell.text)) return;
      const shown = pos === 'schema' ? schemaText(T, stage) : resolveVars(cell.text, T, stage);
      const key = [stage, pos, cell.title.trim().toLowerCase(), shown].join('\u0001');
      if (!map.has(key)) map.set(key, { stage, pos, title: cell.title, text: shown, users: [] });
      map.get(key).users.push({ T, cell });
    });
  }
  const out = [];
  for (const s of map.values()) {
    if (s.users.length < 2) continue;
    // a test copy sharing a cell with the prompt it was forked from is normal, not a suggestion
    const distinct = s.users.filter(u => !(u.T.forkedFrom && s.users.some(v => v.T.id === u.T.forkedFrom)));
    if (distinct.length < 2) continue;
    s.kind = new Set(s.users.map(u => u.T.base)).size === 1 ? 'mp' : 'group';
    out.push(s);
  }
  return out.sort((a, b) => b.users.length - a.users.length || a.title.localeCompare(b.title));
}
