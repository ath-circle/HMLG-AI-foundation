/* ============================================================
   Actions: one delegated listener per event type.
   Buttons carry data-act, inputs data-in (input), data-ch (change).
   ============================================================ */
const ACT = {}, IN = {}, CH = {};

/* ---------- undo / redo of edits ----------
   Every click, change or drop that changes a prompt, a shared block or a group is one step; typing in one field
   is one step per pause. A step keeps only what it changed (as JSON text), so 80 of them are small.
   Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y work anywhere outside a text box (inside one the browser undoes the typing).
   Not covered: what the server does (push, publish, delete), and the list of prompts itself (new, fork, delete
   a prompt, reload): those clear the history, since the steps would point at prompts that are gone. */
const HIST = { undo: [], redo: [], max: 80, burst: null, busy: false, stamp: 0 };   // stamp: bumped by every undo / redo, so the action that ran it is not recorded as an edit
const HIST_KEYS = ['name', 'scopes', 'calls', 'c1', 'c2', 'validation', 'L'];   // what a person edits; the rest of a prompt is bookkeeping
const histStr = T => { const o = {}; HIST_KEYS.forEach(k => { o[k] = T[k]; }); return JSON.stringify(o); };
function histSnap() {
  const t = {};
  S.tpls.forEach(T => { t[T.id] = histStr(T); });
  return { t, blocks: JSON.stringify(S.blocks), groups: JSON.stringify(S.groups) };
}
// the step that takes b back to a (null if nothing differs)
function histDiff(a, b) {
  const e = { t: {} };
  for (const id in b.t) if (a.t[id] !== undefined && a.t[id] !== b.t[id]) e.t[id] = a.t[id];
  if (a.blocks !== b.blocks) e.blocks = a.blocks;
  if (a.groups !== b.groups) e.groups = a.groups;
  return Object.keys(e.t).length || e.blocks !== undefined || e.groups !== undefined ? e : null;
}
function histClear() { HIST.undo = []; HIST.redo = []; HIST.burst = null; }
function histPush(e) {
  HIST.undo.push(e);
  if (HIST.undo.length > HIST.max) HIST.undo.shift();
  HIST.redo = [];
  HIST.burst = null;
}
function histEnd(a) {
  const b = histSnap();
  const ids = Object.keys(a.t);
  if (ids.length !== Object.keys(b.t).length || ids.some(id => !(id in b.t))) { histClear(); return; }
  const e = histDiff(a, b);
  if (e) histPush(e);
}
// run one user action and record it if it changed something
function histRun(fn) {
  if (HIST.busy || S.status !== 'ready') return fn();
  const a = histSnap(), s0 = HIST.stamp;
  const r = fn();
  if (HIST.stamp === s0) histEnd(a);
  return r;
}
// typing: the first keystroke of a burst in one field starts a step, the rest of the burst joins it
function histType(el, fn) {
  const key = el.dataset.in + ':' + (el.dataset.id || el.dataset.bid || el.dataset.stage || el.dataset.key || '');
  const now = Date.now();
  if (HIST.busy || S.status !== 'ready') return fn();
  if (HIST.burst && HIST.burst.key === key && now - HIST.burst.t < 1500) { HIST.burst.t = now; return fn(); }
  const a = histSnap(), s0 = HIST.stamp;
  const r = fn();
  const e = HIST.stamp === s0 ? histDiff(a, histSnap()) : null;
  if (e) { histPush(e); HIST.burst = { key, t: now }; }
  return r;
}
// put a step's text back; returns the step that undoes it
function histApply(e) {
  const back = { t: {} };
  for (const id in e.t) {
    const T = byId(id);
    if (!T) continue;
    back.t[id] = histStr(T);
    const o = JSON.parse(e.t[id]);
    HIST_KEYS.forEach(k => { T[k] = o[k]; });
  }
  if (e.blocks !== undefined) { back.blocks = JSON.stringify(S.blocks); S.blocks.splice(0, S.blocks.length, ...JSON.parse(e.blocks)); }
  if (e.groups !== undefined) { back.groups = JSON.stringify(S.groups); S.groups.splice(0, S.groups.length, ...JSON.parse(e.groups)); }
  return back;
}
function histUndo(redo) {
  const from = redo ? HIST.redo : HIST.undo, to = redo ? HIST.undo : HIST.redo;
  if (S.status !== 'ready') return false;
  HIST.stamp++;
  let e;
  while ((e = from.pop())) {
    HIST.busy = true;
    let back;
    try { back = histApply(e); } finally { HIST.busy = false; }
    if (!Object.keys(back.t).length && back.blocks === undefined && back.groups === undefined) continue;   // everything it touched is gone
    to.push(back);
    HIST.burst = null;
    const ids = Object.keys(back.t);
    if (ids.length && !ids.includes(S.sel)) { S.sel = ids[0]; S.stage = 'c1'; S.pvStage = null; }   // show where it happened
    renderAll();
    toast(redo ? tr('已重做', 'Redone') : tr('已撤销（Ctrl+Shift+Z 或 Ctrl+Y 重做）', 'Undone (Ctrl+Shift+Z or Ctrl+Y redoes it)'));
    return true;
  }
  toast(redo ? tr('没有可重做的改动', 'Nothing to redo') : tr('没有可撤销的改动', 'Nothing to undo'));
  return false;
}
// is the key press going into a box the browser undoes typing in itself?
const histTyping = el => !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio|button|range|submit)$/.test(el.type)));

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  if (roBlocks('act', el.dataset.act)) return;   // 85-readonly.js
  const fn = ACT[el.dataset.act];
  if (fn) histRun(() => fn(el, e));
});
document.addEventListener('input', e => {
  const el = e.target.closest('[data-in]');
  if (el && roBlocks('in', el.dataset.in)) return;
  if (el && IN[el.dataset.in]) histType(el, () => IN[el.dataset.in](el, e));
});
document.addEventListener('change', e => {
  const el = e.target.closest('[data-ch]');
  if (el && roBlocks('ch', el.dataset.ch)) return;
  if (el && CH[el.dataset.ch]) histRun(() => CH[el.dataset.ch](el, e));
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && S.modal) closeModal();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y')) {
    if (S.readOnly || S.modal || histTyping(e.target)) return;
    e.preventDefault();
    histUndo(e.key.toLowerCase() === 'y' || e.shiftKey);
  }
});

/* ---------- helpers ---------- */
function findCell(id) {
  const T = cur();
  if (!T) return null;
  if (String(id).startsWith('schema:')) { const st = id.slice(7); return T[st] ? { T, st, pos: 'schema', list: null, i: -1, cell: schemaCell(T, st) } : null; }
  for (const st of ['c1', 'c2']) {
    for (const pos of ['system', 'optim', 'user']) {
      const list = T[st][pos] || [];
      const i = list.findIndex(c => c.id === id);
      if (i >= 0) return { T, st, pos, list, i, cell: list[i] };
    }
  }
  return null;
}
function insertAtCursor(ta, text) {
  const s = ta.selectionStart, e = ta.selectionEnd;
  ta.setRangeText(text, s, e, 'end');
  ta.focus();
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
const mmdd = () => { const d = new Date(); return String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); };
function ensureC2(T) {
  if (T.c2.system.length || T.c2.user.length) return;
  const B = blankTemplate({ name: 'x', marketplace: 'x', base: T.base, scopes: [], calls: 2 });
  T.c2.system = B.c2.system; T.c2.user = B.c2.user;
  if (!String(T.c2.schema).trim()) T.c2.schema = B.c2.schema;
  if (!T.c2.model) T.c2.model = B.c2.model;
  delete S.at[B.id];
}
function pullFromSnapshot(T) {
  const snap = S.at[T.id];
  if (!snap) return;
  const mkc = raw => safeCells(raw);
  const list = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
  // name, marketplace and scope are part of the row too: a pull that left them behind would leave the prompt "different from Airtable"
  T.name = snap['Prompt Name']; T.marketplace = snap['Marketplace']; T.base = baseOf(T.marketplace);
  const sc = String(snap['Scope'] || '');
  T.retired = sc === RETIRE;
  T.scopes = T.retired ? [] : sc.split(';').map(x => x.trim()).filter(Boolean);
  T.c1.system = mkc(snap['Call 1 System Prompt']); T.c1.optim = mkc(snap['Call 1 Optimization Preferences']); T.c1.user = mkc(snap['Call 1 User Template']);
  T.c1.facts = list(snap['Call 1 Fact for AI']); T.c1.attrs = list(snap['Call 1 Attributes for AI']); T.c1.reqAny = list(snap['Call 1 Required Any Of']);
  T.c1.schema = snap['Call 1 Output Schema']; T.c1.photo = snap['Call 1 Photo']; T.c1.model = snap['Call 1 Model'];
  T.calls = String(snap['Call 2 System Prompt']).trim() ? 2 : 1;
  if (T.calls === 2) {
    T.c2.system = mkc(snap['Call 2 System Prompt']); T.c2.user = mkc(snap['Call 2 User Template']);
    T.c2.schema = snap['Call 2 Output Schema']; T.c2.model = snap['Call 2 Model'];
  }
  T.validation = snap['Call 2 Validation Rules'];
  T.L = newLimits();
  T.last = clone(snap);
  S.open = new Set();
  return relinkBlocks(T);   // the pulled cells are plain text: link the shared blocks again
}
function saveTheme() { try { localStorage.setItem('theme', S.theme); } catch (e) { /* private mode */ } }   // same key as the other tool pages

// variable chips in collapsed cells and the "variables used" lines follow the numbers
function refreshCellChips(T) {
  $$('.cell[data-cell]').forEach(el => {
    const f = findCell(el.dataset.cell);
    if (!f) return;
    const pv = $('.cell-pv', el);
    if (pv) pv.innerHTML = f.cell.text.trim() ? chipify(f.cell.text, T, 'cell', f.pos, f.st) : '<span class="mut">' + tr('（空）', '(empty)') + '</span>';
    const vl = $('.varsline', el);
    const html = cellVarsLine(T, f.st, f.cell);
    if (vl) { if (html) vl.outerHTML = html; else vl.remove(); }
    else if (html && $('.ed-f', el)) $('.ed-f', el).insertAdjacentHTML('afterend', html);
    const cnt = $('[data-cnt]', el);
    if (cnt) cnt.textContent = fmt(resolveVars(f.cell.text, T, f.st).length) + ' ' + tr('字符', 'characters');
    const cp = $('[data-cprop]', el);
    if (cp) cp.outerHTML = cellPropsHTML(T, f.st, f.cell);
  });
}

// Re-derive the views that depend on JSON / prose / variables without touching the focused textarea.
function refreshDerived() {
  clearFsCache();
  const T = cur();
  if (!T) return;
  $$('[data-sv]').forEach(sv => {
    sv.innerHTML = schemaViewHTML(T, sv.dataset.sv);
    const mt = $('[data-meta="' + sv.dataset.sv + '.schema"]');
    if (mt) mt.innerHTML = schemaMetaHTML(T, sv.dataset.sv);
  });
  const vv = $('[data-vv]');
  if (vv) vv.innerHTML = validationProblemsHTML(T);
  const vm = $('[data-meta="validation"]');
  if (vm) vm.innerHTML = validationMetaHTML(T);
  const act = document.activeElement;
  for (const st of ['c1', 'c2']) {
    const sec = $('[data-sec="' + st + '.contract"]');
    if (sec && !(act && sec.contains(act))) sec.outerHTML = contractSection(T, st);
    else if (sec) { const mt = $('[data-meta="' + st + '.contract"]'); if (mt) mt.innerHTML = contractMeta(T, st, analyzeStage(T, st)); }
  }
  refreshCellChips(T);
  renderSideSoft();
}

/* ---------- global / rail ---------- */
ACT['pick'] = el => {
  S.sel = el.dataset.id; S.railOpen = false; S.pvStage = null; S.delArm = null;
  const T = cur();
  S.stage = 'c1';
  if (!T.c1.system.some(c => S.open.has(c.id)) && T.c1.system[0]) S.open.add(T.c1.system[0].id);
  renderAll();
};
ACT['rail-f'] = el => { S.rail[el.dataset.k] = el.dataset.v; renderRail(); };
ACT['rail-toggle'] = () => { S.railOpen = !S.railOpen; syncChrome(); };
ACT['scrim'] = () => { S.railOpen = false; syncChrome(); };
ACT['theme'] = el => { S.theme = el.dataset.t; saveTheme(); syncChrome(); };
const newModalState = o => Object.assign({ type: 'new', mp: 'Wayfair', mpName: '', env: 'prod', suffix: '', calls: 2, scopes: [ALL_SCOPE], from: '', fromQ: '', name: '', rename: true }, o || {});
/* ---------- editor ---------- */
ACT['stage'] = el => { S.stage = el.dataset.s; S.pvStage = null; renderMain(); renderSide(); };
ACT['sec-toggle'] = el => { const k = el.dataset.key; S.closed.has(k) ? S.closed.delete(k) : S.closed.add(k); renderMain(); };
ACT['cell-toggle'] = el => { const id = el.dataset.id; S.open.has(id) ? S.open.delete(id) : S.open.add(id); renderMain(); };
ACT['json-toggle'] = el => { const k = el.dataset.key; S.jsonOpen.has(k) ? S.jsonOpen.delete(k) : S.jsonOpen.add(k); renderMain(); };
ACT['cell-goto'] = el => {
  const f = findCell(el.dataset.id);
  if (!f) return;
  if (f.T.calls === 2) S.stage = f.st;
  S.open.add(f.cell.id); S.closed.delete(f.st + '.' + f.pos);
  renderMain();
  flashEl($('[data-cell="' + f.cell.id + '"]'));
};

function moveCell(id, d) {
  const f = findCell(id);
  if (!f) return;
  const j = f.i + d;
  if (j < 0 || j >= f.list.length) return;
  [f.list[f.i], f.list[j]] = [f.list[j], f.list[f.i]];
  renderMain();
  renderSideSoft();
}
ACT['cell-up'] = el => moveCell(el.dataset.id, -1);
ACT['cell-down'] = el => moveCell(el.dataset.id, 1);
ACT['cell-dup'] = el => {
  const f = findCell(el.dataset.id);
  if (!f) return;
  const c = clone(f.cell);
  c.id = uid('c'); c.title = c.title ? c.title + ' (copy)' : ''; c.orig = c.text;
  f.list.splice(f.i + 1, 0, c);
  S.open.add(c.id);
  renderMain(); renderSideSoft();
};
ACT['cell-del'] = el => {
  const id = el.dataset.id;
  if (S.delArm !== id) {
    S.delArm = id;
    renderMain();
    setTimeout(() => { if (S.delArm === id) { S.delArm = null; renderMain(); } }, 3000);
    return;
  }
  const f = findCell(id);
  S.delArm = null;
  if (!f) return;
  f.list.splice(f.i, 1);
  S.open.delete(id);
  renderMain(); renderSideSoft();
  toast(tr('已删除这一格（还没推送，Airtable 不受影响）', 'Cell deleted (not pushed yet, so Airtable is not affected)'), true);
};
ACT['cell-add'] = el => {
  const T = cur();
  const [st, pos] = el.dataset.sp.split('.');
  const user = pos === 'user';
  const c = mkCell(user ? { title: '', headSep: '', gap: '', text: '' } : { title: 'NEW SECTION', text: '' });
  c.orig = c.text;
  T[st][pos].push(c);
  S.open.add(c.id); S.closed.delete(el.dataset.sp);
  renderMain(); renderSideSoft();
  const ta = $('textarea[data-id="' + c.id + '"]');
  if (ta) ta.focus();
};
ACT['cell-sync'] = el => {
  const f = findCell(el.dataset.id);
  if (!f) return;
  const peers = sharedPeers(f.T, f.st, f.pos, f.cell);
  const text = resolveVars(f.cell.text, f.T, f.st);
  peers.forEach(p => { const t = swapNames(text, f.T.base, p.U.base); p.cell.text = t; p.cell.orig = t; });
  f.cell.orig = f.cell.text;
  renderAll();
  toast(tr('已把这一格同步到 ' + peers.length + ' 个模板（它们现在都有未推送的改动）', 'Synced this cell to ' + peers.length + ' ' + plural(peers.length, 'prompt', 'prompts') + ' (they all have unpushed changes now)'));
};
ACT['scope-open'] = () => { const T = cur(); openModal({ type: 'scope', tid: T.id, sel: T.scopes.slice(), q: '' }); };
ACT['calls'] = el => {
  const T = cur();
  const n = +el.dataset.n;
  if (T.calls === n) return;
  T.calls = n;
  if (n === 2) ensureC2(T);
  S.stage = 'c1'; S.pvStage = null;
  renderAll();
  toast(n === 1 ? tr('单次调用：Call 1 的字段就是整个 prompt。Call 2 的内容保留着，但不会推送。', 'Single call: Call 1\'s fields are the whole prompt. Call 2\'s content is kept but not pushed.') : tr('两段式：Call 2 拿 Call 1 的结果（{content_plan}）来写文案。', 'Two calls: Call 2 takes Call 1\'s result ({content_plan}) and writes the copy.'));
};
ACT['wl-open'] = el => {
  const T = cur(), kind = el.dataset.kind;
  openModal({ type: 'wl', tid: T.id, kind, sel: whitelistOf(T, kind).slice(), q: '' });
};
// the three lists on the whitelist panel: Fact for AI, Attributes for AI, Required Any Of
const whitelistOf = (T, kind) => (kind === 'facts' ? T.c1.facts : kind === 'req' ? T.c1.reqAny : T.c1.attrs);
// taking Facts off the whitelist while the User Template still fills a {slot} from them: ask first
function askDropFacts(T, names, final) {
  const uses = factSlotUses(T, names);
  if (!uses.length) return false;
  openModal({ type: 'factdrop', tid: T.id, names, final, uses: uses.map(u => ({ fact: u.fact, slot: u.slot, cellId: u.cell.id, title: u.cell.title || '', shared: u.shared })) });
  return true;
}
ACT['factdrop-go'] = el => {
  const m = S.modal, T = byId(m.tid);
  const also = el.dataset.slots === '1';
  let cut = 0;
  if (also) for (const u of m.uses) {
    if (u.shared) continue;
    const cell = (T.c1.user || []).find(c => c.id === u.cellId);
    if (cell) { const t = dropSlotFromText(cell.text, u.slot); if (t !== cell.text) { cell.text = t; cut++; } }
  }
  T.c1.facts = m.final.slice();
  S.modal = null;
  renderAll();
  toast(also ? tr('已移除 ' + m.names.length + ' 个 Fact，并从模板里删掉了 ' + cut + ' 个占位符', 'Removed ' + m.names.length + ' ' + plural(m.names.length, 'Fact', 'Facts') + ' and took ' + cut + ' ' + plural(cut, 'slot', 'slots') + ' out of the template')
    : tr('已移除 ' + m.names.length + ' 个 Fact（模板里的占位符还在，记得处理）', 'Removed ' + m.names.length + ' ' + plural(m.names.length, 'Fact', 'Facts') + ' (the slots are still in the template: deal with them)'));
};
ACT['wl-remove'] = el => {
  const T = cur(), l = whitelistOf(T, el.dataset.kind);
  if (el.dataset.kind === 'facts' && askDropFacts(T, [el.dataset.name], l.filter(n => n !== el.dataset.name))) return;
  const i = l.indexOf(el.dataset.name);
  if (i >= 0) l.splice(i, 1);
  renderMain(); renderSideSoft();
};

/* ---------- copy a cell from another template ---------- */
ACT['copycell-open'] = el => {
  const T = cur();
  const [st, pos] = el.dataset.sp.split('.');
  const replaceId = el.dataset.id || null;
  const f = replaceId ? findCell(replaceId) : null;
  openModal({ type: 'copycell', tid: T.id, stage: st, pos, q: f ? f.cell.title : '', all: false, sel: [], rename: true, dup: 'both', replaceId });
};
function refreshCopy() {
  const m = S.modal;
  $('#copy-list').innerHTML = copyListHTML(m);
  $('#copy-foot').innerHTML = copyFootHTML(m);
  const n = copySelected(m).length;
  const b = $('#copy-go');
  b.disabled = !n;
  b.textContent = (m.replaceId ? tr('替换', 'Replace') : tr('复制', 'Copy')) + (n ? tr('（' + n + '）', ' (' + n + ')') : '');
}
ACT['copy-go'] = () => {
  const m = S.modal;
  const r = applyCopy(m);
  if (r.first) S.open.add(r.first.id);
  S.closed.delete(m.stage + '.' + m.pos);
  S.modal = null;
  renderAll();
  toast(r.added || r.replaced ? tr((r.added ? '已复制 ' + r.added + ' 格' : '') + (r.added && r.replaced ? '，' : '') + (r.replaced ? '替换了 ' + r.replaced + ' 格' : '') + '。变量已展开成文字；还没推送，Airtable 不受影响。', (r.added ? 'Copied ' + r.added + ' ' + plural(r.added, 'cell', 'cells') : '') + (r.added && r.replaced ? ', ' : '') + (r.replaced ? (r.added ? 'replaced ' : 'Replaced ') + r.replaced + ' ' + plural(r.replaced, 'cell', 'cells') : '') + '. Variables were turned into text; not pushed yet, so Airtable is not affected.') : tr('没有改动', 'No changes'));
};

/* ---------- fields & lengths ---------- */
ACT['link-open'] = el => {
  const T = cur();
  const stage = el.dataset.stage || ownerStage(T);
  openModal({ type: 'link', tid: T.id, stage, plan: planLink(T, stage, el.dataset.key || null) });
};
ACT['link-apply'] = () => {
  const m = S.modal, T = byId(m.tid);
  const r = applyPlan(T, m.stage, m.plan);
  S.modal = null;
  S.closed.delete(m.stage + '.contract');
  renderAll();
  toast(tr('已联动：' + r.numbers + ' 处数字、' + r.lists + ' 个清单变成了变量。现在在「字段与长度」里改一处就行。', 'Linked: ' + r.numbers + ' ' + plural(r.numbers, 'number', 'numbers') + ' and ' + r.lists + ' ' + plural(r.lists, 'list', 'lists') + ' became variables. Now change one place under “Fields and lengths”.'));
};
ACT['limit-unlink'] = el => {
  const T = cur();
  unlinkKeys(T, el.dataset.stage, [el.dataset.key]);
  renderAll();
  toast(tr('已取消联动：这一项变回了写死的数字', 'Unlinked: this one is back to hard-coded numbers'));
};
ACT['flatten-open'] = el => openModal({ type: 'flatten', tid: cur().id, stage: el.dataset.stage });
ACT['flatten-go'] = () => {
  const m = S.modal, T = byId(m.tid);
  flattenStage(T, m.stage);
  S.modal = null;
  renderAll();
  toast(tr('变量都展开成了文字', 'All variables were turned into text'));
};
ACT['field-scaffold'] = el => {
  const T = cur();
  const node = nodeAt(T, el.dataset.stage, el.dataset.path);
  if (!node) return;
  const c = scaffoldCellFor(T, el.dataset.stage, node);
  S.open.add(c.id); S.closed.delete(el.dataset.stage + '.system');
  renderMain(); renderSideSoft();
  flashEl($('[data-cell="' + c.id + '"]'));
  toast(tr('已新建一格「# ' + c.title + '」，里面的数字可以「联动」', 'Created the cell “# ' + c.title + '”; its numbers can be linked'));
};
CH['field-req'] = el => {
  const T = cur();
  try { setRequired(T, el.dataset.stage, el.dataset.path, el.checked); } catch (e) { toast(e.message); }
  renderMain(); renderSideSoft();
  if (S.modal && S.modal.type === 'fields') renderModal();
};

// the field manager, when a dialog is being opened from it (so the dialog can return there)
const mgrBack = () => (S.modal && S.modal.type === 'fields' ? S.modal : null);
ACT['field-rename'] = el => {
  const T = cur();
  const node = nodeAt(T, el.dataset.stage, el.dataset.path);
  if (!node) return;
  const pv = renamePreview(T, el.dataset.stage, node.path, node.name);
  openModal({ type: 'rename', back: mgrBack(), tid: T.id, stage: el.dataset.stage, path: node.path, name: node.name, sel: pv.mentions.filter(x => node.name.includes('_')).map(x => x.id) });
};
IN['rename-name'] = el => {
  const m = S.modal, T = byId(m.tid);
  m.name = el.value;
  const pv = renamePreview(T, m.stage, m.path, m.name.trim());
  const msg = $('#rn-msg');
  msg.className = 'fmsg ' + (pv.problem ? 'bad' : 'ok');
  msg.textContent = pv.problem || tr('会同步修改下面这些', 'These change too');
  $('#rn-go').disabled = !!pv.problem || m.name.trim() === pv.node.name;
};
CH['rename-ment'] = el => {
  const m = S.modal, id = el.dataset.id;
  m.sel = el.checked ? m.sel.concat(id) : m.sel.filter(x => x !== id);
  renderModal();
};
ACT['rename-go'] = () => {
  const m = S.modal, T = byId(m.tid);
  try {
    const r = renameNode(T, m.stage, m.path, m.name.trim(), m.sel);
    S.modal = m.back || null;
    renderAll();
    toast(tr('已改名为 ' + m.name.trim() + '：Schema、校验、变量、格子对应关系都跟着改了' + (r.mentions ? '，文字里 ' + r.mentions + ' 处提到的也改了' : ''), 'Renamed to ' + m.name.trim() + ': the Schema, Validation, variables and cell links all followed' + (r.mentions ? ', and ' + r.mentions + ' ' + plural(r.mentions, 'mention', 'mentions') + ' in the text too' : '')));
  } catch (e) { toast(e.message); }
};

/* ---------- the values of an enum ---------- */
CH['enum-add'] = el => {
  const T = cur(), st = el.dataset.stage, node = nodeAt(T, st, el.dataset.path), v = el.value.trim();
  if (!node || !v) return;
  const p = enumProblem(node, v);
  if (p) { toast(p); return; }
  try { enumAdd(T, st, node.path, v); } catch (e) { toast(e.message); return; }
  renderAll();
  toast(tr('已加上可选值 ' + v + '：Schema 和文字里的 ⟦enum:…⟧ 清单都跟着变', 'Added the allowed value ' + v + ': the Schema and the ⟦enum:…⟧ lists in the text followed'), true);
};
ACT['enum-del'] = el => {
  const T = cur(), st = el.dataset.stage, v = el.dataset.v, node = nodeAt(T, st, el.dataset.path);
  if (!node) return;
  const n = findMentions(T, v).length;
  try { enumRemove(T, st, node.path, v); } catch (e) { toast(e.message); return; }
  renderAll();
  toast(tr('已删掉可选值 ' + v + (n ? '；文字里还有 ' + n + ' 处直接写着它（普通文字不会自动改，要的话自己改）' : ''), 'Deleted the allowed value ' + v + (n ? '; ' + n + ' ' + plural(n, 'place', 'places') + ' in the text still write it directly (plain text is not changed automatically; change it yourself if you want)' : '')), true);
};
ACT['enum-rename'] = el => {
  const T = cur(), v = el.dataset.v;
  openModal({ type: 'enumren', back: mgrBack(), tid: T.id, stage: el.dataset.stage, path: el.dataset.path, old: v, name: v, sel: v.includes('_') ? findMentions(T, v).map(x => x.id) : [] });
};
IN['enumren-name'] = el => {
  const m = S.modal, T = byId(m.tid), node = nodeAt(T, m.stage, m.path);
  m.name = el.value;
  const p = node ? enumProblem(node, m.name, m.old) : tr('找不到这个字段', 'Field not found');
  const msg = $('#enr-msg');
  msg.className = 'fmsg ' + (p ? 'bad' : 'ok');
  msg.textContent = p || tr('会同步修改下面勾上的', 'The ticked ones below change too');
  $('#enr-go').disabled = !!p || m.name.trim() === m.old;
};
CH['enumren-ment'] = el => {
  const m = S.modal, id = el.dataset.id;
  m.sel = el.checked ? m.sel.concat(id) : m.sel.filter(x => x !== id);
  renderModal();
};
ACT['enumren-go'] = () => {
  const m = S.modal, T = byId(m.tid);
  try {
    const r = enumRename(T, m.stage, m.path, m.old, m.name.trim(), m.sel);
    S.modal = m.back || null;
    renderAll();
    toast(tr('已把可选值 ' + m.old + ' 改成 ' + m.name.trim() + (r.mentions ? '，文字里 ' + r.mentions + ' 处直接写的也改了' : ''), 'Changed the allowed value ' + m.old + ' to ' + m.name.trim() + (r.mentions ? ', and ' + r.mentions + ' ' + plural(r.mentions, 'place', 'places') + ' written directly in the text too' : '')), true);
  } catch (e) { toast(e.message); }
};

ACT['fields-open'] = () => {
  const T = cur();
  if (T) openModal({ type: 'fields', tid: T.id, stage: S.stage });
};
ACT['fm-stage'] = el => { S.modal.stage = el.dataset.s; renderModal(); };
ACT['field-del'] = el => openModal({ type: 'delfield', back: mgrBack(), tid: cur().id, stage: el.dataset.stage, path: el.dataset.path, deleteCells: false });
CH['df-cells'] = el => { S.modal.deleteCells = el.checked; };
ACT['df-go'] = () => {
  const m = S.modal, T = byId(m.tid);
  try { removeNode(T, m.stage, m.path, { deleteCells: m.deleteCells }); S.modal = m.back || null; renderAll(); toast(tr('已删除字段 ', 'Deleted the field ') + m.path); } catch (e) { toast(e.message); }
};

ACT['field-add'] = el => openModal(Object.assign(afState(cur(), el.dataset.stage), { back: mgrBack() }));
ACT['cell-newfield'] = el => {
  const f = findCell(el.dataset.id);
  if (!f) return;
  const bound = boundNode(f.cell, nodesOf(f.T, f.st));
  const container = bound && (bound.kind === 'object' || bound.kind === 'listobj') ? bound : null;
  openModal(afState(f.T, f.st, { cellId: f.cell.id, where: container ? 'child' : 'top', parent: container ? container.path : '' }));
};
function refreshAf() {
  const m = S.modal;
  const p = addFieldProblem(m);
  const msg = $('#af-msg');
  msg.className = 'fmsg ' + (p ? 'bad' : 'ok');
  msg.textContent = p || tr('这样一次加完：', 'Added all at once like this:');
  $('#af-go').disabled = !!p;
}
ACT['af-kind'] = el => { S.modal.kind = el.dataset.v; renderModal(); };
ACT['af-where'] = el => {
  const m = S.modal, T = byId(m.tid);
  const cell = cellIn(T, m.stage, 'system', m.cellId);
  const bound = cell && boundNode(cell, nodesOf(T, m.stage));
  m.where = el.dataset.v;
  m.parent = m.where === 'child' && bound ? bound.path : '';
  if (m.where === 'child' && m.kind === 'object') m.kind = 'text';
  renderModal();
};
IN['af-name'] = el => { S.modal.name = el.value; refreshAf(); };
IN['af-num'] = el => { S.modal[el.dataset.k] = el.value; refreshAf(); };
IN['af-children'] = el => { S.modal.children = el.value; refreshAf(); };
CH['af-flag'] = el => { S.modal[el.dataset.k] = el.checked; if (el.dataset.k === 'cross' || el.dataset.k === 'validation' || el.dataset.k === 'scaffold' || el.dataset.k === 'required') renderModal(); };
CH['af-crosscell'] = el => { S.modal.crossCell = el.value; };
ACT['af-go'] = () => {
  const m = S.modal, T = byId(m.tid);
  if (addFieldProblem(m)) return;
  const n = k => (String(m[k]).trim() === '' ? undefined : Number(m[k]));
  const rng = (a, b) => (n(a) == null && n(b) == null ? null : { min: n(a), max: n(b) });
  const cell = m.cellId ? cellIn(T, m.stage, 'system', m.cellId) : null;
  const bound = cell ? boundNode(cell, nodesOf(T, m.stage)) : null;
  const container = bound && (bound.kind === 'object' || bound.kind === 'listobj') ? bound : null;
  const child = m.where === 'child' && !!container;
  try {
    const r = addField(T, m.stage, {
      name: m.name.trim(), kind: m.kind, parent: child ? container.path : '', children: afChildren(m), required: m.required, validation: m.validation, scaffold: m.scaffold, cellId: child ? null : m.cellId,
      chars: m.kind === 'text' ? rng('cmin', 'cmax') : null, items: m.kind === 'list' ? rng('imin', 'imax') : null, itemChars: m.kind === 'list' ? rng('icmin', 'icmax') : null,
    });
    let cross = null, crossErr = '';
    if (m.stage === 'c1' && T.calls === 2 && m.cross) { try { cross = insertCrossRef(T, r.path, m.crossCell || null); } catch (e) { crossErr = e.message; } }
    S.modal = m.back || null;
    const open = r.wroteInto || r.cell || cell;
    if (open) S.open.add(open.id);
    S.closed.delete(m.stage + '.system');
    renderAll();
    if (open) flashEl($('[data-cell="' + open.id + '"]'));
    const bits = ['Output Schema'];
    if (r.validationAdded) bits.push('Validation Rules');
    bits.push(r.wroteInto ? tr('这一格', 'this cell') : r.cell ? tr('System Prompt 里新的一格', 'a new cell in the System Prompt') : r.listsUpdated ? tr('这一格的字段清单', 'the field list of this cell') : 'System Prompt');
    if (cross) bits.push(tr('Call 2 的「# ' + (cross.title || '无标题') + '」', 'Call 2\'s “# ' + (cross.title || 'untitled') + '”'));
    toast(tr('已添加字段 ' + r.path + '：' + bits.join('、') + '都跟上了' + (crossErr ? '（Call 2 没加上：' + crossErr + '）' : ''), 'Added the field ' + r.path + ': ' + bits.join(', ') + ' followed' + (crossErr ? ' (Call 2 was not updated: ' + crossErr + ')' : '')));
  } catch (e) { toast(e.message); }
};

/* ---------- new fields written in a prompt -> Output Schema ---------- */
CH['auto-field'] = el => { S.autoField = el.checked; refreshDerived(); toast(el.checked ? tr('已开启：清单里新写的字段名，离开这一格时自动补进 Output Schema', 'On: a new field name written in a list is added to the Output Schema when you leave the cell') : tr('已关闭：只提示，不自动补', 'Off: only a hint, nothing is added automatically')); };
CH['cell-commit'] = el => {
  const f = findCell(el.dataset.id);
  if (!f || f.pos !== 'system') return;
  const r = autoSync(f.T, f.st);
  if (!r) return;
  refreshDerived();
  toast(tr('已把 ' + r.names.join('、') + ' 补进' + (f.T.calls === 2 ? (f.st === 'c1' ? ' Call 1' : ' Call 2') : '') + ' 的 Output Schema', 'Added ' + r.names.join(', ') + ' to the' + (f.T.calls === 2 ? (f.st === 'c1' ? ' Call 1' : ' Call 2') : '') + ' Output Schema'), true);
};
ACT['undo'] = () => { histUndo(false); };   // the Undo button of a toast = Ctrl+Z
ACT['sync-fields'] = el => {
  const T = cur(), st = el.dataset.stage, cid = el.dataset.id || null;
  const fs = fieldSync(T, st);
  const pick = x => !cid || x.cell.id === cid;
  const r = applySync(T, st, { adds: fs.adds.filter(pick), fills: fs.fills.filter(pick) });
  renderMain(); renderSideSoft();
  toast([r.added ? tr('已把 ' + r.added + ' 个字段补进 Output Schema', 'Added ' + r.added + ' ' + plural(r.added, 'field', 'fields') + ' to the Output Schema') : '', r.filled ? tr('已把 ' + r.filled + ' 个字段补进格子里的清单', 'Added ' + r.filled + ' ' + plural(r.filled, 'field', 'fields') + ' to the list in the cell') : ''].filter(Boolean).join(tr('；', '. ')) || tr('没有需要同步的', 'Nothing to sync'));
};
ACT['prop-apply'] = el => {
  const T = cur(), st = el.dataset.stage;
  const p = proposeFields(T, st).find(x => x.cell.id === el.dataset.id);
  if (!p) return;
  try { applyProposal(T, st, p); } catch (e) { toast(e.message); return; }
  renderMain(); renderSideSoft();
  toast(tr('已新增字段 ' + p.name + '（含 ' + p.children.join('、') + '）：Output Schema 里有了，这一格对应它，清单改成了跟 Schema 联动的变量' + (st === 'c1' && T.calls === 2 ? '。Call 2 还没引用它，见「Call 1 的输出 → Call 2」' : ''), 'Added the field ' + p.name + ' (with ' + p.children.join(', ') + '): it is in the Output Schema now, this cell is linked to it, and its list became a variable linked to the Schema' + (st === 'c1' && T.calls === 2 ? '. Call 2 does not reference it yet; see “Call 1\'s output → Call 2”' : '')));
};

/* ---------- Call 1 output -> Call 2 System Prompt ---------- */
ACT['cross-link'] = el => {
  const T = cur();
  const n = linkCrossMentions(T, el.dataset.path || null);
  renderMain(); renderSideSoft();
  toast(n ? tr('已把 ' + n + ' 处字段名换成引用（⟦in:…⟧）：推送出去的文字不变，Call 1 改名 / 删除时 Call 2 会跟着变', 'Turned ' + n + ' ' + plural(n, 'field name', 'field names') + ' into references (⟦in:…⟧): the pushed text does not change, and Call 2 follows when Call 1 renames / deletes') : tr('没有可联动的', 'Nothing to link'));
};
ACT['cross-ref-open'] = el => {
  const T = cur();
  const path = el.dataset.path || null;
  const m = { type: 'crossref', tid: T.id, path, picks: {}, cells: {} };
  crossRows(T, m).forEach(r => { m.picks[r.node.path] = r.state === 'unused' || !!path; });
  openModal(m);
};
CH['xr-pick'] = el => { S.modal.picks[el.dataset.path] = el.checked; renderModal(); };
CH['xr-cell'] = el => { S.modal.cells[el.dataset.path] = el.value; };
ACT['xr-go'] = () => {
  const m = S.modal, T = byId(m.tid);
  const paths = Object.keys(m.picks).filter(p => m.picks[p]);
  let n = 0, last = null;
  for (const p of paths) { try { last = insertCrossRef(T, p, m.cells[p] || null); n++; } catch (e) { toast(e.message); } }
  S.modal = null;
  S.stage = 'c2';
  if (last) S.open.add(last.id);
  renderAll();
  if (last) flashEl($('[data-cell="' + last.id + '"]'));
  if (n) toast(tr('已在 Call 2 的 System Prompt 里引用了 ' + n + ' 个 Call 1 字段', 'Call 2\'s System Prompt now references ' + n + ' Call 1 ' + plural(n, 'field', 'fields')));
};
ACT['cross-newfield'] = el => openModal(afState(cur(), 'c1', { name: el.dataset.name, cross: false }));

/* ---------- right panel ---------- */
ACT['side-tab'] = el => { S.side = el.dataset.t; renderSide(); };
ACT['pv-stage'] = el => { S.pvStage = el.dataset.s; renderSide(); };
ACT['diff-vs'] = el => { S.diffVs = el.dataset.v; renderSide(); };
ACT['diff-pull'] = () => {
  const T = cur();
  const relinked = pullFromSnapshot(T) || 0;
  const auto = autoShareBlocks([T]);
  renderAll();
  toast(tr('已拉回 Airtable 的版本，格子已按它重新拆开' + shareNote(relinked, auto, true), 'Pulled in the Airtable version; the cells were split again from it' + shareNote(relinked, auto, false)));
};
ACT['diff-keep'] = () => {
  const T = cur();
  T.last = clone(S.at[T.id]);
  renderAll();
  toast(tr('已确认：下次推送会覆盖 Airtable 里的那处改动', 'Confirmed: the next push overwrites that change in Airtable'));
};
ACT['check-locate'] = el => {
  const it = runChecks(cur()).items[+el.dataset.n];
  if (it) locate(it.loc);
};
ACT['check-fix'] = el => {
  const T = cur();
  const it = runChecks(T).items[+el.dataset.n];
  const fx = it && (el.dataset.fix === '2' ? it.fix2 : it.fix);
  if (!fx) return;
  if (fx.act === 'slot-drop') {
    let cut = 0;
    for (const u of factSlotUses(T, [fx.fact])) {
      if (u.shared) continue;
      const t = dropSlotFromText(u.cell.text, u.slot);
      if (t !== u.cell.text) { u.cell.text = t; cut++; }
    }
    renderAll(); toast(tr('已从模板里删掉 ' + cut + ' 个占位符', 'Took ' + cut + ' ' + plural(cut, 'slot', 'slots') + ' out of the template'));
  } else if (fx.act === 'seed-limits') {
    const r = seedLimitsOf(T);
    renderAll();
    toast(r.added.length
      ? tr('已从共享块带上 ' + r.added.length + ' 个长度值：' + r.added.join('、'), 'Brought in ' + r.added.length + ' length ' + plural(r.added.length, 'value', 'values') + ' from the shared block: ' + r.added.join(', ')) + (r.none.length ? tr('；还有 ' + r.none.length + ' 个没有地方可取', '; ' + r.none.length + ' more have nowhere to come from') : '')
      : tr('没有可以带上的长度值（其它 prompt 里也没有）', 'No length values to bring in (no other prompt has them either)'), r.added.length > 0);
  } else if (fx.act === 'resolve-dbl') openModal({ type: 'dbl', tid: T.id, name: fx.name, text: '' });
  else if (fx.act === 'link-open') openModal({ type: 'link', tid: T.id, stage: fx.stage, plan: planLink(T, fx.stage, fx.key || null) });
  else if (fx.act === 'field-scaffold') {
    const node = nodeAt(T, fx.stage, fx.path);
    if (node) { const c = scaffoldCellFor(T, fx.stage, node); S.open.add(c.id); S.stage = T.calls === 2 ? fx.stage : 'c1'; renderAll(); flashEl($('[data-cell="' + c.id + '"]')); toast(tr('已新建一格「# ' + c.title + '」', 'Created the cell “# ' + c.title + '”')); }
  } else if (fx.act === 'wl-add') {
    const l = fx.kind === 'facts' ? T.c1.facts : T.c1.attrs;
    if (!l.includes(fx.name)) l.push(fx.name);
    renderAll(); toast(tr('已把 ' + fx.name + ' 加进白名单', 'Added ' + fx.name + ' to the whitelist'));
  } else if (fx.act === 'wl-drop') {
    const l = whitelistOf(T, fx.kind);
    fx.names.forEach(n => { const i = l.indexOf(n); if (i >= 0) l.splice(i, 1); });
    renderAll(); toast(fx.kind === 'req' ? tr('已从 Required Any Of 移除 ' + fx.names.length + ' 个', 'Removed ' + fx.names.length + ' from Required Any Of') : tr('已从白名单移除 ' + fx.names.length + ' 个', 'Removed ' + fx.names.length + ' from the whitelist'));
  } else if (fx.act === 'sync-fields') {
    const fs2 = fieldSync(T, fx.stage);
    const pick = x => x.cell.id === fx.cellId;
    applySync(T, fx.stage, { adds: fs2.adds.filter(pick), fills: fs2.fills.filter(pick) });
    renderAll(); toast(tr('已同步：Output Schema 和这一格的清单对上了', 'Synced: the Output Schema and this cell\'s list match'));
  } else if (fx.act === 'propose-apply') {
    const p = proposeFields(T, fx.stage).find(x => x.cell.id === fx.cellId);
    if (p) { applyProposal(T, fx.stage, p); renderAll(); toast(tr('已新增字段 ', 'Added the field ') + p.name); }
  } else if (fx.act === 'cross-ref-open') {
    ACT['cross-ref-open']({ dataset: {} });
  } else if (fx.act === 'cross-link-all') {
    ACT['cross-link']({ dataset: {} });
  } else if (fx.act === 'add-plan') {
    const c = T.c2.user[0];
    if (c) c.text = (c.text.trim() ? c.text.replace(/\s+$/, '') + '\n\n' : '') + '## CONTENT PLAN\n\n{content_plan}';
    else T.c2.user.push(mkCell({ title: '', headSep: '', gap: '', text: '## CONTENT PLAN\n\n{content_plan}' }));
    renderAll(); toast(tr('已在 Call 2 的 User Template 里补上 {content_plan}', 'Added {content_plan} to the Call 2 User Template'));
  } else if (fx.act === 'rm-plan') {
    T.c1.user.forEach(c => { c.text = c.text.replace(/\{content_plan\}/g, '(none)'); });
    renderAll(); toast(tr('已去掉 {content_plan}', 'Removed {content_plan}'));
  }
};

/* ---------- modals ---------- */
ACT['modal-bg'] = (el, e) => { if (e.target === el) closeModal(); };
ACT['modal-close'] = () => closeModal();

ACT['scope-apply'] = () => {
  const m = S.modal;
  if (m.ret) {
    const r = m.ret;
    r.scopes = m.sel.slice();
    S.modal = null;
    openModal(r);
    return;
  }
  const T = byId(m.tid);
  T.scopes = m.sel.slice();
  if (T.retired && T.scopes.length) T.retired = false;
  S.modal = null;
  renderAll();
  toast(T.scopes.length ? tr('Scope 已更新', 'Scope updated') : tr('Scope 为空：这个 prompt 不适用于任何类目', 'The Scope is empty: this prompt applies to no category'));
};

ACT['wl-apply'] = () => {
  const m = S.modal, T = byId(m.tid);
  if (m.kind === 'facts') {
    const gone = T.c1.facts.filter(n => !m.sel.includes(n));
    if (gone.length && askDropFacts(T, gone, m.sel.slice())) return;
    T.c1.facts = m.sel.slice();
  } else if (m.kind === 'req') T.c1.reqAny = T.c1.facts.filter(n => m.sel.includes(n));   // in the order of the whitelist
  else T.c1.attrs = m.sel.slice();
  S.modal = null;
  renderAll();
};

ACT['fork-open'] = () => {
  const T = cur();
  openModal({ type: 'fork', tid: T.id, suffix: 'test' + mmdd(), keepShared: false });
};
ACT['fork-go'] = () => {
  const m = S.modal;
  if (forkProblem(m)) return;
  const N = forkTemplate(byId(m.tid), m.suffix.trim(), m.keepShared);
  S.tpls.push(N);
  S.sel = N.id; S.stage = 'c1'; S.modal = null;
  if (N.c1.system[0]) S.open.add(N.c1.system[0].id);
  renderAll();
  toast(tr('已创建测试模板「' + N.name + '」。改它，不会影响生产；做好后点「合回生产」。', 'Created the test prompt “' + N.name + '”. Editing it does not affect production; when it is good, click “Merge back to production”.'));
};

ACT['promote-open'] = () => {
  const T = cur(), base = byId(T.forkedFrom);
  if (!base) return;
  openModal({ type: 'promote', tid: T.id, base: base.id, items: buildPromote(T, base), phase: 'review' });
};
ACT['promote-apply'] = () => { applyPromote(S.modal); renderModal(); renderAll(); renderModal(); };
ACT['promote-goto'] = () => { S.sel = S.modal.base; S.stage = 'c1'; S.modal = null; S.side = 'diff'; S.diffVs = 'airtable'; renderAll(); };

ACT['dbl-replace'] = () => {
  const m = S.modal, T = byId(m.tid);
  const txt = m.text.trim();
  if (!txt) return;
  let n = 0;
  allCells(T).forEach(({ cell }) => {
    const re = new RegExp('\\{\\{\\s*' + escRe(m.name) + '\\s*\\}\\}', 'g');
    if (re.test(cell.text)) { cell.text = cell.text.replace(new RegExp('\\{\\{\\s*' + escRe(m.name) + '\\s*\\}\\}', 'g'), () => txt); n++; }
  });
  S.modal = null;
  renderAll();
  toast(tr('已替换 ' + n + ' 处', 'Replaced ' + n + ' ' + plural(n, 'place', 'places')));
};
ACT['dbl-off'] = () => {
  const m = S.modal, T = byId(m.tid);
  let n = 0;
  allCells(T).forEach(({ cell }) => { if (new RegExp('\\{\\{\\s*' + escRe(m.name) + '\\s*\\}\\}').test(cell.text)) { cell.enabled = false; n++; } });
  S.modal = null;
  renderAll();
  toast(tr('已停用 ' + n + ' 个含它的格子（不会出现在推送内容里）', 'Turned off ' + n + ' ' + plural(n, 'cell', 'cells') + ' that contain it (left out of the push)'));
};

ACT['new-open'] = () => openModal(newModalState());
ACT['new-env'] = el => { const m = S.modal; m.env = el.dataset.v; if (m.env === 'test' && !m.suffix) m.suffix = 'test' + mmdd(); renderModal(); };
ACT['new-calls'] = el => { const m = S.modal; m.calls = +el.dataset.n; renderModal(); };
ACT['new-scope'] = () => {
  const m = S.modal;
  openModal({ type: 'scope', tid: null, marketplace: newMarketplace(m), sel: m.scopes.slice(), q: '', ret: m });
};
ACT['new-go'] = () => {
  const m = S.modal;
  if (newProblem(m)) return;
  const base = newBase(m), mp = newMarketplace(m);
  const o = { name: m.name.trim() || newDefaultName(m), marketplace: mp, base, scopes: m.scopes, calls: m.calls, renameText: m.rename };
  let N;
  if (m.from) { N = copyTemplate(byId(m.from), o); if (m.calls === 2) ensureC2(N); }
  else { N = blankTemplate(o); }
  S.tpls.push(N);
  S.sel = N.id; S.stage = 'c1'; S.modal = null;
  if (N.c1.system[0]) S.open.add(N.c1.system[0].id);
  renderAll();
  toast(tr('已创建「' + N.name + '」' + (m.from ? '，内容复制自「' + byId(m.from).name + '」' : '') + '。推送之前，Airtable 里什么都没有。', 'Created “' + N.name + '”' + (m.from ? ', content copied from “' + byId(m.from).name + '”' : '') + '. Nothing is in Airtable until you push.'));
};

/* ---------- inputs ---------- */
IN['rail-q'] = el => { S.rail.q = el.value; $('.rail-list').innerHTML = railListHTML(); };
IN['name'] = el => { const T = cur(); T.name = el.value; renderSideSoft(); };
IN['cell-title'] = el => { const f = findCell(el.dataset.id); if (f) { f.cell.title = el.value; refreshDerived(); } };
// the "same cell exists in other marketplaces" banner should appear/disappear while typing
function syncSharedBanner(f) {
  const cellEl = $('[data-cell="' + f.cell.id + '"]');
  if (!cellEl) return;
  const peers = sharedPeers(f.T, f.st, f.pos, f.cell);
  const want = peers.length && f.cell.text !== f.cell.orig;
  const have = $('.shared-banner', cellEl);
  if (want && !have) {
    const wrap = document.createElement('div');
    wrap.className = 'shared-banner';
    wrap.innerHTML = `${ic('link')}<div>${tr('这一格和其它 ' + peers.length + ' 个 marketplace 的模板原本一字不差：', 'This cell was identical, word for word, in the prompts of ' + peers.length + ' other ' + plural(peers.length, 'marketplace', 'marketplaces') + ': ')}<b>${esc(peers.map(p => p.U.name).join(tr('、', ', ')))}</b>${tr('。你改的只影响当前模板，除非同步过去。', '. Your edit only affects this prompt unless you sync it over.')}</div>
      <button class="btn xs" data-act="cell-sync" data-id="${f.cell.id}">${tr('同步到这 ' + peers.length + ' 个模板', 'Sync to ' + (peers.length === 1 ? 'that prompt' : 'these ' + peers.length + ' prompts'))}</button>`;
    cellEl.appendChild(wrap);
  } else if (!want && have) have.remove();
}
IN['cell-text'] = el => {
  const f = findCell(el.dataset.id);
  if (!f) return;
  f.cell.text = el.value;
  const bd = el.previousElementSibling;
  if (bd) bd.innerHTML = hl(el.value, el.dataset.pos);
  autosize(el);
  syncSharedBanner(f);
  if (f.pos === 'user') renderSideSoft(); else refreshDerived();
};
IN['schema-text'] = el => {
  const T = cur();
  setSchemaRaw(T, el.dataset.stage, el.value);
  const bd = el.previousElementSibling;
  if (bd) bd.innerHTML = hlJson(el.value);
  autosize(el);
  refreshDerived();
};
IN['valid-text'] = el => {
  const T = cur();
  T.validation = el.value;
  const bd = el.previousElementSibling;
  if (bd) bd.innerHTML = hlJson(el.value);
  autosize(el);
  refreshDerived();
};
IN['limit-num'] = el => {
  const T = cur();
  const o = T.L && T.L[el.dataset.stage] && T.L[el.dataset.stage][el.dataset.key];
  if (!o) return;
  const v = el.value === '' ? undefined : Number(el.value);
  if (el.dataset.b === 'val') { o.min = v; o.max = v; } else o[el.dataset.b] = v;
  refreshDerived();
};
IN['fork-suffix'] = el => {
  const m = S.modal;
  m.suffix = el.value;
  const T = byId(m.tid), prob = forkProblem(m), mp = T.base + '-' + m.suffix.trim();
  const msg = $('#fork-msg');
  msg.className = 'fmsg ' + (prob ? 'bad' : 'ok');
  msg.textContent = prob || tr('将使用「' + mp + '」', 'Will use “' + mp + '”');
  $('#fork-mp').textContent = mp;
  $('#fork-go').disabled = !!prob;
};
IN['scope-q'] = el => { S.modal.q = el.value; $('#scope-list').innerHTML = scopeListHTML(S.modal); };
IN['wl-q'] = el => { S.modal.q = el.value; $('#wl-list').innerHTML = wlListHTML(S.modal); };
IN['copy-q'] = el => { S.modal.q = el.value; $('#copy-list').innerHTML = copyListHTML(S.modal); };
IN['push-confirm'] = el => { S.modal.confirm = el.value; $('#push-go').disabled = !canPush(S.modal); };
IN['dbl-text'] = el => { S.modal.text = el.value; $('#dbl-go').disabled = !el.value.trim(); };
function refreshNew() {
  const m = S.modal;
  const prob = newProblem(m);
  const from = m.from ? byId(m.from) : null;
  const msg = $('#new-msg');
  msg.className = 'fmsg ' + (prob ? 'bad' : 'ok');
  msg.textContent = prob || tr('Airtable 的 Marketplace 字段会写成「' + newMarketplace(m) + '」' + (from ? '，内容复制自「' + from.name + '」' : ''), 'The Airtable Marketplace field will be “' + newMarketplace(m) + '”' + (from ? ', content copied from “' + from.name + '”' : ''));
  $('#new-go').disabled = !!prob;
  const nm = $('input[data-in="new-name"]');
  if (nm) nm.placeholder = newDefaultName(m);
}
IN['new-name'] = el => { S.modal.name = el.value; refreshNew(); };
IN['new-mpname'] = el => { S.modal.mpName = el.value; refreshNew(); };
IN['new-suffix'] = el => { S.modal.suffix = el.value; refreshNew(); };
IN['new-from-q'] = el => { S.modal.fromQ = el.value; $('#new-cards').innerHTML = newCardsHTML(S.modal); };

/* ---------- changes ---------- */
CH['cell-enable'] = el => {
  const f = findCell(el.dataset.id);
  if (!f) return;
  f.cell.enabled = el.checked;
  renderMain(); renderSideSoft();
};
CH['ins-slot'] = el => {
  if (!el.value) return;
  const ta = $('textarea[data-id="' + el.dataset.id + '"]');
  if (ta) insertAtCursor(ta, '{' + el.value + '}');
  el.value = '';
};
CH['ins-var'] = el => {
  if (!el.value) return;
  const ta = $('textarea[data-id="' + el.dataset.id + '"]');
  if (ta) insertAtCursor(ta, '⟦' + el.value + '⟧');
  el.value = '';
};
CH['ins-var-json'] = el => {
  if (!el.value) return;
  const [kind, stage] = el.dataset.target.split(':');
  const ta = kind === 'schema' ? $('textarea[data-in="schema-text"][data-stage="' + stage + '"]') : $('textarea[data-in="valid-text"]');
  if (ta) insertAtCursor(ta, '⟦' + el.value + '⟧');
  el.value = '';
};
CH['cell-field'] = el => {
  const f = findCell(el.dataset.id);
  if (!f) return;
  f.cell.field = el.value;
  renderMain(); renderSideSoft();
};
CH['model'] = el => { const T = cur(); T[el.dataset.stage][el.dataset.f] = el.value; renderSideSoft(); };
CH['pv-bounds'] = el => { S.pvBounds = el.checked; renderSide(); };
CH['scope-pick'] = el => {
  const m = S.modal, v = el.dataset.v;
  const isAll = v === ALL_SCOPE;
  if (el.checked) {
    if (isAll) m.sel = [ALL_SCOPE];
    else { m.sel = m.sel.filter(s => s !== ALL_SCOPE); if (!m.sel.includes(v)) m.sel.push(v); }
  } else m.sel = m.sel.filter(s => s !== v);
  $('#scope-list').innerHTML = scopeListHTML(m);
  $('#scope-sum').innerHTML = scopeSumHTML(m);
};
CH['wl-pick'] = el => {
  const m = S.modal, v = el.dataset.v;
  if (el.checked) { if (!m.sel.includes(v)) m.sel.push(v); } else m.sel = m.sel.filter(s => s !== v);
  $('#wl-list').innerHTML = wlListHTML(m);
  $('#wl-n').textContent = m.sel.length;
};
CH['copy-scope'] = el => { S.modal.all = el.checked; refreshCopy(); };
CH['copy-pick'] = el => {
  const m = S.modal, k = el.dataset.key;
  if (m.replaceId) m.sel = [k];
  else m.sel = el.checked ? (m.sel.includes(k) ? m.sel : m.sel.concat(k)) : m.sel.filter(x => x !== k);
  refreshCopy();
};
CH['copy-all'] = el => {
  const m = S.modal;
  const g = copyGroups(m).find(x => x.U.id === el.dataset.tid);
  if (!g) return;
  const keys = g.items.map(x => x.key);
  m.sel = el.checked ? Array.from(new Set(m.sel.concat(keys))) : m.sel.filter(x => !keys.includes(x));
  refreshCopy();
};
CH['copy-rename'] = el => { S.modal.rename = el.checked; };
CH['copy-dup'] = el => { S.modal.dup = el.value; refreshCopy(); };
CH['promote-pick'] = el => { const m = S.modal; m.items[+el.dataset.i].on = el.checked; renderModal(); };
CH['push-publish'] = el => { const m = S.modal; m.publish = el.checked; renderModal(); };
CH['push-ack'] = el => { S.modal.ack = el.checked; $('#push-go').disabled = !canPush(S.modal); };
CH['link-group'] = el => { const m = S.modal; m.plan.groups[+el.dataset.i].on = el.checked; renderModal(); };
CH['link-list'] = el => { const m = S.modal; m.plan.lists[+el.dataset.i].on = el.checked; renderModal(); };
CH['link-pick'] = el => { const m = S.modal; m.plan.groups[+el.dataset.i].choices[el.dataset.b] = el.value; renderModal(); };
CH['new-mp'] = el => {
  const m = S.modal;
  m.mp = el.value;
  if (m.mp === '__new__') { m.env = 'test'; if (!m.suffix) m.suffix = 'test' + mmdd(); }
  renderModal();
};
CH['new-from'] = el => {
  const m = S.modal;
  m.from = el.value;
  if (m.from) {
    const b = byId(m.from);
    m.calls = b.calls;
    if (PROD.includes(b.base)) m.mp = b.base;
    if (m.mp === b.base && isProd(b.marketplace) && m.env === 'prod') { m.env = 'test'; if (!m.suffix) m.suffix = 'test' + mmdd(); }
  }
  renderModal();
};
CH['new-rename'] = el => { S.modal.rename = el.checked; };
CH['fork-keep'] = el => { S.modal.keepShared = el.checked; renderModal(); };

/* ---------- drag & drop to reorder cells ---------- */
document.addEventListener('dragstart', e => {
  const g = e.target.closest && e.target.closest('[data-drag]');
  if (!g) return;
  if (S.readOnly) { e.preventDefault(); return; }
  const cell = g.closest('.cell');
  S.drag = { id: g.dataset.drag, sp: cell.dataset.sp };
  e.dataTransfer.effectAllowed = 'move';
  try { e.dataTransfer.setData('text/plain', g.dataset.drag); } catch (err) { /* ignore */ }
  setTimeout(() => cell.classList.add('dragging'), 0);
});
document.addEventListener('dragover', e => {
  if (!S.drag) return;
  const cell = e.target.closest && e.target.closest('.cell');
  if (!cell || cell.dataset.sp !== S.drag.sp || cell.dataset.cell === S.drag.id) return;
  e.preventDefault();
  const r = cell.getBoundingClientRect();
  const before = e.clientY < r.top + Math.min(r.height / 2, 40);
  $$('.cell.drop-before, .cell.drop-after').forEach(c => c.classList.remove('drop-before', 'drop-after'));
  cell.classList.add(before ? 'drop-before' : 'drop-after');
});
document.addEventListener('drop', e => {
  if (!S.drag) return;
  const cell = e.target.closest && e.target.closest('.cell');
  if (!cell || cell.dataset.sp !== S.drag.sp) return;
  e.preventDefault();
  const f = findCell(S.drag.id);
  const tgt = findCell(cell.dataset.cell);
  if (!f || !tgt || f.cell === tgt.cell) return;
  const before = cell.classList.contains('drop-before');
  histRun(() => {
    f.list.splice(f.i, 1);
    let j = f.list.indexOf(tgt.cell);
    if (!before) j++;
    f.list.splice(j, 0, f.cell);
    S.drag = null;
    renderMain(); renderSideSoft();
  });
});
document.addEventListener('dragend', () => {
  S.drag = null;
  $$('.cell.dragging, .cell.drop-before, .cell.drop-after').forEach(c => c.classList.remove('dragging', 'drop-before', 'drop-after'));
});

/* click a segment in the preview -> jump to that cell */
document.addEventListener('click', e => {
  const seg = e.target.closest && e.target.closest('.pseg[data-seg]');
  if (!seg) return;
  const f = findCell(seg.dataset.seg);
  if (!f) return;
  if (T_stageDiffers(f)) S.stage = f.st;
  S.open.add(f.cell.id);
  S.closed.delete(f.st + '.' + f.pos);
  renderMain();
  flashEl($('[data-cell="' + f.cell.id + '"]'));
});
const T_stageDiffers = f => f.T.calls === 2 && f.st !== S.stage;

/* ---------- shared blocks (global links) ---------- */
function gotoCell(tid, cid) {
  const T = byId(tid);
  if (!T) return;
  let st = 'c1', pos = 'system';
  eachCell(T, (c, s, p) => { if (c.id === cid) { st = s; pos = p; } });
  S.modal = null; S.sel = tid; S.stage = T.calls === 2 ? st : 'c1'; S.pvStage = null;
  S.open.add(cid); S.closed.delete(st + '.' + pos);
  renderAll();
  flashEl($('[data-cell="' + cid + '"]') || $('[data-sec="' + st + '.' + pos + '"]'));
}
ACT['lib-open'] = el => openModal(libState(el.dataset.bid ? { sel: el.dataset.bid } : {}));
ACT['lib-tab'] = el => { S.modal.tab = el.dataset.t; renderModal(); };
ACT['lib-sel'] = el => { const m = S.modal; m.sel = el.dataset.bid; m.pvTid = null; m.armDel = false; m.armPush = false; m.applyPick = {}; renderModal(); };
CH['lib-apick'] = el => { const m = S.modal; (m.applyPick = m.applyPick || {})[m.sel + ':' + el.dataset.tid] = el.checked; $('#lib-aux').innerHTML = libAuxHTML(m); };
ACT['lib-apply'] = () => {
  const m = S.modal, b = blockById(m.sel);
  if (!b) return;
  const pick = m.applyPick || {};
  const list = applyCandidates(b).filter(c => c.state !== 'other' && (pick[b.id + ':' + c.U.id] !== undefined ? pick[b.id + ':' + c.U.id] : c.state === 'same' || c.state === 'none'));
  const n = applyBlockTo(b, list);
  m.applyPick = {};
  renderAll();
  toast(tr('已把 ' + b.name + ' 应用到 ' + n + ' 个 prompt（它们现在有「未推送的改动」才会出现在待推送里）', 'Applied ' + b.name + ' to ' + n + ' ' + plural(n, 'prompt', 'prompts') + ' (they now have unpushed changes)'), true);
};
ACT['grp-apply'] = el => {
  const g = groupById(el.dataset.gid);
  if (!g) return;
  const r = applyGroupBlocks(g);
  renderAll();
  toast(r.applied ? tr('已把共享块应用到成员：改了 ' + r.applied + ' 处' + (r.skipped ? '；有 ' + r.skipped + ' 处文字不一样或已是别的共享块，没有动（在共享库里选中共享块再决定）' : ''), 'Applied the shared blocks to the members: changed ' + r.applied + ' ' + plural(r.applied, 'place', 'places') + (r.skipped ? '; left ' + r.skipped + ' alone because the text differs or it is already another shared block (pick the block in the shared library to decide)' : '')) : r.skipped ? tr('没有动：成员里有 ' + r.skipped + ' 处文字不一样或已是别的共享块，在共享库里选中共享块再决定', 'Nothing changed: ' + r.skipped + ' ' + plural(r.skipped, 'place', 'places') + ' in the members ' + plural(r.skipped, 'has', 'have') + ' different text or ' + plural(r.skipped, 'is', 'are') + ' already another shared block; pick the block in the shared library to decide') : tr('成员都已经用上了', 'Every member already uses them'), r.applied > 0);
};
ACT['lib-goto'] = el => gotoCell(el.dataset.tid, el.dataset.cell);
CH['lib-pv'] = el => { S.modal.pvTid = el.value; $('#lib-aux').innerHTML = libAuxHTML(S.modal); };
IN['lib-text'] = el => {
  const b = blockById(S.modal.sel);
  if (!b) return;
  b.text = el.value;
  const bd = el.previousElementSibling;
  if (bd) bd.innerHTML = hlBlock(el.value, b.pos);
  autosize(el);
  $('#lib-aux').innerHTML = libAuxHTML(S.modal);
  $('#lib-list').innerHTML = libListHTML(S.modal);
  refreshDerived();
};
CH['lib-name'] = el => {
  const b = blockById(S.modal.sel);
  const nn = el.value.trim();
  if (!b || nn === b.name) return;
  if (!validBlockName(nn)) { toast(tr('名字格式：@call1·system_prompt·格子名·范围', 'Name format: @call1·system_prompt·cell_name·scope')); el.value = b.name; return; }
  if (blockByName(nn)) { toast(tr('已经有同名的共享块', 'A shared block with that name already exists')); el.value = b.name; return; }
  renameBlock(b, nn);
  renderAll();
  toast(tr('已改名，所有引用它的格子一起更新了', 'Renamed; every cell that references it was updated'));
};
ACT['lib-delete'] = () => {
  const m = S.modal, b = blockById(m.sel);
  if (!b) return;
  if (!m.armDel) { m.armDel = true; renderModal(); setTimeout(() => { if (S.modal === m && m.armDel) { m.armDel = false; renderModal(); } }, 3500); return; }
  deleteBlock(b);
  m.armDel = false; m.sel = (S.blocks[0] || {}).id || null;
  renderAll();
  toast(tr('已删除共享块：每个 prompt 里的引用都展开成了文字，内容不变', 'Deleted the shared block: the reference in every prompt was turned into text, nothing is lost'));
};

// groups
IN['grp-name'] = el => { S.modal.gname = el.value; const b = $('#grp-new-go'); if (b) b.disabled = !el.value.trim(); };
IN['grp-slug'] = el => { S.modal.gslug = el.value; };
ACT['grp-new'] = () => {
  const m = S.modal, name = m.gname.trim();
  const slug = m.gslug.trim() || groupSlugOf(name);
  if (!name) return;
  if (!/^[a-z0-9_]+$/.test(slug)) { toast(tr('代号只能用小写字母、数字、下划线', 'A code can only use lowercase letters, digits and underscores')); return; }
  if (S.groups.some(g => g.slug === slug)) { toast(tr('已经有代号「' + slug + '」的分组', 'A group with the code “' + slug + '” already exists')); return; }
  S.groups.push({ id: docId('g'), name, slug, members: [] });
  m.gname = ''; m.gslug = '';
  renderAll();
  toast(tr('已新建分组「' + name + '」，在下面给它加 prompt', 'Created the group “' + name + '”; add prompts to it below'));
};
CH['grp-add'] = el => {
  const g = groupById(el.dataset.gid);
  if (!g || !el.value) return;
  g.members.push(el.value);
  renderAll();
  const nb = S.blocks.filter(b => b.kind === 'group' && b.key === g.id).length;
  if (nb) toast(tr('已加入分组。分组有 ' + nb + ' 个共享块，点「把共享块应用到全部成员」就会放进去', 'Added to the group. The group has ' + nb + ' shared ' + plural(nb, 'block', 'blocks') + '; click “Apply the shared blocks to all members” to put ' + (nb === 1 ? 'it' : 'them') + ' in'));
};
ACT['grp-rm'] = el => {
  const g = groupById(el.dataset.gid), t = byId(el.dataset.tid);
  if (!g || !t) return;
  let n = 0;
  for (const b of S.blocks.filter(x => x.kind === 'group' && x.key === g.id)) eachCell(t, c => {
    if (c.text.includes('⟦' + b.name + '⟧')) { c.text = c.text.split('⟦' + b.name + '⟧').join(b.text); c.orig = c.text; n++; }
  });
  g.members = g.members.filter(id => id !== t.id);
  renderAll();
  toast(tr('已把「' + t.name + '」移出分组' + (n ? '；它里面 ' + n + ' 处共享块引用展开成了本地文字' : ''), 'Removed “' + t.name + '” from the group' + (n ? '; ' + n + ' shared-block ' + plural(n, 'reference', 'references') + ' in it ' + plural(n, 'was', 'were') + ' turned into local text' : '')));
};
ACT['grp-del'] = el => { S.groups = S.groups.filter(g => g.id !== el.dataset.gid); renderAll(); };
ACT['sugg-share'] = el => {
  const s = shareSuggestions()[+el.dataset.i];
  if (!s) return;
  const first = s.users[0];
  openModal(shareState(first.T, s.stage, s.pos, first.cell, { kind: s.kind }));
};

// sharing a cell
ACT['cell-share'] = el => {
  const f = findCell(el.dataset.id);
  if (f) openModal(shareState(f.T, f.st, f.pos, f.cell));
};
function refreshShare() {
  const m = S.modal;
  const p = shareProblem(m);
  const n = Object.values(m.pick).filter(Boolean).length + 1;
  const msg = $('#share-msg');
  msg.className = 'fmsg ' + (p ? 'bad' : 'ok');
  msg.textContent = p || tr('将创建 1 个共享块，' + n + ' 个 prompt 引用它', 'Will create 1 shared block, referenced by ' + n + ' ' + plural(n, 'prompt', 'prompts'));
  $('#share-go').disabled = !!p;
  const ni = $('input[data-in="share-name"]');
  if (ni && !m.nameEdited) ni.value = m.name;
  $('#share-membs').innerHTML = shareMembersHTML(m);
}
ACT['share-kind'] = el => { const m = S.modal; m.kind = el.dataset.v; m.nameEdited = false; shareDefaults(m); renderModal(); };
CH['share-group'] = el => { const m = S.modal; m.groupId = el.value; m.nameEdited = false; m.pick = {}; shareDefaults(m); renderModal(); };
IN['share-gname'] = el => { const m = S.modal; m.groupName = el.value; shareDefaults(m); refreshShare(); };
IN['share-gslug'] = el => { const m = S.modal; m.groupSlug = el.value.toLowerCase(); shareDefaults(m); refreshShare(); };
IN['share-name'] = el => { const m = S.modal; m.name = el.value; m.nameEdited = true; refreshShare(); };
CH['share-pick'] = el => { const m = S.modal; m.pick[el.dataset.tid] = el.checked; refreshShare(); };
ACT['share-go'] = () => {
  const m = S.modal;
  if (shareProblem(m)) return;
  const r = applyShareFromModal(m);
  S.modal = null;
  S.open.add(m.cellId);
  renderAll();
  flashEl($('[data-cell="' + m.cellId + '"]'));
  toast(tr('已创建共享块 ' + r.b.name + '：' + r.n + ' 个 prompt 引用它。以后在任何一处改，它们一起变。', 'Created the shared block ' + r.b.name + ': ' + r.n + ' ' + plural(r.n, 'prompt', 'prompts') + ' reference it. Change it anywhere from now on and they all change.'));
};

// using / leaving a block from a cell
ACT['cell-detach'] = el => {
  const f = findCell(el.dataset.id);
  if (!f) return;
  detachCell(f.cell);
  renderAll();
  toast(tr('已断开：这一格现在是本地文字，改它不再影响别的 prompt', 'Detached: this cell is local text now; editing it no longer affects other prompts'));
};
CH['schema-use-block'] = el => {
  const T = cur(), st = el.dataset.stage, b = blockByName(el.value);
  if (!T || !b || b.pos !== 'schema' || b.stage !== st || !blockApplies(b, T)) return;
  T[st].schema = '⟦' + b.name + '⟧';
  const got = seedBlockLimits(T, b);
  renderAll();
  toast(tr('这份 Output Schema 现在用共享块 ' + b.name + '（原来的内容没有了，可以 Ctrl+Z 撤销）' + (got.length ? '；另带上了 ' + got.length + ' 个长度值' : ''), 'This Output Schema now uses the shared block ' + b.name + ' (its old content is gone; Ctrl+Z undoes it)' + (got.length ? '; ' + got.length + ' length ' + plural(got.length, 'value', 'values') + ' brought along' : '')));
};
ACT['cell-expand'] = el => {
  const f = findCell(el.dataset.id), b = blockByName(el.dataset.name);
  if (!f || !b) return;
  f.cell.text = f.cell.text.split('⟦' + b.name + '⟧').join(b.text);
  f.cell.orig = f.cell.text;
  renderAll();
  toast(tr('已把这一处引用展开成本地文字', 'Turned this reference into local text'));
};
CH['ins-block'] = el => {
  if (!el.value) return;
  const ta = $('textarea[data-id="' + el.dataset.id + '"]');
  if (ta) insertAtCursor(ta, '⟦' + el.value + '⟧');
  el.value = '';
  const T = cur();
  if (T) seedLimitsOf(T);   // the block's length values come with it
  renderMain();
};
IN['block-text'] = el => {
  const b = blockById(el.dataset.bid);
  if (!b) return;
  b.text = el.value;
  const bd = el.previousElementSibling;
  if (bd) bd.innerHTML = hl(el.value, el.dataset.pos);
  autosize(el);
  const f = findCell(el.dataset.id);
  const bn = f && $('[data-cell="' + f.cell.id + '"] .blk-banner');
  if (bn) bn.outerHTML = blockBannerHTML(f.T, f.cell, b);
  refreshDerived();
};
