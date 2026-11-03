/* ============================================================
   Talking to the server: load, save, refresh, push, publish, retire, delete.
   (boot.js supplies API.transport; nothing else in the page touches the network.)

   Supabase (via the Edge Function prompt-assistant) holds the tool's SOURCE; Airtable holds the
   expanded text. "Push" writes Airtable; "Publish" ticks Publish and runs sync-prompts.
   ============================================================ */

class ApiError extends Error {
  constructor(status, body) {
    super((body && body.error) || tr('请求失败（HTTP ' + status + '）', 'Request failed (HTTP ' + status + ')'));
    this.status = status;
    this.code = (body && body.code) || null;
    this.body = body || {};
  }
}
const API = {
  transport: null,    // async (body) => json, throws ApiError for a non-2xx answer; set by boot.js
  call(action, payload) {
    if (!API.transport) return Promise.reject(new Error(tr('还没有连上服务器', 'Not connected to the server yet')));
    return API.transport(Object.assign({ action }, payload || {}));
  },
};

// hooks boot.js fills in: onReady runs every time the page has (re)loaded and is showing a prompt
const APP = { onReady: null };

const stepList = list => list.map(s => Object.assign({ st: 'todo' }, s));
const hhmm = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

/* ---------- starting up ---------- */
// the prompt to show when nothing is selected: production first, lowest Prompt Code first (S.tpls is in storage order)
const pickFirst = () => S.tpls.slice().sort((a, b) => (isProd(b.marketplace) - isProd(a.marketplace)) || ((a.code || 999) - (b.code || 999)))[0];

function startApp(boot) {
  const r = loadWorkspace(boot);
  S.status = 'ready'; S.fatal = '';
  S.readOnly = !!(S.me && S.me.role !== 'admin');   // editors look, admins edit (85-readonly.js)
  S.atStamp = hhmm();
  const who = $('#who');
  if (who && S.me) who.textContent = S.me.displayName || S.me.email || '';
  const first = pickFirst();
  S.sel = first ? first.id : null;
  S.stage = 'c1'; S.open = new Set(); S.closed = new Set(); S.jsonOpen = new Set(['c2.schema', 'validation']);
  if (first && first.c1.system[0]) S.open.add(first.c1.system[0].id);
  renderAll();
  if (r.imported.length && !S.readOnly) toast(tr('已从 Airtable 导入 ' + r.imported.length + ' 个 prompt，正在存进 Supabase…', 'Imported ' + r.imported.length + ' ' + plural(r.imported.length, 'prompt', 'prompts') + ' from Airtable; saving to Supabase…'));
  startPolling();
  if (S.readOnly) roWatch();
  if (APP.onReady) { try { APP.onReady(); } catch (e) { console.warn('onReady', e); } }
  return r;
}
async function loadAll() {
  // a reload replaces what is on screen with what Supabase holds: save first, and do not go on if that fails
  if (S.status === 'ready' && S.sb) {
    await sbFlush();
    if (sbPending(sbScan()).length) { toast(tr('还有没保存的改动，先不重新载入：', 'There are unsaved changes, so it was not reloaded: ') + (S.sb.err || '')); return; }
  }
  S.status = 'loading'; renderAll();
  try {
    startApp(await API.call('load'));
  } catch (e) {
    // the server's own answer to anyone who is not an admin (boot.js usually spots that before asking)
    S.status = e.code === 'NOT_ALLOWED' ? 'denied' : 'error';
    S.fatal = e.message + (e.code === 'NOT_SIGNED_IN' ? tr(' 刷新页面重新登录。', ' Refresh the page and sign in again.') : '');
    renderAll();
  }
}
ACT['reload-all'] = () => loadAll();

/* ---------- reading Airtable again ---------- */
async function refreshAirtable(opts) {
  try {
    const res = await API.call('airtable');
    const r = applyAirtable({ airtable: res.airtable, marketplaces: DATA.prodMarketplaces });
    S.atStamp = hhmm();
    renderAll();
    if (opts && opts.quiet) return r;
    toast(tr('已重新读取 Airtable' + (r.imported.length ? '；新加了 ' + r.imported.length + ' 个 prompt：' + r.imported.map(t => t.name).join('、') : '') + (r.vanished ? '；有 ' + r.vanished + ' 个 prompt 在 Airtable 里已经没有这一行' : ''), 'Read Airtable again' + (r.imported.length ? '; ' + r.imported.length + ' new ' + plural(r.imported.length, 'prompt', 'prompts') + ': ' + r.imported.map(t => t.name).join(', ') : '') + (r.vanished ? '; ' + r.vanished + ' ' + plural(r.vanished, 'prompt is', 'prompts are') + ' no longer in Airtable' : '')));
    return r;
  } catch (e) { toast(tr('刷新 Airtable 失败：', 'Refreshing Airtable failed: ') + e.message); return null; }
}
ACT['refresh-at'] = () => refreshAirtable();

/* ---------- pull everything that differs from Airtable ---------- */
// Prompts whose text on this page is not what Airtable holds now. `theirs`: fields changed in Airtable since this page last
// synced; `mine`: fields changed here and not pushed. Pulling a prompt with `mine` fields drops those edits.
function airtableDiffs() {
  const out = [];
  for (const T of S.tpls) {
    const snap = S.at[T.id];
    if (!T.airtableId || T.orphan || !snap) continue;
    const mineNow = toAirtable(T);
    const keys = changedKeys(mineNow, snap);
    if (!keys.length) continue;
    out.push({ T, keys, theirs: T.last ? changedKeys(snap, T.last) : [], mine: T.last ? changedKeys(mineNow, T.last) : keys });
  }
  return out;
}
ACT['pullat-open'] = async () => {
  const m = { type: 'pullat', phase: 'checking', items: [], sel: new Set(), error: null, imported: 0, vanished: 0 };
  openModal(m);
  try {
    const r = await refreshAirtable({ quiet: true });
    if (!r) throw new Error(tr('读取 Airtable 失败', 'Reading Airtable failed'));
    if (S.modal !== m) return;
    m.imported = r.imported.length; m.vanished = r.vanished;
    m.items = airtableDiffs();
    m.sel = new Set(m.items.map(d => d.T.id));
    m.phase = 'review';
  } catch (e) { m.phase = 'error'; m.error = e; }
  renderModal();
};
CH['pullat-pick'] = el => {
  const m = S.modal;
  if (el.checked) m.sel.add(el.dataset.id); else m.sel.delete(el.dataset.id);
  renderModal();
};
CH['pullat-all'] = el => {
  const m = S.modal;
  m.sel = el.checked ? new Set(m.items.map(d => d.T.id)) : new Set();
  renderModal();
};
ACT['pullat-go'] = () => {
  const m = S.modal;
  if (!m || m.phase !== 'review') return;
  const todo = m.items.filter(d => m.sel.has(d.T.id));
  const relinked = todo.reduce((n, d) => n + (pullFromSnapshot(d.T) || 0), 0);
  const auto = autoShareBlocks(todo.map(d => d.T));       // cells the pulled prompts hold word for word with their marketplace's others
  S.modal = null;
  renderAll();
  toast(tr('已从 Airtable 拉回 ' + todo.length + ' 个 prompt' + shareNote(relinked, auto, true) + '（Ctrl+Z 可以撤销）', 'Pulled ' + todo.length + ' ' + plural(todo.length, 'prompt', 'prompts') + ' in from Airtable' + shareNote(relinked, auto, false) + ' (Ctrl+Z undoes it)'));
};

// what a pull did about shared blocks, for the toast: put back ones that existed, made new ones
function shareNote(relinked, auto, zh) {
  const parts = [];
  if (relinked) parts.push(zh ? '关联了 ' + relinked + ' 个已有的共享块' : 'linked ' + relinked + ' existing shared ' + plural(relinked, 'block', 'blocks'));
  if (auto.made) parts.push(zh ? '新建了 ' + auto.made + ' 个共享块（' + auto.linked + ' 处引用）' : 'made ' + auto.made + ' new shared ' + plural(auto.made, 'block', 'blocks') + ' (' + auto.linked + ' ' + plural(auto.linked, 'reference', 'references') + ')');
  return parts.length ? (zh ? '，并' + parts.join('、') : ' and ' + parts.join(', ')) : '';
}

// one row, fresh: used right before a push, so "someone edited it in Airtable" is noticed
async function refreshRecord(T) {
  if (!T.airtableId || T.orphan) return null;
  try {
    const res = await API.call('record', { recordId: T.airtableId });
    const row = rowFromRecord(res.record, DATA.lk);
    if (row) attachRow(T, row);
    return row;
  } catch (e) {
    if (e.code === 'RECORD_GONE') { T.orphan = true; S.at[T.id] = null; return null; }
    throw e;
  }
}

/* ---------- saving the source to Supabase ---------- */
let _sbTimer = null, _flushing = null, _sbErrAt = 0;
function renderSbChips() {
  const html = sbChipHTML(cur());
  $$('.sbchip').forEach(el => { el.outerHTML = html; });
}
// called after anything that may have changed a prompt, block or group
function sbTouch() {
  clearTimeout(_sbTimer);
  if (!S.sb || S.status !== 'ready') return;
  renderSbChips();
  if (S.readOnly) return;   // nothing here is ever saved
  if (!S.sb.auto || S.sb.saving) return;
  if (S.sb.err && Date.now() - _sbErrAt < 15000) return;            // do not hammer a server that just failed
  if (sbPending(sbScan()).length || sbRemovedKeys().length) _sbTimer = setTimeout(() => { sbFlush(); }, 1200);
}
// one save at a time; a call while one is running waits for that one (and the next sbTouch picks up anything newer)
function sbFlush() {
  if (S.readOnly) return Promise.resolve();
  if (!_flushing) _flushing = sbFlushNow().finally(() => { _flushing = null; });
  return _flushing;
}
async function sbFlushNow() {
  S.sb.saving = true;
  renderSbChips();
  let saved = 0, conflicts = 0;
  const dups = [];
  try {
    for (const key of sbRemovedKeys()) {          // shared blocks / groups deleted on this page
      const i = key.indexOf(':');
      const r = await API.call('delete_doc', { kind: key.slice(0, i), key: key.slice(i + 1), baseRev: S.sb.base[key].rev });
      if (r.deleted || r.reason === 'missing' || r.reason === 'rev') sbForget(key);   // 'rev': somebody saved it since; it comes back with the next refresh
    }
    const sent = sbPayload(sbScan());
    for (let i = 0; i < sent.length; i += 20) {
      const chunk = sent.slice(i, i + 20);
      const res = await API.call('save', { docs: chunk.map(d => ({ kind: d.kind, key: d.key, baseRev: d.baseRev, body: d.body })) });
      const r = sbApplySave(res, chunk);
      saved += r.saved; conflicts += r.conflicts; dups.push(...r.dups);
    }
    S.sb.err = '';
    if (saved) S.sb.last = { at: stamp(new Date()), n: saved };
  } catch (e) {
    S.sb.err = e.message; _sbErrAt = Date.now();
  } finally {
    S.sb.saving = false;
  }
  if (dups.length) await dropDuplicates(dups);
  if (conflicts) toast(tr('有 ' + conflicts + ' 个文档和别人的改动冲突，没有保存：点顶部的「源有冲突」处理', conflicts + ' ' + plural(conflicts, 'document conflicts', 'documents conflict') + ' with someone else\'s changes and ' + plural(conflicts, 'was', 'were') + ' not saved: click “Source conflict” at the top to deal with it'));
  if (S.modal && S.modal.type === 'store') renderModal();
  sbTouch();
}
// two browsers imported the same Airtable row at once: keep the document that won, drop mine
async function dropDuplicates(keys) {
  for (const key of keys) { const T = byId(key.slice('prompt:'.length)); if (T) removeTemplateLocally(T); }
  try { await refreshDocs({ quiet: true }); } catch (e) { /* the next refresh will do it */ }
  renderAll();
  toast(tr('这一行刚被别人导入过了：已改用他们保存的那份', 'Someone has just imported this row: switched to the copy they saved'));
}

/* ---------- seeing other people's saves ---------- */
async function refreshDocs(opts) {
  const res = await API.call('docs');
  sbSetRemote(res.docs);
  const added = sbAdoptRemote();
  if (added.length) renderAll();
  sbTouch();
  if (!opts || !opts.quiet) toast(added.length ? tr('别人新建了 ' + added.length + ' 个文档，已经加进来', 'Others created ' + added.length + ' ' + plural(added.length, 'document', 'documents') + '; added here') : tr('已检查：', 'Checked: ') + (sbScan().some(d => d.state === 'behind' || d.state === 'conflict') ? tr('有别人保存的新版本', 'someone saved a newer version') : tr('没有别人的新改动', 'no new changes from others')));
}
let _polling = false;
function startPolling() {
  if (_polling) return;
  _polling = true;
  const tick = () => {
    if (document.visibilityState !== 'visible' || S.status !== 'ready' || S.sb.saving || (S.modal && S.modal.locked)) return;
    refreshDocs({ quiet: true }).catch(() => { /* try again next time */ });
  };
  setInterval(tick, 45000);
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('beforeunload', e => {
    if (S.status === 'ready' && S.sb && (S.sb.saving || sbPending(sbScan()).length)) { e.preventDefault(); e.returnValue = ''; }
  });
}

ACT['sb-open'] = () => openModal({ type: 'store' });
CH['sb-auto'] = el => { S.sb.auto = el.checked; sbTouch(); renderModal(); };
ACT['sb-save'] = async () => { S.sb.err = ''; await sbFlush(); toast(S.sb.err ? tr('保存失败：', 'Save failed: ') + S.sb.err : tr('已保存', 'Saved')); };
ACT['sb-refresh'] = async () => { try { await refreshDocs(); renderModal(); } catch (e) { toast(tr('检查失败：', 'Check failed: ') + e.message); } };
ACT['sb-pull'] = el => { sbPull(el.dataset.key); renderAll(); toast(tr('已拉取别人保存的版本', 'Pulled the version someone else saved')); };
ACT['sb-pull-all'] = () => { sbScan().filter(d => d.state === 'behind').forEach(d => sbPull(d.key)); renderAll(); toast(tr('已拉取别人保存的新版本', 'Pulled the newer versions others saved')); };
ACT['sb-over'] = async el => { sbOverwrite(el.dataset.key); renderAll(); await sbFlush(); toast(S.sb.err ? tr('保存失败：', 'Save failed: ') + S.sb.err : tr('已用我的版本覆盖 Supabase 上的那份', 'Overwrote the one in Supabase with my version')); };
ACT['sb-drop'] = el => { sbDropLocal(el.dataset.key); renderAll(); toast(tr('已丢弃我这边的这一份', 'Discarded my copy')); };

/* ---------- push / publish ---------- */
ACT['push-open'] = async () => {
  const T = cur();
  if (!T) return;
  const m = { type: 'push', tid: T.id, publish: !isProd(T.marketplace), confirm: '', ack: false, giBt: !isProd(T.marketplace) && S.caps.createOptions, phase: 'checking', steps: null, result: null, error: null };
  openModal(m);
  try { await refreshRecord(T); } catch (e) { m.phase = 'error'; m.error = e; m.steps = null; renderModal(); return; }
  if (S.modal !== m) return;
  m.phase = 'review';
  renderAll();
};
ACT['push-go'] = () => { if (S.modal && canPush(S.modal)) runPush(); };
ACT['push-retry'] = () => { const m = S.modal; if (!m) return; m.phase = 'review'; m.steps = null; m.error = null; renderModal(); };
ACT['push-pull'] = () => {
  const T = byId(S.modal.tid);
  pullFromSnapshot(T);
  S.modal = null;
  renderAll();
  toast(tr('已拉回 Airtable 的版本', 'Pulled in the Airtable version'));
};
CH['push-gibt'] = el => { S.modal.giBt = el.checked; renderModal(); };

// the server answered a push: this is what Airtable now holds
function applyPushResult(T, res) {
  const row = rowFromRecord(res.record, DATA.lk);
  if (row) { attachRow(T, row); T.last = clone(S.at[T.id]); }
  const key = { 'Generation Items': 'gi' };   // (the Prompt Manager's own Marketplace option is no longer tracked here)
  for (const o of res.optionsCreated || []) if (key[o.table] && S.opts[key[o.table]]) S.opts[key[o.table]].add(o.value);
}

async function runPush() {
  const m = S.modal;
  const T = byId(m.tid);
  if (!T) return;
  const p = pushState(T, m);
  m.phase = 'running'; m.locked = true; m.error = null;
  m.steps = stepList([
    { id: 'check', label: tr('校验模板', 'Validate the prompt'), note: p.r.warn ? tr(p.r.warn + ' 个警告，0 个错误', p.r.warn + ' ' + plural(p.r.warn, 'warning', 'warnings') + ', 0 errors') : tr('0 个错误', '0 errors') },
    { id: 'sb', label: tr('把源保存到 Supabase（prompt_assistant_docs）', 'Save the source to Supabase (prompt_assistant_docs)'), note: p.sbPend.length ? tr(p.sbPend.length + ' 项未保存 → 先存', p.sbPend.length + ' unsaved → saving first') : tr('已是最新，不用再存', 'already up to date, nothing to save') },
    { id: 'write', label: p.newRow ? tr('在 Prompt Manager 新建一行', 'Create a new row in the Prompt Manager') : tr('更新 Prompt Manager 的 #' + T.code + ' 行', 'Update row #' + T.code + ' of the Prompt Manager'), note: p.newRow ? '' : tr(p.keys.length + ' 个字段有改动（变量已展开成最终文字）', p.keys.length + ' ' + plural(p.keys.length, 'field', 'fields') + ' changed (variables expanded into the final text)') },
    ...(m.publish ? [{ id: 'pub', label: T.retired ? tr('勾选 Publish：sync-prompts 认出 REMOVE，调用 prompt_retire_pair', 'Tick Publish: sync-prompts recognises REMOVE and calls prompt_retire_pair') : tr('勾选 Publish，调用 sync-prompts', 'Tick Publish and call sync-prompts'), note: T.retired ? tr('没有新版本，线上版本变 RETIRED', 'no new version; the live version becomes RETIRED') : (T.calls === 2 ? tr('prompt_publish_pair：两个 Call 一起上线', 'prompt_publish_pair: both calls go live together') : tr('单次调用：只发布一个版本', 'single call: only one version is published')) }] : []),
    { id: 'verify', label: tr('读回 Airtable，和拼装结果逐字比对', 'Read Airtable back and compare it word for word with the assembled result'), note: '' },
  ]);
  renderModal();
  const result = { warnings: [], missing: [], verify: '' };
  let step = null;
  try {
    for (const s of m.steps) {
      step = s;
      s.st = 'run';
      renderModal();
      if (s.id === 'check') await sleep(120);
      else if (s.id === 'sb') {
        await sbFlush();
        const bad = sbBlockers(T);
        if (bad.length) throw new Error(tr('源在 Supabase 上有冲突：', 'The source conflicts in Supabase: ') + bad.map(d => d.label).join(tr('、', ', ')));
        if (sbPending(sbScan()).some(d => d.key === 'prompt:' + T.id)) throw new Error(tr('源没能保存到 Supabase', 'The source could not be saved to Supabase') + (S.sb.err ? tr('：', ': ') + S.sb.err : ''));
      } else if (s.id === 'write') {
        const res = await API.call('push', { recordId: p.newRow ? null : T.airtableId, fields: pushFields(T), createOptions: m.giBt ? ['gi'] : [] });
        applyPushResult(T, res);
        result.warnings.push(...(res.warnings || []));
        result.missing = res.missingOptions || [];
        s.note = (p.newRow ? tr('新建成功 · Prompt Code #', 'Created · Prompt Code #') + T.code : tr('写入成功', 'Written')) + ((res.optionsCreated || []).length ? tr(' · 创建了选项 ', ' · created options ') + res.optionsCreated.map(o => o.table).join(tr('、', ', ')) : '');
      } else if (s.id === 'pub') {
        const res = await API.call(T.retired ? 'retire' : 'publish', { recordId: T.airtableId });
        const row = rowFromRecord(res.record, DATA.lk);
        if (row) attachRow(T, row);
        if (!res.ok) { const e = new Error(T.retired ? tr('停用没有成功', 'Retiring did not succeed') : tr('Publish 没有成功（sync-prompts 的回答在下面）', 'Publish did not succeed (sync-prompts\'s answer is below)')); e.detail = res.liveInfoHead; throw e; }
        s.note = String(res.summary || '').split('\n')[0];
      } else if (s.id === 'verify') {
        const diff = changedKeys(toAirtable(T), S.at[T.id] || {});
        result.verify = diff.length ? tr('读回后有 ' + diff.length + ' 个字段和拼装结果不同：' + diff.join('、'), 'After reading back, ' + diff.length + ' ' + plural(diff.length, 'field differs', 'fields differ') + ' from the assembled result: ' + diff.join(', ')) : tr('读回后和拼装结果逐字一致', 'After reading back, it is identical to the assembled result, word for word');
        s.note = result.verify;
        if (diff.length) result.warnings.push(tr('读回的 Airtable 内容和刚写进去的不完全一样：' + diff.join('、') + '。多半是 Airtable 对空白做了处理，可以打开「对比」看。', 'What was read back from Airtable is not exactly what was just written: ' + diff.join(', ') + '. Most likely Airtable processed the whitespace; open “Diff” to see.'));
      }
      s.st = 'ok';
      renderModal();
    }
    m.phase = 'done'; m.result = result;
  } catch (e) {
    if (step) { step.st = 'err'; step.note = e.message; }
    m.phase = 'error'; m.error = e;
  } finally {
    m.locked = false;
  }
  renderAll();
  sbFlush();     // airtableId, code and "last seen in Airtable" changed
}

/* ---------- push everything a shared block touches ---------- */
// Pushes (never publishes) each prompt that uses the block and differs from Airtable, one by one. A prompt that would not be
// allowed through the normal push dialog (errors in the checks, a conflict in Supabase, Airtable edited behind our back,
// a marketplace option Airtable lacks) is skipped and listed: those need a person.
// why a prompt cannot go through a bulk push (null = it can); `p` is pushState(T, {})
function bulkBlocker(T, p) {
  if (status(T).k === 'drift' || p.drift) return tr('Airtable 里被人改过，要先看对比', 'it was changed in Airtable; look at the diff first');
  if (p.r.err) return tr('检查里有 ' + p.r.err + ' 个错误', 'the checks have ' + p.r.err + ' ' + plural(p.r.err, 'error', 'errors'));
  if (p.sbBad.length) return tr('源在 Supabase 上有冲突', 'its source conflicts in Supabase');
  if (p.miss.includes('pm')) return tr('Airtable 里没有它的 Marketplace 选项', 'Airtable does not have its Marketplace option');
  return null;
}
// push one prompt (never publishes); null = pushed, otherwise the reason it was not
async function pushOne(T) {
  try {
    if (!T.airtableId || T.orphan) return tr('它还没在 Airtable 里（先单独推送一次）', 'it is not in Airtable yet (push it on its own first)');
    await refreshRecord(T);
    const why = bulkBlocker(T, pushState(T, {}));
    if (why) return why;
    await sbFlush();
    const res = await API.call('push', { recordId: T.airtableId, fields: pushFields(T), createOptions: [] });
    applyPushResult(T, res);
    return null;
  } catch (e) {
    return e.message;
  }
}
async function pushAffected(b) {
  const out = { pushed: [], skipped: [] };
  const list = usedTemplates(blockUsers(b)).filter(t => status(t).k === 'dirty');
  for (const T of list) {
    const why = await pushOne(T);
    if (why) out.skipped.push([T, why]); else out.pushed.push(T);
  }
  sbFlush();
  return out;
}

/* ---------- push everything that differs (bulk push) ---------- */
// The prompts with changes that Airtable does not have yet. Never publishes. Ones the normal push dialog would not allow
// are listed with the reason and cannot be ticked.
function pushableList() {
  return S.tpls.filter(T => T.airtableId && !T.orphan && S.at[T.id]).map(T => {
    const p = pushState(T, {});
    return { T, keys: p.keys, why: bulkBlocker(T, p) };
  }).filter(d => d.keys.length);
}
ACT['pushall-open'] = async () => {
  const m = { type: 'pushall', phase: 'checking', items: [], sel: new Set(), fresh: 0, error: null, results: [], at: 0, locked: false, publish: false, confirm: '', step: 'push' };
  openModal(m);
  try {
    const r = await refreshAirtable({ quiet: true });
    if (!r) throw new Error(tr('读取 Airtable 失败', 'Reading Airtable failed'));
    if (S.modal !== m) return;
    m.items = pushableList();
    m.sel = new Set(m.items.filter(d => !d.why).map(d => d.T.id));
    m.fresh = S.tpls.filter(T => !T.airtableId && !T.orphan).length;
    m.phase = 'review';
  } catch (e) { m.phase = 'error'; m.error = e; }
  renderModal();
};
CH['pushall-pick'] = el => {
  const m = S.modal;
  if (el.checked) m.sel.add(el.dataset.id); else m.sel.delete(el.dataset.id);
  renderModal();
};
CH['pushall-all'] = el => {
  const m = S.modal;
  m.sel = el.checked ? new Set(m.items.filter(d => !d.why).map(d => d.T.id)) : new Set();
  renderModal();
};
// Publish is optional in a bulk push. Production prompts need "publish N" typed (N = how many production prompts are ticked).
const pushallProd = m => m.items.filter(d => m.sel.has(d.T.id) && isProd(d.T.marketplace));
function canPushAll(m) {
  if (m.phase !== 'review' || !m.sel.size) return false;
  const p = m.publish ? pushallProd(m).length : 0;
  return !p || String(m.confirm || '').trim().toLowerCase() === 'publish ' + p;
}
CH['pushall-publish'] = el => { S.modal.publish = el.checked; renderModal(); };
IN['pushall-confirm'] = el => { S.modal.confirm = el.value; const b = $('#pushall-go'); if (b) b.disabled = !canPushAll(S.modal); };
// tick Publish on the row and call sync-prompts (the same server step the single push uses); {summary} or {why}
async function publishOne(T) {
  try {
    const res = await API.call(T.retired ? 'retire' : 'publish', { recordId: T.airtableId });
    const row = rowFromRecord(res.record, DATA.lk);
    if (row) attachRow(T, row);
    if (!res.ok) return { why: (T.retired ? tr('停用没有成功', 'Retiring did not succeed') : tr('Publish 没有成功', 'Publish did not succeed')) + (res.liveInfoHead ? ' · ' + String(res.liveInfoHead).split('\n')[0] : '') };
    return { summary: String(res.summary || '').split('\n')[0] };
  } catch (e) {
    return { why: e.message };
  }
}
ACT['pushall-go'] = async () => {
  const m = S.modal;
  if (!m || !canPushAll(m)) return;
  const todo = m.items.filter(d => m.sel.has(d.T.id));
  m.phase = 'running'; m.locked = true; m.todo = todo; m.at = 0; m.results = []; m.step = 'push';
  for (const d of todo) {
    m.at++; m.step = 'push';
    renderModal();
    const why = await pushOne(d.T);
    const r = { T: d.T, why, pub: null };
    if (!why && m.publish) {
      m.step = 'publish';
      renderModal();
      r.pub = await publishOne(d.T);
    }
    m.results.push(r);
  }
  m.phase = 'done'; m.locked = false;
  renderAll();
  sbFlush();
};
ACT['lib-push-all'] = async () => {
  const m = S.modal, b = blockById(m.sel);
  if (!b) return;
  if (!m.armPush) { m.armPush = true; renderModal(); setTimeout(() => { if (S.modal === m && m.armPush) { m.armPush = false; renderModal(); } }, 3500); return; }
  m.armPush = false; m.locked = true; m.pushing = true;
  renderModal();
  const r = await pushAffected(b);
  m.locked = false; m.pushing = false; m.pushResult = r;
  renderAll();
  toast(tr('已把 ' + r.pushed.length + ' 个 prompt 推到 Airtable（没有 Publish）' + (r.skipped.length ? '；跳过 ' + r.skipped.length + ' 个：' + r.skipped.map(([t, why]) => t.name + '（' + why + '）').join('；') : ''), 'Pushed ' + r.pushed.length + ' ' + plural(r.pushed.length, 'prompt', 'prompts') + ' to Airtable (not published)' + (r.skipped.length ? '; skipped ' + r.skipped.length + ': ' + r.skipped.map(([t, why]) => t.name + ' (' + why + ')').join('; ') : '')));
};

/* ---------- delete a prompt: retire first, then confirm twice ---------- */
ACT['del-open'] = async () => {
  const T = cur();
  if (!T) return;
  const m = { type: 'delprompt', tid: T.id, name: T.name, code: T.code, phase: 'checking', active: null, ack: false, typed: '', retireConfirm: '', steps: null, res: null, error: null };
  openModal(m);
  try {
    if (T.airtableId && !T.orphan) {
      const r = await API.call('delete_check', { recordId: T.airtableId });
      m.active = r.active || [];
      const row = rowFromRecord(r.record, DATA.lk);
      if (row) attachRow(T, row);
    } else m.active = [];
  } catch (e) {
    if (e.code === 'RECORD_GONE') { T.orphan = true; S.at[T.id] = null; m.active = []; }
    else { m.phase = 'error'; m.error = e; renderModal(); return; }
  }
  if (S.modal !== m) return;
  m.phase = 'check';
  renderAll();
};
IN['del-retire-confirm'] = el => { S.modal.retireConfirm = el.value; const b = $('#del-retire'); if (b) b.disabled = !delRetireOk(S.modal); };
CH['del-ack'] = el => { S.modal.ack = el.checked; const b = $('#del-next'); if (b) b.disabled = !el.checked; };
ACT['del-next'] = () => { const m = S.modal; if (!m.ack) return; m.phase = 'confirm2'; m.typed = ''; renderModal(); };
ACT['del-back'] = () => {
  const m = S.modal;
  if (m.active == null) { S.modal = null; ACT['del-open'](); return; }     // the check itself failed: ask again
  m.phase = 'check'; m.typed = ''; m.error = null; m.steps = null; renderModal();
};
IN['del-typed'] = el => { const m = S.modal, T = byId(m.tid); m.typed = el.value; const b = $('#del-go'); if (b) b.disabled = !T || el.value.trim() !== T.name; };

ACT['del-retire'] = async () => {
  const m = S.modal, T = byId(m.tid);
  if (!T || !T.airtableId || !(m.active && m.active.length) || !delRetireOk(m)) return;
  m.phase = 'retiring'; m.locked = true; m.error = null;
  m.steps = stepList([
    { id: 'write', label: tr('Scope 改成「REMOVE — retire this prompt (no new version)」并勾上 Publish', 'Change the Scope to “REMOVE — retire this prompt (no new version)” and tick Publish'), note: tr('只写 Airtable 的这两个字段，不动别的内容', 'only these two fields in Airtable are written; nothing else is touched') },
    { id: 'sync', label: tr('sync-prompts 认出 REMOVE，调用 prompt_retire_pair', 'sync-prompts recognises REMOVE and calls prompt_retire_pair'), note: tr('没有新版本', 'no new version') },
    { id: 'verify', label: tr('向 Supabase 再确认：没有 ACTIVE 版本了', 'Confirm with Supabase again: there is no ACTIVE version any more'), note: '' },
  ]);
  renderModal();
  let step = null;
  try {
    step = m.steps[0]; step.st = 'run'; renderModal();
    const res = await API.call('retire', { recordId: T.airtableId });
    const row = rowFromRecord(res.record, DATA.lk);
    if (row) afterRetire(T, row);
    step.st = 'ok';
    step = m.steps[1];
    if (!res.ok) { const e = new Error(tr('停用没有成功（sync-prompts 的回答在下面）', 'Retiring did not succeed (sync-prompts\'s answer is below)')); e.detail = res.liveInfoHead; throw e; }
    step.st = 'ok'; step.note = String(res.summary || '').split('\n')[0];
    step = m.steps[2]; step.st = 'run'; renderModal();
    const chk = await API.call('delete_check', { recordId: T.airtableId });
    m.active = chk.active || [];
    if (m.active.length) throw new Error(tr('Supabase 里还有线上版本：', 'There is still a live version in Supabase: ') + activeText(m.active));
    step.st = 'ok'; step.note = tr('没有线上版本了', 'no live version any more');
    m.phase = 'check';
  } catch (e) {
    if (step) { step.st = 'err'; step.note = e.message; }
    m.phase = 'error'; m.error = e;
  } finally { m.locked = false; }
  renderAll();
  if (m.phase === 'check') toast(tr('已停用：线上版本变成了 RETIRED。现在可以进入删除的两次确认（也可以就停在这里）。', 'Retired: the live version became RETIRED. You can now go on to the two deletion confirmations (or stop here).'));
};

ACT['del-go'] = async () => {
  const m = S.modal, T = byId(m.tid);
  if (!T || m.typed.trim() !== T.name || (m.active && m.active.length)) return;
  const info = delInfo(T, m.active);
  const airtableName = S.at[T.id] ? S.at[T.id]['Prompt Name'] : T.name;
  m.phase = 'running'; m.locked = true; m.error = null;
  m.steps = stepList([
    { id: 'check', label: tr('再核对：Supabase 里没有线上版本', 'Check again: no live version in Supabase'), note: '' },
    ...(info.inAirtable ? [{ id: 'at', label: tr('删除 Airtable Prompt Manager 的 #' + T.code + ' 行', 'Delete row #' + T.code + ' of the Airtable Prompt Manager'), note: '' }] : []),
    { id: 'sb', label: tr('删除 Supabase 里的源（prompt_assistant_docs）', 'Delete the source in Supabase (prompt_assistant_docs)'), note: '' },
    { id: 'clean', label: tr('清理分组、派生关系', 'Clean up groups and fork links'), note: info.groups.length || info.forks.length ? tr(info.groups.length + ' 个分组 · ' + info.forks.length + ' 个测试副本', info.groups.length + ' ' + plural(info.groups.length, 'group', 'groups') + ' · ' + info.forks.length + ' test ' + plural(info.forks.length, 'copy', 'copies')) : tr('没有需要清理的', 'nothing to clean up') },
  ]);
  renderModal();
  let step = null, deleted = null;
  try {
    for (const s of m.steps) {
      step = s; s.st = 'run'; renderModal();
      if (s.id === 'at') {
        const base = S.sb.base['prompt:' + T.id];
        deleted = await API.call('delete_prompt', { recordId: T.airtableId, confirmName: airtableName, docKind: 'prompt', docKey: T.id, docBaseRev: base ? base.rev : 0 });
      } else if (s.id === 'sb') {
        // the server deletes the document together with the row; for a prompt that never reached Airtable, ask for it here
        const doc = deleted && deleted.doc;
        const rem = S.sb.docs['prompt:' + T.id];
        if (rem && !(doc && doc.deleted)) {
          const rev = doc && doc.reason === 'rev' ? doc.rev : rem.rev;
          await API.call('delete_doc', { kind: 'prompt', key: T.id, baseRev: rev });
        }
      } else if (s.id === 'clean') {
        m.res = { unused: removeTemplateLocally(T).unusedBlocks };
      }
      s.st = 'ok'; renderModal();
    }
    m.phase = 'done';
    if (S.sel === T.id) { const next = pickFirst(); S.sel = next ? next.id : null; S.stage = 'c1'; }
  } catch (e) {
    if (step) { step.st = 'err'; step.note = e.message; }
    m.phase = 'error'; m.error = e;
  } finally { m.locked = false; }
  renderAll();
};

/* ---------- test prompts: delete in one step, or clean several up at once ----------
   Only for prompts that are NOT in a production marketplace. A live version is retired first, automatically; nothing else changes
   (the same server steps as the long way: retire -> delete_prompt -> delete_doc). A production prompt always takes the long way. */
async function deleteOne(T) {
  if (isProd(T.marketplace)) throw new Error(tr('生产 prompt 不能走一步删除', 'A production prompt cannot be deleted in one step'));
  if (T.airtableId && !T.orphan) {
    let chk = await API.call('delete_check', { recordId: T.airtableId });
    if ((chk.active || []).length) {
      const res = await API.call('retire', { recordId: T.airtableId });
      const row = rowFromRecord(res.record, DATA.lk);
      if (row) afterRetire(T, row);
      if (!res.ok) { const e = new Error(tr('停用没有成功', 'Retiring did not succeed')); e.detail = res.liveInfoHead; throw e; }
      chk = await API.call('delete_check', { recordId: T.airtableId });
      if ((chk.active || []).length) throw new Error(tr('停用之后 Supabase 里还有线上版本：', 'A live version is left after retiring: ') + activeText(chk.active));
    }
    const base = S.sb.base['prompt:' + T.id];
    const name = S.at[T.id] ? S.at[T.id]['Prompt Name'] : T.name;
    const deleted = await API.call('delete_prompt', { recordId: T.airtableId, confirmName: name, docKind: 'prompt', docKey: T.id, docBaseRev: base ? base.rev : 0 });
    const doc = deleted && deleted.doc;
    const rem = S.sb.docs['prompt:' + T.id];
    if (rem && !(doc && doc.deleted)) await API.call('delete_doc', { kind: 'prompt', key: T.id, baseRev: doc && doc.reason === 'rev' ? doc.rev : rem.rev });
  } else {
    const rem = S.sb.docs['prompt:' + T.id];
    if (rem) await API.call('delete_doc', { kind: 'prompt', key: T.id, baseRev: rem.rev });
  }
  return removeTemplateLocally(T);
}
// one click in the delete dialog of a test prompt: retire (if it is live), then delete, without the two confirmations
ACT['del-quick'] = async () => {
  const m = S.modal, T = byId(m && m.tid);
  if (!m || m.phase !== 'check' || !T || isProd(T.marketplace)) return;
  const info = delInfo(T, m.active);
  m.phase = 'running'; m.locked = true; m.error = null;
  m.steps = stepList([
    ...(info.active.length ? [{ id: 'retire', label: tr('先停用：线上版本变成 RETIRED', 'Retire first: the live version becomes RETIRED'), note: activeText(info.active) }] : []),
    { id: 'del', label: tr('删除这个 prompt 和它在 Supabase 里的源', 'Delete the prompt and its source in Supabase'), note: '' },
  ]);
  renderModal();
  let step = null;
  try {
    step = m.steps[0]; step.st = 'run'; renderModal();
    const res = await deleteOne(T);
    m.steps.forEach(x => { x.st = 'ok'; });
    m.res = { unused: res.unusedBlocks || [] };
    m.phase = 'done';
    if (S.sel === T.id) { const next = pickFirst(); S.sel = next ? next.id : null; S.stage = 'c1'; }
  } catch (e) {
    if (step) { step.st = 'err'; step.note = e.message; }
    m.phase = 'error'; m.error = e;
  } finally { m.locked = false; }
  renderAll();
};

// the "clean up tests" list: every prompt of a test marketplace
const cleanupItems = () => S.tpls.filter(T => !isProd(T.marketplace) && !T.orphan_gone).map(T => ({ T, live: !!(T.live && (T.live.c1 || T.live.c2)), retired: !!T.retired }));
const cleanupSel = m => m.items.filter(d => m.sel.has(d.T.id));
const cleanupPhrase = m => 'delete ' + cleanupSel(m).length;
function canCleanup(m) { return m.phase === 'review' && m.sel.size > 0 && String(m.confirm || '').trim().toLowerCase() === cleanupPhrase(m); }
ACT['cleanup-open'] = () => {
  const items = cleanupItems();
  openModal({ type: 'cleanup', phase: 'review', items, sel: new Set(items.filter(d => !d.live).map(d => d.T.id)), confirm: '', results: [], at: 0, locked: false });
};
CH['cleanup-pick'] = el => { const m = S.modal; if (el.checked) m.sel.add(el.dataset.id); else m.sel.delete(el.dataset.id); renderModal(); };
CH['cleanup-all'] = el => { const m = S.modal; m.sel = el.checked ? new Set(m.items.map(d => d.T.id)) : new Set(); renderModal(); };
IN['cleanup-confirm'] = el => { S.modal.confirm = el.value; const b = $('#cleanup-go'); if (b) b.disabled = !canCleanup(S.modal); };
ACT['cleanup-go'] = async () => {
  const m = S.modal;
  if (!m || !canCleanup(m)) return;
  const todo = cleanupSel(m);
  m.phase = 'running'; m.locked = true; m.todo = todo; m.at = 0; m.results = [];
  for (const d of todo) {
    m.at++;
    renderModal();
    try { await deleteOne(d.T); m.results.push({ T: d.T, name: d.T.name }); }
    catch (e) { m.results.push({ name: d.T.name, why: e.message }); }
  }
  m.phase = 'done'; m.locked = false;
  if (!byId(S.sel)) { const next = pickFirst(); S.sel = next ? next.id : null; S.stage = 'c1'; }
  renderAll();
};
