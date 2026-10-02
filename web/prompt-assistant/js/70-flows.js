/* ============================================================
   Talking to the server: load, save, refresh, push, publish, retire, delete.
   (boot.js supplies API.transport; nothing else in the page touches the network.)

   Supabase (via the Edge Function prompt-assistant) holds the tool's SOURCE; Airtable holds the
   expanded text. "Push" writes Airtable; "Publish" ticks Publish and runs sync-prompts.
   ============================================================ */

class ApiError extends Error {
  constructor(status, body) {
    super((body && body.error) || ('请求失败（HTTP ' + status + '）'));
    this.status = status;
    this.code = (body && body.code) || null;
    this.body = body || {};
  }
}
const API = {
  transport: null,    // async (body) => json, throws ApiError for a non-2xx answer; set by boot.js
  call(action, payload) {
    if (!API.transport) return Promise.reject(new Error('还没有连上服务器'));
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
  S.atStamp = hhmm();
  const who = $('#who');
  if (who && S.me) who.textContent = S.me.displayName || S.me.email || '';
  const first = pickFirst();
  S.sel = first ? first.id : null;
  S.stage = 'c1'; S.open = new Set(); S.closed = new Set(); S.jsonOpen = new Set(['c2.schema', 'validation']);
  if (first && first.c1.system[0]) S.open.add(first.c1.system[0].id);
  renderAll();
  if (r.imported.length) toast('已从 Airtable 导入 ' + r.imported.length + ' 个 prompt，正在存进 Supabase…');
  startPolling();
  if (APP.onReady) { try { APP.onReady(); } catch (e) { console.warn('onReady', e); } }
  return r;
}
async function loadAll() {
  // a reload replaces what is on screen with what Supabase holds: save first, and do not go on if that fails
  if (S.status === 'ready' && S.sb) {
    await sbFlush();
    if (sbPending(sbScan()).length) { toast('还有没保存的改动，先不重新载入：' + (S.sb.err || '')); return; }
  }
  S.status = 'loading'; renderAll();
  try {
    startApp(await API.call('load'));
  } catch (e) {
    // the server's own answer to anyone who is not an admin (boot.js usually spots that before asking)
    S.status = e.code === 'NOT_ADMIN' ? 'denied' : 'error';
    S.fatal = e.message + (e.code === 'NOT_SIGNED_IN' ? ' 刷新页面重新登录。' : '');
    renderAll();
  }
}
ACT['reload-all'] = () => loadAll();

/* ---------- reading Airtable again ---------- */
async function refreshAirtable() {
  try {
    const res = await API.call('airtable');
    const r = applyAirtable({ airtable: res.airtable, marketplaces: DATA.prodMarketplaces });
    S.atStamp = hhmm();
    renderAll();
    toast('已重新读取 Airtable' + (r.imported.length ? '；新加了 ' + r.imported.length + ' 个 prompt：' + r.imported.map(t => t.name).join('、') : '') + (r.vanished ? '；有 ' + r.vanished + ' 个 prompt 在 Airtable 里已经没有这一行' : ''));
    return r;
  } catch (e) { toast('刷新 Airtable 失败：' + e.message); return null; }
}
ACT['refresh-at'] = () => refreshAirtable();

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
  if (!S.sb.auto || S.sb.saving) return;
  if (S.sb.err && Date.now() - _sbErrAt < 15000) return;            // do not hammer a server that just failed
  if (sbPending(sbScan()).length || sbRemovedKeys().length) _sbTimer = setTimeout(() => { sbFlush(); }, 1200);
}
// one save at a time; a call while one is running waits for that one (and the next sbTouch picks up anything newer)
function sbFlush() {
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
  if (conflicts) toast('有 ' + conflicts + ' 个文档和别人的改动冲突，没有保存：点顶部的「源有冲突」处理');
  if (S.modal && S.modal.type === 'store') renderModal();
  sbTouch();
}
// two browsers imported the same Airtable row at once: keep the document that won, drop mine
async function dropDuplicates(keys) {
  for (const key of keys) { const T = byId(key.slice('prompt:'.length)); if (T) removeTemplateLocally(T); }
  try { await refreshDocs({ quiet: true }); } catch (e) { /* the next refresh will do it */ }
  renderAll();
  toast('这一行刚被别人导入过了：已改用他们保存的那份');
}

/* ---------- seeing other people's saves ---------- */
async function refreshDocs(opts) {
  const res = await API.call('docs');
  sbSetRemote(res.docs);
  const added = sbAdoptRemote();
  if (added.length) renderAll();
  sbTouch();
  if (!opts || !opts.quiet) toast(added.length ? '别人新建了 ' + added.length + ' 个文档，已经加进来' : '已检查：' + (sbScan().some(d => d.state === 'behind' || d.state === 'conflict') ? '有别人保存的新版本' : '没有别人的新改动'));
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
ACT['sb-save'] = async () => { S.sb.err = ''; await sbFlush(); toast(S.sb.err ? '保存失败：' + S.sb.err : '已保存'); };
ACT['sb-refresh'] = async () => { try { await refreshDocs(); renderModal(); } catch (e) { toast('检查失败：' + e.message); } };
ACT['sb-pull'] = el => { sbPull(el.dataset.key); renderAll(); toast('已拉取别人保存的版本'); };
ACT['sb-pull-all'] = () => { sbScan().filter(d => d.state === 'behind').forEach(d => sbPull(d.key)); renderAll(); toast('已拉取别人保存的新版本'); };
ACT['sb-over'] = async el => { sbOverwrite(el.dataset.key); renderAll(); await sbFlush(); toast(S.sb.err ? '保存失败：' + S.sb.err : '已用我的版本覆盖 Supabase 上的那份'); };
ACT['sb-drop'] = el => { sbDropLocal(el.dataset.key); renderAll(); toast('已丢弃我这边的这一份'); };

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
  toast('已拉回 Airtable 的版本');
};
CH['push-gibt'] = el => { S.modal.giBt = el.checked; renderModal(); };

// the server answered a push: this is what Airtable now holds
function applyPushResult(T, res) {
  const row = rowFromRecord(res.record, DATA.lk);
  if (row) { attachRow(T, row); T.last = clone(S.at[T.id]); }
  const key = { 'Prompt Manager': 'pm', 'Generation Items': 'gi', 'Batches': 'bt' };
  for (const o of res.optionsCreated || []) if (key[o.table]) S.opts[key[o.table]].add(o.value);
}

async function runPush() {
  const m = S.modal;
  const T = byId(m.tid);
  if (!T) return;
  const p = pushState(T, m);
  m.phase = 'running'; m.locked = true; m.error = null;
  m.steps = stepList([
    { id: 'check', label: '校验模板', note: p.r.warn ? p.r.warn + ' 个警告，0 个错误' : '0 个错误' },
    { id: 'sb', label: '把源保存到 Supabase（prompt_assistant_docs）', note: p.sbPend.length ? p.sbPend.length + ' 项未保存 → 先存' : '已是最新，不用再存' },
    { id: 'write', label: p.newRow ? '在 Prompt Manager 新建一行' : `更新 Prompt Manager 的 #${T.code} 行`, note: p.newRow ? '' : p.keys.length + ' 个字段有改动（变量已展开成最终文字）' },
    ...(m.publish ? [{ id: 'pub', label: T.retired ? '勾选 Publish：sync-prompts 认出 REMOVE，调用 prompt_retire_pair' : '勾选 Publish，调用 sync-prompts', note: T.retired ? '没有新版本，线上版本变 RETIRED' : (T.calls === 2 ? 'prompt_publish_pair：两个 Call 一起上线' : '单次调用：只发布一个版本') }] : []),
    { id: 'verify', label: '读回 Airtable，和拼装结果逐字比对', note: '' },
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
        if (bad.length) throw new Error('源在 Supabase 上有冲突：' + bad.map(d => d.label).join('、'));
        if (sbPending(sbScan()).some(d => d.key === 'prompt:' + T.id)) throw new Error('源没能保存到 Supabase' + (S.sb.err ? '：' + S.sb.err : ''));
      } else if (s.id === 'write') {
        const res = await API.call('push', { recordId: p.newRow ? null : T.airtableId, fields: pushFields(T), createOptions: m.giBt ? ['gi', 'bt'] : [] });
        applyPushResult(T, res);
        result.warnings.push(...(res.warnings || []));
        result.missing = res.missingOptions || [];
        s.note = (p.newRow ? '新建成功 · Prompt Code #' + T.code : '写入成功') + ((res.optionsCreated || []).length ? ' · 创建了选项 ' + res.optionsCreated.map(o => o.table).join('、') : '');
      } else if (s.id === 'pub') {
        const res = await API.call(T.retired ? 'retire' : 'publish', { recordId: T.airtableId });
        const row = rowFromRecord(res.record, DATA.lk);
        if (row) attachRow(T, row);
        if (!res.ok) { const e = new Error(T.retired ? '停用没有成功' : 'Publish 没有成功（sync-prompts 的回答在下面）'); e.detail = res.liveInfoHead; throw e; }
        s.note = String(res.summary || '').split('\n')[0];
      } else if (s.id === 'verify') {
        const diff = changedKeys(toAirtable(T), S.at[T.id] || {});
        result.verify = diff.length ? '读回后有 ' + diff.length + ' 个字段和拼装结果不同：' + diff.join('、') : '读回后和拼装结果逐字一致';
        s.note = result.verify;
        if (diff.length) result.warnings.push('读回的 Airtable 内容和刚写进去的不完全一样：' + diff.join('、') + '。多半是 Airtable 对空白做了处理，可以打开「对比」看。');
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
async function pushAffected(b) {
  const out = { pushed: [], skipped: [] };
  const list = usedTemplates(blockUsers(b)).filter(t => status(t).k === 'dirty');
  for (const T of list) {
    try {
      if (!T.airtableId || T.orphan) { out.skipped.push([T, '它还没在 Airtable 里（先单独推送一次）']); continue; }
      await refreshRecord(T);
      const p = pushState(T, {});
      if (status(T).k === 'drift' || p.drift) { out.skipped.push([T, 'Airtable 里被人改过，要先看对比']); continue; }
      if (p.r.err) { out.skipped.push([T, '检查里有 ' + p.r.err + ' 个错误']); continue; }
      if (p.sbBad.length) { out.skipped.push([T, '源在 Supabase 上有冲突']); continue; }
      if (p.miss.includes('pm')) { out.skipped.push([T, 'Airtable 里没有它的 Marketplace 选项']); continue; }
      await sbFlush();
      const res = await API.call('push', { recordId: T.airtableId, fields: pushFields(T), createOptions: [] });
      applyPushResult(T, res);
      out.pushed.push(T);
    } catch (e) {
      out.skipped.push([T, e.message]);
    }
  }
  sbFlush();
  return out;
}
ACT['lib-push-all'] = async () => {
  const m = S.modal, b = blockById(m.sel);
  if (!b) return;
  if (!m.armPush) { m.armPush = true; renderModal(); setTimeout(() => { if (S.modal === m && m.armPush) { m.armPush = false; renderModal(); } }, 3500); return; }
  m.armPush = false; m.locked = true; m.pushing = true;
  renderModal();
  const r = await pushAffected(b);
  m.locked = false; m.pushing = false; m.pushResult = r;
  renderAll();
  toast('已把 ' + r.pushed.length + ' 个 prompt 推到 Airtable（没有 Publish）' + (r.skipped.length ? '；跳过 ' + r.skipped.length + ' 个：' + r.skipped.map(([t, why]) => t.name + '（' + why + '）').join('；') : ''));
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
    { id: 'write', label: 'Scope 改成「REMOVE — retire this prompt (no new version)」并勾上 Publish', note: '只写 Airtable 的这两个字段，不动别的内容' },
    { id: 'sync', label: 'sync-prompts 认出 REMOVE，调用 prompt_retire_pair', note: '没有新版本' },
    { id: 'verify', label: '向 Supabase 再确认：没有 ACTIVE 版本了', note: '' },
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
    if (!res.ok) { const e = new Error('停用没有成功（sync-prompts 的回答在下面）'); e.detail = res.liveInfoHead; throw e; }
    step.st = 'ok'; step.note = String(res.summary || '').split('\n')[0];
    step = m.steps[2]; step.st = 'run'; renderModal();
    const chk = await API.call('delete_check', { recordId: T.airtableId });
    m.active = chk.active || [];
    if (m.active.length) throw new Error('Supabase 里还有线上版本：' + activeText(m.active));
    step.st = 'ok'; step.note = '没有线上版本了';
    m.phase = 'check';
  } catch (e) {
    if (step) { step.st = 'err'; step.note = e.message; }
    m.phase = 'error'; m.error = e;
  } finally { m.locked = false; }
  renderAll();
  if (m.phase === 'check') toast('已停用：线上版本变成了 RETIRED。现在可以进入删除的两次确认（也可以就停在这里）。');
};

ACT['del-go'] = async () => {
  const m = S.modal, T = byId(m.tid);
  if (!T || m.typed.trim() !== T.name || (m.active && m.active.length)) return;
  const info = delInfo(T, m.active);
  const airtableName = S.at[T.id] ? S.at[T.id]['Prompt Name'] : T.name;
  m.phase = 'running'; m.locked = true; m.error = null;
  m.steps = stepList([
    { id: 'check', label: '再核对：Supabase 里没有线上版本', note: '' },
    ...(info.inAirtable ? [{ id: 'at', label: '删除 Airtable Prompt Manager 的 #' + T.code + ' 行', note: '' }] : []),
    { id: 'sb', label: '删除 Supabase 里的源（prompt_assistant_docs）', note: '' },
    { id: 'clean', label: '清理分组、派生关系', note: info.groups.length || info.forks.length ? info.groups.length + ' 个分组 · ' + info.forks.length + ' 个测试副本' : '没有需要清理的' },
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
