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
const BL_POS = { system: 'system_prompt', optim: 'optimization_preferences', user: 'user_template' };
const slugOf = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const BLOCK_TOKEN_RE = /⟦(@[^⟧\n]+)⟧/g;

const blockByName = name => S.blocks.find(b => b.name === name) || null;
const blockById = id => S.blocks.find(b => b.id === id) || null;
const groupById = id => S.groups.find(g => g.id === id) || null;
const blockToken = b => '⟦' + b.name + '⟧';
const scopeLabel = b => (b.kind === 'mp' ? '整个 marketplace「' + dispName(b.key) + '」' : '分组「' + ((groupById(b.key) || {}).name || '（已删除）') + '」');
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
function eachCell(T, fn) {
  for (const stage of ['c1', 'c2']) for (const pos of ['system', 'optim', 'user']) for (const cell of (T[stage] && T[stage][pos]) || []) fn(cell, stage, pos);
}
function cellIn(T, stage, pos, id) { return ((T[stage] || {})[pos] || []).find(c => c.id === id) || null; }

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
  const base = '@' + BL_STAGE[stage] + '·' + BL_POS[pos] + '·' + (slugOf(title) || 'cell') + '·' + (scopeSlug || 'scope');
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
  const mine = resolveVars(src.text, T, m.stage);
  const want = src.title.trim().toLowerCase();
  const out = [];
  for (const U of S.tpls) {
    if (U === T) continue;
    if (m.kind === 'mp' && U.base !== T.base) continue;
    const c = ((U[m.stage] || {})[m.pos] || []).find(x => x.title.trim().toLowerCase() === want);
    if (!c) continue;
    const already = soleBlock(c);
    out.push({ U, cell: c, already, same: !already && resolveVars(c.text, U, m.stage) === mine });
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
  return b;
}

// things a block should not contain, and prompts that cannot render it
function blockProblems(b) {
  const out = [];
  const users = blockUsers(b);
  const tpls = usedTemplates(users);
  if (/⟦@/.test(b.text)) out.push({ sev: 'error', text: '共享块里不能再引用别的共享块（不支持嵌套）。' });
  if (/\b(Hard range|Minimum|Maximum|Preferred target)\s*:\s*\d/i.test(b.text)) {
    out.push({ sev: 'warn', text: '里面写死了字数。各 prompt 的 Output Schema 不一样，写死的数字会和某些 prompt 对不上 —— 改成 ⟦limit:…⟧ 变量，每个 prompt 用自己的值。' });
  }
  if (b.kind === 'group') {
    const bases = Array.from(new Set(tpls.map(t => t.base)));
    if (bases.length > 1) {
      const hit = bases.filter(x => nameVariants(x).some(v => new RegExp('\\b' + escRe(v) + '\\b').test(b.text)));
      if (hit.length) out.push({ sev: 'warn', text: '文字里提到了「' + hit.map(dispName).join('」「') + '」，但这个块被 ' + bases.length + ' 个 marketplace 共用，别的 marketplace 也会看到这个名字。' });
    }
  }
  for (const T of tpls) {
    if (!blockApplies(b, T)) { out.push({ sev: 'error', text: '「' + T.name + '」不在这个共享块的范围里（' + scopeLabel(b) + '），它渲染出来会是字面的 ⟦@…⟧。' }); continue; }
    for (const u of users.filter(x => x.T === T)) {
      const bad = tokensIn(b.text).filter(t => t.name.charAt(0) !== '@' && resolveToken(t.name, T, u.stage) == null).map(t => '⟦' + t.name + '⟧');
      if (bad.length) { out.push({ sev: 'warn', text: '在「' + T.name + '」里，变量 ' + Array.from(new Set(bad)).join('、') + ' 没有定义（那个 prompt 的 Schema / 长度里没有这一项）。' }); break; }
    }
  }
  return out;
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
      const key = [stage, pos, cell.title.trim().toLowerCase(), resolveVars(cell.text, T, stage)].join('\u0001');
      if (!map.has(key)) map.set(key, { stage, pos, title: cell.title, text: resolveVars(cell.text, T, stage), users: [] });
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
