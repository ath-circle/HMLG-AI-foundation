/* ============================================================
   Source documents (Supabase): what is stored, what changed, how to merge.

   Supabase holds ONE thing for this tool: the SOURCE of every prompt, shared block and group
   - the cells with their ⟦variables⟧, the limit values, the bindings
   (table prompt_assistant_docs, sql/92). Airtable keeps the EXPANDED text. Nothing at
   generation time reads the source.

   Each document is tracked three ways, like git:
     S.sb.docs[key]   what Supabase has now  { rev, body (canonical JSON text), by, at }
     S.sb.base[key]   the copy this page last loaded or saved  { rev, json }
     the screen       what the person has made of it
   which tells apart
     clean      nothing changed
     dirty      only I changed it            -> save
     behind     only someone else            -> pull
     conflict   both of us                   -> choose (never overwritten silently)
     new        not in Supabase yet          -> save creates it
     gone       someone deleted it meanwhile -> save it again, or drop it
   This file has no network code; 70-flows.js moves the bytes.
   ============================================================ */

// jsonb does not keep key order; compare and store a canonical form (sorted keys) on both sides
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}

const SB_KIND = trTable({ prompt: 'Prompt 源', block: '共享块', group: '分组' }, { prompt: 'Prompt source', block: 'Shared block', group: 'Group' });

const cellSrc = c => ({ title: c.title, headSep: c.headSep, text: c.text, gap: c.gap, enabled: c.enabled, field: c.field });
const cellsSrc = list => (list || []).map(cellSrc);

// the source of one prompt: everything needed to rebuild it, nothing derived
function tplSource(T) {
  return {
    airtableId: T.airtableId || null, code: T.code == null ? null : T.code,
    name: T.name, marketplace: T.marketplace, base: T.base, retired: !!T.retired, scopes: T.scopes.slice(), calls: T.calls, forkedFrom: T.forkedFrom || null,
    c1: {
      system: cellsSrc(T.c1.system), optim: cellsSrc(T.c1.optim), user: cellsSrc(T.c1.user),
      facts: T.c1.facts.slice(), attrs: T.c1.attrs.slice(), reqAny: T.c1.reqAny.slice(), schema: T.c1.schema, photo: T.c1.photo, model: T.c1.model,
    },
    c2: { system: cellsSrc(T.c2.system), user: cellsSrc(T.c2.user), schema: T.c2.schema, model: T.c2.model },
    validation: T.validation, L: T.L,
    last: T.last || null,        // the plain text Airtable held when this tool last read or wrote the row (to notice edits made in Airtable)
  };
}
const blockSource = b => ({ name: b.name, kind: b.kind, key: b.key, stage: b.stage, pos: b.pos, title: b.title, text: b.text });
const groupSource = g => ({ name: g.name, slug: g.slug, members: g.members.slice() });

function sbLocal() {
  const out = [];
  for (const T of S.tpls) out.push({ key: 'prompt:' + T.id, kind: 'prompt', label: T.name, json: canon(tplSource(T)) });
  for (const b of S.blocks) out.push({ key: 'block:' + b.id, kind: 'block', label: b.name, json: canon(blockSource(b)) });
  for (const g of S.groups) out.push({ key: 'group:' + g.id, kind: 'group', label: g.name, json: canon(groupSource(g)) });
  return out;
}

function sbDocState(d) {
  const rem = S.sb.docs[d.key], base = S.sb.base[d.key];
  if (!rem) return base ? 'gone' : 'new';
  const changed = !base || base.json !== d.json;
  const newer = !base || rem.rev > base.rev;
  return changed ? (newer ? 'conflict' : 'dirty') : (newer ? 'behind' : 'clean');
}
function sbScan() {
  return sbLocal().map(d => {
    const rem = S.sb.docs[d.key] || null;
    return Object.assign(d, { state: sbDocState(d), rev: rem ? rem.rev : 0, size: d.json.length, remote: rem });
  });
}
const sbPending = scan => scan.filter(d => d.state === 'new' || d.state === 'dirty');

// what to send to the server: the pending documents, each quoting the rev it started from
function sbPayload(scan) {
  return sbPending(scan).map(d => ({
    kind: d.kind, key: d.key.slice(d.kind.length + 1), baseRev: S.sb.base[d.key] ? S.sb.base[d.key].rev : 0, body: JSON.parse(d.json), _json: d.json,
  }));
}
// blocks / groups removed on this page whose documents are still in Supabase
function sbRemovedKeys() {
  const have = new Set(sbLocal().map(d => d.key));
  return Object.keys(S.sb.base).filter(k => !have.has(k) && /^(block|group):/.test(k) && S.sb.docs[k]);
}

// documents this prompt depends on (itself, the shared blocks it uses and their groups) that are not safe to push from:
// someone else saved a newer copy or deleted them
function sbBlockers(T) {
  const keys = new Set(['prompt:' + T.id]);
  eachCell(T, c => blockTokensIn(c.text).forEach(t => { const b = blockByName(t.name); if (b) { keys.add('block:' + b.id); if (b.kind === 'group') keys.add('group:' + b.key); } }));
  return sbScan().filter(d => keys.has(d.key) && (d.state === 'conflict' || d.state === 'behind' || d.state === 'gone'));
}

// the server's answer to a save: remember what was saved, and keep the other copy of each conflict
function sbApplySave(res, sent) {
  const sentBy = {};
  sent.forEach(d => { sentBy[d.kind + ':' + d.key] = d._json; });
  const now = new Date().toISOString();
  for (const s of res.saved || []) {
    const key = s.kind + ':' + s.key;
    const json = sentBy[key];
    if (json == null) continue;
    S.sb.docs[key] = { rev: s.rev, body: json, by: S.me ? S.me.displayName : null, at: now };
    S.sb.base[key] = { rev: s.rev, json };
  }
  const dups = [];
  let same = 0;
  for (const c of res.conflicts || []) {
    const key = c.kind + ':' + c.key;
    if (c.reason === 'duplicate') dups.push(key);
    else if (c.reason === 'deleted') delete S.sb.docs[key];
    else if (c.body) {
      const theirs = canon(c.body);
      S.sb.docs[key] = { rev: c.rev, body: theirs, by: c.updatedBy || null, at: c.updatedAt || null };
      // somebody saved exactly what I was about to save (two people opened the page at once and imported the same row): nothing to resolve
      if (theirs === sentBy[key]) { S.sb.base[key] = { rev: c.rev, json: theirs }; same++; }
    }
  }
  return { saved: (res.saved || []).length, conflicts: (res.conflicts || []).length - same, dups };
}
// documents as the server lists them (a refresh): replaces what we believe Supabase has; `base` is untouched
function sbSetRemote(docs) {
  const next = {};
  for (const d of docs) next[d.kind + ':' + d.key] = { rev: d.rev, body: canon(d.body), by: d.updatedBy || null, at: d.updatedAt || null };
  S.sb.docs = next;
}
function sbForget(key) { delete S.sb.docs[key]; delete S.sb.base[key]; }

/* ---------- taking someone else's version, or insisting on mine ---------- */
function applyTplSource(T, src) {
  const mk = list => list.map(c => { const x = mkCell(c); x.orig = x.text; return x; });
  Object.assign(T, {
    airtableId: src.airtableId, code: src.code, name: src.name, marketplace: src.marketplace, base: src.base, retired: src.retired,
    scopes: src.scopes.slice(), calls: src.calls, forkedFrom: src.forkedFrom,
  });
  T.c1 = {
    system: mk(src.c1.system), optim: mk(src.c1.optim), user: mk(src.c1.user),
    facts: src.c1.facts.slice(), attrs: src.c1.attrs.slice(), reqAny: src.c1.reqAny.slice(), schema: src.c1.schema, photo: src.c1.photo, model: src.c1.model,
  };
  T.c2 = { system: mk(src.c2.system), user: mk(src.c2.user), schema: src.c2.schema, model: src.c2.model };
  T.validation = src.validation; T.L = clone(src.L); T.last = src.last ? clone(src.last) : T.last;
}
// a Prompt built from a stored document (no Airtable row attached yet)
function tplFromSource(id, src) {
  const T = { id, unsplit: 0, orphan: false, live: null, pushedAt: null };
  applyTplSource(T, src);
  return T;
}
function sbPull(key) {
  const rem = S.sb.docs[key];
  if (!rem) return false;
  const body = JSON.parse(rem.body);
  const i = key.indexOf(':');
  const kind = key.slice(0, i), id = key.slice(i + 1);
  if (kind === 'prompt') { const T = byId(id); if (!T) return false; applyTplSource(T, body); }
  else if (kind === 'block') { const b = blockById(id); if (!b) return false; Object.assign(b, body); }
  else if (kind === 'group') { const g = groupById(id); if (!g) return false; Object.assign(g, body); }
  S.sb.base[key] = { rev: rem.rev, json: rem.body };
  return true;
}
// "mine wins": keep what is on screen and save it on top of the newer copy (the next save quotes the newer rev)
function sbOverwrite(key) {
  const rem = S.sb.docs[key];
  if (!rem) { delete S.sb.base[key]; return true; }
  S.sb.base[key] = { rev: rem.rev, json: '' };
  return true;
}

/* ---------- Airtable rows <-> prompts ---------- */
// what this page believes about the Airtable row, from a row freshly read
function attachRow(T, row) {
  T.airtableId = row.id;
  T.code = row.code;
  T.live = row.live ? Object.assign({}, row.live) : null;
  T.liveStatus = row.liveStatus;
  T.liveSummary = row.liveSummary;
  T.pushedAt = row.syncedAt ? stamp(new Date(row.syncedAt)) : null;
  T.syncedRaw = row.syncedAt || null;
  T.rowUpdatedRaw = row.rowUpdatedAt || null;
  T.orphan = false;
  S.at[T.id] = snapshotOf(row);
}
// a test row is "forked from" the production row of the same marketplace + scope (a guess made once, at import)
function guessForks(list) {
  for (const T of list) {
    if (isProd(T.marketplace) || T.retired || T.calls !== 2 || T.forkedFrom) continue;
    const p = S.tpls.find(x => x !== T && isProd(x.marketplace) && x.base === T.base && x.calls === 2 && sameScopes(x, T));
    if (p) T.forkedFrom = p.id;
  }
}
function importNewRows(rows, known) {
  const out = [];
  for (const row of rows) {
    if (known.has(row.id)) continue;
    const T = importRow(row);
    attachRow(T, row);
    T.last = clone(S.at[T.id]);
    S.tpls.push(T);
    out.push(T);
  }
  guessForks(out);
  return out;
}

// Everything the page starts from: Supabase's documents, matched to the Airtable rows they describe.
// Rows nobody has opened in this tool yet are imported (their documents are created by the first save).
function loadWorkspace(boot) {
  setData(buildData(boot));
  S.me = boot.me || null;
  S.caps = boot.capabilities || { createOptions: false };
  ROW_SOURCE = boot.source === 'supabase' ? 'supabase' : 'airtable';
  S.opts = { gi: new Set(DATA.options.gi) };
  S.tpls = []; S.at = {}; S.blocks = []; S.groups = []; histClear();
  S.sb = { docs: {}, base: {}, auto: true, saving: false, last: null, err: '', conflictNote: '' };
  for (const d of boot.docs || []) {
    const key = d.kind + ':' + d.key;
    const body = canon(d.body);
    S.sb.docs[key] = { rev: d.rev, body, by: d.updatedBy || null, at: d.updatedAt || null };
    S.sb.base[key] = { rev: d.rev, json: body };
  }
  for (const d of boot.docs || []) {
    if (d.kind === 'group') S.groups.push(Object.assign({ id: d.key }, clone(d.body)));
    else if (d.kind === 'block') S.blocks.push(Object.assign({ id: d.key }, clone(d.body)));
  }
  const byRecord = new Map(DATA.rows.map(r => [r.id, r]));
  const known = new Set();
  for (const d of (boot.docs || []).filter(x => x.kind === 'prompt')) {
    const T = tplFromSource(d.key, d.body);
    if (!isProd(T.marketplace)) continue;     // a prompt of a retired test marketplace stays stored, but is not shown
    const row = T.airtableId ? byRecord.get(T.airtableId) : null;
    if (row) { known.add(row.id); attachRow(T, row); if (!T.last) T.last = clone(S.at[T.id]); }
    else { T.orphan = !!T.airtableId; S.at[T.id] = null; }
    S.tpls.push(T);
  }
  const imported = importNewRows(DATA.rows, known);
  // a document that was just rebuilt may differ from its stored form only by what a rebuild adds; the base keeps the stored form
  return { imported };
}

// A fresh read of Airtable (a refresh): new rows are imported, rows that vanished are flagged, the rest are re-read.
function applyAirtable(boot) {
  const lkOld = DATA.lk;
  setData(buildData(boot));
  S.opts = { gi: new Set(DATA.options.gi) };
  const byRecord = new Map(DATA.rows.map(r => [r.id, r]));
  const known = new Set();
  let vanished = 0;
  for (const T of S.tpls) {
    if (!T.airtableId) continue;
    const row = byRecord.get(T.airtableId);
    if (row) { known.add(row.id); attachRow(T, row); if (!T.last) T.last = clone(S.at[T.id]); }
    else if (!T.orphan) { T.orphan = true; S.at[T.id] = null; vanished++; }
  }
  const imported = importNewRows(DATA.rows, known);
  return { imported, vanished, lkOld };
}

// Documents somebody else created since this page loaded (a new shared block, a prompt made in another browser): add them.
function sbAdoptRemote() {
  const have = new Set(sbLocal().map(d => d.key));
  const added = [];
  for (const key of Object.keys(S.sb.docs)) {
    if (have.has(key) || S.sb.base[key]) continue;     // ours already, or one this page knew and then deleted
    const rem = S.sb.docs[key];
    const body = JSON.parse(rem.body);
    const i = key.indexOf(':');
    const kind = key.slice(0, i), id = key.slice(i + 1);
    if (kind === 'group') S.groups.push(Object.assign({ id }, body));
    else if (kind === 'block') S.blocks.push(Object.assign({ id }, body));
    else if (kind === 'prompt') {
      const T = tplFromSource(id, body);
      if (!isProd(T.marketplace)) continue;
      const row = T.airtableId ? DATA.rows.find(r => r.id === T.airtableId) : null;
      if (row) { attachRow(T, row); if (!T.last) T.last = clone(S.at[T.id]); } else { T.orphan = !!T.airtableId; S.at[T.id] = null; }
      S.tpls.push(T);
    } else continue;
    S.sb.base[key] = { rev: rem.rev, json: rem.body };
    added.push(key);
  }
  return added;
}
// drop my copy of a document (someone deleted it and I do not want it back); nothing is sent anywhere
function sbDropLocal(key) {
  const i = key.indexOf(':');
  const kind = key.slice(0, i), id = key.slice(i + 1);
  if (kind === 'prompt') { const T = byId(id); if (T) removeTemplateLocally(T); }
  else if (kind === 'block') { const b = blockById(id); if (b) deleteBlock(b); }
  else if (kind === 'group') { S.groups = S.groups.filter(g => g.id !== id); }
  sbForget(key);
}

/* ---------- retire, then delete a prompt ---------- */
// Deleting an Airtable row that still has a live version leaves a ghost: ACTIVE in Supabase, no row to manage it,
// still holding its Scope (sync-prompts reports it as an orphan and it can block another prompt's publish).
// So: retire first (Scope = "REMOVE — retire this prompt", Publish → prompt_retire_pair), delete second.
// The server decides what is live (prompt_active_scopes); the page only mirrors its answer.
function coverageLoss(T) {
  if (T.retired) return [];
  const others = S.tpls.filter(U => U !== T && !U.retired && U.marketplace === T.marketplace);
  const covered = s => others.some(U => U.scopes.includes(s) || U.scopes.includes(ALL_SCOPE));
  return T.scopes.filter(s => !covered(s));
}
// active: the live versions the server reported (null = not asked yet / not applicable)
function delInfo(T, active) {
  const blocks = [];
  eachCell(T, c => blockTokensIn(c.text).forEach(t => { const b = blockByName(t.name); if (b && !blocks.includes(b)) blocks.push(b); }));
  return {
    active: active || [], checked: active != null,
    inAirtable: !!T.airtableId && !T.orphan, code: T.code,
    blocks, groups: S.groups.filter(g => g.members.includes(T.id)), forks: S.tpls.filter(U => U.forkedFrom === T.id),
    loss: (active && active.length) ? coverageLoss(T) : [],
  };
}
// the server retired the row: take its answer in
function afterRetire(T, row) {
  T.retired = true; T.scopes = [];
  attachRow(T, row);
  if (T.last) T.last['Scope'] = RETIRE;
}
// local clean-up once the row (and its document) are gone
function removeTemplateLocally(T) {
  const res = { groups: 0, forks: 0 };
  S.groups.forEach(g => { if (g.members.includes(T.id)) { g.members = g.members.filter(id => id !== T.id); res.groups++; } });
  S.tpls.forEach(U => { if (U.forkedFrom === T.id) { U.forkedFrom = null; res.forks++; } });
  S.tpls = S.tpls.filter(x => x !== T);
  delete S.at[T.id];
  sbForget('prompt:' + T.id);
  res.unusedBlocks = S.blocks.filter(b => blockUsers(b).length === 0).map(b => b.name);
  return res;
}
