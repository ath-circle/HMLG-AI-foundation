/* ============================================================
   Modals: scope picker, whitelist picker, copy a cell from another
   template, fork, promote, push, link (numbers + lists → variables),
   rename / add / remove a field, resolve {{…}}, new template, import.
   ============================================================ */

function openModal(m) { S.modal = m; renderModal(); }
function closeModal() {
  if (S.modal && S.modal.locked) return;
  S.modal = (S.modal && S.modal.back) || null;   // a dialog opened from the field manager goes back to it
  renderModal();
}

function renderModal() {
  const root = $('#modal-root');
  const m = S.modal;
  if (!m) { root.innerHTML = ''; document.body.classList.remove('modal-open'); return; }
  const v = MODALS[m.type](m);
  // drawing the same dialog again (a button that arms, a tick box...) must not throw the person back to the top of it
  const scrollers = ['.mb', '#lib-list', '#lib-detail'];
  const same = (root.dataset.mkey || '') === m.type + '|' + (m.tab || '') + '|' + (m.sel || '');
  const kept = same ? scrollers.map(q => { const e = $(q, root); return e ? Number(e.scrollTop) || 0 : 0; }) : [];
  root.innerHTML = `<div class="mback" data-act="modal-bg"><div class="modal${v.wide ? ' wide' : ''}${v.wide === 'xl' ? ' xl' : ''}" role="dialog" aria-modal="true" aria-label="${esc(v.plain || v.title)}">
    <div class="mh"><h2>${v.title}</h2><button class="ib" data-act="modal-close" aria-label="${tr('关闭', 'Close')}">${ic('x')}</button></div>
    <div class="mb">${v.body}</div>${v.foot ? `<div class="mf">${v.foot}</div>` : ''}</div></div>`;
  document.body.classList.add('modal-open');
  root.dataset.mkey = m.type + '|' + (m.tab || '') + '|' + (m.sel || '');
  $$('.ed textarea', root).forEach(autosize);
  kept.forEach((top, i) => { const e = $(scrollers[i], root); if (top && e) e.scrollTop = top; });
  const f = $('[data-autofocus]', root);
  if (f) f.focus();
}

/* ---------- scope ---------- */
function scopeSumHTML(m) {
  return m.sel.length ? tr('已选 ' + m.sel.length + ' 个：', m.sel.length + ' selected: ') + m.sel.map(s => `<span class="wl"><i class="dot ok"></i>${esc(s)}</span>`).join('') : '<span class="mut">' + tr('还没有选 —— 不选的话，这个 prompt 不适用于任何类目。', 'Nothing selected — with no selection this prompt applies to no category.') + '</span>';
}
function scopeListHTML(m) {
  const T = m.tid ? byId(m.tid) : { id: '_new', marketplace: m.marketplace };
  const q = m.q.trim().toLowerCase();
  const claims = {};
  for (const U of S.tpls) {
    if (U.id === T.id || U.retired || U.marketplace !== T.marketplace) continue;
    for (const s of U.scopes) (claims[s] = claims[s] || []).push(U.name);
  }
  const items = DATA.taxonomy.filter(t => !q || (t.scope + ' ' + t.category + ' ' + t.itemType).toLowerCase().includes(q));
  return [['All', tr('All · 兜底', 'All · catch-all')], ['Category', 'Categories'], ['Item Type', 'Item Types']].map(([lv, name]) => {
    const list = items.filter(t => t.level === lv);
    if (!list.length) return '';
    return `<div class="sg"><div class="sgh">${name} <span class="count">${list.length}</span></div>${list.map(t => {
      const on = m.sel.includes(t.scope), cl = claims[t.scope];
      return `<label class="sopt${on ? ' on' : ''}"><input type="checkbox" data-ch="scope-pick" data-v="${esc(t.scope)}" ${on ? 'checked' : ''}><span class="sn">${esc(t.scope)}</span><span class="sc">${fmt(t.products)} ${tr('个产品', plural(t.products, 'product', 'products'))}</span>${cl ? `<span class="badge warn" title="${tr('同一个 marketplace 里，这个 scope 已经被别的模板占用', 'In the same marketplace, this scope is already taken by another prompt')}">${tr('已被 ' + esc(cl.join('、')) + ' 占用', 'Taken by ' + esc(cl.join(', ')))}</span>` : ''}</label>`;
    }).join('')}</div>`;
  }).join('') || '<div class="empty-s">' + tr('没有匹配的类目。', 'No matching categories.') + '</div>';
}

/* ---------- whitelist picker ---------- */
function wlListHTML(m) {
  const all = m.kind === 'facts' ? DATA.facts : m.kind === 'req' ? byId(m.tid).c1.facts : DATA.attrs;   // a required fact must be one the prompt receives
  const q = m.q.trim().toLowerCase();
  return all.filter(n => !q || n.includes(q)).map(n => {
    const on = m.sel.includes(n);
    return `<label class="sopt${on ? ' on' : ''}"><input type="checkbox" data-ch="wl-pick" data-v="${esc(n)}" ${on ? 'checked' : ''}><span class="sn mono">${esc(n)}</span></label>`;
  }).join('') || '<div class="empty-s">' + tr('没有匹配的字段。', 'No matching fields.') + '</div>';
}

/* ---------- copy cells from other templates ---------- */
const POS_LABEL = { system: 'System Prompt', optim: 'Optimization', user: 'User Template', schema: 'Output Schema' };
const whereLabel = (st, pos) => (st === 'c1' ? 'Call 1' : 'Call 2') + ' · ' + POS_LABEL[pos];

function copyGroups(m) {
  const T = byId(m.tid);
  const q = m.q.trim().toLowerCase();
  const pairs = m.all ? [['c1', 'system'], ['c1', 'optim'], ['c1', 'user'], ['c2', 'system'], ['c2', 'user']] : [[m.stage, m.pos]];
  const order = U => (U.base === T.base ? 0 : 1) * 10 + (isProd(U.marketplace) ? 0 : 5) + (U.code ? 0 : 1);
  const groups = [];
  for (const U of S.tpls.slice().sort((a, b) => order(a) - order(b))) {
    if (U === T) continue;
    const items = [];
    for (const [st, pos] of pairs) {
      for (const cell of (U[st] || {})[pos] || []) {
        const text = resolveVars(cell.text, U, st);
        if (q && !((cell.title || '') + ' ' + text).toLowerCase().includes(q)) continue;
        items.push({ key: [U.id, st, pos, cell.id].join('|'), U, st, pos, cell, text, dup: !!cell.title && (T[m.stage][m.pos] || []).some(c => c.title === cell.title) });
      }
    }
    if (items.length) groups.push({ U, items });
  }
  return groups;
}
function copySelected(m) {
  const out = [];
  for (const g of copyGroups(Object.assign({}, m, { q: '' }))) for (const it of g.items) if (m.sel.includes(it.key)) out.push(it);
  return out;
}
function copyListHTML(m) {
  const T = byId(m.tid);
  const groups = copyGroups(m);
  if (!groups.length) return '<div class="empty-s">' + tr('没有可复制的格子。试试勾上「也显示其它位置的格子」，或换个关键词。', 'No cells to copy. Try ticking “Also show cells from other places”, or another keyword.') + '</div>';
  return groups.map(g => {
    const allOn = g.items.every(it => m.sel.includes(it.key));
    const test = !isProd(g.U.marketplace);
    return `<div class="cg"><div class="cgh"><label class="chk"><input type="checkbox" data-ch="copy-all" data-tid="${g.U.id}" ${allOn ? 'checked' : ''} ${m.replaceId ? 'disabled' : ''}><b>${esc(g.U.name)}</b></label>
        <span class="badge ${test ? 'test' : 'prod'}">${test ? tr('测试', 'Test') : tr('生产', 'Prod')}</span><span class="mut sm">${g.items.length} ${tr('格', plural(g.items.length, 'cell', 'cells'))}${g.U.base === T.base ? tr(' · 同一个 marketplace', ' · same marketplace') : ''}</span></div>
      ${g.items.map(it => `<label class="copyi${m.sel.includes(it.key) ? ' on' : ''}"><input type="${m.replaceId ? 'radio' : 'checkbox'}" name="copy-pick" data-ch="copy-pick" data-key="${esc(it.key)}" ${m.sel.includes(it.key) ? 'checked' : ''}>
        <div class="ci-b"><div class="ci-t"><b>${it.cell.title ? '# ' + esc(it.cell.title) : tr('（无标题）', '(untitled)')}</b>${m.all || it.st !== m.stage || it.pos !== m.pos ? `<span class="badge">${whereLabel(it.st, it.pos)}</span>` : ''}${it.dup ? '<span class="badge warn" title="' + tr('这个模板里已经有同名的格子', 'This prompt already has a cell with the same name') + '">' + tr('本模板已有同名', 'Same name here') + '</span>' : ''}<span class="mut sm">${fmt(it.text.length)} ${tr('字符', 'characters')}</span></div>
          <div class="ci-p">${esc(it.text.replace(/\s+/g, ' ').slice(0, 200))}</div></div></label>`).join('')}</div>`;
  }).join('');
}
function copyFootHTML(m) {
  const T = byId(m.tid);
  const sel = copySelected(m);
  const otherBases = Array.from(new Set(sel.filter(x => x.U.base !== T.base).map(x => dispName(x.U.base))));
  const anyDup = sel.some(x => x.dup);
  return `${otherBases.length ? `<label class="chk"><input type="checkbox" data-ch="copy-rename" ${m.rename ? 'checked' : ''}>${tr('把文字里的「' + esc(otherBases.join('」「')) + '」换成「' + esc(dispName(T.base)) + '」', 'Replace “' + esc(otherBases.join('”, “')) + '” in the text with “' + esc(dispName(T.base)) + '”')}</label>` : ''}
    ${anyDup && !m.replaceId ? `<span class="dupchoice">${tr('遇到同名格子：', 'When a cell has the same name: ')}<label class="radio${m.dup === 'both' ? ' on' : ''}"><input type="radio" name="copy-dup" data-ch="copy-dup" value="both" ${m.dup === 'both' ? 'checked' : ''}>${tr('保留两份', 'keep both')}</label><label class="radio${m.dup === 'replace' ? ' on' : ''}"><input type="radio" name="copy-dup" data-ch="copy-dup" value="replace" ${m.dup === 'replace' ? 'checked' : ''}>${tr('用所选的替换', 'replace it with the selected one')}</label></span>` : ''}`;
}
function applyCopy(m) {
  const T = byId(m.tid);
  const sel = copySelected(m);
  const list = T[m.stage][m.pos];
  const nodes = nodesOf(T, m.stage);
  let added = 0, replaced = 0, first = null;
  for (const it of sel) {
    let text = it.text;
    if (m.rename && it.U.base !== T.base) text = swapNames(text, it.U.base, T.base);
    const field = it.cell.field && nodes.some(n => n.path === it.cell.field) ? it.cell.field : '';
    if (m.replaceId) {
      const target = list.find(c => c.id === m.replaceId);
      if (target) { target.text = text; target.orig = text; replaced++; first = target; }
      continue;
    }
    const same = m.dup === 'replace' && it.cell.title ? list.find(c => c.title === it.cell.title) : null;
    if (same) { same.text = text; same.orig = text; replaced++; first = first || same; continue; }
    const c = mkCell({ title: it.cell.title, headSep: it.cell.headSep, gap: it.cell.gap, enabled: true, text, field });
    c.orig = text;
    list.push(c);
    added++;
    first = first || c;
  }
  return { added, replaced, first };
}

/* ---------- fork ---------- */
function forkProblem(m) {
  const suf = m.suffix.trim();
  const T = byId(m.tid);
  if (!suf) return tr('请填一个后缀', 'Enter a suffix');
  if (!/^[A-Za-z0-9._-]+$/.test(suf)) return tr('后缀只能用字母、数字、点、下划线、短横线', 'A suffix can only use letters, digits, dots, underscores and hyphens');
  const mp = T.base + '-' + suf;
  const used = S.tpls.find(x => x.marketplace === mp);
  if (used) return tr('「' + mp + '」已经被「' + used.name + '」使用', '“' + mp + '” is already used by “' + used.name + '”');
  return '';
}

/* ---------- promote ---------- */
const limLines = (T, st) => Object.entries(T.L[st] || {}).map(([k, v]) => k + ' = ' + limitRange(v)).sort().join('\n');
function buildPromote(T, base) {
  const items = [];
  for (const st of ['c1', 'c2']) {
    if (st === 'c2' && (T.calls === 1 || base.calls === 1)) continue;
    for (const pos of ['system', 'optim', 'user']) {
      const mine = T[st][pos] || [], theirs = base[st][pos] || [];
      const key = c => c.title.toLowerCase();
      for (const c of mine) {
        const o = theirs.find(x => key(x) === key(c));
        const where = whereLabel(st, pos);
        const ex = expandBlocksRaw;
        if (!o) items.push({ kind: 'cell', op: 'added', st, pos, cid: c.id, where, title: c.title || tr('(无标题)', '(untitled)'), a: '', b: ex(c.text) });
        else if (ex(o.text) !== ex(c.text) || o.enabled !== c.enabled) items.push({ kind: 'cell', op: 'modified', st, pos, cid: c.id, oid: o.id, where, title: c.title || tr('(无标题)', '(untitled)'), a: ex(o.text), b: ex(c.text), shared: soleBlock(o) ? soleBlock(o).name : null });
      }
      for (const o of theirs) {
        if (!mine.find(x => key(x) === key(o))) items.push({ kind: 'cell', op: 'removed', st, pos, oid: o.id, where: whereLabel(st, pos), title: o.title || tr('(无标题)', '(untitled)'), a: expandBlocksRaw(o.text), b: '' });
      }
    }
  }
  const a = toAirtable(base), b = toAirtable(T);
  const sets = [
    ['Call 1 Fact for AI', 'c1.facts'], ['Call 1 Attributes for AI', 'c1.attrs'], ['Call 1 Output Schema', 'c1.schema', true],
    ['Call 1 Photo', 'c1.photo'], ['Call 1 Model', 'c1.model'],
    ['Call 2 Output Schema', 'c2.schema', true], ['Call 2 Validation Rules', 'validation', true], ['Call 2 Model', 'c2.model'],
  ];
  const get = (X, path) => (path.includes('.') ? X[path.split('.')[0]][path.split('.')[1]] : X[path]);
  for (const [label, path, raw] of sets) {
    if (path.startsWith('c2') && (T.calls === 1 || base.calls === 1)) continue;
    if (raw) {
      if (get(T, path) !== get(base, path)) items.push({ kind: 'setting', op: 'modified', label, path, where: tr('设置', 'Settings'), title: label + tr('（含变量）', ' (has variables)'), a: get(base, path), b: get(T, path) });
    } else if (normField(label, a[label]) !== normField(label, b[label])) items.push({ kind: 'setting', op: 'modified', label, path, where: tr('设置', 'Settings'), title: label, a: a[label], b: b[label] });
  }
  for (const st of ['c1', 'c2']) {
    if (st === 'c2' && (T.calls === 1 || base.calls === 1)) continue;
    if (limLines(T, st) !== limLines(base, st)) items.push({ kind: 'limits', op: 'modified', st, label: 'x', where: tr('设置', 'Settings'), title: (st === 'c1' ? 'Call 1' : 'Call 2') + tr(' 长度 / 条数变量的值', ' length / count variable values'), a: limLines(base, st), b: limLines(T, st) });
  }
  items.forEach((it, i) => { it.id = i; it.on = true; });
  return items;
}

function applyPromote(m) {
  const T = byId(m.tid), base = byId(m.base);
  const chosen = m.items.filter(i => i.on);
  const stages = new Set();
  for (const it of chosen) {
    if (it.kind === 'cell') {
      stages.add(it.st);
      const list = base[it.st][it.pos];
      if (it.op === 'modified') {
        const o = list.find(x => x.id === it.oid), c = T[it.st][it.pos].find(x => x.id === it.cid);
        if (o && c) {
          const ob = soleBlock(o);
          if (ob && !hasBlockTokens(c.text)) ob.text = c.text;   // the production cell is a shared block: merging edits the block, for everyone who uses it
          else if (!ob) o.text = c.text;
          o.enabled = c.enabled; o.field = c.field;
        }
      } else if (it.op === 'added') {
        const tl = T[it.st][it.pos], idx = tl.findIndex(x => x.id === it.cid);
        const c = clone(tl[idx]);
        c.id = uid('c'); c.orig = c.text;
        let at = 0;
        for (let k = idx - 1; k >= 0; k--) { const bi = list.findIndex(x => x.title.toLowerCase() === tl[k].title.toLowerCase()); if (bi >= 0) { at = bi + 1; break; } }
        list.splice(at, 0, c);
      } else if (it.op === 'removed') {
        const bi = list.findIndex(x => x.id === it.oid);
        if (bi >= 0) list.splice(bi, 1);
      }
    } else if (it.kind === 'setting') {
      const [grp, key] = it.path.includes('.') ? it.path.split('.') : [null, it.path];
      if (grp) { base[grp][key] = clone(T[grp][key]); if (key === 'schema') stages.add(grp); } else { base[key] = T[key]; stages.add(ownerStage(base)); }
    } else if (it.kind === 'limits') {
      for (const [k, v] of Object.entries(T.L[it.st] || {})) base.L[it.st][k] = clone(v);
    }
  }
  // variables the copied text refers to must exist in the production template too
  for (const st of stages) for (const [k, v] of Object.entries(T.L[st] || {})) if (!base.L[st][k]) base.L[st][k] = clone(v);
  m.phase = 'done';
  m.applied = chosen.length;
}

/* ---------- push ---------- */
// m.phase: 'checking' (reading the row's current state) -> 'review' -> 'running' -> 'done' | 'error'
function pushState(T, m) {
  const snap = S.at[T.id];
  const mine = toAirtable(T);
  const newRow = !T.airtableId || T.orphan;      // the row does not exist in Airtable (yet): pushing creates it
  const keys = snap && !newRow ? changedKeys(mine, snap) : AT_FIELDS.filter(k => String(mine[k]).trim());
  const r = runChecks(T);
  const miss = missingOptions(T);                // ['gi'] when Generation Items has no option for this marketplace yet
  const prod = isProd(T.marketplace);
  const drift = !!(snap && !newRow && T.last && changedKeys(snap, T.last).length);
  const sbBad = sbBlockers(T);
  const sbPend = sbPending(sbScan());
  return { snap, mine, keys, r, miss, prod, drift, sbBad, sbPend, newRow };
}
function canPush(m) {
  const T = byId(m.tid);
  if (!T || m.phase !== 'review') return false;
  const p = pushState(T, m);
  if (p.r.err) return false;
  if (p.sbBad.length) return false;
  if (p.drift && !m.ack) return false;
  if (p.prod && m.publish && m.confirm.trim() !== T.marketplace) return false;
  return true;
}

// a server error -> what to tell the person (and what to do about it)
function errorHint(e) {
  const b = (e && e.body) || {};
  switch (e && e.code) {
    case 'RECORD_GONE': return tr('Airtable 里已经没有这一行了。刷新 Airtable 后，这个 prompt 会标成「Airtable 里已没有这一行」；再推送会新建一行。', 'This row is no longer in Airtable. After you refresh Airtable this prompt will be marked “No longer in Airtable”; pushing again creates a new row.');
    case 'OTHERS_PENDING': return tr('同一个 marketplace 里这几行还勾着 Publish：' + ((b.rows || []).map(r => r.name).join('、')) + '。sync-prompts 会把它们一起发布，所以先让对应的人处理（或在 Airtable 里取消勾选），再试。', 'These rows in the same marketplace still have Publish ticked: ' + ((b.rows || []).map(r => r.name).join(', ')) + '. sync-prompts would publish them too, so ask the people who own them to deal with it first (or untick them in Airtable), then try again.');
    case 'INVALID': return (b.details || []).join(tr('；', '; '));
    case 'NOT_ADMIN': return tr('只有 admin 账号能修改。你的账号只能查看。', 'Only admin accounts can change things. Your account can only look.');
    case 'NOT_ALLOWED': return tr('这个账号不能使用 Prompt Assistant。', 'This account cannot use Prompt Assistant.');
    case 'NOT_SIGNED_IN': return tr('登录已经过期，刷新页面重新登录。', 'Your sign-in has expired; refresh the page and sign in again.');
    default: return '';
  }
}

function pushStepsHTML(m) {
  return `<div class="steps">${m.steps.map(s => `<div class="step ${s.st}"><span class="si">${s.st === 'ok' ? ic('check') : s.st === 'run' ? ic('loader', 'spin') : s.st === 'err' ? ic('err') : '<i class="sd"></i>'}</span>
    <div><div class="sl">${esc(s.label)}</div>${s.note ? `<div class="sn2">${esc(s.note)}</div>` : ''}</div></div>`).join('')}</div>`;
}

/* ---------- link: numbers and lists -> variables ---------- */
const SRC_LABEL = trTable({ p: '文字', s: 'Schema', v: '校验', L: '变量' }, { p: 'Text', s: 'Schema', v: 'Validation', L: 'Variable' });
function linkSummary(plan) {
  const g = plan.groups.filter(x => x.on);
  return { nums: g.reduce((n, x) => n + x.nElig, 0), groups: g.length, lists: plan.lists.filter(x => x.on).length };
}
function linkGroupHTML(pg, i) {
  const fields = ['p', 's', 'v', 'L'].filter(w => w === 'L' ? !!(pg.vals.min.L != null || pg.vals.max.L != null) : pg.places.includes(w) || pg.vals.min[w] != null || pg.vals.max[w] != null);
  const valOf = w => limitRange({ min: pg.vals.min[w], max: pg.vals.max[w] });
  let conf = '';
  for (const b of ['min', 'max']) {
    if (!pg.conf[b]) continue;
    const opts = ['L', 'p', 's', 'v'].filter(w => pg.vals[b][w] != null);
    conf += `<div class="cfo"><span class="mut sm">${b === 'min' ? tr('下限', 'The lower limit') : tr('上限', 'The upper limit')}${tr('采用：', ' uses: ')}</span>${opts.map(w => `<label class="radio${pg.choices[b] === w ? ' on' : ''}"><input type="radio" name="cf-${i}-${b}" data-ch="link-pick" data-i="${i}" data-b="${b}" value="${w}" ${pg.choices[b] === w ? 'checked' : ''}>${SRC_LABEL[w]} <b>${pg.vals[b][w]}</b></label>`).join('')}</div>`;
  }
  return `<div class="lg${pg.on ? ' on' : ''}"><label class="lgh"><input type="checkbox" data-ch="link-group" data-i="${i}" ${pg.on ? 'checked' : ''}>
      <code>${esc(pg.field)}</code><span>${esc(M_LABEL[pg.metric] || pg.metric)}</span>
      <span class="lgv">${fields.map(w => `<span class="chip ${pg.conf.min || pg.conf.max ? 'w' : 'v'}">${SRC_LABEL[w]} ${esc(valOf(w))}</span>`).join('')}</span>
      ${pg.hasUnsup ? '<span class="badge warn" title="' + tr('校验里的这个键代码不读，不会被改动', 'The code does not read this key in the Validation, so it is left alone') + '">' + tr('含不生效的校验键', 'Has an ignored Validation key') + '</span>' : ''}</label>${conf}</div>`;
}

/* ---------- shared blocks: share a cell, the library ---------- */
function shareScopeSlug(m) {
  const T = byId(m.tid);
  if (m.kind === 'mp') return slugOf(T.base) || 'marketplace';
  const g = m.groupId ? groupById(m.groupId) : null;
  return g ? g.slug : (m.groupSlug || groupSlugOf(m.groupName));
}
function shareDefaults(m) {
  const T = byId(m.tid), cell = cellIn(T, m.stage, m.pos, m.cellId);
  if (!m.nameEdited && cell) m.name = blockNameFor(m.stage, m.pos, cell.title, shareScopeSlug(m));
  const next = {};
  for (const c of shareCandidates(m)) next[c.U.id] = c.U.id in m.pick ? m.pick[c.U.id] : (c.same && !c.already);
  m.pick = next;
}
function shareState(T, stage, pos, cell, over) {
  const g = S.groups.find(x => x.members.includes(T.id));
  const m = Object.assign({ type: 'share', tid: T.id, stage, pos, cellId: cell.id, kind: pos === 'optim' ? 'group' : 'mp', groupId: g ? g.id : '', groupName: '', groupSlug: '', name: '', nameEdited: false, pick: {} }, over || {});
  shareDefaults(m);
  return m;
}
function shareProblem(m) {
  const T = byId(m.tid), cell = cellIn(T, m.stage, m.pos, m.cellId);
  if (!cell) return tr('找不到这一格', 'Cell not found');
  if (hasBlockTokens(cell.text)) return tr('这一格里已经引用了共享块，先把它展开成文字。', 'This cell already references a shared block; turn that into text first.');
  if (m.kind === 'group' && !m.groupId) {
    if (!m.groupName.trim()) return tr('请给新分组起个名字', 'Give the new group a name');
    if (!/^[a-z0-9_]+$/.test(m.groupSlug || groupSlugOf(m.groupName))) return tr('分组代号只能用小写字母、数字、下划线（它会出现在共享块的名字里）', 'A group code can only use lowercase letters, digits and underscores (it appears in the shared block\'s name)');
  }
  if (!validBlockName(m.name)) return tr('名字格式：@call1·system_prompt·格子名·范围（4 段，小写字母 / 数字 / 下划线，用「·」分隔）', 'Name format: @call1·system_prompt·cell_name·scope (4 parts: lowercase letters / digits / underscores, separated by “·”)');
  if (blockByName(m.name)) return tr('已经有一个叫这个名字的共享块', 'A shared block with this name already exists');
  return '';
}
function shareMembersHTML(m) {
  const T = byId(m.tid);
  const cands = shareCandidates(m);
  const mine = cellIn(T, m.stage, m.pos, m.cellId);
  const head = `<div class="memb-w"><label class="memb on"><input type="checkbox" checked disabled><b>${esc(T.name)}</b><span class="badge ${isProd(T.marketplace) ? 'prod' : 'test'}">${isProd(T.marketplace) ? tr('生产', 'Prod') : tr('测试', 'Test')}</span><span class="badge">${tr('当前', 'Current')}</span><span class="mut sm">${tr('这一格的文字就是共享块的内容', 'This cell\'s text becomes the content of the shared block')}</span></label></div>`;
  if (!cands.length) return head + `<div class="empty-s">${m.kind === 'mp' ? tr('这个 marketplace 下没有别的 prompt 有同名的格子。', 'No other prompt in this marketplace has a cell with this name.') : tr('没有别的 prompt 有同名的格子。', 'No other prompt has a cell with this name.')}${tr('共享块先只有当前这一个 prompt 在用；以后在别的 prompt 里用「插入共享块…」加进去。', ' For now only this prompt uses the shared block; add it to other prompts later with “Insert shared block…”.')}</div>`;
  return head + cands.map(c => {
    const on = !!m.pick[c.U.id];
    const test = !isProd(c.U.marketplace);
    const state = c.already ? `<span class="badge blk">${tr('已经是共享块 ', 'Already the shared block ')}${esc(c.already.name)}</span>`
      : c.same ? '<span class="okt">✓ ' + tr('文字一致', 'same text') + '</span>' : '<span class="badge warn">' + tr('文字不一样 · 会被这一格覆盖', 'different text · will be overwritten by this cell') + '</span>';
    const diff = !c.already && !c.same ? `<details class="memb-d"><summary>${tr('看差异', 'Show the difference')}</summary><div class="diff">${diffRender(diffLines(resolveVars(c.cell.text, c.U, m.stage), resolveVars(mine.text, T, m.stage)))}</div></details>` : '';
    return `<div class="memb-w"><label class="memb${on ? ' on' : ''}"><input type="checkbox" data-ch="share-pick" data-tid="${c.U.id}" ${on ? 'checked' : ''} ${c.already ? 'disabled' : ''}>
      <b>${esc(c.U.name)}</b><span class="badge ${test ? 'test' : 'prod'}">${test ? tr('测试', 'Test') : tr('生产', 'Prod')}</span><span class="mut sm">${esc(c.U.marketplace)}</span>${state}</label>${diff}</div>`;
  }).join('');
}
function applyShareFromModal(m) {
  const T = byId(m.tid), cell = cellIn(T, m.stage, m.pos, m.cellId);
  const members = shareCandidates(m).filter(c => m.pick[c.U.id] && !c.already).map(c => ({ U: c.U, cell: c.cell }));
  const b = applyShare({
    T, stage: m.stage, pos: m.pos, cell, kind: m.kind, groupId: m.kind === 'group' ? m.groupId : '', groupName: m.groupName.trim(),
    groupSlug: m.groupSlug || groupSlugOf(m.groupName), name: m.name, members,
  });
  return { b, n: members.length + 1 };
}

function libState(over) {
  return Object.assign({ type: 'library', tab: 'blocks', sel: (S.blocks[0] || {}).id || null, pvTid: null, armDel: false, armPush: false, gname: '', gslug: '' }, over || {});
}
function libListHTML(m) {
  const item = b => {
    const tpls = usedTemplates(blockUsers(b));
    const dirty = tpls.filter(t => status(t).k === 'dirty').length;
    return `<button class="lib-i${m.sel === b.id ? ' on' : ''}" data-act="lib-sel" data-bid="${b.id}"><code>${esc(b.name)}</code>
      <span class="mut sm">${esc(blockWhere(b))} · # ${esc(b.title || tr('无标题', 'untitled'))} · ${tr(tpls.length + ' 个 prompt', tpls.length + ' ' + plural(tpls.length, 'prompt', 'prompts'))}${dirty ? ` · <span class="badt2">${tr(dirty + ' 个待推送', dirty + ' to push')}</span>` : ''}</span></button>`;
  };
  const mp = S.blocks.filter(b => b.kind === 'mp'), gp = S.blocks.filter(b => b.kind === 'group');
  return (mp.length ? `<div class="lib-h">${tr('跟着 marketplace', 'By marketplace')} <span class="count">${mp.length}</span></div>${mp.map(item).join('')}` : '')
    + (gp.length ? `<div class="lib-h">${tr('跟着分组', 'By group')} <span class="count">${gp.length}</span></div>${gp.map(item).join('')}` : '')
    + (!S.blocks.length ? '<div class="empty-s">' + tr('还没有共享块。在任意一格底部点「设为共享块…」，或看「建议」。', 'No shared blocks yet. Click “Make a shared block…” under any cell, or see “Suggestions”.') + '</div>' : '');
}
function libAuxHTML(m) {
  const b = blockById(m.sel);
  if (!b) return '';
  const users = blockUsers(b);
  const tpls = usedTemplates(users);
  const probs = blockProblems(b);
  const pvT = (m.pvTid && tpls.find(t => t.id === m.pvTid)) || tpls[0];
  const pvU = pvT && users.find(u => u.T === pvT);
  const rows = users.map(u => {
    const st = status(u.T);
    return `<tr><td><b>${esc(u.T.name)}</b> <span class="mut">${u.T.code ? '#' + u.T.code : tr('新', 'new')}</span></td><td>${esc(whereLabel(u.stage, u.pos))} · # ${esc(u.cell.title || '')}${u.sole ? '' : ' <span class="badge">' + tr('夹在文字中间', 'in the middle of text') + '</span>'}</td>
      <td><span class="stchip ${st.k}"><i class="dot ${st.k}"></i>${st.label}</span></td><td class="nw"><button class="btn xs" data-act="lib-goto" data-tid="${u.T.id}" data-cell="${u.cell.id}">${tr('打开这一格', 'Open this cell')}</button></td></tr>`;
  }).join('');
  const nDirty = tpls.filter(t => status(t).k === 'dirty').length;
  const cands = applyCandidates(b);
  const pickOf = c => ((m.applyPick || {})[b.id + ':' + c.U.id] !== undefined ? m.applyPick[b.id + ':' + c.U.id] : c.state === 'same' || c.state === 'none');
  const nPick = cands.filter(c => c.state !== 'other' && pickOf(c)).length;
  const STATE = { same: '<span class="okt">✓ ' + tr('文字一致，直接换成引用', 'same text; swapped for the reference') + '</span>', diff: '<span class="badge warn">' + tr('文字不一样 · 会被共享块覆盖', 'different text · will be overwritten by the shared block') + '</span>', none: '<span class="mut">' + tr('没有这一格 · 会新加一格', 'no such cell · a cell will be added') + '</span>', other: '<span class="badge blk">' + tr('这一格已经是别的共享块', 'this cell is already another shared block') + '</span>' };
  const applyHTML = cands.length ? `<div class="pb-h">${ic('plus')}${tr('范围内还没用上它的 prompt（' + cands.length + '）', 'Prompts in scope that do not use it yet (' + cands.length + ')')}</div>
    <div class="mut sm">${esc(scopeLabel(b))}${tr('。选一些，一键把这个共享块放进去（可以用 Ctrl+Z 撤销）。', '. Pick some and put this shared block into them in one click (Ctrl+Z undoes it).')}</div>
    <div class="membs">${cands.map(c => `<div class="memb-w"><label class="memb${pickOf(c) ? ' on' : ''}"><input type="checkbox" data-ch="lib-apick" data-tid="${c.U.id}" ${pickOf(c) && c.state !== 'other' ? 'checked' : ''} ${c.state === 'other' ? 'disabled' : ''}>
        <b>${esc(c.U.name)}</b><span class="badge ${isProd(c.U.marketplace) ? 'prod' : 'test'}">${isProd(c.U.marketplace) ? tr('生产', 'Prod') : tr('测试', 'Test')}</span>${STATE[c.state]}</label>${c.state === 'diff' ? `<details class="memb-d"><summary>${tr('看差异', 'Show the difference')}</summary><div class="diff">${diffRender(diffLines(b.pos === 'schema' ? schemaText(c.U, b.stage) : resolveVars(c.cell.text, c.U, b.stage), b.pos === 'schema' ? resolveLimitTokens(resolveBlock(b.name, c.U, b.stage), c.U, b.stage) : resolveBlock(b.name, c.U, b.stage)))}</div></details>` : ''}</div>`).join('')}</div>
    <div class="lib-acts"><button class="btn primary" data-act="lib-apply" ${nPick ? '' : 'disabled'}>${ic('link')}${tr('应用到所选（' + nPick + '）', 'Apply to the selected (' + nPick + ')')}</button></div>` : '';
  return `${probs.length ? `<div class="bprob">${probs.map(p => `<div class="errline ${p.sev === 'error' ? '' : 'warn'}">${ic(p.sev === 'error' ? 'err' : 'warn')}${esc(p.text)}</div>`).join('')}</div>` : ''}
    <div class="pb-h">${ic('list')}${tr('用到它的 prompt（' + tpls.length + '）', 'Prompts that use it (' + tpls.length + ')')}</div>
    <div class="tablewrap"><table class="lt"><thead><tr><th>Prompt</th><th>${tr('在哪一格', 'In which cell')}</th><th>${tr('和 Airtable', 'Vs Airtable')}</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="mut">' + tr('还没有任何 prompt 在用它。', 'No prompt uses it yet.') + '</td></tr>'}</tbody></table></div>
    ${applyHTML}
    ${pvT ? `<div class="pb-h">${ic('eye')}${tr('在「', 'In “')}<select class="sel xs" data-ch="lib-pv">${tpls.map(t => `<option value="${t.id}"${t === pvT ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select>${tr('」里，它展开后是：', '” it expands to:')}</div>
      <pre class="pv-pre plain">${esc(resolveBlock(b.name, pvT, pvU.stage) == null ? tr('（这个 prompt 不在它的范围里）', '(this prompt is outside its scope)') : resolveBlock(b.name, pvT, pvU.stage))}</pre>` : ''}
    <div class="lib-acts"><button class="btn ${m.armPush ? 'primary' : ''}" data-act="lib-push-all" ${nDirty && !m.pushing ? '' : 'disabled'}>${m.pushing ? ic('loader', 'spin') + tr('正在推送…', 'Pushing…') : ic('upload') + (m.armPush ? tr('再点一次：确认推送 ' + nDirty + ' 个', 'Click again to confirm: push ' + nDirty) : tr('把受影响的 ' + nDirty + ' 个一起推到 Airtable', 'Push the ' + nDirty + ' affected to Airtable together'))}</button>
      <span class="sp"></span>
      <button class="btn danger${m.armDel ? ' arm' : ''}" data-act="lib-delete">${ic('trash')}${m.armDel ? tr('再点一次：确认删除', 'Click again to confirm the deletion') : tr('删除这个共享块', 'Delete this shared block')}</button></div>
    ${m.pushResult ? `<div class="pblock"><div class="pb-h">${ic('check')}${tr('刚才的批量推送：推了 ' + m.pushResult.pushed.length + ' 个' + (m.pushResult.skipped.length ? '，跳过 ' + m.pushResult.skipped.length + ' 个' : ''), 'The batch push just now: pushed ' + m.pushResult.pushed.length + (m.pushResult.skipped.length ? ', skipped ' + m.pushResult.skipped.length : ''))}</div>${m.pushResult.skipped.map(([t, why]) => `<div class="mut sm">• ${esc(t.name)}${tr('：', ': ')}${esc(why)}</div>`).join('')}</div>` : ''}
    <div class="mut sm">${tr('推送只写 Airtable，不 Publish；生产 marketplace 要到各自的页面 Publish。会跳过检查有错误、Airtable 被人改过、源有冲突的 prompt。删除共享块 = 在每个 prompt 里把引用展开成文字，内容不丢。', 'A push only writes Airtable and does not Publish; a production marketplace is published from its own page. Prompts whose checks have errors, that were changed in Airtable, or whose source has a conflict are skipped. Deleting a shared block = turning the reference into text in every prompt; nothing is lost.')}</div>`;
}
function libDetailHTML(m) {
  const b = blockById(m.sel);
  if (!b) return '<div class="empty-s">' + tr('从左边选一个共享块。', 'Pick a shared block on the left.') + '</div>';
  return `<div class="lib-dh"><label class="fld"><span>${tr('名字（改名会同步到所有用到它的格子）', 'Name (renaming updates every cell that uses it)')}</span><input class="inp mono" data-ch="lib-name" value="${esc(b.name)}" spellcheck="false"></label>
      <div class="mut sm">${esc(scopeLabel(b))} · ${esc(blockWhere(b))} · ${tr('对应格子「# ' + esc(b.title || '无标题') + '」', 'cell “# ' + esc(b.title || 'untitled') + '”')}</div></div>
    <div class="pb-h">${ic('pencil')}${tr('共享内容', 'Shared text')} <small class="mut">${tr('在这里改，所有用到它的 prompt 一起变', 'Edit it here; every prompt that uses it changes')}</small></div>
    <div class="ed blk"><pre class="bd" aria-hidden="true">${hlBlock(b.text, b.pos)}</pre><textarea data-in="lib-text" spellcheck="false" rows="6">\n${esc(b.text)}</textarea></div>
    <div class="mut sm">${tr('里面可以写 ⟦limit:…⟧ / ⟦fields:…⟧ 变量：每个 prompt 会用自己的 Schema 和长度展开它。', 'You can use ⟦limit:…⟧ / ⟦fields:…⟧ variables inside: each prompt expands them with its own Schema and lengths.')}</div>
    <div id="lib-aux">${libAuxHTML(m)}</div>`;
}
function libGroupsHTML(m) {
  const groups = S.groups.map(g => {
    const blocks = S.blocks.filter(b => b.kind === 'group' && b.key === g.id);
    const members = g.members.map(id => byId(id)).filter(Boolean);
    const addables = S.tpls.filter(t => !g.members.includes(t.id));
    return `<div class="grp"><div class="grp-h"><b>${esc(g.name)}</b><code>${esc(g.slug)}</code><span class="mut sm">${tr(members.length + ' 个 prompt · ' + blocks.length + ' 个共享块', members.length + ' ' + plural(members.length, 'prompt', 'prompts') + ' · ' + blocks.length + ' ' + plural(blocks.length, 'shared block', 'shared blocks'))}</span></div>
      <div class="chiprow">${members.map(t => `<span class="wl"><i class="dot ok"></i>${esc(t.name)}<button class="x" data-act="grp-rm" data-gid="${g.id}" data-tid="${t.id}" aria-label="${tr('移出 ', 'Remove ')}${esc(t.name)}">${ic('x')}</button></span>`).join('') || '<span class="mut">' + tr('还没有成员', 'No members yet') + '</span>'}</div>
      <div class="grp-a"><select class="sel xs" data-ch="grp-add" data-gid="${g.id}"><option value="">${tr('加一个 prompt 进来…', 'Add a prompt…')}</option>${addables.map(t => `<option value="${t.id}">${esc(t.name)}${isProd(t.marketplace) ? '' : tr('（测试）', ' (test)')}</option>`).join('')}</select>
        <button class="btn xs" data-act="grp-apply" data-gid="${g.id}" ${blocks.length && members.length ? '' : 'disabled'} title="${tr('把这个分组的每个共享块放进每个成员里（只动「文字一致」和「没有这一格」的，不覆盖你写过的不同文字）', 'Put every shared block of this group into every member (only where the text is the same or the cell is missing; different text you wrote is never overwritten)')}">${ic('link')}${tr('把共享块应用到全部成员', 'Apply the shared blocks to all members')}</button>
        <button class="btn xs danger" data-act="grp-del" data-gid="${g.id}" ${blocks.length ? 'disabled title="' + tr('分组里还有共享块，先删掉它们', 'The group still has shared blocks; delete them first') + '"' : ''}>${ic('trash')}${tr('删除分组', 'Delete group')}</button></div></div>`;
  }).join('');
  return `<div class="mnote">${tr('分组 = 你自己挑的一组 prompt（不一定同一个 marketplace）。<b>分组共享块</b>在这组 prompt 里共用。比如 Optimization preferences 里的「ATTRIBUTE → BENEFIT REFERENCE」，所有生产 prompt 用同一份。', 'A group = a set of prompts you pick yourself (not necessarily in one marketplace). A <b>group shared block</b> is shared across them. For example the “ATTRIBUTE → BENEFIT REFERENCE” cell in Optimization preferences: every production prompt uses the same one.')}</div>
    ${groups || '<div class="empty-s">' + tr('还没有分组。', 'No groups yet.') + '</div>'}
    <div class="grp new"><div class="grp-h"><b>${tr('新建分组', 'New group')}</b></div><div class="grp-a"><input class="inp" data-in="grp-name" placeholder="${tr('分组名，例如 全部生产 prompt', 'Group name, e.g. All production prompts')}" value="${esc(m.gname)}"><input class="inp mono" data-in="grp-slug" placeholder="${tr('代号 all_prod', 'code all_prod')}" value="${esc(m.gslug)}"><button class="btn primary" id="grp-new-go" data-act="grp-new" ${m.gname.trim() ? '' : 'disabled'}>${ic('plus')}${tr('新建', 'New')}</button></div>
    <div class="mut sm">${tr('代号只会出现在共享块的名字里（@call1·optimization_preferences·…·<b>代号</b>），只能用小写字母、数字、下划线。', 'The code only appears in the shared block\'s name (@call1·optimization_preferences·…·<b>code</b>); lowercase letters, digits and underscores only.')}</div></div>`;
}
function libSuggestHTML() {
  const list = shareSuggestions();
  if (!list.length) return '<div class="empty-s">' + tr('没有发现「一字不差、却各存一份」的格子。', 'No cells found that are word-for-word identical yet stored separately.') + '</div>';
  return `<div class="mnote">${tr('这些格子在多个 prompt 里<b>一字不差</b>，却各存了一份。做成共享块后，以后改一处就够了。', 'These cells are <b>word-for-word identical</b> in several prompts, yet each prompt stores its own copy. Make them a shared block and you only have to change one place from now on.')}</div>` + list.map((s, i) => `<div class="sug">
      <div class="sug-h"><b># ${esc(s.title)}</b><span class="badge">${esc(whereLabel(s.stage, s.pos))}</span><span class="badge ${s.kind === 'mp' ? '' : 'blk'}">${s.kind === 'mp' ? tr('同一个 marketplace', 'same marketplace') : tr('跨 marketplace → 用分组', 'across marketplaces → use a group')}</span><span class="sp"></span>
        <button class="btn xs primary" data-act="sugg-share" data-i="${i}">${ic('link')}${tr('建立共享块…', 'Create a shared block…')}</button></div>
      <div class="mut sm">${tr(s.users.length + ' 个 prompt：', s.users.length + ' ' + plural(s.users.length, 'prompt', 'prompts') + ': ')}${s.users.map(u => esc(u.T.name)).join(tr('、', ', '))} · ${fmt(s.text.length)} ${tr('字符', 'characters')}</div>
      <div class="ci-p">${esc(s.text.replace(/\s+/g, ' ').slice(0, 180))}</div></div>`).join('');
}

/* ---------- Call 1 -> Call 2 reference picker ---------- */
function c2CellOptions(T, sel) {
  return `<option value=""${!sel ? ' selected' : ''}>${tr('自动选对应的格子', 'Pick the matching cell automatically')}</option>${T.c2.system.map(c => `<option value="${c.id}"${sel === c.id ? ' selected' : ''}>${esc('# ' + (c.title || tr('无标题', 'untitled')))}</option>`).join('')}`;
}
function crossRows(T, m) {
  const ci = crossInfo(T);
  if (!ci) return [];
  return ci.rows.filter(r => (m.path ? r.node.path === m.path : r.state === 'unused' || r.state === 'word'));
}

/* ---------- storage (Supabase) + deleting a prompt ---------- */
const SB_STATE = {
  get clean() { return ['ok', tr('已保存', 'Saved')]; }, get dirty() { return ['warn', tr('我改过 · 还没保存', 'I changed it · not saved yet')]; }, get new() { return ['warn', tr('还没存过', 'Never saved')]; },
  get behind() { return ['info', tr('别人保存了新版本', 'Someone saved a newer version')]; }, get conflict() { return ['bad', tr('冲突：我和别人都改过', 'Conflict: both of us changed it')]; }, get gone() { return ['bad', tr('别人把它删掉了', 'Someone deleted it')]; },
};

function sbChipState(T) {
  const scan = sbScan();
  const n = s => scan.filter(d => d.state === s).length;
  const mine = T ? scan.find(d => d.key === 'prompt:' + T.id) : null;
  if (S.sb.saving) return { k: 'run', text: tr('保存中…', 'Saving…'), title: tr('正在把源写进 Supabase', 'Writing the source to Supabase') };
  if (S.sb.err) return { k: 'bad', text: tr('保存失败 · 点这里看', 'Save failed · click to see'), title: S.sb.err };
  if (n('conflict') + n('gone')) return { k: 'bad', text: tr('源有冲突 · ', 'Source conflict · ') + (n('conflict') + n('gone')), title: tr('有文档在别处也被改过：点开选「拉取」还是「以我的为准」', 'A document was also changed elsewhere: open this to choose Pull or Keep mine') };
  if (n('behind')) return { k: 'info', text: tr('Supabase 有新版本 · ', 'Newer version in Supabase · ') + n('behind'), title: tr('别人保存了新版本，点开拉取', 'Someone saved a newer version; open this to pull it') };
  const p = n('dirty') + n('new');
  if (p) return { k: 'dirty', text: tr('未保存 · ', 'Unsaved · ') + p + (S.sb.auto ? tr('（自动保存中）', ' (autosaving)') : ''), title: S.sb.auto ? tr('停下来约 1 秒后自动保存到 Supabase', 'Saved to Supabase about a second after you stop typing') : tr('自动保存关着：点开手动保存', 'Autosave is off: open this to save by hand') };
  return { k: 'ok', text: tr('源已存 Supabase', 'Source saved in Supabase') + (mine ? ' · rev ' + mine.rev : ''), title: tr('带变量的源存在 Supabase。点开看详情。', 'The source, with its variables, is stored in Supabase. Open for details.') };
}
function sbChipHTML(T) {
  if (S.readOnly) return `<span class="sbchip ok" title="${tr('只读：这个账号不能修改', 'Read-only: this account cannot change anything')}">${ic('db')}${tr('只读', 'Read-only')}</span>`;
  const s = sbChipState(T);
  const dot = { ok: 'ok', dirty: 'dirty', run: 'dirty', bad: 'drift', info: 'new' }[s.k];
  return `<button class="sbchip ${s.k}" data-act="sb-open" title="${esc(s.title)}">${ic('db')}<i class="dot ${dot}"></i>${esc(s.text)}</button>`;
}

function storeRowHTML(d) {
  const st = SB_STATE[d.state];
  const rem = d.remote;
  let act = '';
  if (d.state === 'dirty' || d.state === 'new') act = `<button class="btn xs" data-act="sb-save">${tr('保存', 'Save')}</button>`;
  else if (d.state === 'behind') act = `<button class="btn xs primary" data-act="sb-pull" data-key="${esc(d.key)}">${tr('拉取', 'Pull')}</button>`;
  else if (d.state === 'conflict') act = `<button class="btn xs" data-act="sb-pull" data-key="${esc(d.key)}" title="${tr('放弃我这边没保存的改动，用别人的', 'Drop my unsaved changes and use theirs')}">${tr('拉取（放弃我的）', 'Pull (drop mine)')}</button><button class="btn xs" data-act="sb-over" data-key="${esc(d.key)}" title="${tr('我的覆盖在别人的上面', 'Mine goes over theirs')}">${tr('以我的为准', 'Keep mine')}</button>`;
  else if (d.state === 'gone') act = `<button class="btn xs" data-act="sb-over" data-key="${esc(d.key)}" title="${tr('重新创建这份文档', 'Create this document again')}">${tr('重新保存', 'Save again')}</button><button class="btn xs" data-act="sb-drop" data-key="${esc(d.key)}" title="${tr('我这边也不要了（不会动 Airtable）', 'I do not want mine either (Airtable is not touched)')}">${tr('丢弃我这份', 'Discard mine')}</button>`;
  return `<tr class="${d.state === 'conflict' || d.state === 'gone' ? 'mm' : ''}"><td><span class="badge">${SB_KIND[d.kind]}</span></td><td class="mono sbk">${esc(d.label)}</td><td class="nw">${d.rev || '—'}</td>
    <td class="nw">${d.size < 1024 ? d.size + ' B' : (d.size / 1024).toFixed(1) + ' KB'}</td><td><span class="badge ${st[0]}">${st[1]}</span></td>
    <td class="nw mut sm">${rem ? esc(rem.by || '—') + (rem.at ? ' · ' + esc(String(rem.at).slice(0, 16).replace('T', ' ')) : '') : '—'}</td><td class="nw">${act}</td></tr>`;
}

// stop-gap check before a production prompt is taken offline: type the marketplace
function delRetireOk(m) {
  const T = byId(m.tid);
  if (!T) return false;
  return !isProd(T.marketplace) || m.retireConfirm.trim() === T.marketplace;
}
const activeText = active => (active || []).map(a => a.prompt_code + ' v' + a.version).join(tr('、', ', '));

const MODALS = {
  scope(m) {
    return {
      title: tr('Scope · 这个 prompt 适用于哪些类目', 'Scope · which categories this prompt applies to'), plain: 'Scope', wide: true,
      body: `<div class="mnote">${tr('选 All = 所有类目的兜底；也可以只选具体的 Category / Item Type（具体的优先于 All）。', 'Choose All = the catch-all for every category; or pick specific Categories / Item Types only (a specific one wins over All).')}</div>
        <div class="searchbox">${ic('search')}<input class="inp" data-in="scope-q" data-autofocus placeholder="${tr('搜索类目…', 'Search categories…')}" value="${esc(m.q)}"></div>
        <div class="sel-sum" id="scope-sum">${scopeSumHTML(m)}</div><div class="slist" id="scope-list">${scopeListHTML(m)}</div>`,
      foot: '<button class="btn" data-act="modal-close">' + tr('取消', 'Cancel') + '</button><button class="btn primary" data-act="scope-apply">' + tr('应用', 'Apply') + '</button>',
    };
  },

  wl(m) {
    const name = m.kind === 'facts' ? 'Fact for AI' : m.kind === 'req' ? 'Required Any Of' : 'Attributes for AI';
    return {
      title: tr('选择 ' + name, 'Choose ' + name), plain: name,
      body: `<div class="mnote">${m.kind === 'req'
        ? tr('只能从这个 prompt 的 Fact for AI 白名单里选。选了的话，产品里至少要有其中一项有值才会调用 AI，否则标成 Missing Info、不调用。一项都不选 = 没有要求，每个产品都会调用。', 'You can only pick from the Fact for AI whitelist of this prompt. If you pick any, a product needs at least one of them to have a value for the AI to be called; otherwise it is marked Missing Info and the AI is not called. Pick none = no requirement: the AI is called for every product.')
        : tr('这是真实的字段清单（来自 Airtable 的 ' + (m.kind === 'facts' ? 'Fact Fields' : 'Attribute Fields') + ' 表），不用手打字段名。', 'This is the real field list (from the Airtable ' + (m.kind === 'facts' ? 'Fact Fields' : 'Attribute Fields') + ' table); no need to type field names by hand.')}</div>
        <div class="searchbox">${ic('search')}<input class="inp" data-in="wl-q" data-autofocus placeholder="${tr('搜索字段名…', 'Search field names…')}" value="${esc(m.q)}"></div>
        <div class="slist" id="wl-list">${wlListHTML(m)}</div>`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" data-act="wl-apply">${tr('应用（', 'Apply (')}<span id="wl-n">${m.sel.length}</span>${tr('）', ')')}</button>`,
    };
  },

  copycell(m) {
    const T = byId(m.tid);
    const target = m.replaceId ? (T[m.stage][m.pos] || []).find(c => c.id === m.replaceId) : null;
    const n = copySelected(m).length;
    return {
      title: target ? tr('用其它模板的版本替换「# ' + esc(target.title || '无标题') + '」', 'Replace “# ' + esc(target.title || 'untitled') + '” with another prompt\'s version') : tr('从其它模板复制格子', 'Copy cells from another prompt'), plain: tr('复制格子', 'Copy cells'), wide: true,
      body: `<div class="mnote">${target ? tr('选一个模板里的同名（或相近）的格子，用它的内容替换这一格。', 'Pick the cell with the same (or a similar) name in a prompt and replace this cell with its content.') : tr('勾选要复制的格子，加到「<b>' + esc(T.name) + '</b> · ' + whereLabel(m.stage, m.pos) + '」。可以多选，也可以按模板整批勾。', 'Tick the cells to copy; they are added to “<b>' + esc(T.name) + '</b> · ' + whereLabel(m.stage, m.pos) + '”. You can pick several, or tick a whole prompt at once.')}
          ${tr('格子里的变量会按来源模板展开成当前的值，所以复制过来的是完整的文字。', ' The variables in a cell are expanded with the source prompt\'s current values, so what is copied is complete text.')}</div>
        <div class="copytop"><div class="searchbox">${ic('search')}<input class="inp" data-in="copy-q" data-autofocus placeholder="${tr('搜索标题或内容…', 'Search titles or content…')}" value="${esc(m.q)}"></div>
          <label class="chk"><input type="checkbox" data-ch="copy-scope" ${m.all ? 'checked' : ''}>${tr('也显示其它位置的格子', 'Also show cells from other places')}</label></div>
        <div class="copylist" id="copy-list">${copyListHTML(m)}</div>`,
      foot: `<div class="copyfoot" id="copy-foot">${copyFootHTML(m)}</div><span class="sp"></span><button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" id="copy-go" data-act="copy-go" ${n ? '' : 'disabled'}>${target ? tr('替换', 'Replace') : tr('复制', 'Copy')}${n ? tr('（' + n + '）', ' (' + n + ')') : ''}</button>`,
    };
  },

  fork(m) {
    const T = byId(m.tid);
    const prob = forkProblem(m);
    const mp = T.base + '-' + m.suffix.trim();
    const n = allCells(T).length;
    const nBlk = new Set();
    eachCell(T, c => blockTokensIn(c.text).forEach(t => nBlk.add(t.name)));
    return {
      title: tr('Fork 成测试', 'Fork as test'), plain: 'Fork',
      body: `<div class="mnote">${tr('从「<b>' + esc(T.name) + '</b>」' + (isProd(T.marketplace) ? '（生产）' : '') + '复制出一份测试。生产这一行完全不动；测试做好之后，用「合回生产」把有用的几格改动搬回去。', 'Make a test copy of “<b>' + esc(T.name) + '</b>”' + (isProd(T.marketplace) ? ' (production)' : '') + '. The production row is left completely alone; when the test is good, use “Merge back to production” to move the useful changes back.')}</div>
        <label class="fld"><span>${tr('测试 marketplace 名', 'Test marketplace name')}</span><div class="mpname"><span class="pre">${esc(T.base)}-</span><input class="inp" data-in="fork-suffix" data-autofocus value="${esc(m.suffix)}" placeholder="${tr('例如 test0930 或你的名字', 'e.g. test0930 or your name')}"></div></label>
        <div class="fmsg ${prob ? 'bad' : 'ok'}" id="fork-msg">${prob ? esc(prob) : tr('将使用「' + esc(mp) + '」', 'Will use “' + esc(mp) + '”')}</div>
        ${nBlk.size ? `<div class="pblock"><div class="pb-h">${ic('link')}${tr('共享块（' + nBlk.size + ' 个）', 'Shared blocks (' + nBlk.size + ')')}</div><div class="mut sm">${Array.from(nBlk).map(esc).join(tr('、', ', '))}</div>
          <label class="chk"><input type="checkbox" data-ch="fork-keep" ${m.keepShared ? 'checked' : ''}>${tr('测试副本继续共享这些块', 'The test copy keeps sharing these blocks')}</label>
          <div class="mut sm">${m.keepShared ? tr('继续共享：在测试里改共享块，生产和别的 prompt 也会一起变 —— 做不了「只在测试里试」。', 'Keep sharing: editing a shared block in the test changes production and the other prompts too — you cannot “try it in the test only”.') : tr('默认：测试副本里它们变成各自的本地文字。改测试不会影响生产；做好后用「合回生产」搬回去，那时才会改到共享块。', 'Default: in the test copy they become local text. Editing the test does not affect production; when done, “Merge back to production” moves it back, and only then are the shared blocks changed.')}</div></div>` : ''}
        <div class="willdo"><div class="wd"><span class="ok">${ic('check')}</span><div>${tr('复制 ' + n + ' 个格子和全部设置（白名单、Schema、长度变量、模型）', 'Copy ' + n + ' ' + plural(n, 'cell', 'cells') + ' and all settings (whitelist, Schema, length variables, model)')}</div></div>
          <div class="wd"><span class="add">${ic('plus')}</span><div>${tr('Airtable：在 Prompt Manager、Generation Items 两张表里新增 Marketplace 选项「', 'Airtable: add the Marketplace option “')}<span id="fork-mp">${esc(mp)}</span>${tr('」', '” in the Prompt Manager and Generation Items tables')}</div></div>
          <div class="wd"><span class="add">${ic('plus')}</span><div>${tr('Supabase：登记这个 marketplace（Publish 时自动完成）', 'Supabase: register this marketplace (done automatically on Publish)')}</div></div>
          <div class="wd"><span class="ok">${ic('check')}</span><div>${tr('测试时：在 Product Content Generation 里选「Other…」，输入这个名字就能用测试 prompt 生成', 'To test: in the Product Content Generation pick “Other…” and type this name to generate with the test prompt')}</div></div></div>`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" id="fork-go" data-act="fork-go" ${prob ? 'disabled' : ''}>${tr('创建测试模板', 'Create the test prompt')}</button>`,
    };
  },

  promote(m) {
    const T = byId(m.tid), base = byId(m.base);
    if (m.phase === 'done') {
      return {
        title: tr('已合回生产模板', 'Merged back to the production prompt'), plain: tr('合回生产', 'Merge back'),
        body: `<div class="done-box">${ic('check')}<div><b>${tr('已把 ' + m.applied + ' 项改动应用到「' + esc(base.name) + '」。', 'Applied ' + m.applied + ' ' + plural(m.applied, 'change', 'changes') + ' to “' + esc(base.name) + '”.')}</b><div class="mut">${tr('这只改了工具里的生产模板，Airtable 里的生产那一行还没动。要让它生效，到生产模板里「推到 Airtable」并 Publish。', 'This only changed the production prompt in the tool; the production row in Airtable has not been touched. To make it take effect, open the production prompt, “Push to Airtable” and Publish.')}</div></div></div>`,
        foot: `<button class="btn" data-act="modal-close">${tr('留在这里', 'Stay here')}</button><button class="btn primary" data-act="promote-goto">${tr('去看生产模板', 'Go to the production prompt')}</button>`,
      };
    }
    const nOn = m.items.filter(i => i.on).length;
    const OP = { modified: [tr('改动', 'Changed'), 'warn'], added: [tr('新增', 'Added'), 'ok'], removed: [tr('删除', 'Removed'), 'bad'] };
    return {
      title: tr('合回生产：「' + esc(T.name) + '」→「' + esc(base.name) + '」', 'Merge back to production: “' + esc(T.name) + '” → “' + esc(base.name) + '”'), plain: tr('合回生产', 'Merge back'), wide: true,
      body: m.items.length ? `<div class="mnote">${tr('勾选要搬回生产模板的改动。没勾的保持生产原样。Airtable 的生产行此时不会被改动。', 'Tick the changes to move back into the production prompt. Anything unticked stays as production has it. The production row in Airtable is not touched at this point.')}</div>
        <div class="plist">${m.items.map(it => {
          const ops = diffLines(it.kind === 'setting' && /Schema|Validation/.test(it.label || '') ? it.a : normField(it.label || 'x', it.a), it.kind === 'setting' && /Schema|Validation/.test(it.label || '') ? it.b : normField(it.label || 'x', it.b));
          return `<div class="pitem${it.on ? ' on' : ''}"><label class="ph"><input type="checkbox" data-ch="promote-pick" data-i="${it.id}" ${it.on ? 'checked' : ''}>
            <span class="badge ${OP[it.op][1]}">${OP[it.op][0]}</span><span class="pw">${esc(it.where)}</span><b>${it.kind === 'cell' ? '# ' : ''}${esc(it.title)}</b>${it.shared ? `<span class="badge blk" title="${esc(it.shared)}">${tr('共享块 · 合回会同时改 ' + usedTemplates(blockUsers(blockByName(it.shared))).length + ' 个 prompt', 'Shared block · merging changes ' + usedTemplates(blockUsers(blockByName(it.shared))).length + ' ' + plural(usedTemplates(blockUsers(blockByName(it.shared))).length, 'prompt', 'prompts') + ' at once')}</span>` : ''}</label>
            <details ${m.items.length <= 3 ? 'open' : ''}><summary>${tr('查看差异', 'Show the difference')}</summary><div class="diff">${diffRender(ops)}</div></details></div>`;
        }).join('')}</div>` : '<div class="empty-s">' + tr('测试和生产模板完全一致，没有可以合回的改动。', 'The test and the production prompt are identical; there is nothing to merge back.') + '</div>',
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" data-act="promote-apply" ${nOn ? '' : 'disabled'}>${tr('应用到生产模板（' + nOn + '）', 'Apply to the production prompt (' + nOn + ')')}</button>`,
    };
  },

  push(m) {
    const T = byId(m.tid);
    if (!T) return { title: tr('推到 Airtable', 'Push to Airtable'), plain: tr('推到 Airtable', 'Push to Airtable'), body: '<div class="empty-s">' + tr('这个 prompt 已经不在了。', 'This prompt is gone.') + '</div>', foot: '<button class="btn primary" data-act="modal-close">' + tr('关闭', 'Close') + '</button>' };
    if (m.phase === 'checking') {
      return {
        title: tr('推到 Airtable', 'Push to Airtable'), plain: tr('推到 Airtable', 'Push to Airtable'),
        body: `<div class="done-box">${ic('loader', 'spin')}<div><b>${tr('正在读取 Airtable 上这一行的现状…', 'Reading how this row looks in Airtable now…')}</b><div class="mut">${tr('推送前先看一眼它有没有被别人改过。', 'Checking first whether someone else changed it.')}</div></div></div>`, foot: '',
      };
    }
    if (m.phase === 'running') return { title: tr('正在推送…', 'Pushing…'), plain: tr('推送', 'Push'), body: pushStepsHTML(m), foot: '' };
    if (m.phase === 'error') {
      const hint = errorHint(m.error);
      return {
        title: tr('推送没有完成', 'The push did not finish'), plain: tr('推送没有完成', 'The push did not finish'),
        body: `<div class="errline">${ic('err')}<div>${esc(m.error.message)}</div></div>${hint ? `<div class="mnote">${esc(hint)}</div>` : ''}${m.error.detail ? `<pre class="liveinfo">${esc(m.error.detail)}</pre>` : ''}${pushStepsHTML(m)}`,
        foot: `<button class="btn" data-act="modal-close">${tr('关闭', 'Close')}</button><span class="sp"></span><button class="btn primary" data-act="push-retry">${tr('回到确认页', 'Back to the confirmation')}</button>`,
      };
    }
    if (m.phase === 'done') {
      const r = m.result || {};
      return {
        title: tr('推送完成', 'Push complete'), plain: tr('推送完成', 'Push complete'),
        body: `<div class="done-box">${ic('check')}<div><b>${tr('「' + esc(T.name) + '」已' + (m.publish ? (T.retired ? '推送并停用' : '推送并 Publish') : '推送到 Airtable') + '。', '“' + esc(T.name) + '” ' + (m.publish ? (T.retired ? 'was pushed and retired' : 'was pushed and published') : 'was pushed to Airtable') + '.')}</b>
            <div class="mut">Prompt Code #${esc(T.code)}${r.verify ? ' · ' + esc(r.verify) : ''}</div></div></div>
          ${pushStepsHTML(m)}
          ${(r.warnings || []).map(w => `<div class="errline warn">${ic('warn')}${esc(w)}</div>`).join('')}
          ${(r.missing || []).length ? `<div class="mnote">${tr(esc(r.missing.map(x => x.table).join('、')) + ' 里还没有 Marketplace 选项「' + esc(T.marketplace) + '」：用这个名字开 batch 之前，要先在那里加上（Generation Items 在 Airtable 里，任意一格输入新值并选 Create）。', 'The Marketplace option “' + esc(T.marketplace) + '” is still missing in ' + esc(r.missing.map(x => x.table).join(', ')) + ': before you start a batch with this name, add it there (Generation Items is in Airtable: type the new value into any cell and choose Create).')}</div>` : ''}
          ${m.publish && T.liveSummary ? `<div class="pv-label">${tr('Airtable 里读回的 Live Info（开头）', 'Live Info read back from Airtable (beginning)')}</div><pre class="liveinfo">${esc(T.liveSummary)}</pre>` : ''}`,
        foot: '<button class="btn primary" data-act="modal-close">' + tr('关闭', 'Close') + '</button>',
      };
    }
    const p = pushState(T, m);
    const can = S.caps.createOptions;
    const rows = ['gi'].map(k => {
      const has = S.opts[k].has(T.marketplace);
      const note = has ? '<span class="okt">✓ ' + tr('已有选项', 'option exists') + '</span>'
        : !can ? '<span class="badt">✗ ' + tr('还没有，要先在 Airtable 的 Generation Items 里手动加', 'missing; add it by hand in the Airtable Generation Items first') + '</span>'
        : m.giBt ? '<span class="addt">+ ' + tr('将创建（临时新建并删掉一条空记录）', 'will be created (a blank record is created and deleted again)') + '</span>' : '<span class="mut">— ' + tr('不创建', 'not created') + '</span>';
      return `<div class="orow2"><span>${TABLE_NAME[k]}</span>${note}</div>`;
    }).join('');
    const errs = p.r.items.filter(i => i.sev === 'error');
    const nWarn = p.r.warn;
    const body = `
      ${p.newRow && T.orphan ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}${tr('Airtable 里已经没有这一行', 'This row is no longer in Airtable')}</div><div class="mut sm">${tr('推送会新建一行，Prompt Code 会换成新的。', 'A push creates a new row, and the Prompt Code will change.')}</div></div>` : ''}
      <div class="pblock"><div class="pb-h">${ic('upload')}${tr('写入什么', 'What will be written')}</div>
        <div>${p.newRow ? tr('在 Airtable Prompt Manager <b>新建一行</b>（Prompt Code 由 Airtable 自动分配）', 'Create <b>a new row</b> in the Airtable Prompt Manager (Airtable assigns the Prompt Code)') : tr('更新 Airtable Prompt Manager 的 <b>#' + T.code + '</b> 行 — <b>' + p.keys.length + '</b> 个字段有改动', 'Update row <b>#' + T.code + '</b> of the Airtable Prompt Manager — <b>' + p.keys.length + '</b> ' + plural(p.keys.length, 'field', 'fields') + ' changed')}</div>
        <div class="chiprow tight">${p.keys.length ? p.keys.map(k => `<span class="badge">${esc(k)}</span>`).join('') : '<span class="mut">' + tr('没有字段变化 —— 仍可以重新推送 / Publish。', 'No field changed — you can still push / Publish again.') + '</span>'}</div>
        <div class="mut sm">${tr('工具里的变量会先展开成最终文字再写进 Airtable，Airtable 里看到的是普通文本。Live Status / Live Info 这些由 sync-prompts 写的字段不会被碰。', 'Variables in the tool are expanded into the final text before they are written to Airtable, so Airtable shows plain text. Fields written by sync-prompts, such as Live Status / Live Info, are not touched.')}</div></div>
      <div class="pblock"><div class="pb-h">${ic('list')}${tr('Marketplace 选项（Airtable 的 Generation Items）', 'Marketplace option (Airtable Generation Items)')}</div>${rows}
        ${p.miss.length && !can ? `<div class="mut sm">${tr('Generation Items 在 Airtable 里：它的 API 不能给下拉字段加选项，现在的 token 也没有「创建选项」的权限。到 Airtable 的 Generation Items 里手动加一次（任意一格输入新值，选 Create）。', 'Generation Items lives in Airtable: its API cannot add options to a dropdown field, and the current token has no permission to create options. Add it by hand in the Airtable Generation Items once (type the new value into any cell and choose Create).')}${p.miss.includes('pm') ? tr('<b>Prompt Manager 里缺选项时不能推送。</b>', ' <b>A push is not possible while the option is missing in the Prompt Manager.</b>') : tr('Generation Items 里缺的只影响之后用这个名字开 batch。', ' A missing option in Generation Items only affects starting a batch with this name later.')}</div>` : ''}
        ${p.miss.length && can ? `<label class="chk"><input type="checkbox" data-ch="push-gibt" ${m.giBt ? 'checked' : ''}>${tr('也在 Generation Items 里创建（那里的选项只能靠写一条记录来建：会临时新建再立刻删掉）', 'Also create it in Generation Items (options there can only be made by writing a record: one is created and deleted straight away)')}</label>` : ''}</div>
      <div class="pblock"><div class="pb-h">${ic('check')}${tr('检查', 'Checks')}</div>
        ${errs.length ? errs.map(e => `<div class="lint error compact"><span class="lint-i">${ic('err')}</span><div class="lint-b"><div class="lint-t">${esc(e.title)}</div></div></div>`).join('') + '<div class="badt">' + tr('有错误，先修好再推送。', 'There are errors; fix them before pushing.') + '</div>' : `<div><span class="okt">${tr('0 个错误', '0 errors')}</span>${nWarn ? ` · <span class="badt2">${tr(nWarn + ' 个警告（不阻止推送）', nWarn + ' ' + plural(nWarn, 'warning', 'warnings') + ' (do not block the push)')}</span>` : ''}</div>`}</div>
      <div class="pblock${p.sbBad.length ? ' warnb' : ''}"><div class="pb-h">${ic('db')}${tr('源（Supabase）', 'Source (Supabase)')}</div>
        ${p.sbBad.length ? `<div class="errline">${ic('err')}${tr('这些文档在 Supabase 上有别人保存的新版本：' + p.sbBad.map(d => esc(d.label)).join('、') + '。先解决再推送，否则会用旧的源盖掉别人的改动。', 'These documents have a newer version saved by someone else in Supabase: ' + p.sbBad.map(d => esc(d.label)).join(', ') + '. Resolve that before pushing, or the old source would overwrite their changes.')}</div><button class="btn xs" data-act="sb-open">${tr('去解决', 'Resolve')}</button>`
          : p.sbPend.length ? `<div>${tr('推送前会先把 <b>' + p.sbPend.length + '</b> 项保存到 Supabase：', 'Before the push, <b>' + p.sbPend.length + '</b> will be saved to Supabase: ')}<span class="mut">${p.sbPend.slice(0, 4).map(d => esc(d.label)).join(tr('、', ', '))}${p.sbPend.length > 4 ? tr(' 等', ', …') : ''}</span></div>` : '<span class="okt">✓ ' + tr('源已保存在 Supabase', 'the source is saved in Supabase') + '</span>'}</div>
      ${p.drift ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}${tr('Airtable 上的内容在你上次同步之后被人改过', 'The content in Airtable was changed by someone since your last sync')}</div>
        <div class="mut sm">${tr('继续推送会覆盖它们。建议先看「对比」，或先拉回他们的改动。', 'Pushing on would overwrite them. Look at “Diff” first, or pull their changes in.')}</div>
        <label class="chk"><input type="checkbox" data-ch="push-ack" ${m.ack ? 'checked' : ''}>${tr('我知道会覆盖 Airtable 里的这些改动', 'I know this overwrites those changes in Airtable')}</label>
        <div><button class="btn xs" data-act="push-pull">${tr('先拉回 Airtable 的改动', 'Pull in the Airtable changes first')}</button></div></div>` : ''}
      <div class="pblock"><div class="pb-h">${ic('zap')}Publish</div>
        <label class="chk"><input type="checkbox" data-ch="push-publish" ${m.publish ? 'checked' : ''}>${tr('推送后立即 Publish（调用 sync-prompts，读回 Live Info 核对）', 'Publish right after the push (calls sync-prompts and reads Live Info back to verify)')}</label>
        <div class="mut sm">${p.prod ? tr('生产 marketplace：默认只写 Airtable，不 Publish；Publish 要二次确认。', 'Production marketplace: by default only Airtable is written and nothing is published; Publish needs a second confirmation.') : tr('测试 marketplace：默认一步到位。', 'Test marketplace: one step by default.')} ${tr('sync-prompts 会发布这个 marketplace 里所有勾着 Publish 的行 —— 如果别的行也勾着，会先拦住。', 'sync-prompts publishes every row in this marketplace that has Publish ticked — if other rows are ticked too, it is stopped first.')}</div>
        ${p.prod && m.publish ? `<div class="confirm"><span>${tr('输入 <code>' + esc(T.marketplace) + '</code> 确认：', 'Type <code>' + esc(T.marketplace) + '</code> to confirm: ')}</span><input class="inp" data-in="push-confirm" value="${esc(m.confirm)}" placeholder="${esc(T.marketplace)}" autocomplete="off"></div>` : ''}</div>`;
    return {
      title: tr('推到 Airtable：' + esc(T.name), 'Push to Airtable: ' + esc(T.name)), plain: tr('推到 Airtable', 'Push to Airtable'), wide: true, body,
      foot: `<span class="sp"></span><button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" id="push-go" data-act="push-go" ${canPush(m) ? '' : 'disabled'}>${m.publish ? (T.retired ? tr('推送并停用', 'Push and retire') : tr('推送并 Publish', 'Push and Publish')) : tr('推送', 'Push')}</button>`,
    };
  },

  fields(m) {
    const T = byId(m.tid);
    if (!T) return { title: tr('字段管理', 'Field manager'), plain: tr('字段管理', 'Field manager'), body: '<div class="empty-s">' + tr('这个 prompt 已经不在了。', 'This prompt is gone.') + '</div>', foot: '<button class="btn primary" data-act="modal-close">' + tr('关闭', 'Close') + '</button>' };
    const st = T.calls === 2 ? m.stage : 'c1';
    const nodes = nodesOf(T, st);
    const sb = schemaBlock(T, st);
    const note = d => {
      const b = [];
      if (d.minLength != null || d.maxLength != null) b.push((d.minLength == null ? '' : d.minLength) + '–' + (d.maxLength == null ? '' : d.maxLength) + tr(' 字符', ' characters'));
      if (d.minItems != null || d.maxItems != null) b.push((d.minItems == null ? '' : d.minItems) + '–' + (d.maxItems == null ? '' : d.maxItems) + tr(' 条', ' items'));
      const it = d.items;
      if (it && it.type !== 'object' && (it.minLength != null || it.maxLength != null)) b.push(tr('每条 ', 'each ') + (it.minLength == null ? '' : it.minLength) + '–' + (it.maxLength == null ? '' : it.maxLength) + tr(' 字符', ' characters'));
      return b.join(' · ');
    };
    const rows = nodes.map(n => {
      const cond = n.enum ? `<span class="chiprow tight">${enumChipsHTML(n, st)}</span>` : `<span class="mut sm">${esc(note(n.def))}</span>`;
      const at = `data-stage="${st}" data-path="${esc(n.path)}"`;
      return `<tr><td class="fm-n"><span style="padding-left:${n.depth * 16}px"><code>${esc(n.name)}</code></span></td><td class="nw sm">${esc(nodeTypeLabel(n))}</td>
        <td class="nw"><input type="checkbox" data-ch="field-req" ${at} ${n.required ? 'checked' : ''} aria-label="${tr('必填', 'Required')}"></td><td>${cond}</td>
        <td class="nw"><button class="ib" data-act="field-rename" ${at} title="${tr('改名（Schema、校验、文字里的变量一起改）', 'Rename (the Schema, Validation and the variables in the text change together)')}" aria-label="${tr('改名', 'Rename')}">${ic('pencil')}</button><button class="ib danger" data-act="field-del" ${at} title="${tr('删除这个字段', 'Delete this field')}" aria-label="${tr('删除', 'Delete')}">${ic('trash')}</button></td></tr>`;
    }).join('');
    const tabs = T.calls === 2 ? `<div class="seg"><button class="${st === 'c1' ? 'on' : ''}" data-act="fm-stage" data-s="c1">Call 1</button><button class="${st === 'c2' ? 'on' : ''}" data-act="fm-stage" data-s="c2">Call 2</button></div>` : '';
    return {
      title: tr('字段管理 · ', 'Field manager · ') + esc(T.name), plain: tr('字段管理', 'Field manager'), wide: 'xl',
      body: `<div class="mnote">${tr(esc(T.name) + ' 的 Output Schema 里的全部字段。改名、删除、必填、可选值在这里一处管；System Prompt 里的字段清单、校验、变量、Call 2 的引用都会跟着变。', 'All the fields in the Output Schema of ' + esc(T.name) + '. Rename, delete, required and allowed values are managed here in one place; the field lists in the System Prompt, the Validation, the variables and Call 2\'s references all follow.')}${sb ? `<br><b>${tr('这份 Schema 是共享块 <code>' + esc(sb.name) + '</code>：在这里改的是共享的那一份，用到它的 prompt 一起变。', 'This Schema is the shared block <code>' + esc(sb.name) + '</code>: what you change here is the shared copy, and every prompt that uses it changes.')}</b>` : ''}</div>
        <div class="storebar">${tabs}<span class="sp"></span><button class="btn sm primary" data-act="field-add" data-stage="${st}">${ic('plus')}${tr('添加字段', 'Add a field')}</button></div>
        ${nodes.length ? `<div class="tablewrap fmt"><table class="lt"><thead><tr><th>${tr('字段', 'Field')}</th><th>${tr('类型', 'Type')}</th><th>${tr('必填', 'Required')}</th><th>${tr('可选值 / 范围', 'Allowed values / range')}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty-s">' + tr('Output Schema 里没有字段，或者它不是合法的 JSON。', 'The Output Schema has no fields, or it is not valid JSON.') + '</div>'}
        <div class="mut sm">${tr('长度 / 条数的数字在「字段与长度」里改；字段的类型、其它限制，在 Output Schema 的「编辑 JSON」里改。所有改动都可以 Ctrl+Z。', 'Change length / count numbers under “Fields and lengths”; change a field\'s type and other limits under “Edit JSON” in the Output Schema. Every change can be undone with Ctrl+Z.')}</div>`,
      foot: '<button class="btn primary" data-act="modal-close">' + tr('完成', 'Done') + '</button>',
    };
  },

  enumren(m) {
    const T = byId(m.tid), node = nodeAt(T, m.stage, m.path);
    const problem = node ? enumProblem(node, m.name, m.old) : tr('找不到这个字段', 'Field not found');
    const ments = findMentions(T, m.old);
    return {
      title: tr('改可选值：', 'Edit allowed value: ') + esc(m.old), plain: tr('改可选值', 'Edit allowed value'),
      body: `<div class="mnote">${tr('把 <code>' + esc(m.path) + '</code> 的可选值 <code>' + esc(m.old) + '</code> 改名。Output Schema 里的这个值会改；文字里用 <code>⟦enum:…⟧</code> 的清单会自动跟上。', 'Rename the allowed value <code>' + esc(m.old) + '</code> of <code>' + esc(m.path) + '</code>. The value changes in the Output Schema; lists in the text that use <code>⟦enum:…⟧</code> follow automatically.')}</div>
        <label class="fld"><span>${tr('新的值', 'New value')}</span><input class="inp mono" data-in="enumren-name" data-autofocus value="${esc(m.name)}" spellcheck="false" autocomplete="off"></label>
        <div class="fmsg ${problem ? 'bad' : 'ok'}" id="enr-msg">${problem ? esc(problem) : tr('会同步修改下面勾上的', 'The ticked ones below change too')}</div>
        ${ments.length ? `<div class="pb-h">${ic('list')}${tr('文字里直接写了「' + esc(m.old) + '」的地方（' + ments.length + ' 处）', 'Places in the text that write “' + esc(m.old) + '” directly (' + ments.length + ')')}</div>
          <div class="ments">${ments.map(x => `<label class="ment${m.sel.includes(x.id) ? ' on' : ''}"><input type="checkbox" data-ch="enumren-ment" data-id="${esc(x.id)}" ${m.sel.includes(x.id) ? 'checked' : ''}>
            <span class="badge">${x.stage === 'c1' ? 'Call 1' : 'Call 2'}</span><span class="mut sm">${esc(POS_LABEL[x.pos])}${x.cell.title ? ' · # ' + esc(x.cell.title) : ''}</span><div class="mtx">${esc(x.snippet)}</div></label>`).join('')}</div>
          <div class="mut sm">${tr('这些是普通文字，不是变量，所以要你确认。勾上的会一起改成新的值。', 'These are plain text, not variables, so they need your confirmation. The ticked ones change to the new value too.')}</div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" id="enr-go" data-act="enumren-go" ${problem || m.name.trim() === m.old ? 'disabled' : ''}>${tr('改名', 'Rename')}</button>`,
    };
  },

  link(m) {
    const T = byId(m.tid);
    const plan = m.plan;
    const sum = linkSummary(plan);
    const stageName = T.calls === 1 ? tr('单次调用', 'Single call') : m.stage === 'c1' ? 'Call 1' : 'Call 2';
    const nLists = plan.lists.length;
    return {
      title: tr('联动：' + stageName + ' 的长度 / 条数 / 清单', 'Link: lengths / counts / lists of ' + stageName), plain: tr('联动', 'Link'), wide: true,
      body: `<div class="mnote">${tr('把写死的数字和清单换成<b>变量</b>。同一个值在 System Prompt 文字、Output Schema、Validation Rules 里用同一个变量，改一处，三处一起变；System Prompt 里列字段 / 枚举的清单也跟着 Schema 走。Airtable 里最终还是普通文字。', 'Replace hard-coded numbers and lists with <b>variables</b>. The same value uses one variable in the System Prompt text, the Output Schema and the Validation Rules: change one place and all three change; field / enum lists in the System Prompt follow the Schema too. Airtable still gets plain text in the end.')}</div>
        ${plan.groups.length ? `<div class="pb-h">${ic('list')}${tr('长度 / 条数（' + plan.groups.length + ' 项可联动）', 'Lengths / counts (' + plan.groups.length + ' can be linked)')}</div><div class="lgs">${plan.groups.map(linkGroupHTML).join('')}</div>` : '<div class="pblock"><span class="okt">' + tr('没有待联动的数字。', 'No numbers left to link.') + '</span></div>'}
        ${nLists ? `<div class="pb-h">${ic('list')}${tr('System Prompt 里的清单（' + nLists + ' 个和 Schema 完全一致）', 'Lists in the System Prompt (' + nLists + ' identical to the Schema)')}</div><div class="lgs">${plan.lists.map((p, i) => `<label class="lg${p.on ? ' on' : ''}"><div class="lgh"><input type="checkbox" data-ch="link-list" data-i="${i}" ${p.on ? 'checked' : ''}>
            <span><b>${p.cell.title ? '# ' + esc(p.cell.title) : tr('（无标题）', '(untitled)')}</b>${tr('：', ': ')}${tr(p.blk.items.length + ' 项', p.blk.items.length + ' ' + plural(p.blk.items.length, 'item', 'items'))}</span><span class="chip v">${esc(p.token)}</span><span class="mut sm">${p.same ? tr('拼出来和现在一字不差', 'comes out word for word as it is now') : tr('写法 / 顺序会按 Schema 重排', 'wording / order will be rearranged to follow the Schema')}</span></div>
            <pre class="lpre">${esc(p.blk.text)}</pre></label>`).join('')}</div>` : ''}
        <div class="willdo"><div class="wd"><span class="add">${ic('plus')}</span><div>${tr('将把 <b>' + sum.nums + '</b> 处数字（' + sum.groups + ' 项）和 <b>' + sum.lists + '</b> 个清单换成变量。推送出去的文字不变，除非你在上面选了「采用」另一个值。', 'Will turn <b>' + sum.nums + '</b> ' + plural(sum.nums, 'number', 'numbers') + ' (' + sum.groups + ' ' + plural(sum.groups, 'item', 'items') + ') and <b>' + sum.lists + '</b> ' + plural(sum.lists, 'list', 'lists') + ' into variables. The pushed text does not change, unless you chose another value above under “uses”.')}</div></div></div>`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" id="link-go" data-act="link-apply" ${sum.groups || sum.lists ? '' : 'disabled'}>${tr('联动所选', 'Link the selected')}</button>`,
    };
  },

  flatten(m) {
    const T = byId(m.tid);
    const nl = Object.keys(T.L[m.stage] || {}).length;
    const nt = stageCellsAll(T, m.stage).reduce((n, c) => n + tokensIn(c.text).length, 0) + tokensIn(schemaRaw(T, m.stage)).length + (m.stage === ownerStage(T) ? tokensIn(T.validation).length : 0);
    return {
      title: tr('把变量展开成文字', 'Turn variables into text'), plain: tr('展开变量', 'Turn variables into text'),
      body: `<div class="mnote">${tr('所有变量（' + nt + ' 处，' + nl + ' 个长度值）会替换成它们现在的值：数字变回普通数字，字段清单变回普通的 <code>- name</code> 列表。推送出去的内容不变，但以后改一处不会再带动另外两处。', 'Every variable (' + nt + ' ' + plural(nt, 'place', 'places') + ', ' + nl + ' length ' + plural(nl, 'value', 'values') + ') is replaced by its current value: numbers become plain numbers and field lists become plain <code>- name</code> lists. What is pushed does not change, but changing one place later will no longer carry over to the other two.')}</div>`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" data-act="flatten-go">${tr('展开', 'Turn into text')}</button>`,
    };
  },

  rename(m) {
    const T = byId(m.tid);
    const pv = renamePreview(T, m.stage, m.path, m.name.trim());
    const node = pv.node;
    const rows = [];
    rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>Output Schema${tr('：字段名', ': the field name')}${node.required ? tr(' 和 required', ' and required') : ''}</div></div>`);
    if (pv.validation) rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>Validation Rules${tr('：键名', ': the key name')}</div></div>`);
    if (pv.limitKeys.length || pv.tokens) rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>${tr('变量：' + pv.tokens + ' 处引用、' + pv.limitKeys.length + ' 个长度值跟着改名', 'Variables: ' + pv.tokens + ' ' + plural(pv.tokens, 'reference', 'references') + ' and ' + pv.limitKeys.length + ' length ' + plural(pv.limitKeys.length, 'value', 'values') + ' follow the rename')}</div></div>`);
    for (const x of pv.blocks.filter(y => y.others.length)) rows.push(`<div class="wd"><span class="warn">${ic('warn')}</span><div>${tr('共享块「' + esc(x.b.name) + '」里有这个字段的变量，会一起改名；它也被 ' + x.others.map(esc).join('、') + ' 用着，那几个 prompt 的这个字段也要改名，否则变量会找不到。', 'The shared block “' + esc(x.b.name) + '” holds variables of this field and is renamed with it. ' + x.others.map(esc).join(', ') + ' use it too: rename the field there as well, or the variables will not be found.')}</div></div>`);
    if (pv.boundCells.length || pv.bindings) rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>${tr('格子对应关系：', 'Cell ↔ field links: ')}${pv.boundCells.map(c => tr('「# ' + esc(c.title) + '」', '“# ' + esc(c.title) + '”')).join(tr('、', ', ')) || pv.bindings + tr(' 处', ' ' + plural(pv.bindings, 'place', 'places'))}</div></div>`);
    const ment = pv.mentions.length ? `<div class="pb-h">${ic('list')}${tr('文字里直接写了「' + esc(node.name) + '」的地方（' + pv.mentions.length + ' 处）', 'Places in the text that write “' + esc(node.name) + '” directly (' + pv.mentions.length + ')')}</div>
      <div class="ments">${pv.mentions.map(x => `<label class="ment${m.sel.includes(x.id) ? ' on' : ''}"><input type="checkbox" data-ch="rename-ment" data-id="${esc(x.id)}" ${m.sel.includes(x.id) ? 'checked' : ''}>
        <span class="badge">${x.stage === 'c1' ? 'Call 1' : 'Call 2'}</span><span class="mut sm">${esc(POS_LABEL[x.pos])}${x.cell.title ? ' · # ' + esc(x.cell.title) : ''}</span><div class="mtx">${esc(x.snippet)}</div></label>`).join('')}</div>
      <div class="mut sm">${tr('这些是普通文字，不是变量，所以要你确认。勾上的会一起改成新名字。', 'These are plain text, not variables, so they need your confirmation. The ticked ones change to the new name too.')}</div>` : '';
    return {
      title: tr('改名：', 'Rename: ') + esc(m.path), plain: tr('改名', 'Rename'), wide: true,
      body: `<div class="mnote">${tr('一次改掉所有相关的地方，避免 Schema 改了、文字没跟着改。', 'Changes every related place at once, so the Schema is not changed while the text is left behind.')}</div>
        <label class="fld"><span>${tr('新名字', 'New name')}</span><div class="mpname">${node.parent ? `<span class="pre">${esc(node.parent)}.</span>` : ''}<input class="inp mono" data-in="rename-name" data-autofocus value="${esc(m.name)}" spellcheck="false"></div></label>
        <div class="fmsg ${pv.problem ? 'bad' : 'ok'}" id="rn-msg">${pv.problem ? esc(pv.problem) : tr('会同步修改下面这些', 'These change too')}</div>
        <div class="willdo">${rows.join('')}</div>${ment}
        ${pv.mapping ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}${tr('这是最终输出字段', 'This is a final output field')}</div><div class="mut sm">${tr('Excel 模板的映射规则（mapping_rules 里的 <code>$.' + esc(node.name) + '</code>）引用的就是这个字段名。改名之后，要同步改映射，否则那一格会取不到值。', 'The mapping rules of an Excel template (<code>$.' + esc(node.name) + '</code> in mapping_rules) refer to exactly this field name. After renaming it, change the mapping too, or that cell will get no value.')}</div></div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" id="rn-go" data-act="rename-go" ${pv.problem || m.name.trim() === node.name ? 'disabled' : ''}>${tr('改名', 'Rename')}</button>`,
    };
  },

  addfield(m) {
    const T = byId(m.tid);
    const problem = addFieldProblem(m);
    const owner = m.stage === ownerStage(T);
    const cell = m.cellId ? cellIn(T, m.stage, 'system', m.cellId) : null;
    const nodes = nodesOf(T, m.stage);
    const bound = cell ? boundNode(cell, nodes) : null;
    const container = bound && (bound.kind === 'object' || bound.kind === 'listobj') ? bound : null;
    const child = m.where === 'child' && !!container;
    const num = (k, ph) => `<input class="num" type="number" data-in="af-num" data-k="${k}" value="${esc(m[k])}" placeholder="${ph}">`;
    const c1two = m.stage === 'c1' && T.calls === 2;
    const kinds = [['text', tr('文本', 'Text')], ['list', tr('文本列表', 'Text list')]].concat(child ? [] : [['object', tr('对象（含子字段）', 'Object (with sub-fields)')]]);
    const rows = [];
    rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>Output Schema (${m.stage === 'c1' ? (T.calls === 2 ? 'Call 1' : tr('单次调用', 'single call')) : 'Call 2'})${tr('：', ': ')}${child ? tr('在 <code>' + esc(container.path) + '</code> 下', 'under <code>' + esc(container.path) + '</code>') : tr('新增顶层字段', 'a new top-level field')}${m.required ? tr('，必填', ', required') : ''}</div></div>`);
    if (!child && owner) rows.push(`<div class="wd"><span class="${m.validation ? 'ok' : 'add'}">${ic(m.validation ? 'check' : 'plus')}</span><div>${m.validation ? tr('Validation Rules：写进校验键（只写校验代码读得到的键）', 'Validation Rules: write the validation keys (only keys the validation code reads)') : tr('Validation Rules：不写', 'Validation Rules: nothing written')}</div></div>`);
    else if (child) rows.push(`<div class="wd"><span class="mut">${ic('info')}</span><div class="mut">${tr('子字段不进 Validation Rules（校验代码只看顶层字段）', 'Sub-fields do not go into Validation Rules (the validation code only looks at top-level fields)')}</div></div>`);
    rows.push(`<div class="wd"><span class="ok">${ic('check')}</span><div>System Prompt${tr('：', ': ')}${cell ? (child ? tr('这一格里手写的字段清单会加一行；用变量生成的清单自动更新', 'a line is added to the field list written by hand in this cell; lists made with variables update automatically') : tr('把说明写进「# ' + esc(cell.title || '无标题') + '」这一格的末尾，长度用变量', 'the description is written at the end of the cell “# ' + esc(cell.title || 'untitled') + '”, with lengths as variables')) : m.scaffold ? tr('新建一格讲它，长度用变量', 'a new cell is created to talk about it, with lengths as variables') : tr('不新建格子', 'no new cell')}</div></div>`);
    return {
      title: cell ? tr('在「# ' + esc(cell.title || '无标题') + '」里新增字段', 'Add a field in “# ' + esc(cell.title || 'untitled') + '”') : tr('添加输出字段', 'Add an output field'), plain: tr('添加字段', 'Add a field'), wide: true,
      body: `<div class="mnote">${tr('字段在 System Prompt 里诞生：写下它，Output Schema' + (!child && owner ? '、Validation Rules' : '') + (c1two ? '、Call 2' : '') + ' 自动跟上，长度用同一个变量连起来。', 'A field is born in the System Prompt: write it, and the Output Schema' + (!child && owner ? ', the Validation Rules' : '') + (c1two ? ' and Call 2' : '') + ' follow automatically, with the lengths tied together by one variable.')}</div>
        ${container ? `<div class="fld"><span>${tr('加在哪里', 'Where to add it')}</span><div class="seg"><button class="${!child ? 'on' : ''}" data-act="af-where" data-v="top">${tr('新的顶层字段', 'A new top-level field')}</button><button class="${child ? 'on' : ''}" data-act="af-where" data-v="child">${tr('「' + esc(container.path) + '」的子字段', 'A sub-field of “' + esc(container.path) + '”')}</button></div></div>` : ''}
        <div class="grid2">
          <label class="fld"><span>${tr('字段名', 'Field name')}</span><input class="inp mono" data-in="af-name" data-autofocus value="${esc(m.name)}" placeholder="${tr('例如 item_highlight', 'e.g. item_highlight')}" spellcheck="false"></label>
          <div class="fld"><span>${tr('类型', 'Type')}</span><div class="seg">${kinds.map(([v, l]) => `<button class="${m.kind === v ? 'on' : ''}" data-act="af-kind" data-v="${v}">${l}</button>`).join('')}</div></div>
          ${m.kind === 'text' ? `<div class="fld span2"><span>${tr('字符数（可留空）', 'Characters (may be left empty)')}</span><div class="rng">${num('cmin', tr('最小', 'min'))}<span class="mut">–</span>${num('cmax', tr('最大', 'max'))}</div></div>`
            : m.kind === 'list' ? `<div class="fld"><span>${tr('条数（可留空）', 'Items (may be left empty)')}</span><div class="rng">${num('imin', tr('最少', 'min'))}<span class="mut">–</span>${num('imax', tr('最多', 'max'))}</div></div>
               <div class="fld"><span>${tr('每条字符数（可留空）', 'Characters per item (may be left empty)')}</span><div class="rng">${num('icmin', tr('最小', 'min'))}<span class="mut">–</span>${num('icmax', tr('最大', 'max'))}</div></div>`
            : `<label class="fld span2"><span>${tr('子字段名（空格 / 逗号 / 换行分隔）', 'Sub-field names (separated by spaces / commas / line breaks)')}</span><textarea class="plain-ta mono" data-in="af-children" rows="3" placeholder="fact&#10;shopper_value">${esc(m.children)}</textarea></label>`}
        </div>
        <div class="checks"><label class="chk"><input type="checkbox" data-ch="af-flag" data-k="required" ${m.required ? 'checked' : ''}>${tr('必填（写进 Schema 的 required）', 'Required (written into the Schema\'s required)')}</label>
          ${!child && owner && m.kind !== 'object' ? `<label class="chk"><input type="checkbox" data-ch="af-flag" data-k="validation" ${m.validation ? 'checked' : ''}>${tr('同时写进 Validation Rules', 'Also write it into Validation Rules')}</label>` : ''}
          ${!cell && !child ? `<label class="chk"><input type="checkbox" data-ch="af-flag" data-k="scaffold" ${m.scaffold ? 'checked' : ''}>${tr('在 System Prompt 里新建一格，讲这个字段怎么写', 'Create a cell in the System Prompt that says how to write this field')}</label>` : ''}</div>
        ${c1two ? `<div class="xref"><label class="chk"><input type="checkbox" data-ch="af-flag" data-k="cross" ${m.cross ? 'checked' : ''}>${tr('让 Call 2 的 System Prompt 也引用它（Call 1 输出了它，Call 2 才知道要用）', 'Make the Call 2 System Prompt reference it too (Call 1 outputs it, and only then does Call 2 know to use it)')}</label>
          ${m.cross ? `<label class="fbind">${tr('写进 Call 2 的 ', 'Write it into Call 2\'s ')}<select class="sel xs" data-ch="af-crosscell">${c2CellOptions(T, m.crossCell)}</select></label>` : ''}</div>` : ''}
        <div class="fmsg ${problem ? 'bad' : 'ok'}" id="af-msg">${problem ? esc(problem) : tr('这样一次加完：', 'Added all at once like this:')}</div>
        <div class="willdo">${rows.join('')}${c1two && m.cross ? `<div class="wd"><span class="ok">${ic('check')}</span><div>${tr('Call 2 · System Prompt：加一句「Use the approved ⟦in:字段⟧ from the content plan.」，是引用，Call 1 改名它跟着改', 'Call 2 · System Prompt: adds the sentence “Use the approved ⟦in:field⟧ from the content plan.” It is a reference: rename it in Call 1 and it follows')}</div></div>` : ''}</div>`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" id="af-go" data-act="af-go" ${problem ? 'disabled' : ''}>${tr('添加', 'Add')}</button>`,
    };
  },

  share(m) {
    const T = byId(m.tid), cell = cellIn(T, m.stage, m.pos, m.cellId);
    const prob = shareProblem(m);
    const n = Object.values(m.pick).filter(Boolean).length + 1;
    const g = m.groupId ? groupById(m.groupId) : null;
    return {
      title: tr('设为共享块：「# ' + esc(cell.title || '无标题') + '」', 'Make a shared block: “# ' + esc(cell.title || 'untitled') + '”'), plain: tr('设为共享块', 'Make a shared block'), wide: true,
      body: `<div class="mnote">${tr('把这一格的文字放进<b>共享库</b>。下面选中的 prompt 里的同名格子，都会换成对它的<b>引用</b>（<code>⟦@…⟧</code>）：以后只改一处，所有用到它的 prompt 一起变。Airtable 里存的仍是展开后的普通文字。', 'Put this cell\'s text in the <b>shared library</b>. The cells with the same name in the prompts selected below are replaced with a <b>reference</b> to it (<code>⟦@…⟧</code>): from then on you change one place and every prompt that uses it changes. Airtable still stores the expanded plain text.')}</div>
        <div class="pb-h">${ic('link')}${tr('① 共享范围', '① Shared scope')}</div>
        <div class="seg"><button class="${m.kind === 'mp' ? 'on' : ''}" data-act="share-kind" data-v="mp">${tr('整个 marketplace「' + esc(dispName(T.base)) + '」', 'The whole marketplace “' + esc(dispName(T.base)) + '”')}</button><button class="${m.kind === 'group' ? 'on' : ''}" data-act="share-kind" data-v="group">${tr('一个分组（自己挑）', 'A group (you pick)')}</button></div>
        <div class="mut sm">${m.kind === 'mp' ? tr('这个 marketplace 下的 prompt（生产、测试、各 Scope 的行）都可以用它。通常用于 System Prompt 里讲这个 marketplace 自己规则的格子。', 'Every prompt under this marketplace (production, test, each Scope\'s row) can use it. Usually for cells in the System Prompt that state this marketplace\'s own rules.') : tr('分组 = 你自己挑的一组 prompt，可以跨 marketplace。通常用于所有 marketplace 都一样的内容，比如 Optimization preferences。', 'A group = a set of prompts you pick yourself, which can span marketplaces. Usually for content that is the same in every marketplace, such as Optimization preferences.')}</div>
        ${m.kind === 'group' ? `<div class="grid2"><label class="fld"><span>${tr('分组', 'Group')}</span><select class="sel" data-ch="share-group">${S.groups.map(x => `<option value="${x.id}"${m.groupId === x.id ? ' selected' : ''}>${esc(x.name)}${tr('（' + x.members.length + ' 个 prompt）', ' (' + x.members.length + ' ' + plural(x.members.length, 'prompt', 'prompts') + ')')}</option>`).join('')}<option value="">${tr('新建分组…', 'New group…')}</option></select></label>
          ${!m.groupId ? `<div></div><label class="fld"><span>${tr('新分组的名字', 'Name of the new group')}</span><input class="inp" data-in="share-gname" value="${esc(m.groupName)}" placeholder="${tr('例如 全部生产 prompt', 'e.g. All production prompts')}"></label>
            <label class="fld"><span>${tr('代号（英文，用在名字里）', 'Code (in English; used in the name)')}</span><input class="inp mono" data-in="share-gslug" value="${esc(m.groupSlug)}" placeholder="${esc(groupSlugOf(m.groupName) === 'group' ? 'all_prod' : groupSlugOf(m.groupName))}" spellcheck="false"></label>` : ''}</div>` : ''}
        <div class="pb-h">${ic('pencil')}${tr('② 名字', '② Name')}</div>
        <label class="fld"><input class="inp mono" data-in="share-name" value="${esc(m.name)}" spellcheck="false"><span class="mut sm">${tr('格式：@调用·位置·格子·范围 ——「', 'Format: @call·position·cell·scope — “')}${esc(BL_STAGE[m.stage])} · ${esc(BL_POS[m.pos])} · ${esc(slugOf(cell.title) || 'cell')} · ${esc(shareScopeSlug(m))}${tr('」。自动生成，可以改。', '”. Generated automatically; you can change it.')}</span></label>
        <div class="pb-h">${ic('list')}${tr('③ 哪些 prompt 一起用', '③ Which prompts use it together')}</div>
        <div class="membs" id="share-membs">${shareMembersHTML(m)}</div>
        <div class="fmsg ${prob ? 'bad' : 'ok'}" id="share-msg">${prob ? esc(prob) : tr('将创建 1 个共享块，' + n + ' 个 prompt 引用它' + (g ? '（分组「' + esc(g.name) + '」）' : ''), 'Will create 1 shared block, referenced by ' + n + ' ' + plural(n, 'prompt', 'prompts') + (g ? ' (group “' + esc(g.name) + '”)' : ''))}</div>`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" id="share-go" data-act="share-go" ${prob ? 'disabled' : ''}>${ic('link')}${tr('创建共享块', 'Create the shared block')}</button>`,
    };
  },

  library(m) {
    const nSug = shareSuggestions().length;
    const tabs = [['blocks', tr('共享块', 'Shared blocks'), S.blocks.length], ['groups', tr('分组', 'Groups'), S.groups.length], ['suggest', tr('建议', 'Suggestions'), nSug]];
    const body = m.tab === 'groups' ? libGroupsHTML(m) : m.tab === 'suggest' ? libSuggestHTML()
      : `<div class="lib"><div class="lib-l" id="lib-list">${libListHTML(m)}</div><div class="lib-r" id="lib-detail">${libDetailHTML(m)}</div></div>`;
    return {
      title: tr('共享库 · 全局联动', 'Shared library · linking everywhere'), plain: tr('共享库', 'Shared library'), wide: 'xl',
      body: `<div class="mnote">${tr('一个共享块 = 存一份的文字，被很多 prompt 引用。在这里（或任何引用它的格子里）改一次，所有用到它的 prompt 一起变。System Prompt 的格子默认<b>跟着 marketplace</b>，Optimization preferences 默认<b>跟着分组</b>，两种范围对任何格子都可用。', 'A shared block = one stored text that many prompts reference. Change it once, here (or in any cell that references it), and every prompt that uses it changes. System Prompt cells default to <b>following the marketplace</b>, Optimization preferences default to <b>following a group</b>; both scopes work for any cell.')}</div>
        <div class="libtabs">${tabs.map(([k, l, n]) => `<button class="stab${m.tab === k ? ' on' : ''}" data-act="lib-tab" data-t="${k}">${l}${n ? ` <span class="pill">${n}</span>` : ''}</button>`).join('')}</div>${body}`,
      foot: '<button class="btn primary" data-act="modal-close">' + tr('完成', 'Done') + '</button>',
    };
  },

  crossref(m) {
    const T = byId(m.tid);
    const rows = crossRows(T, m);
    const n = rows.filter(r => m.picks[r.node.path]).length;
    return {
      title: m.path ? tr('让 Call 2 引用：', 'Make Call 2 use: ') + esc(m.path) : tr('让 Call 2 引用 Call 1 的字段', 'Make Call 2 use Call 1\'s fields'), plain: tr('让 Call 2 引用', 'Make Call 2 use it'), wide: true,
      body: `<div class="mnote">${tr('Call 1 输出了这些字段，但 Call 2 的 System Prompt 里没有用到它们。选要加的，会在 Call 2 对应的格子末尾加一句 <code>Use the approved ⟦in:字段⟧ from the content plan.</code>（引用，Call 1 改名 / 删除时跟着变）。', 'Call 1 outputs these fields, but the Call 2 System Prompt does not use them. The ones you pick get a sentence <code>Use the approved ⟦in:field⟧ from the content plan.</code> at the end of the matching Call 2 cell (a reference: it follows when Call 1 renames / deletes the field).')}</div>
        ${rows.length ? `<div class="xpick">${rows.map(r => `<div class="xp${m.picks[r.node.path] ? ' on' : ''}"><label class="chk"><input type="checkbox" data-ch="xr-pick" data-path="${esc(r.node.path)}" ${m.picks[r.node.path] ? 'checked' : ''}><code>${esc(r.node.path)}</code>${crossStateHTML(r)}</label>
          <select class="sel xs" data-ch="xr-cell" data-path="${esc(r.node.path)}">${c2CellOptions(T, m.cells[r.node.path] || '')}</select></div>`).join('')}</div>` : '<div class="empty-s">' + tr('Call 1 的字段 Call 2 都用到了。', 'Call 2 uses every Call 1 field.') + '</div>'}`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" data-act="xr-go" ${n ? '' : 'disabled'}>${tr('加进 Call 2（' + n + '）', 'Add to Call 2 (' + n + ')')}</button>`,
    };
  },

  delfield(m) {
    const T = byId(m.tid);
    const node = nodeAt(T, m.stage, m.path);
    const A = analyzeStage(T, m.stage);
    const cells = node && !node.parent ? T[m.stage].system.filter(c => boundNode(c, A.nodes) === node) : [];
    const keys = Object.keys(T.L[m.stage] || {}).filter(k => k.startsWith(m.path + '.'));
    return {
      title: tr('删除字段：', 'Delete field: ') + esc(m.path), plain: tr('删除字段', 'Delete field'),
      body: `<div class="mnote">${tr('会从 Output Schema' + (node && !node.parent && m.stage === ownerStage(T) ? ' 和 Validation Rules' : '') + ' 里删掉它' + (keys.length ? '，并删除 ' + keys.length + ' 个相关的长度值' : '') + '。System Prompt 里指向它的变量会变回普通文字。', 'It will be deleted from the Output Schema' + (node && !node.parent && m.stage === ownerStage(T) ? ' and the Validation Rules' : '') + (keys.length ? ', along with ' + keys.length + ' related length ' + plural(keys.length, 'value', 'values') : '') + '. Variables in the System Prompt that point at it turn back into plain text.')}</div>
        ${cells.length ? `<label class="chk"><input type="checkbox" data-ch="df-cells" ${m.deleteCells ? 'checked' : ''}>${tr('同时删除讲它的格子：', 'Also delete the cells that talk about it: ')}${cells.map(c => tr('「# ' + esc(c.title || '无标题') + '」', '“# ' + esc(c.title || 'untitled') + '”')).join(tr('、', ', '))}</label>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary danger" data-act="df-go">${tr('删除', 'Delete')}</button>`,
    };
  },

  factdrop(m) {
    const T = byId(m.tid);
    const editable = m.uses.filter(u => !u.shared);
    const slotsTxt = m.uses.map(u => '<code>{' + esc(u.slot) + '}</code>' + (u.shared ? tr('（在共享块里）', ' (in a shared block)') : '')).join(tr('、', ', '));
    return {
      title: tr('这些 Fact 的占位符还在 User Template 里', 'The User Template still fills slots from these Facts'), plain: tr('移除 Fact', 'Remove Facts'),
      body: `<div class="mnote">${tr('Call 1 的 User Template 里有 ', 'The Call 1 User Template has ')}${slotsTxt}${tr('，它们要靠 ' + m.names.map(esc).join('、') + ' 在 Fact for AI 里才填得上。不在白名单里，推送和发布都会被拦住。', ', which need ' + m.names.map(esc).join(', ') + ' to be in Fact for AI to be filled. Without them in the whitelist, the push and the publish are blocked.')}</div>
        <div class="mnote">${tr('想表达的如果是「这项不是必须有」，不用移除：Required Any Of 才管「必须有」，留空就是没有要求。', 'If you only mean "this does not have to be present", do not remove it: Required Any Of is the one that decides what must be present, and empty means no requirement.')}</div>
        ${m.uses.some(u => u.shared) ? `<div class="mnote">${tr('在共享块里的占位符不会从这里改（会影响用同一个块的其它 prompt）。', 'A slot inside a shared block is not changed from here (it would change the other prompts that use the same block).')}</div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消，什么都不改', 'Cancel, change nothing')}</button>
        <button class="btn" data-act="factdrop-go" data-slots="0">${tr('仍然移除（我自己改模板）', 'Remove anyway (I will edit the template)')}</button>
        ${editable.length ? `<button class="btn primary" data-act="factdrop-go" data-slots="1">${tr('移除，并从模板里删掉占位符', 'Remove and take the slots out of the template')}</button>` : ''}`,
    };
  },

  dbl(m) {
    return {
      title: tr('处理 {{', 'Deal with {{') + esc(m.name) + '}}', plain: tr('处理占位符', 'Deal with a placeholder'),
      body: `<div class="mnote">${tr('<code>{{' + esc(m.name) + '}}</code> 现在没有任何程序会填它，模型收到的是这几个字面字符。你有两个选择：', 'Nothing fills in <code>{{' + esc(m.name) + '}}</code> right now; the model receives these literal characters. You have two choices:')}</div>
        <label class="fld"><span>${tr('用一段文字替换它（比如那份参考内容）', 'Replace it with a piece of text (such as that reference content)')}</span><textarea class="plain-ta" data-in="dbl-text" data-autofocus rows="6" placeholder="${tr('粘贴参考内容。留空就不能替换。', 'Paste the reference content. It cannot be replaced while this is empty.')}">${esc(m.text)}</textarea></label>
        <div class="mut sm">${tr('更好的做法（正式版）：把这份参考内容做成一个「共用格子」，所有 marketplace 的模板引用同一份；改一处，全部更新。', 'A better way (the real version): make this reference content a shared cell that every marketplace\'s prompt references; change one place and all update.')}</div>`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn" data-act="dbl-off">${tr('停用含它的格子', 'Turn off the cells that have it')}</button><button class="btn primary" id="dbl-go" data-act="dbl-replace" ${m.text.trim() ? '' : 'disabled'}>${tr('替换占位符', 'Replace the placeholder')}</button>`,
    };
  },

  new(m) {
    const prob = newProblem(m);
    const isNewMp = m.mp === '__new__';
    const from = m.from ? byId(m.from) : null;
    const needRename = from && from.base !== newBase(m);
    return {
      title: tr('新建模板', 'New prompt'), plain: tr('新建模板', 'New prompt'), wide: true,
      body: `<div class="pb-h">${ic('copy')}${tr('① 从哪里开始', '① Where to start from')}</div>
        <div class="searchbox">${ic('search')}<input class="inp" data-in="new-from-q" placeholder="${tr('找一个现有模板…', 'Find an existing prompt…')}" value="${esc(m.fromQ || '')}"></div>
        <div class="scards" id="new-cards">${newCardsHTML(m)}</div>
        <div class="pb-h">${ic('list')}${tr('② 分类', '② Classification')}</div>
        <div class="grid2">
          <label class="fld"><span>Marketplace</span><select class="sel" data-ch="new-mp">${PROD.filter(p => p !== 'Website').map(p => `<option${m.mp === p ? ' selected' : ''}>${esc(p)}</option>`).join('')}<option value="__new__"${isNewMp ? ' selected' : ''}>${tr('新 marketplace…', 'New marketplace…')}</option></select></label>
          ${isNewMp ? `<label class="fld"><span>${tr('新 marketplace 的名字', 'Name of the new marketplace')}</span><input class="inp" data-in="new-mpname" value="${esc(m.mpName)}" placeholder="${tr('例如 Lowe\'s', 'e.g. Lowe\'s')}"></label>` : '<div></div>'}
          <div class="fld"><span>${tr('环境', 'Env')}</span><div class="seg"><button class="${m.env === 'prod' ? 'on' : ''}" data-act="new-env" data-v="prod" ${isNewMp ? 'disabled' : ''}>${tr('生产', 'Prod')}</button><button class="${m.env === 'test' || isNewMp ? 'on' : ''}" data-act="new-env" data-v="test">${tr('测试', 'Test')}</button></div></div>
          ${m.env === 'test' || isNewMp ? `<label class="fld"><span>${tr('测试后缀', 'Test suffix')}</span><div class="mpname"><span class="pre">${esc(newBase(m))}-</span><input class="inp" data-in="new-suffix" value="${esc(m.suffix)}" placeholder="test0930"></div></label>` : '<div></div>'}
          <div class="fld"><span>${tr('调用', 'Calls')}</span><div class="seg"><button class="${m.calls === 1 ? 'on' : ''}" data-act="new-calls" data-n="1">1 call</button><button class="${m.calls === 2 ? 'on' : ''}" data-act="new-calls" data-n="2">2 calls</button></div></div>
          <div class="fld"><span>Scope</span><button class="btn" data-act="new-scope">${m.scopes.includes(ALL_SCOPE) ? 'All categories' : m.scopes.length + tr(' 个 scope', ' ' + plural(m.scopes.length, 'scope', 'scopes'))}${ic('chev')}</button></div>
          <label class="fld span2"><span>Prompt Name</span><input class="inp" data-in="new-name" value="${esc(m.name)}" placeholder="${esc(newDefaultName(m))}"></label>
        </div>
        ${needRename ? `<label class="chk"><input type="checkbox" data-ch="new-rename" ${m.rename ? 'checked' : ''}>${tr('把复制过来的文字里的「' + esc(dispName(from.base)) + '」换成「' + esc(dispName(newBase(m))) + '」', 'Replace “' + esc(dispName(from.base)) + '” with “' + esc(dispName(newBase(m))) + '” in the copied text')}</label>` : ''}
        <div class="fmsg ${prob ? 'bad' : 'ok'}" id="new-msg">${prob ? esc(prob) : tr('Airtable 的 Marketplace 字段会写成「' + esc(newMarketplace(m)) + '」' + (from ? '，内容复制自「' + esc(from.name) + '」' : ''), 'The Airtable Marketplace field will be “' + esc(newMarketplace(m)) + '”' + (from ? ', content copied from “' + esc(from.name) + '”' : ''))}</div>
        ${isNewMp ? `<div class="mut sm">${tr('新 marketplace 先作为自定义名使用（和现在的「Other…」一样）；要成为正式 marketplace，还需要把它加进 supabase/functions/_shared/marketplaces.ts。', 'A new marketplace is used as a custom name for now (like “Other…” today); to become an official marketplace it also has to be added to supabase/functions/_shared/marketplaces.ts.')}</div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><button class="btn primary" id="new-go" data-act="new-go" ${prob ? 'disabled' : ''}>${tr('创建', 'Create')}</button>`,
    };
  },

  store(m) {
    const scan = sbScan();
    const pend = sbPending(scan).length;
    const kinds = ['prompt', 'block', 'group'];
    const body = `<div class="mnote">${tr('带变量的<b>「源」</b>存在 Supabase：一张表 <code>prompt_assistant_docs</code>，加一个很薄的 Edge Function。其它东西都不用 Supabase 存 —— 拼装、检查、对比在网页里现算；运行时（sync-prompts、生成链）完全不读它。', 'The <b>“source”</b>, with its variables, is stored in Supabase: one table <code>prompt_assistant_docs</code> plus a very thin Edge Function. Nothing else is stored in Supabase — assembling, checks and diffs are computed in the page; the runtime (sync-prompts, the generation chain) never reads it.')}</div>
      <div class="flow3">
        <div class="fb"><b>${tr('① 草稿 · Supabase', '① Draft · Supabase')}</b><span>${tr('带 <code>⟦变量⟧</code> 的源：格子、共享块、分组、长度值', 'The source with <code>⟦variables⟧</code>: cells, shared blocks, groups, length values')}</span><em>${S.sb.auto ? tr('改完约 1 秒自动保存', 'saved by itself about a second after you stop') : tr('手动保存', 'saved by hand')}</em></div>
        <div class="fa">→</div>
        <div class="fb"><b>${tr('② Airtable · Prompt Manager', '② Airtable · Prompt Manager')}</b><span>${tr('展开后的普通文字（没有 ⟦⟧）', 'The expanded plain text (no ⟦⟧)')}</span><em>${tr('点「推到 Airtable」才写', 'written only when you click “Push to Airtable”')}</em></div>
        <div class="fa">→</div>
        <div class="fb"><b>${tr('③ 线上 · prompt_versions', '③ Live · prompt_versions')}</b><span>${tr('sync-prompts 读 Airtable 发布', 'sync-prompts reads Airtable and publishes')}</span><em>${tr('勾 Publish 才生效', 'takes effect only when Publish is ticked')}</em></div>
      </div>
      ${S.sb.err ? `<div class="errline">${ic('err')}<div>${tr('上次保存失败：', 'The last save failed: ')}${esc(S.sb.err)}</div><button class="btn xs" data-act="sb-save">${tr('重试', 'Try again')}</button></div>` : ''}
      <div class="storebar"><label class="chk"><input type="checkbox" data-ch="sb-auto" ${S.sb.auto ? 'checked' : ''}>${tr('自动保存草稿到 Supabase', 'Save drafts to Supabase automatically')}</label>
        <span class="sp"></span>${S.sb.last ? `<span class="mut sm">${tr('上次保存 ' + esc(S.sb.last.at) + '（' + S.sb.last.n + ' 项）', 'Last saved ' + esc(S.sb.last.at) + ' (' + S.sb.last.n + ' ' + plural(S.sb.last.n, 'item', 'items') + ')')}</span>` : ''}
        <button class="btn sm" data-act="sb-refresh" title="${tr('问一下 Supabase 有没有别人保存的新版本', 'Ask Supabase whether someone saved a newer version')}">${ic('refresh')}${tr('检查别人的改动', 'Check for others\' changes')}</button>
        <button class="btn sm primary" data-act="sb-save" ${pend ? '' : 'disabled'}>${ic('upload')}${tr('保存', 'Save')}${pend ? tr('（' + pend + '）', ' (' + pend + ')') : ''}</button>
        <button class="btn sm" data-act="sb-pull-all" ${scan.some(d => d.state === 'behind') ? '' : 'disabled'}>${ic('download')}${tr('拉取别人的新版本', 'Pull others\' newer versions')}</button></div>
      <div class="tablewrap sbt"><table class="lt"><thead><tr><th>${tr('类型', 'Type')}</th><th>${tr('名字', 'Name')}</th><th>rev</th><th>${tr('大小', 'Size')}</th><th>${tr('状态', 'State')}</th><th>${tr('最后保存', 'Last saved')}</th><th></th></tr></thead>
        <tbody>${kinds.map(k => scan.filter(d => d.kind === k).sort((x, y) => x.label.localeCompare(y.label)).map(storeRowHTML).join('')).join('')}</tbody></table></div>
      <div class="mut sm">${tr('一个 doc 同时有三份：Supabase 现在的、这个页面上次载入 / 保存的、屏幕上的。只有我改 → 「还没保存」；只有别人改 → 「新版本」；<b>两边都改了 → 冲突</b>，不会悄悄覆盖，要你选。保存一个 prompt 时它用到的共享块、分组各存各的。', 'A document exists in three copies at once: the one in Supabase now, the one this page last loaded / saved, and the one on screen. Only I changed it → “not saved yet”; only someone else changed it → “newer version”; <b>both changed it → conflict</b>, never overwritten silently, you choose. When a prompt is saved, the shared blocks and groups it uses are saved separately.')}</div>
      <details class="sbd"><summary>${tr('Supabase 里存了什么、没存什么', 'What Supabase stores and what it does not')}</summary>
        <div class="mut sm">${tr('存：每个 prompt 的源（格子、变量、长度值、Schema 原文、上次同步 Airtable 时的文字快照）、共享块、分组。表是 <code>prompt_assistant_docs(kind, key, rev, body jsonb, updated_by, updated_at)</code>，只有 Edge Function <code>prompt-assistant</code>（admin）能读写（sql/92）。<br>', 'Stored: each prompt\'s source (cells, variables, length values, the raw Schema, a snapshot of the text as of the last Airtable sync), shared blocks and groups. The table is <code>prompt_assistant_docs(kind, key, rev, body jsonb, updated_by, updated_at)</code>; only the Edge Function <code>prompt-assistant</code> (admin) can read or write it (sql/92).<br>')}
        ${tr('不存：拼装好的 prompt、检查结果、对比、预览（都是网页里现算）· Airtable 里的展开文字（它是 Airtable 的）· <code>prompt_versions</code> 里的发布历史（仍然只由 sync-prompts 写）。', 'Not stored: assembled prompts, check results, diffs and previews (all computed in the page) · the expanded text in Airtable (it belongs to Airtable) · the publishing history in <code>prompt_versions</code> (still written only by sync-prompts).')}</div></details>`;
    return { title: `${ic('db')} ${tr('数据存在哪里 · Supabase', 'Where the data lives · Supabase')}`, plain: tr('数据存在哪里', 'Where the data lives'), wide: 'xl', body, foot: '<button class="btn primary" data-act="modal-close">' + tr('完成', 'Done') + '</button>' };
  },

  pullat(m) {
    const title = tr('从 Airtable 拉取不一致的 prompt', 'Pull the prompts that differ from Airtable');
    const plain = tr('从 Airtable 拉取', 'Pull from Airtable');
    if (m.phase === 'checking') return { title, plain, body: `<div class="done-box">${ic('loader', 'spin')}<div><b>${tr('正在重新读取 Airtable…', 'Reading Airtable again…')}</b></div></div>`, foot: '' };
    if (m.phase === 'error') return { title, plain, body: `<div class="errline">${ic('err')}<div>${esc(m.error.message)}</div></div>`, foot: '<button class="btn primary" data-act="modal-close">' + tr('关闭', 'Close') + '</button>' };
    const items = m.items, n = m.sel.size;
    const lost = items.filter(d => m.sel.has(d.T.id) && d.mine.length).length;
    const note = (m.imported ? tr('另外 Airtable 里新增了 ' + m.imported + ' 个 prompt，已经加进来。', m.imported + ' new ' + plural(m.imported, 'prompt', 'prompts') + ' in Airtable ' + plural(m.imported, 'was', 'were') + ' added.') + ' ' : '')
      + (m.vanished ? tr('有 ' + m.vanished + ' 个 prompt 在 Airtable 里已经没有这一行（不在这里处理）。', m.vanished + ' ' + plural(m.vanished, 'prompt is', 'prompts are') + ' no longer in Airtable (not handled here).') : '');
    if (!items.length) return { title, plain, body: `<div class="done-box">${ic('check')}<div><b>${tr('没有不一致的：所有 prompt 都和 Airtable 一样', 'Nothing differs: every prompt is the same as in Airtable')}</b>${note ? `<div class="mut">${esc(note)}</div>` : ''}</div></div>`, foot: '<button class="btn primary" data-act="modal-close">' + tr('完成', 'Done') + '</button>' };
    const kind = d => d.theirs.length && d.mine.length ? ['bad', tr('两边都改过', 'Both changed it')] : d.theirs.length ? ['info', tr('Airtable 里改过', 'Changed in Airtable')] : ['warn', tr('我改过 · 没推送', 'I changed it · not pushed')];
    const fields = keys => keys.map(k => `<code>${esc(k)}</code>`).join(' ');
    const rows = items.map(d => { const k = kind(d); return `<tr><td><input type="checkbox" data-ch="pullat-pick" data-id="${esc(d.T.id)}" ${m.sel.has(d.T.id) ? 'checked' : ''}></td>
      <td class="mono">${esc(d.T.name)}</td><td><span class="badge ${k[0]}">${k[1]}</span></td>
      <td class="sm">${fields(d.keys)}</td></tr>`; }).join('');
    return {
      title, plain, wide: 'xl',
      body: `<div class="mnote">${tr('刚刚重新读了一遍 Airtable。下面这些 prompt 在这里的内容和 Airtable 不一样；拉取就是用 Airtable 现在的内容替换这里的（格子会按它重新拆开，共享块的变量不会回来）。', 'Airtable was just read again. These prompts differ from Airtable; pulling replaces what is here with what Airtable holds now (cells are split again from it; shared-block variables do not come back).')}</div>
        ${lost ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}${tr('其中 ' + lost + ' 个有你没推送的改动，拉取后这些改动会丢掉（可以 Ctrl+Z 撤销）', lost + ' of them ' + plural(lost, 'has', 'have') + ' changes you have not pushed; pulling drops them (Ctrl+Z undoes it)')}</div></div>` : ''}
        <div class="tablewrap sbt"><table class="lt"><thead><tr><th><input type="checkbox" data-ch="pullat-all" ${n === items.length ? 'checked' : ''}></th><th>${tr('Prompt', 'Prompt')}</th><th>${tr('情况', 'What happened')}</th><th>${tr('不一样的字段', 'Fields that differ')}</th></tr></thead><tbody>${rows}</tbody></table></div>
        ${note ? `<div class="mut sm">${esc(note)}</div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><span class="sp"></span><button class="btn primary" data-act="pullat-go" ${n ? '' : 'disabled'}>${ic('download')}${tr('拉取 ' + n + ' 个', 'Pull ' + n)}</button>`,
    };
  },

  pushall(m) {
    const title = tr('批量推送到 Airtable', 'Push several prompts to Airtable');
    const plain = tr('批量推送', 'Bulk push');
    if (m.phase === 'checking') return { title, plain, body: `<div class="done-box">${ic('loader', 'spin')}<div><b>${tr('正在重新读取 Airtable…', 'Reading Airtable again…')}</b></div></div>`, foot: '' };
    if (m.phase === 'error') return { title, plain, body: `<div class="errline">${ic('err')}<div>${esc(m.error.message)}</div></div>`, foot: '<button class="btn primary" data-act="modal-close">' + tr('关闭', 'Close') + '</button>' };
    if (m.phase === 'running') return { title, plain, body: `<div class="done-box">${ic('loader', 'spin')}<div><b>${(m.step === 'publish' ? tr('正在 Publish ' + m.at + ' / ' + m.todo.length + '：', 'Publishing ' + m.at + ' / ' + m.todo.length + ': ') : tr('正在推送 ' + m.at + ' / ' + m.todo.length + '：', 'Pushing ' + m.at + ' / ' + m.todo.length + ': ')) + esc(m.todo[m.at - 1].T.name)}</b><div class="mut">${tr('别关页面。', 'Keep the page open.')}</div></div></div>`, foot: '' };
    if (m.phase === 'done') {
      const ok = m.results.filter(r => !r.why), bad = m.results.filter(r => r.why);
      const live = ok.filter(r => r.pub && !r.pub.why), pubBad = ok.filter(r => r.pub && r.pub.why);
      const warn = bad.length || pubBad.length;
      const head = m.publish
        ? tr('已推送 ' + ok.length + ' 个，其中 ' + live.length + ' 个已 Publish' + (bad.length ? '，' + bad.length + ' 个没推成' : '') + (pubBad.length ? '，' + pubBad.length + ' 个 Publish 没成功' : ''), 'Pushed ' + ok.length + ', ' + live.length + ' published' + (bad.length ? '; ' + bad.length + ' not pushed' : '') + (pubBad.length ? '; ' + pubBad.length + ' did not publish' : ''))
        : tr('已推送 ' + ok.length + ' 个到 Prompt Manager 行（没有 Publish）' + (bad.length ? '，' + bad.length + ' 个没推成' : ''), 'Pushed ' + ok.length + ' ' + plural(ok.length, 'prompt', 'prompts') + ' to their Prompt Manager rows (not published)' + (bad.length ? '; ' + bad.length + ' not pushed' : ''));
      return {
        title, plain,
        body: `<div class="done-box">${ic(warn ? 'warn' : 'check')}<div><b>${head}</b>
          ${m.publish ? '' : `<div class="mut">${tr('要让它们上线，还得在各自的 prompt 里推送并勾 Publish，或再用批量推送勾上 Publish。', 'To take them live, push each one with Publish ticked from its own page, or run the bulk push again with Publish ticked.')}</div>`}</div></div>
          ${ok.length ? `<div class="mut sm">${ok.map(r => esc(r.T.name) + (r.pub && !r.pub.why && r.pub.summary ? ' (' + esc(r.pub.summary) + ')' : '')).join(tr('；', '; '))}</div>` : ''}
          ${pubBad.map(r => `<div class="errline">${ic('err')}<div><b>${esc(r.T.name)}</b> · ${tr('已推送，但 Publish 没成功：', 'pushed, but Publish did not succeed: ')}${esc(r.pub.why)}</div></div>`).join('')}
          ${bad.map(r => `<div class="errline">${ic('err')}<div><b>${esc(r.T.name)}</b> · ${esc(r.why)}</div></div>`).join('')}`,
        foot: '<button class="btn primary" data-act="modal-close">' + tr('完成', 'Done') + '</button>',
      };
    }
    const items = m.items, n = m.sel.size, ok = items.filter(d => !d.why).length;
    const prod = pushallProd(m).length;
    const phrase = 'publish ' + prod;
    const note = m.fresh ? tr('另有 ' + m.fresh + ' 个还没在 Airtable 里的新 prompt，要在各自的页面单独推送。', m.fresh + ' new ' + plural(m.fresh, 'prompt is', 'prompts are') + ' not in Airtable yet; push ' + plural(m.fresh, 'it', 'them') + ' from their own pages.') : '';
    if (!items.length) return { title, plain, body: `<div class="done-box">${ic('check')}<div><b>${tr('没有要推送的：所有 prompt 在 Airtable 里都是最新的', 'Nothing to push: Airtable already has everything')}</b>${note ? `<div class="mut">${esc(note)}</div>` : ''}</div></div>`, foot: '<button class="btn primary" data-act="modal-close">' + tr('完成', 'Done') + '</button>' };
    const rows = items.map(d => `<tr class="${d.why ? 'mm' : ''}"><td><input type="checkbox" data-ch="pushall-pick" data-id="${esc(d.T.id)}" ${m.sel.has(d.T.id) ? 'checked' : ''} ${d.why ? 'disabled' : ''}></td>
      <td class="mono">${esc(d.T.name)}</td><td class="sm">${d.keys.map(k => `<code>${esc(k)}</code>`).join(' ')}</td>
      <td class="sm">${d.why ? `<span class="badge bad">${esc(d.why)}</span>` : ''}</td></tr>`).join('');
    return {
      title, plain, wide: 'xl',
      body: `<div class="mnote">${tr('刚刚重新读了一遍 Airtable。下面这些 prompt 有 Airtable 里还没有的改动；推送会把拼装好的最终文字写进它们的 Prompt Manager 行；<b>默认不会 Publish</b>，勾选下面的 Publish 才会一并发布。和单个推送一样的检查（有错误、Supabase 冲突、Airtable 被人改过）没过的不能勾。', 'Airtable was just read again. These prompts have changes Airtable does not have yet; pushing writes the assembled final text into their Prompt Manager rows and <b>does not Publish by default</b>; tick Publish below to publish them as well. The same checks as a single push apply (errors, a conflict in Supabase, Airtable edited by someone): a prompt that fails one cannot be ticked.')}</div>
        ${prod ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}${m.publish ? tr('其中 ' + prod + ' 个是生产 prompt：推送后会立刻 Publish，线上马上换成新版本', prod + ' of them ' + plural(prod, 'is a production prompt', 'are production prompts') + ': they go live right after the push') : tr('其中 ' + prod + ' 个是生产 prompt：只写进它们的行，线上不变，要上线还得 Publish', prod + ' of them ' + plural(prod, 'is a production prompt', 'are production prompts') + ': only their rows are written, live stays as it is until they are published')}</div></div>` : ''}
        <div class="pblock"><div class="pb-h">${ic('zap')}Publish</div>
          <label class="chk"><input type="checkbox" data-ch="pushall-publish" ${m.publish ? 'checked' : ''}>${tr('每个推送成功后立即 Publish（调用 sync-prompts）', 'Publish each one right after it is pushed (calls sync-prompts)')}</label>
          <div class="mut sm">${tr('一个一个来：先推送，成功了再 Publish；某一个失败不影响其他的。同一个 marketplace 里如果还有别的行勾着 Publish，那一个会被拦下并说明。', 'One at a time: push, then publish if the push worked; one failing does not stop the others. If another row of the same marketplace is ticked to publish, that prompt is stopped and told why.')}</div>
          ${m.publish && prod ? `<div class="confirm"><span>${tr('输入 <code>' + esc(phrase) + '</code> 确认：', 'Type <code>' + esc(phrase) + '</code> to confirm: ')}</span><input class="inp" data-in="pushall-confirm" value="${esc(m.confirm)}" placeholder="${esc(phrase)}" autocomplete="off"></div>` : ''}</div>
        <div class="tablewrap sbt"><table class="lt"><thead><tr><th><input type="checkbox" data-ch="pushall-all" ${n === ok && ok ? 'checked' : ''} ${ok ? '' : 'disabled'}></th><th>Prompt</th><th>${tr('有改动的字段', 'Fields that changed')}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
        ${note ? `<div class="mut sm">${esc(note)}</div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><span class="sp"></span><button class="btn primary" id="pushall-go" data-act="pushall-go" ${canPushAll(m) ? '' : 'disabled'}>${ic('upload')}${m.publish ? tr('推送并 Publish ' + n + ' 个', 'Push and publish ' + n) : tr('推送 ' + n + ' 个', 'Push ' + n)}</button>`,
    };
  },

  cleanup(m) {
    const title = tr('清理测试 prompt', 'Clean up test prompts'), plain = tr('清理测试', 'Clean up tests');
    if (m.phase === 'running') return { title, plain, body: `<div class="done-box">${ic('loader', 'spin')}<div><b>${tr('正在删除 ' + m.at + ' / ' + m.todo.length + '：', 'Deleting ' + m.at + ' / ' + m.todo.length + ': ')}${esc(m.todo[m.at - 1].T.name)}</b><div class="mut">${tr('别关页面。', 'Keep the page open.')}</div></div></div>`, foot: '' };
    if (m.phase === 'done') {
      const ok = m.results.filter(r => !r.why), bad = m.results.filter(r => r.why);
      return { title, plain,
        body: `<div class="done-box">${ic(bad.length ? 'warn' : 'check')}<div><b>${tr('已删除 ' + ok.length + ' 个' + (bad.length ? '，' + bad.length + ' 个没删成' : ''), 'Deleted ' + ok.length + (bad.length ? '; ' + bad.length + ' not deleted' : ''))}</b></div></div>
          ${ok.length ? `<div class="mut sm">${ok.map(r => esc(r.name)).join(tr('、', ', '))}</div>` : ''}
          ${bad.map(r => `<div class="errline">${ic('err')}<div><b>${esc(r.name)}</b> · ${esc(r.why)}</div></div>`).join('')}`,
        foot: '<button class="btn primary" data-act="modal-close">' + tr('关闭', 'Close') + '</button>' };
    }
    const items = m.items, n = m.sel.size;
    if (!items.length) return { title, plain, body: `<div class="done-box">${ic('check')}<div><b>${tr('没有测试 prompt', 'There are no test prompts')}</b></div></div>`, foot: '<button class="btn primary" data-act="modal-close">' + tr('关闭', 'Close') + '</button>' };
    const rows = items.map(d => `<tr><td><input type="checkbox" data-ch="cleanup-pick" data-id="${esc(d.T.id)}" ${m.sel.has(d.T.id) ? 'checked' : ''}></td><td class="mono">${esc(d.T.name)}</td><td class="sm">${esc(d.T.marketplace)}</td>
      <td class="sm">${d.retired ? tr('已停用', 'Retired') : d.live ? '<span class="badge warn">' + tr('有线上版本：会先自动停用', 'live: retired first, automatically') + '</span>' : tr('没发布过', 'never published')}</td></tr>`).join('');
    return { title, plain, wide: 'xl',
      body: `<div class="mnote">${tr('这里列出所有<b>测试 marketplace</b> 的 prompt（生产的不会出现在这里）。删除是<b>永久</b>的；有线上版本的会先自动停用。已经停用或没发布过的默认已勾上，有线上版本的默认不勾。', 'All prompts of <b>test marketplaces</b> are listed (production ones never appear here). Deleting is <b>permanent</b>; a live version is retired first, automatically. Prompts that are retired or never published are ticked to begin with; live ones are not.')}</div>
        <div class="tablewrap sbt"><table class="lt"><thead><tr><th><input type="checkbox" data-ch="cleanup-all" ${n === items.length ? 'checked' : ''}></th><th>Prompt</th><th>Marketplace</th><th>${tr('状态', 'State')}</th></tr></thead><tbody>${rows}</tbody></table></div>
        ${n ? `<div class="confirm"><span>${tr('输入 <code>' + esc(cleanupPhrase(m)) + '</code> 确认：', 'Type <code>' + esc(cleanupPhrase(m)) + '</code> to confirm: ')}</span><input class="inp" data-in="cleanup-confirm" value="${esc(m.confirm)}" placeholder="${esc(cleanupPhrase(m))}" autocomplete="off"></div>` : ''}`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><span class="sp"></span><button class="btn primary danger" id="cleanup-go" data-act="cleanup-go" ${canCleanup(m) ? '' : 'disabled'}>${ic('trash')}${tr('删除 ' + n + ' 个', 'Delete ' + n)}</button>` };
  },

  delprompt(m) {
    if (m.phase === 'checking') {
      return { title: tr('删除 prompt', 'Delete prompt'), plain: tr('删除 prompt', 'Delete prompt'), body: `<div class="done-box">${ic('loader', 'spin')}<div><b>${tr('正在问 Supabase：它现在有没有线上版本…', 'Asking Supabase whether it has a live version now…')}</b><div class="mut">${tr('删除前以 Supabase 里真正生效的版本为准，不看 Airtable 里的文字。', 'Before deleting, what counts is the version that is really live in Supabase, not the text in Airtable.')}</div></div></div>`, foot: '' };
    }
    if (m.phase === 'running' || m.phase === 'retiring') return { title: m.phase === 'retiring' ? tr('正在停用…', 'Retiring…') : tr('正在删除…', 'Deleting…'), plain: tr('删除 prompt', 'Delete prompt'), body: pushStepsHTML(m), foot: '' };
    if (m.phase === 'error') {
      const hint = errorHint(m.error);
      return {
        title: tr('没有完成', 'Not finished'), plain: tr('没有完成', 'Not finished'),
        body: `<div class="errline">${ic('err')}<div>${esc(m.error.message)}</div></div>${hint ? `<div class="mnote">${esc(hint)}</div>` : ''}${m.error.detail ? `<pre class="liveinfo">${esc(m.error.detail)}</pre>` : ''}${m.steps ? pushStepsHTML(m) : ''}`,
        foot: '<button class="btn" data-act="modal-close">' + tr('关闭', 'Close') + '</button><span class="sp"></span><button class="btn primary" data-act="del-back">' + tr('回到上一步', 'Back to the previous step') + '</button>',
      };
    }
    if (m.phase === 'done') {
      const r = m.res;
      return {
        title: tr('已删除', 'Deleted'), plain: tr('已删除', 'Deleted'),
        body: `<div class="done-box">${ic('check')}<div><b>${tr('「' + esc(m.name) + '」已删除。', '“' + esc(m.name) + '” was deleted.')}</b><div class="mut">${tr('Airtable 的行和 Supabase 里的源都没有了；已发布过的历史版本还在 prompt_versions 里（状态 RETIRED）。', 'The Airtable row and the source in Supabase are gone; versions that were published are still in prompt_versions (status RETIRED).')}</div></div></div>
          ${pushStepsHTML(m)}
          ${r.unused.length ? `<div class="pblock"><div class="pb-h">${ic('info')}${tr('现在没人用的共享块（' + r.unused.length + '）', 'Shared blocks nobody uses now (' + r.unused.length + ')')}</div><div class="mut sm">${r.unused.map(esc).join(tr('、', ', '))}${tr(' —— 它们还在共享库里，需要的话去那里删掉。', ' — they are still in the shared library; delete them there if you want.')}</div></div>` : ''}`,
        foot: '<button class="btn primary" data-act="modal-close">' + tr('关闭', 'Close') + '</button>',
      };
    }
    const T = byId(m.tid);
    if (!T) return { title: tr('删除 prompt', 'Delete prompt'), plain: tr('删除 prompt', 'Delete prompt'), body: '<div class="empty-s">' + tr('这个 prompt 已经不在了。', 'This prompt is gone.') + '</div>', foot: '<button class="btn primary" data-act="modal-close">' + tr('关闭', 'Close') + '</button>' };
    const info = delInfo(T, m.active);
    const test = !isProd(T.marketplace);
    const needRetire = info.active.length > 0;
    const ready = !needRetire;
    const rem = S.sb.docs['prompt:' + T.id];
    const lonely = info.blocks.filter(b => blockUsers(b).every(u => u.T === T));

    if (m.phase === 'confirm2') {
      const match = m.typed.trim() === T.name;
      return {
        title: tr('再确认一次 · 删除「' + esc(T.name) + '」', 'Confirm once more · delete “' + esc(T.name) + '”'), plain: tr('再确认', 'Confirm again'),
        body: `<div class="errline">${ic('err')}${tr('这一步不能撤销。输入这个 prompt 的名字来确认：', 'This step cannot be undone. Type the name of this prompt to confirm: ')}<code>${esc(T.name)}</code></div>
          <input class="inp" data-in="del-typed" data-autofocus value="${esc(m.typed)}" placeholder="${esc(T.name)}" autocomplete="off" spellcheck="false">
          <div class="willdo">${info.inAirtable ? `<div class="wd"><span class="del">${ic('trash')}</span><div>${tr('Airtable Prompt Manager 的 <b>#' + T.code + '</b> 行', 'Row <b>#' + T.code + '</b> of the Airtable Prompt Manager')}</div></div>` : ''}
            <div class="wd"><span class="del">${ic('trash')}</span><div>${tr('Supabase 里这个 prompt 的源（', 'The source of this prompt in Supabase (')}<code>prompt:${esc(T.id)}</code>${rem ? ' · rev ' + rem.rev : ''}${tr('）', ')')}</div></div></div>`,
        foot: `<button class="btn" data-act="del-back">${tr('返回', 'Back')}</button><span class="sp"></span><button class="btn primary danger" id="del-go" data-act="del-go" ${match ? '' : 'disabled'}>${ic('trash')}${tr('永久删除', 'Delete permanently')}</button>`,
      };
    }

    const retireBlock = needRetire
      ? `<div class="errline">${ic('err')}<div>${tr('Supabase 里它现在有<b>线上版本</b>（' + esc(activeText(info.active)) + '）。直接删掉 Airtable 的行，会留下一个没人管、还占着 Scope 的版本：sync-prompts 会把它报成 orphan，还可能让别的 prompt 发布失败。所以<b>必须先停用（retire）</b>。', 'It has a <b>live version</b> in Supabase (' + esc(activeText(info.active)) + '). Deleting the Airtable row directly would leave a version that nobody manages yet still holds the Scope: sync-prompts would report it as an orphan and it could make other prompts fail to publish. So you <b>must retire it first</b>.')}</div></div>
        <div class="willdo"><div class="wd"><span class="add">1</span><div>${tr('Scope 改成 <code>REMOVE — retire this prompt (no new version)</code>', 'The Scope is changed to <code>REMOVE — retire this prompt (no new version)</code>')}</div></div>
          <div class="wd"><span class="add">2</span><div>${tr('只写 Airtable 的 Scope 和 Publish 两个字段，不动别的内容', 'Only the Scope and Publish fields in Airtable are written; nothing else is touched')}</div></div>
          <div class="wd"><span class="add">3</span><div>${tr('sync-prompts 认出这一行 → <code>prompt_retire_pair</code> → 线上版本变成 RETIRED（历史记录保留）', 'sync-prompts recognises the row → <code>prompt_retire_pair</code> → the live version becomes RETIRED (the history is kept)')}</div></div></div>
        ${test ? '' : `<div class="confirm"><span>${tr('这是生产 marketplace。输入 <code>' + esc(T.marketplace) + '</code> 确认停用：', 'This is a production marketplace. Type <code>' + esc(T.marketplace) + '</code> to confirm retiring: ')}</span><input class="inp" data-in="del-retire-confirm" value="${esc(m.retireConfirm)}" placeholder="${esc(T.marketplace)}" autocomplete="off"></div>`}
        <div><button class="btn primary" id="del-retire" data-act="del-retire" ${delRetireOk(m) ? '' : 'disabled'}>${ic('zap')}${tr('停用并 Publish', 'Retire and Publish')}</button></div>`
      : `<div><span class="okt">✓ ${tr('Supabase 里没有线上版本', 'No live version in Supabase')}</span> <span class="mut">${T.retired ? tr('（已经是停用状态）', '(already retired)') : info.inAirtable ? tr('（从来没有 Publish 过，或已经停用）', '(never published, or already retired)') : tr('（这个 prompt 还没推送过）', '(this prompt has never been pushed)')}${tr('，不需要停用。', ' — no need to retire it.')}</span></div>`;

    const loss = info.loss.length
      ? `<div class="pblock warnb"><div class="pb-h">${ic('warn')}${tr('删掉它之后，这些 Scope 没有 prompt 了', 'After deleting it, these Scopes will have no prompt')}</div>
          <div class="mut sm">${info.loss.map(x => x === ALL_SCOPE ? tr('All categories（兜底）', 'All categories (catch-all)') : esc(x)).join(tr('、', ', '))}${info.loss.includes(ALL_SCOPE) ? tr(' —— 「All categories」是兜底：没有更具体的 prompt 命中的产品，会生成失败。', ' — “All categories” is the catch-all: products that no more specific prompt matches will fail to generate.') : ''}</div></div>` : '';

    return {
      title: tr('删除 prompt：', 'Delete prompt: ') + esc(T.name), plain: tr('删除 prompt', 'Delete prompt'), wide: true,
      body: `<div class="mnote">${tr('删除是<b>永久</b>的。流程：<b>先停用（retire scope）</b>，再<b>确认两次</b>（勾选清单 → 输入名字）。', 'Deleting is <b>permanent</b>. The steps: <b>retire the scope first</b>, then <b>confirm twice</b> (tick the checklist → type the name).')}${test ? '<br>' + tr('这是<b>测试 prompt</b>：可以点右下角的「一步删除」，它会自动停用再删除。', 'This is a <b>test prompt</b>: use “Delete in one step” at the bottom right; it retires and then deletes by itself.') : ''}</div>
        <div class="pblock"><div class="pb-h">${ic('zap')}${tr('第 1 步 · 先停用（Retire scope）', 'Step 1 · retire first (Retire scope)')}</div>${retireBlock}</div>
        <div class="pblock${ready ? '' : ' dis'}"><div class="pb-h">${ic('trash')}${tr('第 2 步 · 删除会做什么', 'Step 2 · what deleting will do')}</div>
          <div class="willdo">
            <div class="wd"><span class="del">${ic('trash')}</span><div>${info.inAirtable ? tr('Airtable Prompt Manager 的 <b>#' + T.code + '</b> 行（直接删除）', 'Row <b>#' + T.code + '</b> of the Airtable Prompt Manager (deleted outright)') : '<span class="mut">' + tr('Airtable 里没有这一行（还没推送过，或已经被删），跳过', 'This row is not in Airtable (never pushed, or already deleted); skipped') + '</span>'}</div></div>
            <div class="wd"><span class="del">${ic('trash')}</span><div>${tr('Supabase 里这个 prompt 的源（', 'The source of this prompt in Supabase (')}<code>prompt_assistant_docs</code>${rem ? ' · rev ' + rem.rev : ''}${tr('）', ')')}</div></div>
            <div class="wd"><span class="ok">${ic('check')}</span><div>${tr('<b>不会删</b>：Supabase 里已发布过的历史版本（<code>prompt_versions</code>，状态 RETIRED，留作记录）', '<b>Not deleted</b>: the versions already published in Supabase (<code>prompt_versions</code>, status RETIRED, kept as a record)')}</div></div>
            ${info.groups.length ? `<div class="wd"><span class="add">${ic('minus')}</span><div>${tr('从 ' + info.groups.length + ' 个分组里移出：', 'Removed from ' + info.groups.length + ' ' + plural(info.groups.length, 'group', 'groups') + ': ')}${info.groups.map(g => esc(g.name)).join(tr('、', ', '))}</div></div>` : ''}
            ${info.forks.length ? `<div class="wd"><span class="add">${ic('minus')}</span><div>${tr(info.forks.length + ' 个测试副本（' + info.forks.map(f => esc(f.name)).join('、') + '）会失去「派生自」，不会被删', info.forks.length + ' test ' + plural(info.forks.length, 'copy', 'copies') + ' (' + info.forks.map(f => esc(f.name)).join(', ') + ') will lose “forked from” and are not deleted')}</div></div>` : ''}
            ${info.blocks.length ? `<div class="wd"><span class="ok">${ic('check')}</span><div>${tr('它用到的 ' + info.blocks.length + ' 个共享块不会被删，别的 prompt 继续用', 'The ' + info.blocks.length + ' shared ' + plural(info.blocks.length, 'block', 'blocks') + ' it uses are not deleted; other prompts keep using them')}${lonely.length ? tr('；<b>' + lonely.map(b => esc(b.name)).join('、') + '</b> 只有它在用，删完会没人用（可以之后在共享库里清理）', '; <b>' + lonely.map(b => esc(b.name)).join(', ') + '</b> only this prompt uses, so nobody will use ' + (lonely.length === 1 ? 'it' : 'them') + ' afterwards (you can clean up in the shared library later)') : ''}</div></div>` : ''}
          </div>${loss}
          <label class="chk${ready ? '' : ' off'}"><input type="checkbox" data-ch="del-ack" ${m.ack ? 'checked' : ''} ${ready ? '' : 'disabled'}>${tr('我看过上面的清单，知道删除不能撤销（第一次确认）', 'I have read the list above and know deleting cannot be undone (first confirmation)')}</label></div>`,
      foot: `<button class="btn" data-act="modal-close">${tr('取消', 'Cancel')}</button><span class="sp"></span><button class="btn primary danger" id="del-next" data-act="del-next" ${ready && m.ack ? '' : 'disabled'}>${tr('继续 →', 'Continue →')}</button>${test ? `<button class="btn primary danger" data-act="del-quick" title="${tr('测试 prompt：有线上版本就自动停用，然后直接删除，不用逐步确认', 'Test prompt: retires a live version automatically, then deletes, without the step-by-step confirmations')}">${ic('trash')}${tr('一步删除（测试 prompt）', 'Delete in one step (test prompt)')}</button>` : ''}`,
    };
  },
};

function newCardsHTML(m) {
  const from = m.from ? byId(m.from) : null;
  const q = (m.fromQ || '').trim().toLowerCase();
  const cards = S.tpls.filter(t => !q || (t.name + ' ' + t.marketplace).toLowerCase().includes(q))
    .sort((a, b) => ((b.base === (from && from.base)) - (a.base === (from && from.base))) || ((a.code || 999) - (b.code || 999)))
    .map(t => {
      const n1 = t.c1.system.length + t.c1.optim.length + t.c1.user.length, n2 = t.c2.system.length + t.c2.user.length;
      const test = !isProd(t.marketplace);
      return `<label class="scard${m.from === t.id ? ' on' : ''}"><input type="radio" name="new-from" data-ch="new-from" value="${t.id}" ${m.from === t.id ? 'checked' : ''}>
        <div class="sc-t"><b>${esc(t.name)}</b><span class="mut sm">${t.code ? '#' + t.code : ''}</span></div>
        <div class="sc-b"><span class="badge ${test ? 'test' : 'prod'}">${test ? tr('测试', 'Test') : tr('生产', 'Prod')}</span><span class="badge">${t.calls === 2 ? '2 calls' : '1 call'}</span><span class="badge">${esc(scopeText(t))}</span></div>
        <div class="sc-s">${t.calls === 2 ? tr('Call 1 ' + n1 + ' 格 · Call 2 ' + n2 + ' 格', 'Call 1: ' + n1 + ' ' + plural(n1, 'cell', 'cells') + ' · Call 2: ' + n2 + ' ' + plural(n2, 'cell', 'cells')) : tr('单次调用 ' + n1 + ' 格', 'Single call: ' + n1 + ' ' + plural(n1, 'cell', 'cells'))} · ${esc(t.c1.model || '—')}</div></label>`;
    }).join('');
  const blank = `<label class="scard blank${!m.from ? ' on' : ''}"><input type="radio" name="new-from" data-ch="new-from" value="" ${!m.from ? 'checked' : ''}>
    <div class="sc-t"><b>${tr('空白骨架', 'Blank skeleton')}</b></div><div class="sc-s">${tr('只有一个 ROLE 格子、一个最小的 Schema，从头写。', 'Just one ROLE cell and a minimal Schema; write it from scratch.')}</div></label>`;
  return blank + (cards || '<div class="empty-s">' + tr('没有匹配的模板。', 'No matching prompts.') + '</div>');
}

/* ---------- "new template" helpers ---------- */
const newBase = m => (m.mp === '__new__' ? (m.mpName.trim() || tr('新marketplace', 'new-marketplace')) : m.mp);
function newMarketplace(m) {
  const b = newBase(m);
  return m.env === 'test' || m.mp === '__new__' ? b + '-' + (m.suffix.trim() || '…') : b;
}
const newDefaultName = m => (m.env === 'test' || m.mp === '__new__' ? newMarketplace(m) : newBase(m) + '-all');
function newProblem(m) {
  if (m.mp === '__new__' && !m.mpName.trim()) return tr('请填新 marketplace 的名字', 'Enter the name of the new marketplace');
  const isTest = m.env === 'test' || m.mp === '__new__';
  if (isTest && !/^[A-Za-z0-9._-]+$/.test(m.suffix.trim())) return tr('测试后缀只能用字母、数字、点、下划线、短横线，且不能为空', 'A test suffix can only use letters, digits, dots, underscores and hyphens, and cannot be empty');
  if (!m.scopes.length) return tr('请选择 Scope', 'Choose a Scope');
  const clash = scopeConflicts({ id: '_new', marketplace: newMarketplace(m), retired: false, scopes: m.scopes });
  if (clash.length) return tr('和「' + clash[0].U.name + '」的 Scope 重叠（' + clash[0].shared.join('、') + '）。换一个 Scope，或先停用那一行。', 'The Scope overlaps with “' + clash[0].U.name + '” (' + clash[0].shared.join(', ') + '). Choose another Scope, or retire that row first.');
  return '';
}

/* ---------- "add field" helpers ---------- */
function afState(T, stage, over) {
  return Object.assign({ type: 'addfield', tid: T.id, stage, cellId: null, where: 'top', parent: '', name: '', kind: 'text', children: '', required: true, validation: true, scaffold: true,
    cmin: '', cmax: '', imin: '', imax: '', icmin: '', icmax: '', cross: true, crossCell: '' }, over || {});
}
const afChildren = m => String(m.children || '').split(/[\s,;，、]+/).filter(Boolean);
function addFieldProblem(m) {
  const name = m.name.trim();
  if (!name) return tr('请填字段名', 'Enter the field name');
  if (!validName(name)) return tr('名字只能用字母、数字和下划线，且不能以数字开头', 'A name can only use letters, digits and underscores, and cannot start with a digit');
  const parent = m.where === 'child' ? m.parent : '';
  if (nodesOf(byId(m.tid), m.stage).some(n => n.parent === parent && n.name === name)) return tr('已经有一个叫「' + name + '」的字段' + (parent ? '（在 ' + parent + ' 下）' : ''), 'There is already a field called “' + name + '”' + (parent ? ' (under ' + parent + ')' : ''));
  if (m.kind === 'object') {
    const k = afChildren(m);
    if (!k.length) return tr('对象字段要至少写一个子字段名', 'An object field needs at least one sub-field name');
    if (!k.every(validName)) return tr('子字段名只能用字母、数字和下划线', 'Sub-field names can only use letters, digits and underscores');
    if (new Set(k).size !== k.length) return tr('子字段名有重复', 'A sub-field name is repeated');
    return '';
  }
  const num = k => (String(m[k]).trim() === '' ? null : Number(m[k]));
  const pairs = m.kind === 'text' ? [['cmin', 'cmax']] : [['imin', 'imax'], ['icmin', 'icmax']];
  for (const [x, y] of pairs) { const p = num(x), q = num(y); if (p != null && q != null && p > q) return tr('最小值不能大于最大值', 'The minimum cannot be greater than the maximum'); }
  return '';
}
